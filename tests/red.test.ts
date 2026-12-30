import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';

import { againLines, judge, recordReds, type SpecOptions } from '../plugin/src/red.ts';
import { changedSinceRed } from '../plugin/src/gate/frozen-tests.ts';
import { parseConfig } from '../plugin/src/config.ts';
import { runnerFor, type TestResult } from '../plugin/src/runners.ts';
import vitest from '../plugin/runners/vitest.ts';
import { fakeCommand, read, removeDir, tempDir, write } from './helpers.ts';

function test(title: string, status = 'failed', message = ''): TestResult {
  return { title, status, failureMessages: message ? [message] : [] };
}

function refusal(judgement: ReturnType<typeof judge>): string {
  assert.ok('refusal' in judgement, 'expected a refusal');
  return judgement.refusal;
}

describe('judge', () => {
  it('an assertion failure is a red', () => {
    const tests = [test('saves', 'failed', 'AssertionError: expected 1 to be 2\n    at x.spec.ts:3')];
    assert.deepEqual(judge(tests, 'x.spec.ts', 'saves'), {
      assertion: 'AssertionError: expected 1 to be 2',
    });
  });

  it('testing library and jest failures are reds', () => {
    for (const message of [
      'TestingLibraryElementError: Unable to find role "button"',
      'Error: expect(received).toBe(expected)',
    ]) {
      assert.ok('assertion' in judge([test('t', 'failed', message)], 'x.spec.ts', 't'), message);
    }
  });

  it('a pass is refused', () => {
    assert.match(refusal(judge([test('t', 'passed')], 'x.spec.ts', 't')), /passed/);
  });

  it('a runtime error is refused', () => {
    const message = "TypeError: cannot read 'x' of undefined";
    assert.match(
      refusal(judge([test('t', 'failed', message)], 'x.spec.ts', 't')),
      /not on an assertion/,
    );
  });

  it('a missing test lists the tests that exist', () => {
    const reason = refusal(judge([test('saves'), test('loads')], 'x.spec.ts', 'deletes'));
    assert.match(reason, /no test named "deletes"/);
    assert.match(reason, /loads/);
  });

  it('a name used twice is refused', () => {
    assert.match(refusal(judge([test('t'), test('t')], 'x.spec.ts', 't')), /2 tests are named/);
  });

  it('a skipped test is refused', () => {
    assert.match(refusal(judge([test('t', 'skipped')], 'x.spec.ts', 't')), /did not run/);
  });
});

