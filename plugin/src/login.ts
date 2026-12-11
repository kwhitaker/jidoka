// The browser's login state. The browser server reads one Playwright storage-state file each time it
// opens a new browser context. `jidoka login` runs the repo's login command and writes what it prints
// into that file: string values as localStorage for the app's origin, and `Set-Cookie` lines as
// cookies for the app's host. No token passes through the agent.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { envName } from './name.ts';
import { stateHome } from './paths.ts';
import { spawnSpec } from './procs.ts';

const LOGIN_TIMEOUT_MS = 60_000;

type StorageEntry = { name: string; value: string };
type OriginState = { origin: string; localStorage: StorageEntry[] };
type StorageState = { cookies: unknown[]; origins: OriginState[] };

export type Cookie = {
  name: string;
  value: string;
  domain: string;
  path: string;
  // Seconds since the epoch, or -1 for a cookie that ends with the browser session.
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
};

// What a login command prints: string values for localStorage, and `Set-Cookie` lines.
export type LoginOutput = { localStorage: Record<string, string>; cookies: string[] };

export const NO_LOGIN: LoginOutput = { localStorage: {}, cookies: [] };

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

const SAME_SITE: Record<string, Cookie['sameSite']> = { strict: 'Strict', lax: 'Lax', none: 'None' };

// A Domain attribute is ignored: the cookie always belongs to the app's own host.
export function cookieFromHeader(line: string, origin: string, now = Date.now()): Cookie {
  const [pair = '', ...attributes] = line.split(';');
  const equals = pair.indexOf('=');
  const name = equals > 0 ? pair.slice(0, equals).trim() : '';
  if (!name) {
    throw new Error('a cookie line has no name=value pair at its start');
  }
  const url = new URL(origin);
  const cookie: Cookie = {
    name,
    value: pair.slice(equals + 1).trim(),
    domain: url.hostname,
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: url.protocol === 'https:',
    sameSite: 'Lax',
  };
  let maxAge: number | undefined;
  for (const attribute of attributes) {
    const [rawKey = '', ...rest] = attribute.split('=');
    const key = rawKey.trim().toLowerCase();
    const value = rest.join('=').trim();
    if (key === 'path' && value.startsWith('/')) cookie.path = value;
    if (key === 'httponly') cookie.httpOnly = true;
    if (key === 'secure') cookie.secure = true;
    if (key === 'samesite') cookie.sameSite = SAME_SITE[value.toLowerCase()] ?? 'Lax';
    if (key === 'max-age' && /^-?\d+$/.test(value)) maxAge = Number(value);
    if (key === 'expires' && !Number.isNaN(Date.parse(value))) cookie.expires = Math.floor(Date.parse(value) / 1000);
  }
  if (maxAge !== undefined) {
    cookie.expires = Math.floor(now / 1000) + maxAge;
  }
  return cookie;
}

function cookieDomain(cookie: unknown): unknown {
  return isRecord(cookie) ? cookie.domain : undefined;
}

// Replaces the login of one origin: its localStorage, and every cookie of its host. Cookies do not
// tell ports apart, so this also replaces the cookies that another port on the same host had.
// Other origins and hosts stay. An empty login clears the origin.
export function setOriginLogin(path: string, origin: string, login: LoginOutput): void {
  const host = new URL(origin).hostname;
  const cookies = login.cookies.map((line) => cookieFromHeader(line, origin));
  const state = readBrowserState(path);
  const others = state.origins.filter((entry) => entry.origin !== origin);
  const entries = Object.entries(login.localStorage).map(([name, value]) => ({ name, value }));
  const origins = entries.length > 0 ? [...others, { origin, localStorage: entries }] : others;
  const keptCookies = state.cookies.filter((cookie) => cookieDomain(cookie) !== host);
  writeBrowserState(path, { cookies: [...keptCookies, ...cookies], origins });
}

export function parseLoginOutput(output: string): LoginOutput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw new Error('the login command did not print a JSON object');
  }
  if (!isRecord(parsed)) {
    throw new Error('the login command did not print a JSON object');
  }
  const { cookies, ...rest } = parsed;
  if (cookies !== undefined && !(Array.isArray(cookies) && cookies.every((line) => typeof line === 'string'))) {
    throw new Error('"cookies" must be a list of Set-Cookie lines');
  }
  const localStorage: Record<string, string> = {};
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === 'string') localStorage[key] = value;
  }
  for (const line of cookies ?? []) {
    cookieFromHeader(line, 'http://localhost');
  }
  const login = { localStorage, cookies: cookies ?? [] };
  if (Object.keys(login.localStorage).length === 0 && login.cookies.length === 0) {
    throw new Error('the login command printed no string values and no cookies');
  }
  return login;
}

// Runs the login command with the role as its last argument when one is given, and the app's origin
// in JIDOKA_ORIGIN. Its stderr goes to a short message only: the command may print a token there on
// a failure.
// The command gets the app's origin and, when known, the API it should log in against.
export function runLogin(command: string[], role: string | undefined, cwd: string, origin: string, apiUrl?: string): Promise<LoginOutput> {
  return new Promise((resolvePromise, reject) => {
    const spec = spawnSpec(role ? [...command, role] : command);
    const child = spawn(spec.file, spec.args, {
      cwd,
      env: { ...process.env, [envName('ORIGIN')]: origin, ...(apiUrl ? { [envName('API_URL')]: apiUrl } : {}) },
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
        resolvePromise(parseLoginOutput(output));
      } catch (error) {
        reject(error instanceof Error ? error : new Error('the login command failed'));
      }
    });
  });
}
