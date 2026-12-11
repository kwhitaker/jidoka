// `db run -- <command>`: runs a command in the worktree against the slice's own database, such as a
// migration tool. The hook refuses the commands in app.api.database.guard outside it.
// `db refresh`: the person's command that runs `app.api.database.refresh` in the main checkout, for
// example to copy the dev database into the template each slice database starts from. A slice never
// runs it: the copy may need the main API stopped, and it replaces what every new slice starts from.
import { spawnSync } from 'node:child_process';

import { fillPlaceholders, resolveCommand } from '../app-config.ts';
import { ConfigError, loadConfig, repoName } from '../config.ts';
import { readLine } from '../files.ts';
import { mainCheckout, topLevel } from '../git.ts';
import { NAME } from '../name.ts';
import { spawnSpec } from '../procs.ts';
import { databaseCommandEnv, SliceApiError } from '../slice-api.ts';
import { file } from '../slice.ts';
import { fail, neededSlice, say } from './common.ts';

const USAGE = `usage: ${NAME} db run -- <command> [args...] | ${NAME} db refresh   (the person only)`;

function runOnSliceDatabase(commandLine: string[]): number {
  if (commandLine.length === 0) fail(USAGE);
  const dir = neededSlice();
  const worktree = readLine(file(dir, 'worktree'));
  let env: NodeJS.ProcessEnv;
  try {
    env = databaseCommandEnv(dir, worktree, loadConfig(worktree));
  } catch (error) {
    if (error instanceof ConfigError || error instanceof SliceApiError) fail(error.message);
    throw error;
  }
  say(`on the slice database ${readLine(file(dir, 'database'))}: ${commandLine.join(' ')}`);
  const spec = spawnSpec(commandLine);
  const result = spawnSync(spec.file, spec.args, {
    cwd: process.cwd(),
    env,
    stdio: 'inherit',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  return result.status ?? 1;
}

export function db(args: string[]): number {
  if (args[0] === 'run') {
    return runOnSliceDatabase(args[1] === '--' ? args.slice(2) : args.slice(1));
  }
  if (args.length !== 1 || args[0] !== 'refresh') {
    fail(USAGE);
  }
  const repo = topLevel(process.cwd());
  const main = repo ? mainCheckout(repo) : undefined;
  if (!repo || !main) fail(`${process.cwd()} is not inside a git checkout`);
  let refresh: string[] | undefined;
  let configDir = '';
  try {
    const loaded = loadConfig(repo);
    refresh = loaded.config.app.api?.database?.refresh;
    configDir = loaded.dir;
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
  if (!refresh) fail('app.api.database has no refresh command, so there is nothing to refresh');
  const values = { repo: repoName(main), slice: '', db: '', port: '', web: '' };
  const commandLine = resolveCommand(refresh, configDir).map((part) => fillPlaceholders(part, values));
  say(`refresh: ${commandLine.join(' ')} (in ${main})`);
  const spec = spawnSpec(commandLine);
  const result = spawnSync(spec.file, spec.args, {
    cwd: main,
    stdio: 'inherit',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  if (result.status !== 0) fail(`the refresh failed (exit ${result.status ?? 'none'})`);
  say('the refresh passed. New slice databases start from it; databases that exist keep their data');
  return 0;
}
