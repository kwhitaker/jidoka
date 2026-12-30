import { appendFileSync, chmodSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { writeCaptureStamp } from '../plugin/src/evidence-commits.ts';
import { reportSteps } from '../plugin/src/gate/report-steps.ts';
import { git, read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

describe('cli lifecycle and gate', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
  });

  afterEach(() => {
    box.cleanup();
  });

  function commit(cwd: string, name: string, text = name): void {
    write(join(cwd, name), text);
    git(cwd, 'add', name);
    git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', name);
  }

  function addDependencyBranch(): string {
    git(box.main, 'branch', 'dep', box.base);
    const dep = join(box.root, 'dep');
    git(box.main, 'worktree', 'add', '-q', dep, 'dep');
    return dep;
  }

  function codeRuns(): number {
    const path = box.sliceFile('code-runs');
    return existsSync(path) ? read(path).split('\n').filter(Boolean).length : 0;
  }

  function writeReport(text: string): void {
    write(box.sliceFile('report.md'), text);
  }

  it('outside a slice, names each active slice with the command to run from its worktree', () => {
    const none = box.jidoka(['allow', 'db/migrations/**'], { cwd: box.main });
    assert.match(none.stderr, /No slice is active\./);
    box.newSlice();
    const run = box.jidoka(['allow', 'db/migrations/**'], { cwd: box.main });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /ab-1: {2}cd \S+ && jidoka allow 'db\/migrations\/\*\*'/);
    assert.ok(run.stderr.includes(box.worktree.split(/[\\/]/).at(-1) ?? ''), run.stderr);
  });

  it('new refuses the main checkout', () => {
    const result = box.jidoka(
      ['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', 's1'],
      { cwd: box.main },
    );
    assert.equal(result.status, 1);
    assert.match(result.stderr, /main checkout/);
  });

  it('new refuses a missing or unsubstituted session', () => {
    const missing = box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base]);
    assert.match(missing.stderr, /--session/);
    const literal = box.jidoka([
      'new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', '${CLAUDE_SESSION_ID}',
    ]);
    assert.equal(literal.status, 1);
    assert.equal(existsSync(box.sliceDir()), false);
  });

  it('new refuses a slice id whose issue key does not match tracker.keyPattern', () => {
    const file = join(box.configDir, 'config.json');
    const config = JSON.parse(read(file)) as Record<string, unknown>;
    write(file, JSON.stringify({ ...config, commits: { subject: '{KEY}: ' }, tracker: { keyPattern: '^CF-[0-9]+$' } }));
    box.acceptConfig();
    const result = box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', 's1']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /gives the issue key AB-1, which does not match tracker\.keyPattern/);
    assert.equal(existsSync(box.sliceDir()), false);
  });

  it('new prints the commit subject prefix', () => {
    const file = join(box.configDir, 'config.json');
    const config = JSON.parse(read(file)) as Record<string, unknown>;
    write(
      file,
      JSON.stringify({ ...config, commits: { subject: '{KEY}: ' }, tracker: { key: 'CF-{number}', keyPattern: '^CF-[0-9]+$' } }),
    );
    box.acceptConfig();
    const result = box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', 's1']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /commit subjects start with: CF-1: /);
  });

  it('note before new records nothing and succeeds', () => {
    const result = box.jidoka(['note', 'Step 1: read the issue']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(box.sliceDir()), false);
  });

  it('evidence collect moves named captures from the browser output folder', () => {
    box.newSlice();
    write(join(box.home, 'browser-output', '1-saved-light.png'), 'png');
    write(join(box.home, 'browser-output', 'other-slice.png'), 'png');
    const result = box.jidoka(['evidence', 'collect', '1-saved-light.png']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /collected evidence\/1-saved-light\.png/);
    assert.equal(read(box.sliceFile(join('evidence', '1-saved-light.png'))), 'png');
    assert.equal(existsSync(join(box.home, 'browser-output', '1-saved-light.png')), false);
    assert.equal(existsSync(join(box.home, 'browser-output', 'other-slice.png')), true);
  });

  it('evidence collect records the commit and the uncommitted in-scope files, but no spec', () => {
    box.newSlice();
    write(box.sliceFile('slice.md'), '# Slice\n\n## In scope\n- `src/**`\n');
    write(join(box.worktree, 'src', 'a.ts'), 'a');
    write(join(box.worktree, 'src', 'a.spec.ts'), 'a');
    write(join(box.worktree, 'other.ts'), 'a');
    write(join(box.home, 'browser-output', 'ab-1-1-a.png'), 'png');
    const result = box.jidoka(['evidence', 'collect', 'ab-1-1-a.png']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /not committed.*src\/a\.ts/);
    const stamps = JSON.parse(read(box.sliceFile(join('evidence', 'commits.json')))) as unknown;
    assert.deepEqual(stamps, { 'ab-1-1-a.png': { commit: box.base, uncommitted: ['src/a.ts'] } });
  });

  it('evidence collect refuses a capture older than the last commit', () => {
    box.newSlice();
    const capture = join(box.home, 'browser-output', 'ab-1-1-a.png');
    write(capture, 'png');
    utimesSync(capture, 1000, 1000);
    const result = box.jidoka(['evidence', 'collect', 'ab-1-1-a.png']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /saved before the last commit.*ab-1-1-a\.png/);
    assert.equal(existsSync(capture), true);
  });

  it('evidence collect refuses a path and a missing file, and moves nothing', () => {
    box.newSlice();
    write(join(box.home, 'browser-output', 'a.png'), 'png');
    assert.match(box.jidoka(['evidence', 'collect', '../a.png']).stderr, /bare file names/);
    const missing = box.jidoka(['evidence', 'collect', 'a.png', 'b.png']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /b\.png/);
    assert.equal(existsSync(join(box.home, 'browser-output', 'a.png')), true);
  });

  it('start refuses a slice file with placeholders', () => {
    box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', 's1']);
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /placeholders/);
    assert.equal(box.state(), 'planning');
  });

  it('new records the branch and the first step', () => {
    box.newSlice();
    assert.equal(read(box.sliceFile('branch')).trim(), 'feature/ab-1-test');
    assert.match(read(box.sliceFile('steps.log')), /4\tSlice file/);
  });

  it('check fails then passes and a pass on the same tree is cached', () => {
    box.newSlice();
    const failed = box.jidoka(['check']);
    assert.equal(failed.status, 2);
    assert.match(failed.stdout, /FAIL unit tests/);
    box.changeTree('PASS');
    assert.equal(box.jidoka(['check']).status, 0);
    assert.equal(box.state(), 'passed');
    assert.match(box.jidoka(['check']).stdout, /unchanged since last run/);
  });

  it('a failed check after a pass sets the state back to running', () => {
    box.runningSlice();
    box.changeTree('PASS');
    box.jidoka(['check']);
    assert.equal(box.state(), 'passed');
    rmSync(join(box.worktree, 'PASS'));
    assert.equal(box.jidoka(['check']).status, 2);
    assert.equal(box.state(), 'running');
  });

  it('a change to the slice files makes a cached pass stale', () => {
    box.runningSlice();
    box.changeTree('PASS');
    box.jidoka(['check']);
    appendFileSync(box.sliceFile('report.md'), 'more\n');
    assert.doesNotMatch(box.jidoka(['check']).stdout, /unchanged since last run/);
  });

  it('a tree that changes during the gate fails', () => {
    box.runningSlice();
    box.changeTree('PASS');
    box.changeTree('WRITE_DURING_GATE');
    const result = box.jidoka(['check']);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /FAIL tree unchanged during the gate/);
    assert.match(read(box.sliceFile('gate.log')), /written-by-gate\.txt/);
  });

  it('check refuses while a gate for the slice runs', () => {
    box.runningSlice();
    write(box.sliceFile('gate.pid'), String(process.pid));
    const result = box.jidoka(['check']);
    assert.equal(result.status, 2);
    assert.match(result.stdout, /already in progress/);
  });

  it('base moves the slice commits onto the new base', () => {
    box.newSlice();
    commit(box.worktree, 'slice-work.txt');
    const dep = addDependencyBranch();
    commit(dep, 'dep-work.txt');
    const result = box.jidoka(['base', 'dep']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(read(box.sliceFile('base')).trim(), 'dep');
    const log = git(box.worktree, 'log', '--format=%s', '-3').split(/\s+/).filter(Boolean);
    assert.deepEqual(log.slice(0, 2), ['slice-work.txt', 'dep-work.txt']);
  });

  it('base refuses a dirty tree and a missing branch', () => {
    box.newSlice();
    assert.match(box.jidoka(['base', 'nope']).stderr, /does not exist/);
    box.changeTree('loose.txt');
    assert.match(box.jidoka(['base', box.base]).stderr, /commit the work/);
  });

  it('base leaves everything as it was on a conflict', () => {
    box.newSlice();
    commit(box.worktree, 'same.txt');
    const head = git(box.worktree, 'rev-parse', 'HEAD').trim();
    const dep = addDependencyBranch();
    commit(dep, 'same.txt', 'other');
    const result = box.jidoka(['base', 'dep']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /conflict with dep in same\.txt/);
    assert.equal(git(box.worktree, 'rev-parse', 'HEAD').trim(), head);
    assert.equal(read(box.sliceFile('base')).trim(), box.base);
  });

  it('base reports a failed rebase that is not a conflict', () => {
    box.newSlice();
    commit(box.worktree, 'slice-work.txt');
    const dep = addDependencyBranch();
    commit(dep, 'dep-work.txt');
    const hooks = join(box.root, 'hooks');
    write(join(hooks, 'pre-rebase'), '#!/bin/sh\necho refused by the pre-rebase hook >&2\nexit 1\n');
    chmodSync(join(hooks, 'pre-rebase'), 0o755);
    git(box.main, 'config', 'core.hooksPath', hooks);
    const result = box.jidoka(['base', 'dep']);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /conflict/);
    assert.match(result.stderr, /refused by the pre-rebase hook/);
    assert.equal(read(box.sliceFile('base')).trim(), box.base);
  });

  it('a report change after the code passed runs only the report step', () => {
    box.newSlice('fake-report');
    box.changeTree('PASS');
    assert.equal(box.jidoka(['check']).status, 2);
    assert.equal(codeRuns(), 1);
    writeReport('# Report\nTODO: still open\nComments added: 0\n');
    const open = box.jidoka(['check']);
    assert.equal(open.status, 2);
    assert.match(open.stdout, /TODO placeholders/);
    assert.equal(codeRuns(), 1);
    writeReport('# Report\nDone.\nComments added: 0\n');
    const done = box.jidoka(['check']);
    assert.equal(done.status, 0, done.stdout);
    assert.equal(codeRuns(), 1);
    assert.match(read(box.sliceFile('gate.log')), /only "report written" runs/);
  });

  it('missing evidence is fixed without a second run of the code steps', () => {
    const path = join(box.configDir, 'config.json');
    const count = "require('node:fs').appendFileSync(process.argv[1], 'run\\n')";
    write(
      path,
      JSON.stringify({
        ...JSON.parse(read(path)),
        gate: {
          listed: [
            { name: 'unit tests', run: [process.execPath, '-e', count, box.sliceFile('code-runs')] },
            { check: 'criteriaEvidence' },
            { check: 'reportWritten' },
          ],
        },
      }),
    );
    box.acceptConfig();
    box.newSlice('listed');
    write(
      box.sliceFile('slice.md'),
      '| # | Criterion | Source | Checked by |\n|---|---|---|---|\n| 1 | Opens | issue | in the app: open the list |\n',
    );
    writeReport('Done.\nComments added: 0\n');
    const missing = box.jidoka(['check']);
    assert.equal(missing.status, 2);
    assert.match(missing.stdout, /FAIL criteria evidence/);
    assert.equal(codeRuns(), 1);
    assert.equal(box.jidoka(['check']).status, 2);
    write(box.sliceFile('evidence/ab-1-1-list.png'), 'x');
    writeCaptureStamp(box.sliceDir(), 'ab-1-1-list.png', { commit: git(box.worktree, 'rev-parse', 'HEAD').trim(), uncommitted: [] });
    writeReport('evidence/ab-1-1-list.png\nComments added: 0\n');
    const done = box.jidoka(['check']);
    assert.equal(done.status, 0, done.stdout);
    assert.equal(codeRuns(), 1);
  });

  it('a gate module that fails its evidence step runs whole again', () => {
    write(
      join(box.configDir, 'fake-report.ts'),
      `import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
export default function gate({ step, lib, slice }) {
  step('unit tests', () => (appendFileSync(join(slice.dir, 'code-runs'), 'run\\n'), true));
  step('criteria evidence', () => false);
  step('report written', () => lib.reportWritten());
}
`,
    );
    box.acceptConfig();
    box.newSlice('fake-report');
    writeReport('Done.\nComments added: 0\n');
    assert.equal(box.jidoka(['check']).status, 2);
    assert.equal(box.jidoka(['check']).status, 2);
    assert.equal(codeRuns(), 2);
  });

  it('a code change after a pass runs the whole gate', () => {
    box.newSlice('fake-report');
    box.changeTree('PASS');
    writeReport('# Report\nDone.\nComments added: 0\n');
    assert.equal(box.jidoka(['check']).status, 0);
    box.changeTree('more.txt');
    assert.equal(box.jidoka(['check']).status, 0);
    assert.equal(codeRuns(), 2);
  });

  it('a failed code step makes the next run whole', () => {
    box.newSlice('fake-report');
    assert.equal(box.jidoka(['check']).status, 2);
    writeReport('# Report\nDone.\nComments added: 0\n');
    assert.equal(box.jidoka(['check']).status, 2);
    assert.equal(codeRuns(), 2);
  });

  it('a config change fails until the person allows it', () => {
    const lastReadmeChange = git(box.main, 'log', '-1', '--format=%H', '--', 'README.md').trim();
    box.newSlice('fake-config', `${lastReadmeChange}~1`);
    const failed = box.jidoka(['check']);
    assert.equal(failed.status, 2);
    assert.match(read(box.sliceFile('gate.log')), /  README\.md/);
    box.jidoka(['allow', 'README.md']);
    assert.equal(box.jidoka(['check']).status, 0);
  });

  it('ref makes a detached worktree of the commit', () => {
    const result = box.jidoka(['ref', box.base]);
    assert.equal(result.status, 0, result.stderr);
    const path = result.stdout.trim();
    const folder = path.split(/[\\/]/).pop() ?? '';
    assert.ok(folder.startsWith('main-ref-'), folder);
    assert.ok(existsSync(path));
    assert.equal(box.jidoka(['ref', box.base]).stdout.trim(), path);
  });
});

describe('reportSteps', () => {
  it('counts the evidence step only when the list of steps holds the built-in check', () => {
    assert.deepEqual(reportSteps([{ check: 'criteriaEvidence' }]), ['report written', 'criteria evidence']);
    assert.deepEqual(reportSteps([{ name: 'criteria evidence', run: ['x'] }]), ['report written']);
    assert.deepEqual(reportSteps([{ check: 'criteriaEvidence' }, { name: 'criteria evidence', run: ['x'] }]), ['report written']);
    assert.deepEqual(reportSteps('gate.ts'), ['report written']);
    assert.deepEqual(reportSteps(undefined), ['report written']);
  });
});
