import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isRunning, startDetached, stopTree } from '../plugin/src/procs.ts';
import { read, removeDir, SRC, tempDir } from './helpers.ts';

const SCRIPT = join(SRC, 'procs.ts');
const SLEEPER = [process.execPath, '-e', 'setTimeout(() => {}, 60000)'];
const WITH_CHILD = [
  process.execPath,
  '-e',
  `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
console.log(c.pid);
setTimeout(() => {}, 60000);`,
];

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe('procs', () => {
  let dir: string;
  let log: string;
  const started: number[] = [];

  beforeEach(() => {
    dir = tempDir('jidoka-procs-');
    log = join(dir, 'run.log');
  });

  afterEach(async () => {
    for (const pid of started.splice(0)) await stopTree(pid);
    removeDir(dir);
  });

  it('a started process runs until stopped', async () => {
    const pid = startDetached(log, SLEEPER);
    started.push(pid);
    assert.equal(isRunning(pid), true);
    await stopTree(pid);
    assert.equal(isRunning(pid), false);
  });

  it('stop ends the children too', async () => {
    const pid = startDetached(log, WITH_CHILD);
    started.push(pid);
    let child: number | undefined;
    for (let i = 0; i < 100 && child === undefined; i++) {
      let text = '';
      try {
        text = read(log).trim();
      } catch {
        // not created yet
      }
      if (text !== '') child = Number(text);
      else await sleep(100);
    }
    assert.notEqual(child, undefined);
    started.push(child as number);
    await stopTree(pid);
    for (let i = 0; i < 50 && isRunning(child as number); i++) await sleep(100);
    assert.equal(isRunning(child as number), false);
  });

  it('the command line prints the pid and checks it', async () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
    const pid = run('start', log, ...SLEEPER).stdout.trim();
    started.push(Number(pid));
    assert.equal(run('running', pid).status, 0);
    run('stop', pid);
    for (let i = 0; i < 50 && run('running', pid).status === 0; i++) await sleep(100);
    assert.equal(run('running', pid).status, 1);
  });
});
