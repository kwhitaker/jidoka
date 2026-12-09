import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  browserStateFile,
  ensureBrowserState,
  loginValues,
  readBrowserState,
  setOriginStorage,
} from '../plugin/src/login.ts';
import { GIT_IDENTITY, SRC, git, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const ORIGIN = 'http://localhost:5173';

describe('browser login state', () => {
  let root: string;
  let path: string;

  beforeEach(() => {
    root = tempDir('jidoka-login-');
    path = browserStateFile(root);
  });
  afterEach(() => removeDir(root));

  it('writes an empty state when the file is missing and keeps an existing one', () => {
    ensureBrowserState(path);
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { cookies: [], origins: [] });
    setOriginStorage(path, ORIGIN, { auth_token: 'a' });
    ensureBrowserState(path);
    assert.equal(readBrowserState(path).origins.length, 1);
  });

  it('replaces the values of one origin and keeps the other origins', () => {
    setOriginStorage(path, 'http://localhost:4200', { token: 'other' });
    setOriginStorage(path, ORIGIN, { auth_token: 'first', refresh_token: 'r' });
    setOriginStorage(path, ORIGIN, { auth_token: 'second' });
    const state = readBrowserState(path);
    assert.deepEqual(state.origins, [
      { origin: 'http://localhost:4200', localStorage: [{ name: 'token', value: 'other' }] },
      { origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'second' }] },
    ]);
  });

  it('clears one origin with no values and leaves the file in place', () => {
    setOriginStorage(path, ORIGIN, { auth_token: 'a' });
    setOriginStorage(path, ORIGIN, {});
    assert.ok(existsSync(path));
    assert.deepEqual(readBrowserState(path), { cookies: [], origins: [] });
  });

  it('reads a damaged file as empty', () => {
    write(path, 'not json');
    assert.deepEqual(readBrowserState(path), { cookies: [], origins: [] });
  });

  it('accepts a JSON object of strings and refuses anything else', () => {
    assert.deepEqual(loginValues('{"a":"1","n":2}'), { a: '1' });
    assert.throws(() => loginValues('token'), /did not print a JSON object/);
    assert.throws(() => loginValues('[]'), /did not print a JSON object/);
    assert.throws(() => loginValues('{"n":2}'), /no string values/);
  });
});

describe('jidoka login', () => {
  let root: string;
  let repo: string;
  let configHome: string;
  let stateHome: string;

  beforeEach(() => {
    root = tempDir('jidoka-login-cli-');
    repo = join(root, 'proj');
    configHome = join(root, 'config');
    stateHome = join(root, 'state');
    git(root, 'init', '-q', '-b', 'main', 'proj');
    write(
      join(root, 'login.mjs'),
      "const role = process.argv[2] ?? 'none';\n" +
        "if (role === 'broken') { console.error('the API did not answer'); process.exit(2); }\n" +
        "console.log(JSON.stringify({ auth_token: `secret-${role}`, count: 3 }));\n",
    );
  });
  afterEach(() => removeDir(root));

  function config(app: Record<string, unknown>): void {
    const body = { gate: [{ check: 'cleanTree' }], app };
    write(join(configHome, 'jidoka', 'projects', 'proj', 'config.json'), JSON.stringify(body));
  }

  function login(...args: string[]) {
    const run = spawnSync(process.execPath, [CLI, 'login', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_IDENTITY, XDG_CONFIG_HOME: configHome, JIDOKA_HOME: stateHome },
    });
    return { status: run.status ?? 1, out: `${run.stdout}${run.stderr}` };
  }

  function stored(): unknown {
    return readBrowserState(browserStateFile(stateHome)).origins;
  }

  const command = () => [process.execPath, join(root, 'login.mjs')];

  it('runs app.login with the role and stores its string values for the app origin', () => {
    config({ url: `${ORIGIN}/app`, login: command() });
    const run = login('admin');
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /logged in as admin for http:\/\/localhost:5173 \(1 localStorage keys\)/);
    assert.doesNotMatch(run.out, /secret/);
    assert.deepEqual(stored(), [{ origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'secret-admin' }] }]);
  });

  it('runs app.login without a role when none is given', () => {
    config({ url: ORIGIN, login: command() });
    assert.equal(login().status, 0);
    assert.deepEqual(stored(), [{ origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'secret-none' }] }]);
  });

  it('uses --url over app.url', () => {
    config({ url: ORIGIN, login: command() });
    assert.equal(login('admin', '--url', 'http://localhost:4321').status, 0);
    assert.deepEqual(stored(), [
      { origin: 'http://localhost:4321', localStorage: [{ name: 'auth_token', value: 'secret-admin' }] },
    ]);
  });

  it('clears the login for the origin', () => {
    config({ url: ORIGIN, login: command() });
    login('admin');
    const run = login('--clear');
    assert.equal(run.status, 0, run.out);
    assert.deepEqual(stored(), []);
  });

  it('fails with the first error line and keeps the stored login', () => {
    config({ url: ORIGIN, login: command() });
    login('admin');
    const run = login('broken');
    assert.equal(run.status, 1);
    assert.match(run.out, /exited with code 2: the API did not answer/);
    assert.deepEqual(stored(), [{ origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'secret-admin' }] }]);
  });

  it('refuses without app.url or --url, and without app.login', () => {
    config({ login: command() });
    assert.match(login('admin').out, /no app\.url/);
    config({ url: ORIGIN });
    assert.match(login('admin').out, /no app\.login/);
  });
});
