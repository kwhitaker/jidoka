import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';

import { appendLine, isFile, isoNow } from './files.ts';
import { NAME } from './name.ts';
import type { SpecRun, TestResult, TestRunner } from './runners.ts';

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

function resolveSpec(options: SpecOptions): { path: string; worktree: string } {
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

export async function recordReds(options: SpecOptions & { names: string[] }): Promise<number> {
  const result = await runOrRefuse(options);
  if (!result) return 1;
  const extra = options.runner.assertionPatterns ?? [];
  let refused = 0;
  for (const name of options.names) {
    const judgement = judge(result.tests, options.spec, name, extra);
    if ('refusal' in judgement) {
      refuse(judgement.refusal);
      refused++;
      continue;
    }
    const detail = judgement.assertion.replaceAll('\t', ' ').slice(0, 200);
    appendLine(
      join(options.sliceDir, 'tdd.log'),
      ['RED', isoNow(), result.rel, name, detail].join('\t'),
    );
    console.log(`red recorded: ${result.rel} "${name}": ${judgement.assertion}`);
  }
  return refused > 0 ? 1 : 0;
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

