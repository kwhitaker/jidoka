import { join } from 'node:path';

import { appendLine, isFile, isoNow, readLines, readText, writeText } from './files.ts';

const FIELDS = [
  'time',
  'seconds',
  'result',
  'tree',
  'failed_checks',
  'failing_tests',
  'step_seconds',
];

const STEP = /^(ok  |FAIL) (.+) \((\d+)s\)$/;
const ANSI = /\x1b\[[0-9;]*m/g;

// The report is written last, so its check fails on every run before then.
const NOT_A_REPEAT = new Set(['report written']);

// Vitest and Jest print one line per failing test, such as
// "  FAIL  [project] path/x.spec.ts > Suite > name [12ms]", with × or ✕ in some reporters.
// The first capture group is the test's identity.
export const DEFAULT_FAILING_TEST =
  /^\s+(?:FAIL|×|✕)\s+(?:\S+\s+)?(\S+\.(?:spec|test)\.(?:[jt]sx?|[cm][jt]s)\s+>.+?)(?:\s+\[?\d+(?:\.\d+)?ms\]?)?$/;

type Row = Record<string, string>;

export interface HistoryEntry {
  result: 'pass' | 'fail';
  fingerprint: string;
  start: number;
  end: number;
}

function historyPath(sliceDir: string): string {
  return join(sliceDir, 'gate-history.tsv');
}

function readRows(sliceDir: string): Row[] {
  return readLines(historyPath(sliceDir))
    .slice(1)
    .map((line) => {
      const cells = line.split('\t');
      return Object.fromEntries(FIELDS.map((field, i) => [field, cells[i] ?? '']));
    });
}

export function appendHistory(
  sliceDir: string,
  entry: HistoryEntry,
  failingTest: RegExp = DEFAULT_FAILING_TEST,
): void {
  const checks: string[] = [];
  const steps: string[] = [];
  const tests: string[] = [];
  for (const raw of readText(join(sliceDir, 'gate.log')).split('\n')) {
    const line = raw.replace(/\r$/, '').replace(ANSI, '');
    const step = STEP.exec(line);
    if (step) {
      steps.push(`${step[2]}=${step[3]}`);
      if (step[1] === 'FAIL') {
        checks.push(step[2]);
      }
      continue;
    }
    const name = failingTest.exec(line)?.[1];
    if (name && !tests.includes(name)) {
      tests.push(name);
    }
  }
  const path = historyPath(sliceDir);
  if (!isFile(path)) {
    writeText(path, `${FIELDS.join('\t')}\n`);
  }
  const cells = [
    isoNow(new Date(Math.trunc(entry.start) * 1000)),
    String(Math.trunc(entry.end) - Math.trunc(entry.start)),
    entry.result,
    entry.fingerprint.slice(0, 12),
    checks.join('; '),
    tests
      .slice(0, 10)
      .map((test) => test.replaceAll('\t', ' '))
      .join('; '),
    steps.join('; '),
  ];
  appendLine(path, cells.join('\t'));
}

export function failsInARow(historyText: string): number {
  const lines = historyText.split('\n').filter((line) => line !== '');
  let count = 0;
  for (const line of lines.slice(1).reverse()) {
    if (line.split('\t')[2] !== 'fail') {
      break;
    }
    count += 1;
  }
  return count;
}

export function fails(sliceDir: string): number {
  return failsInARow(readText(historyPath(sliceDir)));
}

function split(value: string | undefined): Set<string> {
  return new Set((value ?? '').split('; ').filter((item) => item !== ''));
}

function intersect(sets: Set<string>[]): Set<string> {
  const [first, ...rest] = sets;
  return new Set([...first].filter((item) => rest.every((set) => set.has(item))));
}

export function repeatWarning(sliceDir: string, limit: number): string | undefined {
  // Runs on the same tree in a row count once: the agent's own check and the hook's.
  const collapsed: Row[] = [];
  for (const row of readRows(sliceDir)) {
    if (collapsed.length > 0 && collapsed[collapsed.length - 1].tree === row.tree) {
      collapsed[collapsed.length - 1] = row;
    } else {
      collapsed.push(row);
    }
  }
  const rows = limit > 0 ? collapsed.slice(-limit) : [];
  if (rows.length < limit || rows.length === 0 || rows.some((row) => row.result !== 'fail')) {
    return undefined;
  }
  const tests = intersect(rows.map((row) => split(row.failing_tests)));
  const checks = intersect(rows.map((row) => split(row.failed_checks)));
  for (const name of NOT_A_REPEAT) {
    checks.delete(name);
  }
  let what: string;
  if (tests.size > 0) {
    what = `these tests: ${[...tests].sort().join('; ')}`;
  } else if (checks.size > 0) {
    what = `these checks: ${[...checks].sort().join('; ')}`;
  } else {
    return undefined;
  }
  return (
    `REPEAT FAILURE: the last ${limit} gate runs failed on ${what}. ` +
    'Each run was on a different tree, so the changes between them did not fix it.'
  );
}
