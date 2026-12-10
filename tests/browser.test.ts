import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { fakeCommand, removeDir, SRC, tempDir, withPath, write } from './helpers.ts';

describe('find browser', () => {
  let root: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = tempDir();
    env = {
      ...process.env,
      HOME: root,
      USERPROFILE: root,
      PLAYWRIGHT_BROWSERS_PATH: join(root, 'pw'),
    };
    if (process.platform === 'win32') env.LOCALAPPDATA = join(root, 'local');
    delete env.JIDOKA_CHROMIUM;
  });

  afterEach(() => removeDir(root));

  function chromium(revision: number): string {
    const build = join(root, 'pw', `chromium-${revision}`);
    const relative =
      process.platform === 'win32'
        ? ['chrome-win64', 'chrome.exe']
        : process.platform === 'darwin'
          ? ['chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium']
          : ['chrome-linux64', 'chrome'];
    const path = join(build, ...relative);
    write(path, '');
    chmodSync(path, 0o755);
    return path;
  }

  function find(overrides: NodeJS.ProcessEnv = {}): string {
    const result = spawnSync(process.execPath, [join(SRC, 'browser.ts'), '--find-browser'], {
      encoding: 'utf8',
      env: { ...env, ...overrides },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  it('the newest playwright chromium wins', () => {
    chromium(999);
    const newest = chromium(1255);
    assert.equal(find(), newest);
  });

  it('the chromium override wins over the cache', () => {
    chromium(1255);
    assert.equal(find({ JIDOKA_CHROMIUM: '/opt/chromium' }), '/opt/chromium');
  });

  it('nothing is printed without a browser', () => {
    assert.equal(find(), '');
  });
});

describe('browser server start', () => {
  let root: string;

  beforeEach(() => {
    root = tempDir();
  });
  afterEach(() => removeDir(root));

  it('creates the login state file and passes it to the browser server', () => {
    const bin = join(root, 'bin');
    const home = join(root, 'state');
    fakeCommand(bin, 'npx', "import { writeFileSync } from 'node:fs';\nwriteFileSync(process.env.ARGS_OUT, JSON.stringify(process.argv.slice(2)));\n");
    const run = spawnSync(process.execPath, [join(SRC, 'browser.ts')], {
      encoding: 'utf8',
      env: { ...withPath(bin), JIDOKA_HOME: home, JIDOKA_CHROMIUM: join(root, 'chrome'), ARGS_OUT: join(root, 'args.json') },
    });
    assert.equal(run.status, 0, run.stderr);
    const args: string[] = JSON.parse(readFileSync(join(root, 'args.json'), 'utf8'));
    const statePath = join(home, 'browser-state.json');
    assert.equal(args[args.indexOf('--storage-state') + 1], statePath);
    assert.ok(args.includes('--isolated'));
    const grant = args.indexOf('--grant-permissions');
    assert.equal(args[grant + 1], 'clipboard-read,clipboard-write');
    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), { cookies: [], origins: [] });
  });
});
