// The API of one slice: started from the slice's worktree on a port from `app.api.slice.ports`, with
// a database of its own when the config has `app.api.database`. Its files live in the slice folder:
// api.pid, api.port, api.log, and, from the database, `database` and api.env.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

import { fillPlaceholders, resolveCommand } from './app-config.ts';
import type { ApiConfig, SliceApiConfig } from './api-config.ts';
import { repoName, type LoadedConfig } from './config.ts';
import { DatabaseError, createDatabase, databaseName, dropDatabase, readEnvFile, type DatabaseContext } from './database.ts';
import { exists, readLine, readText, writeText } from './files.ts';
import { mainCheckout } from './git.ts';
import { requiredEnvProblems } from './required-env.ts';
import { NAME, envValue } from './name.ts';
import { answers, portInUse } from './net.ts';
import { isRunning, runningFromFile, spawnSpec, startDetached, stopTree } from './procs.ts';
import { file, sliceId } from './slice.ts';

const DEFAULT_WAIT_SECONDS = 900;
const LOG_LINES = 30;

export class SliceApiError extends Error {}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function tail(text: string): string[] {
  return text.trimEnd().split(/\r?\n/).slice(-LOG_LINES);
}

export function sliceApiRunning(dir: string): boolean {
  return runningFromFile(file(dir, 'api.pid'));
}

// The URL of the slice's API while it runs.
export function sliceApiUrl(dir: string): string | undefined {
  const port = readLine(file(dir, 'api.port'));
  return port && sliceApiRunning(dir) ? `http://localhost:${port}` : undefined;
}

function needSlice(api: ApiConfig | undefined): { api: ApiConfig; slice: SliceApiConfig } {
  if (!api?.slice) throw new SliceApiError('the config has no app.api.slice, so a slice cannot run an API of its own');
  return { api, slice: api.slice };
}

async function choosePort(slice: SliceApiConfig, wanted: number | undefined): Promise<number> {
  if (wanted !== undefined && !(await portInUse(wanted))) return wanted;
  for (const port of slice.ports) {
    if (!(await portInUse(port))) return port;
  }
  throw new SliceApiError(
    `every port in app.api.slice.ports is in use (${slice.ports.join(', ')}). Ask the person to free one, or add ports to the config`,
  );
}

export type SliceValues = { repo: string; slice: string; db: string; port: string; web: string };

export function sliceValues(dir: string, worktree: string, port: number | undefined, web: string): SliceValues {
  const id = sliceId(dir);
  const repo = repoName(worktree);
  return { repo, slice: id, db: databaseName(repo, id), port: port === undefined ? '' : String(port), web };
}

function databaseContext(dir: string, worktree: string, loaded: LoadedConfig, values: Record<string, string>): DatabaseContext {
  const main = mainCheckout(worktree);
  if (!main) throw new SliceApiError(`cannot find the main checkout of ${worktree}`);
  writeText(file(dir, 'main'), `${main}\n`);
  return { dir, main, configDir: loaded.dir, values };
}

// The slice API's environment: this process's, then the database's env map, then what `create`
// printed, then the slice env map.
export function composeEnv(api: ApiConfig, created: Record<string, string>, values: Record<string, string>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(api.database?.env ?? {})) env[key] = fillPlaceholders(value, values);
  Object.assign(env, created);
  for (const [key, value] of Object.entries(api.slice?.env ?? {})) env[key] = fillPlaceholders(value, values);
  return env;
}

// The same, refused when a variable in app.api.slice.requireEnv is missing or wrong.
function checkedEnv(dir: string, worktree: string, api: ApiConfig, slice: SliceApiConfig, values: Record<string, string>, database = true): NodeJS.ProcessEnv {
  const env = composeEnv(api, readEnvFile(file(dir, 'api.env')), values);
  const problems = requiredEnvProblems({ slice, env, root: worktree, database });
  if (problems.length > 0) {
    throw new SliceApiError(['the slice API environment is not safe to use (app.api.slice.requireEnv), so nothing was started:', ...problems.map((problem) => `  ${problem}`)].join('\n'));
  }
  return env;
}

// The environment for a command the slice runs against its own database, after `serve` made it.
export function databaseCommandEnv(dir: string, worktree: string, loaded: LoadedConfig): NodeJS.ProcessEnv {
  const { api, slice } = needSlice(loaded.config.app.api);
  if (!api.database) throw new SliceApiError('app.api.database is not set, so the slice has no database of its own');
  if (!exists(file(dir, 'api.env'))) throw new SliceApiError(`the slice has no database yet. Run '${NAME} serve' first`);
  const values = sliceValues(dir, worktree, recordedApiPort(dir), '');
  // Only `serve` knows the web origin, and a database command does not need it.
  const known = slice.requireEnv.filter(({ name }) => !slice.env[name]?.includes('{web}'));
  return checkedEnv(dir, worktree, api, { ...slice, requireEnv: known }, values);
}

