// The shared API: one per repo, started from the main checkout when nothing answers at its URL,
// and recorded as started by this tool. It is stopped only when this tool started it.
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { resolveCommand, type ApiConfig } from './app-config.ts';
import { repoName, type LoadedConfig } from './config.ts';
import { isoNow, readText, writeText } from './files.ts';
import { gitOut, mainCheckout } from './git.ts';
import { acquireLock } from './lock.ts';
import { NAME, envValue } from './name.ts';
import { answers } from './net.ts';
import { stateHome } from './paths.ts';
import { isRunning, spawnSpec, startDetached, stopTree } from './procs.ts';

export type ApiRecord = { pid: number; url: string; checkout: string; head: string; time: string };

export class StackError extends Error {}

const DEFAULT_WAIT_SECONDS = 900;
const LOG_LINES = 30;

function apiDir(): string {
  return join(stateHome(), 'api');
}

export function apiFiles(repo: string): { record: string; log: string; lock: string } {
  const base = join(apiDir(), repo);
  return { record: `${base}.json`, log: `${base}.log`, lock: `${base}.lock` };
}

export function readApiRecord(repo: string): ApiRecord | undefined {
  try {
    const value = JSON.parse(readText(apiFiles(repo).record)) as Partial<ApiRecord>;
    if (typeof value.pid === 'number' && typeof value.url === 'string') {
      return { pid: value.pid, url: value.url, checkout: value.checkout ?? '', head: value.head ?? '', time: value.time ?? '' };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// The record of an API this tool started and that still runs. A record whose process ended is
// removed.
export function ourApi(repo: string): ApiRecord | undefined {
  const record = readApiRecord(repo);
  if (record && isRunning(record.pid)) return record;
  rmSync(apiFiles(repo).record, { force: true });
  return undefined;
}

function needApi(loaded: LoadedConfig): ApiConfig {
  const api = loaded.config.app.api;
  if (!api) throw new StackError(`the config names no API. Set app.api in ${loaded.file}`);
  return api;
}

function tail(path: string): string[] {
  return readText(path).trimEnd().split(/\r?\n/).slice(-LOG_LINES);
}

function runInMain(main: string, parts: string[], configDir: string, what: string, say: (line: string) => void): void {
  const commandLine = resolveCommand(parts, configDir);
  say(`${what}: ${commandLine.join(' ')}`);
  const spec = spawnSpec(commandLine);
  const result = spawnSync(spec.file, spec.args, {
    cwd: main,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}`;
  if (result.status !== 0) {
    const last = output.trimEnd().split(/\r?\n/).slice(-LOG_LINES);
    throw new StackError([`${what} failed (exit ${result.status ?? 'none'}), so the API was not started. Its last output:`, ...last].join('\n'));
  }
}

function branchNote(main: string): string | undefined {
  const current = gitOut(main, ['branch', '--show-current']);
  const remote = gitOut(main, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
  if (remote && current !== remote) {
    return `note: the main checkout is on ${current || 'a detached HEAD'}, not ${remote}. The API runs that code and its migrations`;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// Undefined when the API answers; otherwise why it did not.
async function waitForAnswer(api: ApiConfig, pid: number, log: string, say: (line: string) => void): Promise<string | undefined> {
  const { url, failPattern } = api;
  const limit = Number(envValue('API_WAIT')) || DEFAULT_WAIT_SECONDS;
  const started = Date.now();
  let dots = 0;
  while (!(await answers(`${url}/`))) {
    if (!isRunning(pid)) return 'its process ended';
    if (failPattern?.test(readText(log))) return `its log matches app.api.failPattern (${failPattern.source})`;
    if (Date.now() - started > limit * 1000) return `nothing answered within ${limit}s`;
    await sleep(500);
    const seconds = Math.floor((Date.now() - started) / 1000);
    if (seconds >= (dots + 1) * 30) {
      dots += 1;
      say(`still waiting for ${url} (${seconds}s)`);
    }
  }
  return undefined;
}

async function startUnlocked(worktree: string, loaded: LoadedConfig, api: ApiConfig, say: (line: string) => void): Promise<void> {
  const repo = repoName(worktree);
  const files = apiFiles(repo);
  const ours = ourApi(repo);
  if (ours) {
    say(`the API that ${NAME} started is still starting (log: ${files.log})`);
  } else {
    if (await answers(`${api.url}/`)) {
      say(`the API already answers at ${api.url}`);
      say(`note: ${NAME} did not start it, so ${NAME} never stops it, and its settings are its own`);
      return;
    }
    if (!api.start) {
      throw new StackError(`nothing answers at ${api.url}, and app.api names no start command. Ask the person to start the API`);
    }
    const main = mainCheckout(worktree);
    if (!main) throw new StackError(`cannot find the main checkout of ${worktree}`);
    if (api.check) runInMain(main, api.check, loaded.dir, 'check', say);
    const note = branchNote(main);
    if (note) say(note);
    for (const step of api.prepare) runInMain(main, step, loaded.dir, 'prepare', say);
    mkdirSync(apiDir(), { recursive: true });
    writeText(files.log, '');
    const pid = startDetached(files.log, resolveCommand(api.start, loaded.dir), { cwd: main, env: { ...process.env, ...api.env } });
    const record: ApiRecord = { pid, url: api.url, checkout: main, head: gitOut(main, ['rev-parse', 'HEAD']), time: isoNow() };
    writeText(files.record, `${JSON.stringify(record, null, 2)}\n`);
    say(`starting the API from ${main} (log: ${files.log})`);
  }
  const record = readApiRecord(repo);
  const failed = record ? await waitForAnswer(api, record.pid, files.log, say) : 'its process ended';
  if (failed) {
    if (record) await stopTree(record.pid);
    rmSync(files.record, { force: true });
    throw new StackError([`the API did not answer at ${api.url}: ${failed}. The end of its log (${files.log}):`, ...tail(files.log)].join('\n'));
  }
  say(`the API answers at ${api.url}`);
}

// Two slices may start the API at the same moment: the check that nothing answers and the start
// happen under one lock per repo.
export async function startApi(worktree: string, loaded: LoadedConfig, say: (line: string) => void): Promise<void> {
  const api = needApi(loaded);
  mkdirSync(apiDir(), { recursive: true });
  const lock = await acquireLock(apiFiles(repoName(worktree)).lock, { wait: true });
  if (!lock) throw new StackError('cannot take the API lock');
  try {
    await startUnlocked(worktree, loaded, api, say);
  } finally {
    lock.release();
  }
}

export async function apiStatus(worktree: string, loaded: LoadedConfig): Promise<string[]> {
  const api = needApi(loaded);
  const repo = repoName(worktree);
  const ours = ourApi(repo);
  if (!(await answers(`${api.url}/`))) {
    return ours
      ? [`API: started by ${NAME} (pid ${ours.pid}) and not answering yet at ${api.url}. Log: ${apiFiles(repo).log}`]
      : [`API: nothing answers at ${api.url}. Run: ${NAME} api start`];
  }
  if (!ours) {
    return [`API: answers at ${api.url}. ${NAME} did not start it, so ${NAME} never stops it, and its settings are its own`];
  }
  const lines = [`API: answers at ${api.url} (started by ${NAME} at ${ours.time} from ${ours.checkout})`];
  const head = gitOut(ours.checkout, ['rev-parse', 'HEAD']);
  if (head && ours.head && head !== ours.head) {
    lines.push(`note: the main checkout moved since the start (${ours.head.slice(0, 10)} -> ${head.slice(0, 10)}). The API may run old code and schema. Stop and start it again when no slice needs it`);
  }
  return lines;
}

export async function stopApi(repo: string): Promise<string> {
  const ours = ourApi(repo);
  if (!ours) return `no API that ${NAME} started is running; an API the person started is left alone`;
  await stopTree(ours.pid);
  rmSync(apiFiles(repo).record, { force: true });
  return `stopped the API that ${NAME} started (${ours.url})`;
}
