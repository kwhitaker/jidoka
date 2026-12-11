import { mkdirSync } from 'node:fs';
import { relative, sep } from 'node:path';

import { ConfigError, loadConfig } from '../config.ts';
import { readLine } from '../files.ts';
import { acquireLock, LOCK_BUSY } from '../lock.ts';
import { NAME, envValue } from '../name.ts';
import { stateHome, testLockPath } from '../paths.ts';
import { recordReds, resolveSpec, runOnly, type SpecOptions } from '../red.ts';
import { loadRunner, runnerFor, testCommand } from '../runners.ts';
import { file } from '../slice.ts';
import { fail, neededSlice, parseOptions, say, warnUnregistered } from './common.ts';

async function specOptions(dir: string, spec: string): Promise<SpecOptions> {
  const worktree = readLine(file(dir, 'worktree'));
  let loaded;
  try {
    loaded = loadConfig(worktree);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(error.message);
    }
    throw error;
  }
  const config = loaded.config;
  let specPath = spec;
  try {
    const found = resolveSpec({ worktree, source: config.paths.source, spec, suffixes: config.paths.specSuffix });
    specPath = relative(found.worktree, found.path).split(sep).join('/');
  } catch {
    // The red or test run reports the missing spec with its own message.
  }
  const chosen = runnerFor(config, specPath);
  const runner = await loadRunner(config, loaded.dir, chosen.spec);
  return {
    sliceDir: dir,
    worktree,
    spec,
    source: loaded.config.paths.source,
    suffixes: loaded.config.paths.specSuffix,
    runner,
    command: testCommand(chosen.command, worktree, runner),
  };
}

// Test runs take the same lock as the gate: tests with timers fail when the machine is busy.
async function withTestLock(run: () => Promise<number>): Promise<number> {
  mkdirSync(stateHome(), { recursive: true });
  const lock = await acquireLock(testLockPath(), { wait: envValue('LOCK_NOWAIT') !== '1' });
  if (!lock) {
    say(`${NAME}: another slice holds the test lock`);
    return LOCK_BUSY;
  }
  try {
    return await run();
  } finally {
    lock.release();
  }
}

// Runs one spec file and records a red for each named test that fails on an assertion.
export async function red(args: string[]): Promise<number> {
  const dir = neededSlice();
  warnUnregistered(dir);
  const { positional, values } = parseOptions(args, ['--reason']);
  const [spec, ...names] = positional;
  if (!spec || names.length === 0) {
    fail(`usage: ${NAME} red <spec path> "<test name>" ["<test name>"...] [--reason "<why a frozen test changed>"]`);
  }
  const options = await specOptions(dir, spec);
  return withTestLock(() => recordReds({ ...options, names, reason: values.get('--reason') }));
}

// Runs one spec file under the test lock and records nothing.
export async function test(args: string[]): Promise<number> {
  const dir = neededSlice();
  warnUnregistered(dir);
  if (args.length !== 1 || !args[0]) {
    fail(`usage: ${NAME} test <spec path>`);
  }
  const options = await specOptions(dir, args[0]);
  return withTestLock(() => runOnly(options));
}
