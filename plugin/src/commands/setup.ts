// `setup`: prepares a new slice worktree. It copies the files git ignores that the config lists
// (such as a local env file) from the main checkout, then runs the setup commands.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ConfigError, loadConfig, type LoadedConfig } from '../config.ts';
import { exists, isFile } from '../files.ts';
import { git, mainCheckout, samePath, topLevel } from '../git.ts';
import { NAME } from '../name.ts';
import { spawnSpec } from '../procs.ts';
import { fail, say } from './common.ts';

function configAt(worktree: string): LoadedConfig {
  try {
    return loadConfig(worktree);
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
}

// A file git does not ignore could be committed by the slice, so it is never copied.
function checkCopies(main: string, paths: string[]): void {
  const problems: string[] = [];
  for (const path of paths) {
    if (git(main, ['check-ignore', '--quiet', '--', path]).status !== 0) {
      problems.push(`${path} is not ignored by git, so a slice could commit it. Remove it from "copy" in the config`);
    } else if (!isFile(join(main, path))) {
      problems.push(`${path} does not exist in the main checkout ${main}`);
    }
  }
  if (problems.length > 0) fail(`nothing copied:\n  ${problems.join('\n  ')}`);
}

function copyFiles(main: string, worktree: string, paths: string[]): void {
  for (const path of paths) {
    const target = join(worktree, path);
    if (exists(target)) {
      say(`kept ${path}: the worktree already has it`);
      continue;
    }
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(main, path), target);
    say(`copied ${path} from the main checkout`);
  }
}

function runSetup(worktree: string, commands: string[][]): void {
  for (const command of commands) {
    say(`setup: ${command.join(' ')}`);
    const spec = spawnSpec(command);
    const result = spawnSync(spec.file, spec.args, {
      cwd: worktree,
      stdio: 'inherit',
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    if (result.status !== 0) {
      fail(`setup command failed (exit ${result.status ?? 'none'}): ${command.join(' ')}`);
    }
  }
}

export function setup(args: string[]): void {
  if (args.length > 0) fail(`usage: ${NAME} setup (run it in the new worktree)`);
  const worktree = topLevel(process.cwd());
  if (!worktree) fail(`${process.cwd()} is not inside a git checkout`);
  const { config } = configAt(worktree);
  const main = mainCheckout(worktree);
  if (config.copy.length > 0) {
    if (!main) fail(`cannot find the main checkout of ${worktree}`);
    if (samePath(main, worktree)) {
      say('this is the main checkout, so there is nothing to copy');
    } else {
      checkCopies(main, config.copy);
      copyFiles(main, worktree, config.copy);
    }
  }
  runSetup(worktree, config.setup);
  say('setup: done');
}
