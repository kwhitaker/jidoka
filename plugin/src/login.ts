// The browser's login state. The browser server reads one Playwright storage-state file each time it
// opens a new browser context. `jidoka login` runs the repo's login command and writes the values it
// prints into that file as localStorage for the app's origin, so no token passes through the agent.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { stateHome } from './paths.ts';
import { spawnSpec } from './procs.ts';

const LOGIN_TIMEOUT_MS = 60_000;

type StorageEntry = { name: string; value: string };
type OriginState = { origin: string; localStorage: StorageEntry[] };
type StorageState = { cookies: unknown[]; origins: OriginState[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function browserStateFile(home = stateHome()): string {
  return join(home, 'browser-state.json');
}

function emptyState(): StorageState {
  return { cookies: [], origins: [] };
}

function originList(raw: unknown): OriginState[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (entry): entry is OriginState =>
      isRecord(entry) && typeof entry.origin === 'string' && Array.isArray(entry.localStorage),
  );
}

export function readBrowserState(path: string): StorageState {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (!isRecord(raw)) return emptyState();
    return { cookies: Array.isArray(raw.cookies) ? raw.cookies : [], origins: originList(raw.origins) };
  } catch {
    return emptyState();
  }
}

// The browser cannot open a page at all while the file is missing, so a write never deletes it and
// never leaves it half written.
function writeBrowserState(path: string, state: StorageState): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  renameSync(temp, path);
}

export function ensureBrowserState(path: string): void {
  try {
    readFileSync(path);
  } catch {
    writeBrowserState(path, emptyState());
  }
}

// Replaces the localStorage of one origin and keeps every other origin. No values clears the origin.
export function setOriginStorage(path: string, origin: string, values: Record<string, string>): void {
  const state = readBrowserState(path);
  const others = state.origins.filter((entry) => entry.origin !== origin);
  const entries = Object.entries(values).map(([name, value]) => ({ name, value }));
  const origins = entries.length > 0 ? [...others, { origin, localStorage: entries }] : others;
  writeBrowserState(path, { cookies: state.cookies, origins });
}

export function loginValues(output: string): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('the login command did not print a JSON object');
  }
  if (!isRecord(parsed)) {
    throw new Error('the login command did not print a JSON object');
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string') values[key] = value;
  }
  if (Object.keys(values).length === 0) {
    throw new Error('the login command printed no string values');
  }
  return values;
}

// Runs the login command with the role as its last argument when one is given. Its stderr goes to a
// short message only: the command may print a token there on a failure.
export function runLogin(command: string[], role: string | undefined, cwd: string): Promise<Record<string, string>> {
  return new Promise((resolvePromise, reject) => {
    const spec = spawnSpec(role ? [...command, role] : command);
    const child = spawn(spec.file, spec.args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      timeout: LOGIN_TIMEOUT_MS,
    });
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      errors += chunk;
    });
    child.on('error', () => reject(new Error('the login command could not start')));
    child.on('close', (code) => {
      if (code !== 0) {
        const first = errors.split('\n').find((line) => line.trim() !== '')?.slice(0, 200);
        reject(new Error(`the login command exited with code ${code}${first ? `: ${first}` : ''}`));
        return;
      }
      try {
        resolvePromise(loginValues(output));
      } catch (error) {
        reject(error instanceof Error ? error : new Error('the login command failed'));
      }
    });
  });
}
