import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { loadConfig } from '../config.ts';
import { stampNow, writeCaptureStamp } from '../evidence-commits.ts';
import { exists, isFile, mtimeSeconds, readLine } from '../files.ts';
import { writeEvidencePage } from '../evidence-page.ts';
import { gitOut } from '../git.ts';
import { NAME } from '../name.ts';
import { browserOutputDir, PLUGIN_ROOT, TEMPLATES } from '../paths.ts';
import { runningFromFile } from '../procs.ts';
import { opensEvidenceNow } from '../settings.ts';
import { sliceApiUrl } from '../slice-api.ts';
import { kindOf } from '../slice-kind.ts';
import {
  file,
  findSlice,
  findSliceBySession,
  fingerprint,
  hasPendingClaim,
  readGateRecord,
  sliceDirs,
  sliceId,
  stateOf,
} from '../slice.ts';
import { sliceLine, type StatusReader } from '../status-line.ts';
import { elapsed as elapsedSummary } from '../timeline.ts';
import { fail, neededSlice, parseOptions, say, warn } from './common.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

const nodeReader: StatusReader = {
  async read(path) {
    try {
      return await readFile(path, 'utf8');
    } catch {
      return '';
    }
  },
  async ageSeconds(path, nowMs) {
    try {
      return Math.floor((nowMs - (await stat(path)).mtimeMs) / 1000);
    } catch {
      return undefined;
    }
  },
  async exists(path) {
    return exists(path);
  },
};

function gateStamp(dir: string, worktree: string): string {
  if (!exists(worktree)) {
    return `worktree is GONE; run '${NAME} abandon ${sliceId(dir)}'`;
  }
  const record = readGateRecord(dir);
  if (!record) {
    return 'no gate run';
  }
  return record.fingerprint === fingerprint(worktree, dir)
    ? `gate ${record.result} on current tree`
    : 'gate result is STALE (tree changed since last run)';
}

function recentActivity(dir: string): boolean {
  const cutoff = Date.now() - DAY_MS;
  return readdirSync(dir).some((name) => {
    try {
      const info = statSync(join(dir, name));
      return info.isFile() && info.mtimeMs > cutoff;
    } catch {
      return false;
    }
  });
}

export function status(): void {
  for (const dir of sliceDirs()) {
    const id = sliceId(dir);
    const worktree = readLine(file(dir, 'worktree'));
    const state = stateOf(dir);
    let extra = '';
    if (runningFromFile(file(dir, 'serve.pid'))) {
      extra += `  served on http://localhost:${readLine(file(dir, 'serve.port'))}`;
    }
    const api = sliceApiUrl(dir);
    if (api) {
      extra += `  slice API on ${api}`;
    }
    if (kindOf(dir) !== 'ui') {
      extra += `  kind: ${kindOf(dir)}`;
    }
    if (hasPendingClaim(dir)) {
      extra += '  session registration pending';
    }
    if (state === 'running' && !recentActivity(dir)) {
      extra += `  NO ACTIVITY FOR A DAY: if its session is dead, run '${NAME} abandon ${id}'`;
    }
    say(`${id.padEnd(28)} ${state.padEnd(9)} ${gateStamp(dir, worktree)}${extra}`);
    say(`    ${worktree}`);
    say(`    ${elapsedSummary(dir)}`);
  }
}

// One line on what the slice for a path, or for a session, does now. Prints nothing outside a slice.
export async function line(args: string[]): Promise<void> {
  const { positional, values, set } = parseOptions(args, ['--session'], ['--color']);
  let dir: string | undefined;
  const session = values.get('--session');
  if (session !== undefined) {
    dir = findSliceBySession(session);
  } else {
    dir = findSlice(positional[0] ?? process.cwd());
  }
  if (!dir) {
    return;
  }
  const worktree = readLine(file(dir, 'worktree'));
  const record = readGateRecord(dir);
  const stale = Boolean(record && exists(worktree) && record.fingerprint !== fingerprint(worktree, dir));
  say(await sliceLine(nodeReader, dir, Date.now(), { color: set.has('--color'), stale }));
}

