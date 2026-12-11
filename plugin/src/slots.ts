// The slots of a repo: a slice takes one before `serve` starts its servers, and gives it back when
// they stop. A slot holds the repo name in the slice's `slot` file. The servers' peak joins the
// repo's usage record when the slot is given back.
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { repoName, type LoadedConfig } from './config.ts';
import { exists, isoNow, mtimeSeconds, readLine, readText, writeText } from './files.ts';
import { acquireLock } from './lock.ts';
import { availableMemory, measureTrees, totalMemory } from './memory.ts';
import { NAME } from './name.ts';
import { answers } from './net.ts';
import { SRC, stateHome } from './paths.ts';
import { runningFromFile, startDetached, stopTree } from './procs.ts';
import { loadSettings, settingsMaxSlices, type Settings } from './settings.ts';
import { kindOf, type SliceKind } from './slice-kind.ts';
import { file, sliceDirs, sliceId, worktreeOf } from './slice.ts';
import { ourApi } from './stack.ts';
import { recordRun, recordShared, readUsage, slotLimit, type Holder, type SlotLimit } from './usage.ts';

// A slot whose servers do not run yet still counts for this long: the start of an API can take
// many minutes.
const STARTING_SECONDS = 30 * 60;

export class SlotError extends Error {}

export type SliceUsage = { peak: number; current: number; time: string };

export function readSliceUsage(dir: string): SliceUsage | undefined {
  try {
    const raw = JSON.parse(readText(file(dir, 'usage.json'))) as Partial<SliceUsage>;
    if (typeof raw.peak === 'number' && typeof raw.current === 'number') {
      return { peak: raw.peak, current: raw.current, time: raw.time ?? '' };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function serversRun(dir: string): boolean {
  return runningFromFile(file(dir, 'serve.pid')) || runningFromFile(file(dir, 'api.pid'));
}

function holdsSlot(dir: string): boolean {
  if (!exists(file(dir, 'slot'))) return false;
  if (serversRun(dir)) return true;
  const age = Date.now() / 1000 - (mtimeSeconds(file(dir, 'slot')) ?? 0);
  return age < STARTING_SECONDS;
}

function where(dir: string): string {
  const parts: string[] = [];
  const port = readLine(file(dir, 'serve.port'));
  const api = readLine(file(dir, 'api.port'));
  if (port && runningFromFile(file(dir, 'serve.pid'))) parts.push(`:${port}`);
  if (api && runningFromFile(file(dir, 'api.pid'))) parts.push(`API :${api}`);
  return parts.length > 0 ? parts.join(', ') : 'starting';
}

export function holders(repo: string, except?: string): Holder[] {
  return sliceDirs()
    .filter((dir) => dir !== except && readLine(file(dir, 'slot')) === repo && holdsSlot(dir))
    .map((dir) => ({ slice: sliceId(dir), kind: kindOf(dir), current: readSliceUsage(dir)?.current ?? 0, where: where(dir) }));
}

function settingsOrDefault(): Settings {
  try {
    return loadSettings();
  } catch (error) {
    throw new SlotError(`${(error as Error).message}. Fix the settings file, then serve again`);
  }
}

// Whether the shared API runs, and its size when this tool started it.
async function sharedRunning(repo: string, loaded: LoadedConfig): Promise<boolean> {
  const ours = ourApi(repo);
  if (ours) {
    recordShared(repo, measureTrees([ours.pid]));
    return true;
  }
  const url = loaded.config.app.api?.url;
  return url ? answers(`${url}/`) : false;
}

export type SlotView = SlotLimit & { holders: Holder[] };

export async function currentLimit(repo: string, kind: SliceKind, loaded: LoadedConfig, except?: string): Promise<SlotView> {
  const settings = settingsOrDefault();
  const holding = holders(repo, except);
  const limit = slotLimit({
    kind,
    record: readUsage(repo),
    available: availableMemory(),
    total: totalMemory(),
    reserve: settings.memoryReserve,
    holders: holding,
    sharedRunning: await sharedRunning(repo, loaded),
    repoMax: loaded.config.app.api?.maxSlices,
    settingsMax: settingsMaxSlices(settings, repo),
  });
  return { ...limit, holders: holding };
}

function slotsLock(repo: string): string {
  const dir = join(stateHome(), 'api');
  mkdirSync(dir, { recursive: true });
  return join(dir, `${repo}-slots.lock`);
}

// Takes a slot for the slice, or refuses and names the slices that hold the slots.
export async function takeSlot(dir: string, worktree: string, loaded: LoadedConfig): Promise<void> {
  const repo = repoName(worktree);
  if (readLine(file(dir, 'slot')) === repo) return;
  const lock = await acquireLock(slotsLock(repo), { wait: true });
  if (!lock) throw new SlotError('cannot take the slots lock');
  try {
    const view = await currentLimit(repo, kindOf(dir), loaded, dir);
    if (view.holders.length >= view.limit) {
      const named = view.holders.map((holder) => `${holder.slice} (${holder.kind}, ${holder.where})`).join(', ');
      throw new SlotError(
        [
          `no free slot for another slice of ${repo} on this machine: ${view.holders.length} of ${view.limit} are in use by ${named}.`,
          `The limit: ${view.why}.`,
          `Ask the person to finish one ('${NAME} done <id>', or '${NAME} serve --stop' in its worktree), or to set maxSlices in the user settings.`,
        ].join('\n'),
      );
    }
    writeText(file(dir, 'slot'), `${repo}\n`);
  } finally {
    lock.release();
  }
}

// Starts the measurement of the slice's servers, once.
export function startWatcher(dir: string): void {
  if (runningFromFile(file(dir, 'usage.pid'))) return;
  const pid = startDetached(file(dir, 'usage.log'), [process.execPath, join(SRC, 'usage-watch.ts'), dir]);
  writeText(file(dir, 'usage.pid'), `${pid}\n`);
}

// Gives the slot back and records the peak the servers reached.
export async function releaseSlot(dir: string): Promise<void> {
  const pidFile = file(dir, 'usage.pid');
  if (runningFromFile(pidFile)) await stopTree(Number(readLine(pidFile)));
  const repo = readLine(file(dir, 'slot')) || (exists(worktreeOf(dir)) ? repoName(worktreeOf(dir)) : '');
  const usage = readSliceUsage(dir);
  if (repo && usage && usage.peak > 0) {
    recordRun(repo, kindOf(dir), { bytes: usage.peak, time: usage.time || isoNow(), slice: sliceId(dir) });
  }
  for (const name of ['slot', 'usage.json', 'usage.pid', 'usage.log']) rmSync(file(dir, name), { force: true });
}
