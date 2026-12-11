// A database of a slice's own, through the commands in `app.api.database`. This tool knows no
// database: the commands do the work, in the main checkout. `create` may print `KEY=value` lines
// for the slice API's environment. Those can hold a password, so they go only into a file the slice
// API reads, and never to the screen.
import { spawnSync } from 'node:child_process';
import { chmodSync, rmSync } from 'node:fs';

import { fillPlaceholders, resolveCommand } from './app-config.ts';
import type { DatabaseConfig } from './api-config.ts';
import { readLine, readText, writeText } from './files.ts';
import { spawnSpec } from './procs.ts';
import { file } from './slice.ts';

const TAIL_LINES = 20;
const MAX_NAME = 63;

export class DatabaseError extends Error {}

// Lowercase letters, digits and underscores, at most 63 characters: a name most databases accept
// without quotes. A slice id that already starts with the repo name is not repeated.
export function databaseName(repo: string, sliceId: string): string {
  const lowerRepo = repo.toLowerCase();
  const lowerId = sliceId.toLowerCase();
  const joined = lowerId.startsWith(`${lowerRepo}-`) || lowerId.startsWith(`${lowerRepo}_`) ? lowerId : `${lowerRepo}_${lowerId}`;
  const name = joined.replace(/[^a-z0-9_]+/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  return (/^[0-9]/.test(name) ? `db_${name}` : name).slice(0, MAX_NAME);
}

export type DatabaseRun = { ok: boolean; status: number | null; env: Record<string, string>; errors: string[] };

// Only the lines that look like `KEY=value` count; anything else on stdout is dropped unseen.
export function envLines(stdout: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match?.[1] !== undefined) env[match[1]] = match[2] ?? '';
  }
  return env;
}

export function runDatabaseCommand(parts: string[], options: { cwd: string; configDir: string; values: Record<string, string> }): DatabaseRun {
  const commandLine = resolveCommand(parts, options.configDir).map((part) => fillPlaceholders(part, options.values));
  const spec = spawnSpec(commandLine);
  const result = spawnSync(spec.file, spec.args, {
    cwd: options.cwd,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  const errors = `${result.stderr ?? ''}${result.error ? result.error.message : ''}`.trimEnd().split(/\r?\n/).filter(Boolean).slice(-TAIL_LINES);
  return { ok: result.status === 0, status: result.status, env: result.status === 0 ? envLines(result.stdout ?? '') : {}, errors };
}

function failure(what: string, run: DatabaseRun): DatabaseError {
  return new DatabaseError([`${what} failed (exit ${run.status ?? 'none'}). Its last error output:`, ...run.errors].join('\n'));
}

// The env file a slice API reads. Mode 600, because a value may hold a password.
function writeEnvFile(path: string, env: Record<string, string>): void {
  writeText(path, Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows keeps the file in the user's own profile folder.
  }
}

export function readEnvFile(path: string): Record<string, string> {
  return envLines(readText(path));
}

export type DatabaseContext = { dir: string; main: string; configDir: string; values: Record<string, string> };

// Creates the slice's database once. A slice that already has one keeps it.
export function createDatabase(database: DatabaseConfig, context: DatabaseContext): { name: string; created: boolean } {
  const recorded = readLine(file(context.dir, 'database'));
  const name = context.values.db ?? '';
  if (recorded) return { name: recorded, created: false };
  const run = runDatabaseCommand(database.create, { cwd: context.main, configDir: context.configDir, values: context.values });
  if (!run.ok) throw failure(`creating the database ${name}`, run);
  writeText(file(context.dir, 'database'), `${name}\n`);
  writeEnvFile(file(context.dir, 'api.env'), run.env);
  return { name, created: true };
}

// Drops the database the slice folder records, and forgets it. Returns the name, or undefined when
// the slice has none. Throws when the drop fails, and keeps the record for a later try.
export function dropDatabase(database: DatabaseConfig, context: DatabaseContext): string | undefined {
  const name = readLine(file(context.dir, 'database'));
  if (!name) return undefined;
  const run = runDatabaseCommand(database.drop, { cwd: context.main, configDir: context.configDir, values: { ...context.values, db: name } });
  if (!run.ok) throw failure(`dropping the database ${name}`, run);
  rmSync(file(context.dir, 'database'), { force: true });
  rmSync(file(context.dir, 'api.env'), { force: true });
  return name;
}
