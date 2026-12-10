import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  NO_LOGIN,
  browserStateFile,
  cookieFromHeader,
  ensureBrowserState,
  parseLoginOutput,
  readBrowserState,
  setOriginLogin,
} from '../plugin/src/login.ts';
import { GIT_IDENTITY, SRC, git, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const ORIGIN = 'http://localhost:5173';

function storage(values: Record<string, string>) {
  return { localStorage: values, cookies: [] };
}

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
    setOriginLogin(path, ORIGIN, storage({ auth_token: 'a' }));
    ensureBrowserState(path);
    assert.equal(readBrowserState(path).origins.length, 1);
  });

  it('replaces the values of one origin and keeps the other origins', () => {
    setOriginLogin(path, 'http://localhost:4200', storage({ token: 'other' }));
    setOriginLogin(path, ORIGIN, storage({ auth_token: 'first', refresh_token: 'r' }));
    setOriginLogin(path, ORIGIN, storage({ auth_token: 'second' }));
    const state = readBrowserState(path);
    assert.deepEqual(state.origins, [
      { origin: 'http://localhost:4200', localStorage: [{ name: 'token', value: 'other' }] },
      { origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'second' }] },
    ]);
  });

  it('clears one origin with no values and leaves the file in place', () => {
    setOriginLogin(path, ORIGIN, { localStorage: { auth_token: 'a' }, cookies: ['session=s'] });
    setOriginLogin(path, ORIGIN, NO_LOGIN);
    assert.ok(existsSync(path));
    assert.deepEqual(readBrowserState(path), { cookies: [], origins: [] });
  });

  it('reads a damaged file as empty', () => {
    write(path, 'not json');
    assert.deepEqual(readBrowserState(path), { cookies: [], origins: [] });
  });

  it('accepts string values and Set-Cookie lines, and refuses anything else', () => {
    assert.deepEqual(parseLoginOutput('{"a":"1","n":2}'), { localStorage: { a: '1' }, cookies: [] });
    assert.deepEqual(parseLoginOutput('{"cookies":["session=s; HttpOnly"]}'), {
      localStorage: {},
      cookies: ['session=s; HttpOnly'],
    });
    assert.throws(() => parseLoginOutput('token'), /did not print a JSON object/);
    assert.throws(() => parseLoginOutput('[]'), /did not print a JSON object/);
    assert.throws(() => parseLoginOutput('{"n":2}'), /no string values and no cookies/);
    assert.throws(() => parseLoginOutput('{"cookies":[]}'), /no string values and no cookies/);
    assert.throws(() => parseLoginOutput('{"cookies":"session=s"}'), /list of Set-Cookie lines/);
    assert.throws(() => parseLoginOutput('{"cookies":[{"name":"session"}]}'), /list of Set-Cookie lines/);
    assert.throws(() => parseLoginOutput('{"cookies":["=nameless"]}'), /no name=value pair/);
  });

  it('reads a Set-Cookie line as a cookie of the app host and ignores its Domain', () => {
    const now = Date.UTC(2026, 0, 1);
    const line = 'session=a=b; Domain=example.com; Path=/app; HttpOnly; SameSite=Strict; Max-Age=3600';
    assert.deepEqual(cookieFromHeader(line, ORIGIN, now), {
      name: 'session',
      value: 'a=b',
      domain: 'localhost',
      path: '/app',
      expires: now / 1000 + 3600,
      httpOnly: true,
      secure: false,
      sameSite: 'Strict',
    });
  });

  it('gives a bare cookie the defaults, and takes Expires when there is no Max-Age', () => {
    assert.deepEqual(cookieFromHeader('token=t', 'https://app.test'), {
      name: 'token',
      value: 't',
      domain: 'app.test',
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: true,
      sameSite: 'Lax',
    });
    const expires = cookieFromHeader('token=t; Expires=Thu, 01 Jan 2026 00:00:00 GMT', ORIGIN).expires;
    assert.equal(expires, Date.UTC(2026, 0, 1) / 1000);
    assert.throws(() => cookieFromHeader('=t', ORIGIN), /no name=value pair/);
    const now = Date.UTC(2026, 0, 1);
    const both = cookieFromHeader('token=t; Expires=Thu, 01 Jan 2099 00:00:00 GMT; Max-Age=60', ORIGIN, now);
    assert.equal(both.expires, now / 1000 + 60);
  });

  it('replaces the cookies of the origin host and keeps those of other hosts', () => {
    setOriginLogin(path, 'http://127.0.0.1:4200', { localStorage: {}, cookies: ['other=o'] });
    setOriginLogin(path, ORIGIN, { localStorage: {}, cookies: ['session=first', 'theme=dark'] });
    setOriginLogin(path, 'http://localhost:5174', { localStorage: {}, cookies: ['session=second'] });
    const cookies = readBrowserState(path).cookies as { name: string; value: string; domain: string }[];
    assert.deepEqual(
      cookies.map(({ name, value, domain }) => `${domain} ${name}=${value}`),
      ['127.0.0.1 other=o', 'localhost session=second'],
    );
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
        "if (role === 'cookie') { console.log(JSON.stringify({ cookies: [`session=secret-${process.env.JIDOKA_ORIGIN}; HttpOnly`] })); process.exit(0); }\n" +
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
    assert.match(run.out, /logged in as admin for http:\/\/localhost:5173 \(1 localStorage keys, 0 cookies\)/);
    assert.doesNotMatch(run.out, /secret/);
    assert.deepEqual(stored(), [{ origin: ORIGIN, localStorage: [{ name: 'auth_token', value: 'secret-admin' }] }]);
  });

  it('stores the cookies it prints for the app host, and gives the command the app origin', () => {
    config({ url: `${ORIGIN}/app`, login: command() });
    const run = login('cookie');
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /\(0 localStorage keys, 1 cookies\)/);
    assert.doesNotMatch(run.out, /secret/);
    const [cookie] = readBrowserState(browserStateFile(stateHome)).cookies as Record<string, unknown>[];
    assert.deepEqual(
      { name: cookie?.name, value: cookie?.value, domain: cookie?.domain, httpOnly: cookie?.httpOnly },
      { name: 'session', value: `secret-${ORIGIN}`, domain: 'localhost', httpOnly: true },
    );
    assert.equal(login('--clear').status, 0);
    assert.deepEqual(readBrowserState(browserStateFile(stateHome)).cookies, []);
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