export function elapsed(args: string[]): void {
  const dir = neededSlice();
  say(elapsedSummary(dir, { steps: args.includes('--steps') }));
}

function commandExists(name: string): boolean {
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  return spawnSync(finder, [name], { stdio: 'ignore' }).status === 0;
}

function openPage(page: string): void {
  const detached = (command: string, args: string[]): void => {
    spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  };
  if (process.platform === 'win32') {
    detached(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'start', '""', page]);
    return;
  }
  const opener = ['xdg-open', 'open', 'wslview'].find((name) => commandExists(name));
  if (opener) {
    detached(opener, [page]);
  }
}

function moveFile(from: string, to: string): void {
  try {
    renameSync(from, to);
  } catch {
    copyFileSync(from, to);
    rmSync(from, { force: true });
  }
}

// Moves captures that the browser server saved by bare file name into the slice's evidence folder.
// Several slices share the browser output folder, so only the named files move.
function collectEvidence(dir: string, names: string[]): void {
  if (names.length === 0) {
    fail(`usage: ${NAME} evidence collect <file name>...`);
  }
  const bad = names.filter((name) => name !== basename(name) || name.startsWith('.'));
  if (bad.length > 0) {
    fail(`give bare file names, as the browser saved them: ${bad.join(', ')}`);
  }
  const source = browserOutputDir();
  const missing = names.filter((name) => !isFile(join(source, name)));
  if (missing.length > 0) {
    fail(`not in ${source}: ${missing.join(', ')}. Save the capture with a bare file name first`);
  }
  const worktree = readLine(file(dir, 'worktree'));
  const committed = Number(gitOut(worktree, ['log', '-1', '--format=%ct', 'HEAD']));
  const old = names.filter((name) => (mtimeSeconds(join(source, name)) ?? 0) < committed);
  if (old.length > 0) {
    fail(`saved before the last commit, so they may show older code: ${old.join(', ')}. Take them again, then collect them`);
  }
  const stamp = stampNow(worktree, dir, loadConfig(worktree).config.paths.specSuffix);
  if (stamp.uncommitted.length > 0) {
    warn(`${NAME}: these in-scope files are not committed, so the gate will count the captures as out of date: ${stamp.uncommitted.join(', ')}`);
  }
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  for (const name of names) {
    moveFile(join(source, name), join(dir, 'evidence', name));
    writeCaptureStamp(dir, name, stamp);
    say(`collected evidence/${name}`);
  }
}

export function evidence(args: string[]): void {
  const dir = neededSlice();
  if (args[0] === 'collect') {
    collectEvidence(dir, args.slice(1));
    return;
  }
  const page = writeEvidencePage(dir);
  // A file URL, unlike a bare path, is a link most terminals let the person click.
  say(pathToFileURL(page).href);
  let open = args.includes('--open');
  if (!open && args.includes('--auto-open')) {
    const setting = opensEvidenceNow();
    if (setting.problem) warn(`${NAME}: the evidence page stays closed: ${setting.problem}`);
    open = setting.open;
  }
  if (open) {
    openPage(page);
  }
}

export function dir(): void {
  say(neededSlice());
}

export function find(args: string[]): void {
  const { positional, values } = parseOptions(args, ['--session']);
  const session = values.get('--session');
  const found = session !== undefined ? findSliceBySession(session) : findSlice(positional[0] ?? process.cwd());
  if (found) {
    say(found);
  }
}

const PATHS: Record<string, string> = {
  root: PLUGIN_ROOT,
  templates: TEMPLATES,
  skill: join(PLUGIN_ROOT, 'skills', 'implement'),
  guardrails: join(PLUGIN_ROOT, 'guardrails'),
};

export function path(args: string[]): void {
  const which = args[0] ?? '';
  const found = PATHS[which];
  if (!found || args.length !== 1) {
    fail(`usage: ${NAME} path <${Object.keys(PATHS).join('|')}>`);
  }
  say(found);
}
