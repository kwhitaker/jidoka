import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { elapsed } from '../plugin/src/timeline.ts';
import { removeDir, tempDir, write } from './helpers.ts';

let dir: string;

beforeEach(() => {
  dir = tempDir();
  write(join(dir, 'started'), '1000\n');
  write(join(dir, 'finished'), '4600\n');
});

afterEach(() => {
  removeDir(dir);
});

function clock(...lines: (string | number)[][]): void {
  write(join(dir, 'clock.log'), lines.map((line) => `${line.join('\t')}\n`).join(''));
}

describe('timeline', () => {
  it('no wait means all agent time', () => {
    assert.equal(elapsed(dir), '1h00m elapsed, 1h00m agent, no wait on you');
  });

  it('waits are split by kind', () => {
    clock(
      [1100, 'turn-end', 'planning'],
      [1700, 'resume', 'prompt'],
      [2000, 'wait-start', 'permission_prompt'],
      [2060, 'resume', 'tool'],
      [3000, 'turn-end', 'blocked'],
      [3300, 'resume', 'prompt'],
    );
    assert.equal(
      elapsed(dir),
      '1h00m elapsed, 44m agent, 11m waiting on you (end of turn 10m, permission 1m), blocked 5m',
    );
  });

  it('blocked time is not waiting on you and shows the reason', () => {
    write(
      join(dir, 'blocked.log'),
      '2026-12-07T11:37:49+0100  Waiting for ab-12: the top bar needs a page title\n',
    );
    clock([1000, 'turn-end', 'blocked']);
    assert.equal(
      elapsed(dir),
      '1h00m elapsed, 0s agent, no wait on you, blocked 1h00m (Waiting for ab-12: the top bar needs a page title)',
    );
  });

  it('several blocks are counted, and the reason is marked as the last one', () => {
    write(join(dir, 'blocks'), '1000 block\n1300 unblock\n2000 block\n2300 unblock\n');
    write(join(dir, 'blocked.log'), '2026-12-07T11:37:49+0100  First reason\n2026-12-07T11:50:00+0100  Second reason\n');
    clock([1000, 'turn-end', 'blocked'], [1300, 'resume', 'prompt'], [2000, 'turn-end', 'blocked'], [2300, 'resume', 'prompt']);
    assert.ok(elapsed(dir).endsWith('blocked 10m in 2 blocks (last: Second reason)'), elapsed(dir));
  });

  it('a wait still open counts to the end', () => {
    clock([4000, 'turn-end', 'passed']);
    assert.ok(elapsed(dir).includes('10m waiting on you (end of turn 10m)'));
  });

  it('a second wait start inside an open wait is not counted twice', () => {
    clock(
      [1000, 'turn-end', 'running'],
      [1060, 'wait-start', 'permission_prompt'],
      [1600, 'resume', 'prompt'],
    );
    assert.ok(elapsed(dir).includes('10m waiting on you (end of turn 10m)'));
  });

  it('without a clock the blocks file gives the blocked time', () => {
    write(join(dir, 'blocks'), '1000 block\n1600 unblock\n');
    assert.ok(elapsed(dir).includes('no wait on you, blocked 10m'));
  });

  it('steps table shows wall and wait time per step', () => {
    write(join(dir, 'steps.log'), 'x\t1000\t4\tSlice file\nx\t1600\t5\tPlan\nx\t2800\t6\tStart\n');
    clock([1700, 'turn-end', 'planning'], [2500, 'resume', 'prompt']);
    const table = elapsed(dir, { steps: true });
    assert.match(table, / 4 Slice file\s+10m\s+0s\s+0s/);
    assert.match(table, / 5 Plan\s+20m\s+13m\s+0s/);
    assert.match(table, / 6 Start\s+30m\s+0s\s+0s/);
  });

  it('steps table puts blocked time in its own column', () => {
    write(join(dir, 'steps.log'), 'x\t1000\t5\tPlan\n');
    clock([1600, 'turn-end', 'blocked']);
    assert.match(elapsed(dir, { steps: true }), / 5 Plan\s+1h00m\s+0s\s+50m/);
  });
});
