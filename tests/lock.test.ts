import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { stopTree } from '../plugin/src/procs.ts';
import { removeDir, SRC, tempDir } from './helpers.ts';

const LOCK = join(SRC, 'lock.ts');
const SLEEPER = ['-e', 'setTimeout(() => {}, 3000)'];

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe('lock', () => {
  let dir: string;
  let lock: string;
  const holders: Array<{ pid: number; exited: Promise<void> }> = [];

  beforeEach(() => {
    dir = tempDir('jidoka-lock-');
    lock = join(dir, 'test.lock');
  });

  afterEach(async () => {
    for (const holder of holders.splice(0)) {
      await stopTree(holder.pid);
      await holder.exited;
    }
    removeDir(dir);
  });

  function runLocked(args: string[], nowait = false) {
    return spawnSync(process.execPath, [LOCK, lock, ...args], {
      encoding: 'utf8',
      env: { ...process.env, JIDOKA_LOCK_NOWAIT: nowait ? '1' : '0' },
    });
  }

  async function startHolder(): Promise<void> {
    const child = spawn(process.execPath, [LOCK, lock, process.execPath, ...SLEEPER], {
      stdio: 'ignore',
    });
    const exited = new Promise<void>((done) => child.on('close', () => done()));
    holders.push({ pid: child.pid as number, exited });
    for (let i = 0; i < 100 && !existsSync(lock); i++) await sleep(100);
    assert.equal(existsSync(lock), true);
  }

  it('passes the command status through', () => {
    assert.equal(runLocked([process.execPath, '-e', 'process.exit(3)']).status, 3);
  });

  it('nowait exits 75 while another process holds the lock', async () => {
    await startHolder();
    assert.equal(runLocked([process.execPath, '-e', ''], true).status, 75);
  });

  it('waits for the lock when nowait is off', async () => {
    await startHolder();
    const started = Date.now();
    assert.equal(runLocked([process.execPath, '-e', '']).status, 0);
    assert.ok(Date.now() - started > 1000);
  });
});
