import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { appendLine, isFile, isoNow, readLines, readText } from './files.ts';
import { NAME } from './name.ts';
import type { SpecRun, TestResult, TestRunner } from './runners.ts';
import { testFingerprint } from './test-block.ts';

export const ASSERTION_PATTERNS: RegExp[] = [
  /^\s*AssertionError/,
  /^\s*TestingLibraryElementError/,
  /^\s*Error: expect\(/,
];

export type Judgement = { assertion: string } | { refusal: string };

function firstLine(test: TestResult): string {
  const message = (test.failureMessages[0] ?? '').trim();
  return message.split('\n')[0]?.trim() ?? '';
}

export function judge(
  tests: TestResult[],
  spec: string,
  name: string,
  extra: RegExp[] = [],
): Judgement {
  const matches = tests.filter((test) => test.title === name);
  if (matches.length === 0) {
    const titles = [...new Set(tests.map((test) => test.title))].sort().join('\n  ');
    return { refusal: `no test named "${name}" in ${spec}. Its tests:\n  ${titles}` };
  }
  const [test] = matches;
  if (matches.length > 1 || !test) {
    return {
      refusal: `${matches.length} tests are named "${name}" in ${spec}; give each a unique name`,
    };
  }
  if (test.status === 'passed') {
    return {
      refusal: `"${name}" passed. A red needs the behaviour missing: use a stub, or remove the code the test depends on`,
    };
  }
  if (test.status !== 'failed') {
    return { refusal: `"${name}" did not run (status: ${test.status})` };
  }
  const message = test.failureMessages[0] ?? '';
  if (![...ASSERTION_PATTERNS, ...extra].some((pattern) => pattern.test(message))) {
    return {
      refusal:
        `"${name}" failed, but not on an assertion, so it is not a red: ${firstLine(test)}\n` +
        'Make the unit exist as a stub, so that the test reaches its expect().',
    };
  }
  return { assertion: firstLine(test) };
}

export type SpecOptions = {
  sliceDir: string;
  worktree: string;
  spec: string;
  source: string;
  suffixes: string[];
  runner: TestRunner;
  command: string[];
};

function forwardSlashes(path: string): string {
  return path.split(sep).join('/');
}

export function resolveSpec(options: Pick<SpecOptions, 'worktree' | 'source' | 'spec' | 'suffixes'>): { path: string; worktree: string } {
  const worktree = realpathSync(options.worktree);
  const sourceRoot = resolve(worktree, options.source);
  const candidates = [
    resolve(options.spec),
    resolve(worktree, options.spec),
    resolve(sourceRoot, options.spec),
  ];
  const found = candidates.map((path) => safeRealpath(path)).find((path) => path && isFile(path));
  if (!found) {
    throw new Error(
      `no spec file at ${options.spec} (give it from the worktree root or from ${options.source})`,
    );
  }
  const root = safeRealpath(sourceRoot) ?? sourceRoot;
  const inside = found.startsWith(root + sep);
  if (!inside || !options.suffixes.some((suffix) => found.endsWith(suffix))) {
    throw new Error(
      `${options.spec} is not a spec file under ${options.source} (it must end in ${options.suffixes.join(' or ')})`,
    );
  }
  return { path: found, worktree };
}

function safeRealpath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function runnerFolder(spec: string, worktree: string): string {
  let folder = dirname(spec);
  while (folder.startsWith(worktree) && folder !== worktree) {
    if (isFile(join(folder, 'package.json'))) {
      return folder;
    }
    const parent = dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return worktree;
}

export async function runSpec(options: SpecOptions): Promise<{ rel: string; run: SpecRun }> {
  const { path, worktree } = resolveSpec(options);
  const scratch = mkdtempSync(join(tmpdir(), `${NAME}-red-`));
  try {
    const run = await options.runner.runSpec({
      worktree,
      cwd: runnerFolder(path, worktree),
      spec: path,
      command: options.command,
      scratch,
    });
    return { rel: forwardSlashes(relative(worktree, path)), run };
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

function refuse(message: string): void {
  console.error(`${NAME} red: ${message}`);
}

function didNotRun(output: string): string {
  const tail = output.trim().split('\n').slice(-25).join('\n');
  return `the spec did not run:\n${tail}`;
}

async function runOrRefuse(
  options: SpecOptions,
): Promise<{ rel: string; tests: TestResult[] } | undefined> {
  try {
    const { rel, run } = await runSpec(options);
    if (!run.ran) {
      refuse(didNotRun(run.output));
      return undefined;
    }
    return { rel, tests: run.tests };
  } catch (error) {
    refuse((error as Error).message);
    return undefined;
  }
}

// Each test that tdd.log records a red for, as "<spec>\t<test name>", with the time of its first red.
function earlierReds(tddLog: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of readLines(tddLog)) {
    const [tag, time, spec, name] = line.split('\t');
    if (tag === 'RED' && time && spec && name && !found.has(`${spec}\t${name}`)) {
      found.set(`${spec}\t${name}`, time);
    }
  }
  return found;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

// A test is frozen after its first red. Recording it again says that it changed, so it needs a
// reason, and an AGAIN line that the report must answer.
export async function recordReds(options: SpecOptions & { names: string[]; reason?: string }): Promise<number> {
  const tddLog = join(options.sliceDir, 'tdd.log');
  const reason = options.reason === undefined ? undefined : oneLine(options.reason);
  if (reason === '') {
    refuse('--reason needs text: say why the test changed after its red');
    return 1;
  }
  let rel: string;
  let source: string;
  try {
    const { path, worktree } = resolveSpec(options);
    source = readText(path);
    rel = forwardSlashes(relative(worktree, path));
  } catch (error) {
    refuse((error as Error).message);
    return 1;
  }
  const earlier = earlierReds(tddLog);
  const repeats = options.names.filter((name) => earlier.has(`${rel}\t${name}`));
  // Without a reason, a test that already has a red is skipped, so a call can be run again after
  // one of its names was refused.
  const names = reason === undefined ? options.names.filter((name) => !repeats.includes(name)) : options.names;
  if (reason === undefined) {
    for (const name of repeats) {
      console.log(
        `skipped "${name}": it already has a red (${earlier.get(`${rel}\t${name}`)}) and is frozen. ` +
          `If the test changed, record it again with --reason "<why it changed>".`,
      );
    }
  }
  if (names.length === 0) {
    return 0;
  }
  const result = await runOrRefuse(options);
  if (!result) return 1;
  const extra = options.runner.assertionPatterns ?? [];
  let refused = 0;
  for (const name of names) {
    const judgement = judge(result.tests, options.spec, name, extra);
    if ('refusal' in judgement) {
      refuse(judgement.refusal);
      refused++;
      continue;
    }
    const detail = judgement.assertion.replaceAll('\t', ' ').slice(0, 200);
    const hash = testFingerprint(source, name);
    appendLine(tddLog, ['RED', isoNow(), result.rel, name, detail, ...(hash ? [hash] : [])].join('\t'));
    if (!hash) {
      console.log(`note: the source of "${name}" was not found in ${result.rel}, so the gate cannot see a later change to it.`);
    }
    if (repeats.includes(name) && reason !== undefined) {
      appendLine(tddLog, ['AGAIN', isoNow(), result.rel, name, reason].join('\t'));
      console.log(`red recorded again: ${result.rel} "${name}": ${judgement.assertion}`);
      continue;
    }
    console.log(`red recorded: ${result.rel} "${name}": ${judgement.assertion}`);
  }
  return refused > 0 ? 1 : 0;
}

// Each test that tdd.log records as red again: its spec, its name and the reason.
export function againLines(tddLog: string): { spec: string; name: string; reason: string }[] {
  return readLines(tddLog).flatMap((line) => {
    const [tag, , spec, name, reason] = line.split('\t');
    return tag === 'AGAIN' && spec && name ? [{ spec, name, reason: reason ?? '' }] : [];
  });
}

export async function runOnly(options: SpecOptions): Promise<number> {
  const result = await runOrRefuse(options);
  if (!result) return 1;
  for (const test of result.tests) {
    const detail = test.status === 'failed' ? `  ${firstLine(test)}` : '';
    console.log(`${test.status.padEnd(8)} ${test.title}${detail}`);
  }
  return result.tests.some((test) => test.status === 'failed') ? 2 : 0;
}

