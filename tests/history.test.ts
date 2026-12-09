import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { appendHistory, fails, repeatWarning } from '../plugin/src/history.ts';
import { readLines } from '../plugin/src/files.ts';
import { removeDir, tempDir, write } from './helpers.ts';

const START = 1767261600;

const GATE_LOG = `gate started 2026-01-01T10:00:00+0000
== tsc app
ok   tsc app (5s)
== unit tests
\x1b[31m FAIL \x1b[39m  Project  src/app/x.spec.ts > Sheet > opens the sheet
   × opens the sheet 8ms
 FAIL  src/app/y.spec.ts > Form > saves 12ms
FAIL unit tests (38s)
== report written
FAIL report written (0s)
`;

let dir: string;

beforeEach(() => {
  dir = tempDir();
});

afterEach(() => {
  removeDir(dir);
});

function append(result: 'pass' | 'fail', tree: string, log = GATE_LOG): void {
  write(join(dir, 'gate.log'), log);
  appendHistory(dir, { result, fingerprint: tree, start: START, end: START + 80 });
}

describe('history', () => {
  it('append records checks, step times and failing tests', () => {
    append('fail', 'a'.repeat(64));
    const row = readLines(join(dir, 'gate-history.tsv'))[1].split('\t');
    assert.equal(row[2], 'fail');
    assert.equal(row[1], '80');
    assert.equal(row[3], 'a'.repeat(12));
    assert.equal(row[4], 'unit tests; report written');
    assert.equal(
      row[5],
      'src/app/x.spec.ts > Sheet > opens the sheet; src/app/y.spec.ts > Form > saves',
    );
    assert.ok(row[6].includes('tsc app=5'));
  });

  it('fails counts failures since the last pass', () => {
    append('fail', 'a');
    append('pass', 'b', '');
    append('fail', 'c');
    append('fail', 'd');
    assert.equal(fails(dir), 2);
  });

  it('repeat warns when three trees fail on the same test', () => {
    for (const tree of 'abc') {
      append('fail', tree);
    }
    const warning = repeatWarning(dir, 3);
    assert.ok(warning !== undefined);
    assert.ok(warning.startsWith('REPEAT FAILURE'));
    assert.ok(warning.includes('src/app/x.spec.ts > Sheet > opens the sheet'));
  });

  it('repeat counts runs on one tree once', () => {
    for (const tree of 'aab') {
      append('fail', tree);
    }
    assert.equal(repeatWarning(dir, 3), undefined);
    append('fail', 'b');
    append('fail', 'c');
    assert.notEqual(repeatWarning(dir, 3), undefined);
  });

  it('repeat is quiet after a pass', () => {
    append('fail', 'a');
    append('pass', 'b', '');
    append('fail', 'c');
    append('fail', 'd');
    assert.equal(repeatWarning(dir, 3), undefined);
  });

  it('a report that is not written yet is not a repeat', () => {
    const log = '== report written\nFAIL report written (0s)\n';
    for (const tree of 'abc') {
      append('fail', tree, log);
    }
    assert.equal(repeatWarning(dir, 3), undefined);
  });

  it('repeat falls back to a shared failing check', () => {
    const log = '== tsc spec\nFAIL tsc spec (6s)\n';
    for (const tree of 'abc') {
      append('fail', tree, log);
    }
    const warning = repeatWarning(dir, 3);
    assert.ok(warning?.includes('these checks: tsc spec'));
  });
});