describe('recordReds', () => {
  let dir: string;
  let sliceDir: string;
  let options: SpecOptions & { names: string[]; reason?: string };

  function fakeRunner(report: unknown): void {
    fakeCommand(
      join(dir, 'bin'),
      'fake-vitest',
      `import { writeFileSync } from 'node:fs';
const file = process.argv.find((arg) => arg.startsWith('--outputFile=')).slice(13);
writeFileSync(file, ${JSON.stringify(JSON.stringify(report))});
`,
    );
  }

  beforeEach(() => {
    dir = tempDir();
    sliceDir = join(dir, 'slice');
    write(join(sliceDir, 'keep'), '');
    write(join(dir, 'tree', 'src', 'app', 'a.spec.ts'), '');
    write(join(dir, 'tree', 'other', 'b.spec.ts'), '');
    options = {
      sliceDir,
      worktree: join(dir, 'tree'),
      spec: 'src/app/a.spec.ts',
      source: 'src',
      suffixes: ['.spec.ts'],
      runner: vitest,
      command: [join(dir, 'bin', 'fake-vitest')],
      names: ['saves'],
    };
  });

  afterEach(() => removeDir(dir));

  it('a red is recorded with a forward slash path', async () => {
    fakeRunner({
      testResults: [
        {
          status: 'failed',
          assertionResults: [
            { title: 'saves', status: 'failed', failureMessages: ['AssertionError: nope\n at x'] },
          ],
        },
      ],
    });
    assert.equal(await recordReds(options), 0);
    assert.match(read(join(sliceDir, 'tdd.log')), /^RED\t\S+\tsrc\/app\/a\.spec\.ts\tsaves\t/);
  });

  it('a spec that did not load is refused and writes nothing', async () => {
    fakeRunner({ testResults: [{ status: 'failed', message: 'SyntaxError: bad', assertionResults: [] }] });
    assert.equal(await recordReds(options), 1);
    assert.throws(() => read(join(sliceDir, 'tdd.log')));
  });

  const failing = {
    testResults: [
      {
        status: 'failed',
        assertionResults: [
          { title: 'saves', status: 'failed', failureMessages: ['AssertionError: nope\n at x'] },
          { title: 'loads', status: 'failed', failureMessages: ['AssertionError: nope\n at x'] },
        ],
      },
    ],
  };

  function redLines(): string[] {
    return read(join(sliceDir, 'tdd.log')).split('\n').filter((line) => line.startsWith('RED'));
  }

  it('skips a test that already has a red when no reason is given', async () => {
    fakeRunner(failing);
    assert.equal(await recordReds(options), 0);
    assert.equal(await recordReds({ ...options, names: ['saves', 'loads'] }), 0);
    const lines = redLines();
    assert.equal(lines.length, 2);
    assert.match(lines[1] ?? '', /\tloads\t/);
    write(join(dir, 'bin', 'fake-vitest'), 'throw new Error("must not run");\n');
    assert.equal(await recordReds({ ...options, names: ['saves'] }), 0);
    assert.equal(redLines().length, 2);
    assert.deepEqual(againLines(join(sliceDir, 'tdd.log')), []);
  });

  it('records a second red with its reason as an AGAIN line', async () => {
    fakeRunner(failing);
    await recordReds(options);
    const reason = 'the spec checked\tthe wrong\nbutton';
    assert.equal(await recordReds({ ...options, names: ['saves', 'loads'], reason }), 0);
    assert.equal(redLines().length, 3);
    assert.deepEqual(againLines(join(sliceDir, 'tdd.log')), [
      { spec: 'src/app/a.spec.ts', name: 'saves', reason: 'the spec checked the wrong button' },
    ]);
  });

  it('the gate fails a test changed after its red until it is recorded again', async () => {
    const spec = join(dir, 'tree', 'src', 'app', 'a.spec.ts');
    const log = join(sliceDir, 'tdd.log');
    fakeRunner(failing);
    write(spec, "it('saves', () => {\n  expect(1).toBe(2);\n});\n");
    await recordReds(options);
    assert.deepEqual(changedSinceRed(log, options.worktree), []);
    write(spec, "it('saves', () => {\n  expect(1).toBe(1);\n});\n");
    assert.equal(changedSinceRed(log, options.worktree).length, 1);
    await recordReds(options);
    assert.equal(changedSinceRed(log, options.worktree).length, 1);
    await recordReds({ ...options, reason: 'it checked the wrong number' });
    assert.deepEqual(changedSinceRed(log, options.worktree), []);
  });

  it('refuses an empty reason', async () => {
    fakeRunner(failing);
    assert.equal(await recordReds({ ...options, reason: '  ' }), 1);
    assert.throws(() => read(join(sliceDir, 'tdd.log')));
  });

  it('a spec outside the source root is refused', async () => {
    fakeRunner({ testResults: [] });
    assert.equal(await recordReds({ ...options, spec: 'other/b.spec.ts' }), 1);
    assert.throws(() => read(join(sliceDir, 'tdd.log')));
  });
});

describe('runnerFor', () => {
  const config = parseConfig(
    JSON.stringify({
      gate: [{ check: 'cleanTree' }],
      testRunner: 'vitest',
      testCommand: ['node', 'vitest-run.mjs'],
      testRunners: [{ paths: ['apps/api/**'], runner: 'jest', command: ['pnpm', 'exec', 'jest'] }],
    }),
  );

  it('gives a spec under a testRunners path its own runner and command', () => {
    assert.deepEqual(runnerFor(config, 'apps/api/src/sweep.spec.ts'), { spec: 'jest', command: ['pnpm', 'exec', 'jest'] });
  });

  it('gives any other spec the default runner and command', () => {
    assert.deepEqual(runnerFor(config, 'apps/web/src/a.spec.ts'), { spec: 'vitest', command: ['node', 'vitest-run.mjs'] });
  });

  it('refuses an entry without paths', () => {
    assert.throws(() => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], testRunners: [{ paths: [], runner: 'jest' }] })), /must list at least one glob/);
  });
});
