// What a finished slice leaves running or holding: its server, its API and its database.
import { rmSync } from 'node:fs';

import { ConfigError, loadConfig, type LoadedConfig } from '../config.ts';
import { exists, readLine, writeText } from '../files.ts';
import { NAME } from '../name.ts';
import { runningFromFile, stopTree } from '../procs.ts';
import { SliceApiError, dropSliceDatabase, stopSliceApi } from '../slice-api.ts';
import { file } from '../slice.ts';
import { releaseSlot } from '../slots.ts';
import { say, warn } from './common.ts';

// The slice's config, read from its worktree, or from the main checkout once the worktree is gone.
export function sliceConfig(dir: string): LoadedConfig | undefined {
  for (const where of [readLine(file(dir, 'worktree')), readLine(file(dir, 'main'))]) {
    if (!where || !exists(where)) continue;
    try {
      return loadConfig(where);
    } catch (error) {
      if (error instanceof ConfigError) return undefined;
      throw error;
    }
  }
  return undefined;
}

// Drops the slice's database. A drop that fails leaves a mark that 'prune' finds.
export function dropDatabaseOf(dir: string, loaded: LoadedConfig | undefined): void {
  const name = readLine(file(dir, 'database'));
  if (!name) return;
  try {
    const dropped = loaded ? dropSliceDatabase(dir, loaded) : undefined;
    if (dropped) {
      say(dropped);
      return;
    }
    warn(`kept the database ${name}: the config cannot be read, so ${NAME} cannot drop it`);
  } catch (error) {
    if (!(error instanceof SliceApiError)) throw error;
    warn(error.message);
  }
  writeText(file(dir, 'database-left'), `${name}\n`);
  warn(`the database ${name} is still there. '${NAME} prune' lists it, and '${NAME} prune --yes' tries the drop again`);
}

// Stops the slice's server and API, drops its database, and deletes the gate's build copy.
export async function clearSlice(dir: string, loaded: LoadedConfig | undefined): Promise<void> {
  const pidFile = file(dir, 'serve.pid');
  if (exists(pidFile)) {
    if (runningFromFile(pidFile)) {
      await stopTree(Number(readLine(pidFile)));
    }
    say('stopped the slice server');
  }
  if (await stopSliceApi(dir)) {
    say('stopped the slice API');
  }
  await releaseSlot(dir);
  for (const name of ['serve.pid', 'serve.port', 'serve.api', 'serve.log', 'api.port']) {
    rmSync(file(dir, name), { force: true });
  }
  dropDatabaseOf(dir, loaded);
  rmSync(file(dir, 'api.env'), { force: true });
  const build = file(dir, 'build');
  if (exists(build)) {
    rmSync(build, { recursive: true, force: true });
    say('deleted the build copy');
  }
}
