import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Config, RunnerSpec } from './config.ts';
import { matchesAny } from './glob.ts';
import { isFile } from './files.ts';
import { PLUGIN_ROOT } from './paths.ts';

export type TestResult = {
  title: string;
  status: string;
  failureMessages: string[];
};

// `ran: false` means the spec did not build or load, so no test result can be trusted.
export type SpecRun = { ran: true; tests: TestResult[] } | { ran: false; output: string };

export type RunContext = {
  worktree: string;
  // The folder the runner starts in: the nearest one above the spec with a package.json.
  cwd: string;
  // The spec file, absolute.
  spec: string;
  // The command that starts the runner, as the config or the lockfile gives it.
  command: string[];
  // A scratch folder that the run may write its report into.
  scratch: string;
};

export interface TestRunner {
  name: string;
  runSpec(context: RunContext): Promise<SpecRun>;
  // Failure messages that count as an assertion failure, on top of the core list.
  assertionPatterns?: RegExp[];
  // How the runner prints one failing test in a gate log, for the repeat-failure check.
  failingTestLine?: RegExp;
}

const BUILT_IN: Record<string, string> = {
  vitest: join(PLUGIN_ROOT, 'runners', 'vitest.ts'),
  jest: join(PLUGIN_ROOT, 'runners', 'jest.ts'),
};

function isRunner(value: unknown): value is TestRunner {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const candidate = value as { name?: unknown; runSpec?: unknown };
  return typeof candidate.name === 'string' && typeof candidate.runSpec === 'function';
}

// The runner and command for one spec: the first testRunners entry whose paths match, else the default.
export function runnerFor(config: Config, specPath: string): { spec: RunnerSpec; command?: string[] } {
  const entry = config.testRunners.find((candidate) => matchesAny(specPath, candidate.paths));
  if (entry) return { spec: entry.runner, command: entry.command };
  return { spec: config.testRunner, command: config.testCommand };
}

export async function loadRunner(config: Config, configDir: string, spec: RunnerSpec = config.testRunner): Promise<TestRunner> {
  const path = typeof spec === 'string' ? BUILT_IN[spec] : isAbsolute(spec.module) ? spec.module : join(configDir, spec.module);
  if (!path || !isFile(path)) {
    throw new Error(`no test runner module at ${path ?? String(spec)}`);
  }
  const module = (await import(pathToFileURL(path).href)) as { default?: unknown };
  if (!isRunner(module.default)) {
    throw new Error(`${path} must export a default object with a name and a runSpec function`);
  }
  return module.default;
}

const PACKAGE_MANAGERS: [lockfile: string, exec: string[]][] = [
  ['pnpm-lock.yaml', ['pnpm', 'exec']],
  ['bun.lock', ['bunx']],
  ['bun.lockb', ['bunx']],
  ['yarn.lock', ['yarn']],
  ['package-lock.json', ['npx', '--no-install']],
];

// How to run a tool the repo installs, found from the lockfile at the worktree root.
export function packageExec(worktree: string): string[] {
  const found = PACKAGE_MANAGERS.find(([lockfile]) => isFile(join(worktree, lockfile)));
  return found ? [...found[1]] : ['npx', '--no-install'];
}

// The command that starts the test runner: the config's, else the repo's own install of it.
export function testCommand(configured: string[] | undefined, worktree: string, runner: TestRunner): string[] {
  if (configured && configured.length > 0) {
    return configured;
  }
  return [...packageExec(worktree), runner.name];
}