function prepare(slice: SliceApiConfig, worktree: string, configDir: string, env: NodeJS.ProcessEnv, values: Record<string, string>, say: (line: string) => void): void {
  for (const step of slice.prepare) {
    const commandLine = resolveCommand(step, configDir).map((part) => fillPlaceholders(part, values));
    say(`prepare: ${commandLine.join(' ')}`);
    const spec = spawnSpec(commandLine);
    const result = spawnSync(spec.file, spec.args, {
      cwd: worktree,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    if (result.status !== 0) {
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}`;
      throw new SliceApiError([`prepare failed (exit ${result.status ?? 'none'}), so the slice API was not started. Its last output:`, ...tail(output)].join('\n'));
    }
  }
}

type Wait = { url: string; pid: number; log: string; slice: SliceApiConfig; say: (line: string) => void };

function lastLogLine(log: string): string {
  const line = readText(log).trimEnd().split(/\r?\n/).at(-1) ?? '';
  return line.length > 160 ? `${line.slice(0, 157)}...` : line;
}

// Undefined when the API answers; otherwise why it did not.
async function waitForAnswer(wait: Wait): Promise<string | undefined> {
  const limit = Number(envValue('API_WAIT')) || wait.slice.readyTimeout || DEFAULT_WAIT_SECONDS;
  const started = Date.now();
  let reported = 0;
  while (!(await answers(wait.url))) {
    if (!isRunning(wait.pid)) return 'its process ended';
    if (wait.slice.failPattern?.test(readText(wait.log))) return `its log matches app.api.slice.failPattern (${wait.slice.failPattern.source})`;
    if (Date.now() - started > limit * 1000) return `nothing answered within ${limit}s`;
    await sleep(500);
    const seconds = Math.floor((Date.now() - started) / 1000);
    if (seconds >= (reported + 1) * 30) {
      reported += 1;
      const last = lastLogLine(wait.log);
      wait.say(`still waiting for ${wait.url} (${seconds}s)${last ? `. Last log line: ${last}` : ''}`);
    }
  }
  return undefined;
}

export type StartOptions = { web: string; port?: number; say: (line: string) => void };

// Starts the slice API, creating its database first when it has none. Returns its URL.
export async function startSliceApi(dir: string, worktree: string, loaded: LoadedConfig, options: StartOptions): Promise<string> {
  const { api, slice } = needSlice(loaded.config.app.api);
  const running = sliceApiUrl(dir);
  if (running) return running;
  const port = await choosePort(slice, options.port);
  const values: Record<string, string> = { ...sliceValues(dir, worktree, port, options.web) };
  if (api.database) {
    checkedEnv(dir, worktree, api, slice, values, false);
    try {
      const made = createDatabase(api.database, databaseContext(dir, worktree, loaded, values));
      options.say(made.created ? `created the database ${made.name}` : `the slice keeps its database ${made.name}`);
    } catch (error) {
      if (error instanceof DatabaseError) throw new SliceApiError(`${error.message}\nIf the template is missing or old, ask the person to run '${NAME} db refresh'`);
      throw error;
    }
  }
  const env = checkedEnv(dir, worktree, api, slice, values);
  prepare(slice, worktree, loaded.dir, env, values, options.say);
  const log = file(dir, 'api.log');
  writeText(log, '');
  const startLine = resolveCommand(slice.start, loaded.dir).map((part) => fillPlaceholders(part, values));
  const pid = startDetached(log, startLine, { cwd: worktree, env });
  writeText(file(dir, 'api.pid'), `${pid}\n`);
  writeText(file(dir, 'api.port'), `${port}\n`);
  const url = `http://localhost:${port}`;
  options.say(`starting the slice API from ${worktree} on port ${port} (log: ${log})`);
  const failed = await waitForAnswer({ url: `${url}${slice.ready}`, pid, log, slice, say: options.say });
  if (failed) {
    await stopTree(pid);
    rmSync(file(dir, 'api.pid'), { force: true });
    throw new SliceApiError([`the slice API did not answer at ${url}${slice.ready}: ${failed}. The end of its log (${log}):`, ...tail(readText(log))].join('\n'));
  }
  options.say(`slice API on ${url}`);
  return url;
}

// Stops the slice API. Keeps api.port, so a restart takes the same port, and keeps the database.
export async function stopSliceApi(dir: string): Promise<boolean> {
  const pidFile = file(dir, 'api.pid');
  const running = runningFromFile(pidFile);
  if (running) await stopTree(Number(readLine(pidFile)));
  rmSync(pidFile, { force: true });
  return running;
}

export function recordedApiPort(dir: string): number | undefined {
  const port = readLine(file(dir, 'api.port'));
  return /^\d+$/.test(port) ? Number(port) : undefined;
}

// Drops the slice's database, from the main checkout recorded at its creation, so it works after the
// worktree is gone. Returns what happened, in one line, or undefined when the slice has none.
export function dropSliceDatabase(dir: string, loaded: LoadedConfig): string | undefined {
  const database = loaded.config.app.api?.database;
  const recorded = readLine(file(dir, 'database'));
  if (!database || !recorded) return undefined;
  const main = readLine(file(dir, 'main'));
  const values = { repo: main ? repoName(main) : '', slice: sliceId(dir), db: recorded, port: '', web: '' };
  try {
    const name = dropDatabase(database, { dir, main, configDir: loaded.dir, values });
    return name ? `dropped the database ${name}` : undefined;
  } catch (error) {
    if (error instanceof DatabaseError) throw new SliceApiError(error.message);
    throw error;
  }
}
