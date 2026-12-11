import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';

import { stopTree } from '../plugin/src/procs.ts';
import { SRC, fakeCommand, git, read, withPath, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

describe('hook, session and status', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
  });

  afterEach(() => {
    box.cleanup();
  });

  function clockEvents(): string[][] {
    const path = box.sliceFile('clock.log');
    if (!existsSync(path)) {
      return [];
    }
    return read(path)
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t').slice(1));
  }

  function stop(payload: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = {}) {
    return box.hook('stop', payload, env);
  }

  function ageSeen(seconds: number): void {
    const old = new Date(Date.now() - seconds * 1000);
    utimesSync(box.sliceFile('seen'), old, old);
  }

  function step(n: string): string {
    return box.jidoka(['step', n]).stderr;
  }

  it('the stop hook lets a planning slice stop and logs the wait', () => {
    box.newSlice();
    assert.equal(stop().block, false);
    assert.deepEqual(clockEvents(), [['turn-end', 'planning']]);
  });

  it('the stop hook does not wait for a busy test lock', async () => {
    box.runningSlice();
    box.changeTree('PASS');
    mkdirSync(box.home, { recursive: true });
    const lock = join(box.home, 'test.lock');
    const holder = spawn(
      process.execPath,
      [join(SRC, 'lock.ts'), lock, process.execPath, '-e', 'setTimeout(()=>{},30000)'],
      { stdio: 'ignore' },
    );
    const exited = new Promise<void>((done) => holder.on('close', () => done()));
    try {
      for (let i = 0; i < 100 && !existsSync(lock); i += 1) {
        await sleep(100);
      }
      assert.equal(existsSync(lock), true);
      const started = Date.now();
      const result = stop();
      assert.ok(Date.now() - started < 5000);
      assert.equal(result.block, true);
      assert.match(result.reason, /jidoka check/);
    } finally {
      await stopTree(holder.pid as number);
      await exited;
    }
    assert.equal(existsSync(box.sliceFile('gate-history.tsv')), false);
  });

  it('the stop hook blocks a running slice until the gate passes', () => {
    box.runningSlice();
    assert.equal(stop().block, true);
    box.changeTree('PASS');
    assert.equal(box.jidoka(['check']).status, 0);
    assert.equal(stop().block, false);
    assert.deepEqual(clockEvents(), [['turn-end', 'passed']]);
  });

  it('the stop hook lets a turn end while a subagent runs', () => {
    box.newSlice();
    box.jidoka(['start']);
    assert.equal(stop({ runningSubagents: ['implement batch 1'] }).block, false);
    assert.match(read(box.sliceFile('wait.log')), /implement batch 1/);
    assert.equal(existsSync(box.sliceFile('gate-history.tsv')), false);
  });

  it('a third failure on new trees tells the agent to stop and ask', () => {
    box.newSlice();
    box.jidoka(['start']);
    for (const name of ['a', 'b', 'c']) {
      box.changeTree(name);
      box.jidoka(['check']);
    }
    const result = stop();
    assert.equal(result.block, true);
    assert.match(result.reason, /REPEAT FAILURE/);
    assert.match(result.reason, /Stop changing code for this failure/);
  });

  it('block turns the gate off until start', () => {
    box.newSlice();
    box.jidoka(['start']);
    box.jidoka(['block', 'which API field?']);
    assert.equal(stop().block, false);
    assert.match(box.jidoka(['line']).stdout, /needs you: which API field\?/);
    box.jidoka(['start']);
    assert.equal(stop().block, true);
  });

  it('the hooks log permission waits and replies', () => {
    box.newSlice();
    box.hook('notify', { detail: 'permission_prompt' });
    box.hook('tool');
    box.hook('tool');
    box.hook('prompt');
    assert.deepEqual(clockEvents(), [
      ['wait-start', 'permission_prompt'],
      ['resume', 'tool'],
      ['resume', 'prompt'],
    ]);
  });

  it('only a registered session is gated wherever it runs', () => {
    assert.equal(stop().block, false);
    box.runningSlice();
    assert.equal(stop({ session: 'other', cwd: box.worktree }).block, false);
    assert.equal(stop().block, true);
  });

  it('start with a session gates a new session', () => {
    box.runningSlice();
    assert.equal(stop({ session: 's2' }).block, false);
    box.jidoka(['start', '--session', 's2']);
    assert.equal(stop({ session: 's2' }).block, true);
    assert.deepEqual(read(box.sliceFile('sessions')).split(/\s+/).filter(Boolean), ['s1', 's2']);
  });

  it('warns when no registered session used a running slice', () => {
    box.runningSlice();
    assert.doesNotMatch(step('7'), /WARNING/);
    ageSeen(700);
    assert.match(step('8'), /jidoka start --session/);
  });

  it('a hook from a registered session ends the warning', () => {
    box.runningSlice();
    ageSeen(700);
    box.hook('tool');
    assert.doesNotMatch(step('8'), /WARNING/);
  });

  it('a hook from another session does not end the warning', () => {
    box.runningSlice();
    ageSeen(700);
    box.hook('tool', { session: 'other' });
    assert.match(step('8'), /WARNING/);
    box.jidoka(['start', '--session', 'other']);
    assert.doesNotMatch(step('9'), /WARNING/);
  });

  it('no warning while planning', () => {
    box.newSlice();
    ageSeen(700);
    assert.doesNotMatch(step('5'), /WARNING/);
  });

  it('line finds the slice by session from any folder', () => {
    box.newSlice();
    const found = box.jidoka(['line', '--session', 's1', box.main], { cwd: box.main });
    assert.match(found.stdout, /ab-1/);
    const other = box.jidoka(['line', '--session', 'other', box.main], { cwd: box.main });
    assert.equal(other.stdout, '');
  });

  it('line shows the step and the newest note', () => {
    box.newSlice();
    box.jidoka(['step', '7']);
    box.jidoka(['note', 'batch 1 sent']);
    const line = box.jidoka(['line']).stdout;
    assert.match(line, /ab-1/);
    assert.match(line, /7\/12 Tests/);
    assert.match(line, /batch 1 sent/);
  });

  it('done archives the slice and can delete the evidence', () => {
    box.newSlice();
    write(join(box.sliceDir(), 'evidence', '1-light.png'), 'png');
    write(join(box.sliceDir(), 'evidence', 'ab-1-2-list.api.json'), '{}');
    write(join(box.sliceDir(), 'evidence', 'ab-1-3-save.api.json'), '{}');
    write(join(box.sliceDir(), 'evidence', 'index.html'), '<html></html>');
    const result = box.jidoka(['done', 'ab-1', '--delete-evidence']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /deleted the evidence \(1 capture, 2 API calls\)/);
    const archives = readdirSync(join(box.home, 'archive'));
    assert.equal(archives.length, 1);
    const archive = join(box.home, 'archive', archives[0] ?? '');
    assert.equal(existsSync(join(archive, 'evidence')), false);
    assert.equal(existsSync(join(archive, 'report.md')), true);
    assert.equal(existsSync(box.worktree), true);
  });

  it(
    'auto open opens the evidence page only when the setting or the environment value turns it on',
    { skip: process.platform === 'win32' && 'the fake page opener is a shell script' },
    async () => {
      box.newSlice();
      const bin = join(box.root, 'fake-bin');
      const opened = join(box.root, 'opened.txt');
      fakeCommand(bin, 'xdg-open', `import { appendFileSync } from 'node:fs';\nappendFileSync(${JSON.stringify(opened)}, process.argv[2] + '\\n');\n`);
      const env = withPath(bin, box.env);
      const page = join(box.sliceDir(), 'evidence', 'index.html');

      const result = box.jidoka(['evidence', '--auto-open'], { env });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), pathToFileURL(page).href);
      await sleep(1000);
      assert.equal(existsSync(opened), false);

      box.jidoka(['evidence', '--auto-open'], { env: { ...env, JIDOKA_OPEN_EVIDENCE: '1' } });
      for (let i = 0; i < 100 && !existsSync(opened); i += 1) {
        await sleep(100);
      }
      assert.deepEqual(read(opened).split('\n').filter(Boolean), [page]);

      write(join(box.root, 'config', 'jidoka', 'settings.json'), JSON.stringify({ openEvidence: true }));
      box.jidoka(['evidence', '--auto-open'], { env: { ...env, JIDOKA_OPEN_EVIDENCE: '0' } });
      await sleep(1000);
      assert.equal(read(opened).split('\n').filter(Boolean).length, 1);

      box.jidoka(['evidence', '--auto-open'], { env });
      for (let i = 0; i < 100 && read(opened).split('\n').filter(Boolean).length < 2; i += 1) {
        await sleep(100);
      }
      assert.deepEqual(read(opened).split('\n').filter(Boolean), [page, page]);
    },
  );

  it('prune lists old archives and deletes only with yes', () => {
    box.newSlice();
    box.jidoka(['done', 'ab-1']);
    const archive = join(box.home, 'archive', readdirSync(join(box.home, 'archive'))[0] ?? '');
    const old = new Date(1_000_000_000 * 1000);
    utimesSync(archive, old, old);
    assert.match(box.jidoka(['prune']).stdout, /older than 30 days/);
    assert.equal(existsSync(archive), true);
    box.jidoka(['prune', '--yes']);
    assert.equal(existsSync(archive), false);
  });

  it('with a block limit, the hook marks the slice blocked itself one block before the cap', () => {
    box.runningSlice();
    box.jidoka(['check']);
    const options = { blockLimit: 3 };
    assert.equal(box.hook('stop', options).block, true);
    assert.equal(box.hook('stop', options).block, true);
    const third = box.hook('stop', options);
    assert.equal(third.block, false);
    assert.match(third.reason, /marked the slice blocked/);
    assert.equal(box.state(), 'blocked');
    assert.match(read(box.sliceFile('blocked.log')), /unit tests/);
  });

  describe('a pending session claim', () => {
    function newPendingSlice(): void {
      const created = box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', 'hook']);
      assert.equal(created.status, 0, created.stderr);
      const sliceMd = box.sliceFile('slice.md');
      write(sliceMd, read(sliceMd).replace(/\{\{[^}]*\}\}/g, 'filled'));
    }

    it('new with session hook waits for the next hook event of the repository', () => {
      newPendingSlice();
      assert.equal(existsSync(box.sliceFile('sessions')), false);
      const refused = box.jidoka(['start']);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /pending registration/);

      assert.equal(box.hook('tool', { session: 's2' }).block, false);
      assert.equal(box.jidoka(['start']).status, 0);
      assert.equal(box.state(), 'running');
      assert.equal(box.hook('stop', { session: 's2' }).block, true);
      assert.equal(box.hook('stop', { session: 's3' }).block, false);
    });

    it('ignores a session whose folder is in another repository', () => {
      newPendingSlice();
      const elsewhere = join(box.root, 'elsewhere');
      git(box.root, 'init', '-q', '-b', 'main', 'elsewhere');
      box.hook('tool', { session: 's2', cwd: elsewhere });
      assert.equal(existsSync(box.sliceFile('sessions')), false);
      assert.equal(box.jidoka(['start']).status, 1);
    });

    it('expires after the claim limit', async () => {
      newPendingSlice();
      await sleep(2000);
      box.hook('tool', { session: 's2' }, { JIDOKA_CLAIM_LIMIT: '1' });
      assert.equal(existsSync(box.sliceFile('sessions')), false);
      assert.equal(box.jidoka(['start']).status, 1);
    });
  });
});
