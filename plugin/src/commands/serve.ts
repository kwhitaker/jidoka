// `serve`: makes the slice's code reachable. With `gate-build` it serves the gate's build on a port,
// with /api forwarded to the API. With `dev-server` it starts the repo's dev server in the worktree
// on the first free port of `app.dev.ports`. A slice whose kind is `api` or `full-stack` also gets an
// API of its own from its worktree, when the config has `app.api.slice`; an `api` slice gets only
// that.
import { isAbsolute, join } from 'node:path';

import { fillPlaceholders } from '../app-config.ts';
import { loadConfig, type LoadedConfig } from '../config.ts';
import { isFile, readLine, writeText } from '../files.ts';
import { NAME, envValue } from '../name.ts';
import { answers, portInUse } from '../net.ts';
import { SRC } from '../paths.ts';
import { runningFromFile } from '../procs.ts';
import { SliceApiError, recordedApiPort, sliceApiRunning, sliceApiUrl, startSliceApi, stopSliceApi } from '../slice-api.ts';
import { kindOf } from '../slice-kind.ts';
import { file } from '../slice.ts';
import { SlotError, releaseSlot, startWatcher, takeSlot } from '../slots.ts';
import { fail, neededSlice, parseOptions, say } from './common.ts';
import { checkCors, choosePort, startServer, stopServer } from './serve-servers.ts';

const DEFAULT_DEV_WAIT_SECONDS = 180;

type Serving = { dir: string; worktree: string; loaded: LoadedConfig; ownApi: boolean; apiPort?: number };

// Starts the slice API when the slice has one. `web` is the origin the API must accept calls from.
async function sliceApi(serving: Serving, web: string): Promise<string | undefined> {
  if (!serving.ownApi) return undefined;
  try {
    return await startSliceApi(serving.dir, serving.worktree, serving.loaded, { web, port: serving.apiPort, say });
  } catch (error) {
    if (error instanceof SliceApiError) fail(error.message);
    throw error;
  }
}

async function serveBuild(serving: Serving, portArg: string | undefined, apiArg: string | undefined): Promise<void> {
  const { dir, worktree, loaded } = serving;
  if (!portArg || !/^\d+$/.test(portArg)) {
    fail(`usage: ${NAME} serve <port> [api origin]`);
  }
  const port = Number(portArg);
  const buildSetting = loaded.config.app.build;
  const build = buildSetting ? (isAbsolute(buildSetting) ? buildSetting : join(worktree, buildSetting)) : file(dir, 'build');
  if (!isFile(join(build, 'index.html'))) {
    fail(`no build at ${build} yet; run '${NAME} check' first`);
  }
  if (await portInUse(port)) {
    fail(`something already answers on port ${port}. Choose another port`);
  }
  const api = (await sliceApi(serving, `http://localhost:${port}`)) ?? apiArg ?? loaded.config.app.api?.url;
  if (api && !(await answers(`${api}/`))) {
    fail(`nothing answers at ${api}. Run '${NAME} api start' first`);
  }
  const command = [process.execPath, join(SRC, 'serve-build.ts'), build, String(port)];
  if (api) command.push(api);
  if (loaded.config.app.login) command.push('--login', JSON.stringify(loaded.config.app.login));
  await startServer(dir, command, port, { cwd: worktree, waitSeconds: 10 });
  if (apiArg) writeText(file(dir, 'serve.api'), `${apiArg}\n`);
  say(`serving on http://localhost:${port}${api ? ` (API: ${api})` : ''}`);
}

async function serveDev(serving: Serving, portArg: string | undefined): Promise<void> {
  const { dir, worktree, loaded } = serving;
  const dev = loaded.config.app.dev;
  if (!dev) fail('app.server is "dev-server", but the config has no app.dev');
  const port = await choosePort(dev, portArg);
  const api = (await sliceApi(serving, `http://localhost:${port}`)) ?? loaded.config.app.api?.url;
  if (api) await checkCors(api, port);
  const values = { port: String(port), api: api ?? '' };
  const command = dev.command.map((part) => fillPlaceholders(part, values));
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(dev.env)) env[key] = fillPlaceholders(value, values);
  const cwd = dev.cwd ? join(worktree, dev.cwd) : worktree;
  const waitSeconds = Number(envValue('DEV_WAIT')) || DEFAULT_DEV_WAIT_SECONDS;
  await startServer(dir, command, port, { cwd, env, waitSeconds });
  say(`dev server on http://localhost:${port}${api ? ` (API: ${api})` : ''}`);
}

// A slice takes a slot before its servers start, and gives it back when a start fails, so a slice
// that cannot start holds no slot.
async function withSlot(serving: Serving, start: () => Promise<void>): Promise<void> {
  try {
    await takeSlot(serving.dir, serving.worktree, serving.loaded);
  } catch (error) {
    if (error instanceof SlotError) fail(error.message);
    throw error;
  }
  try {
    await start();
  } catch (error) {
    await stopServer(serving.dir);
    await stopSliceApi(serving.dir);
    await releaseSlot(serving.dir);
    throw error;
  }
  startWatcher(serving.dir);
}

async function stopAll(dir: string): Promise<void> {
  const stopped = await stopServer(dir);
  const apiStopped = await stopSliceApi(dir);
  await releaseSlot(dir);
  if (stopped.running) say(`stopped the server on port ${stopped.port ?? '?'}`);
  if (apiStopped) say(`stopped the slice API on port ${recordedApiPort(dir) ?? '?'}`);
  if (!stopped.running && !apiStopped) say('no server runs for this slice');
}

function alreadyServing(serving: Serving, apiOnly: boolean): boolean {
  const { dir } = serving;
  const server = runningFromFile(file(dir, 'serve.pid'));
  if (apiOnly ? !sliceApiRunning(dir) : !server) return false;
  const where = server ? `http://localhost:${readLine(file(dir, 'serve.port'))}` : '';
  const api = sliceApiUrl(dir);
  say(`already serving${where ? ` on ${where}` : ''}${api ? ` (slice API: ${api})` : ''}. To serve new code, run '${NAME} serve --restart'`);
  return true;
}

export async function serve(args: string[]): Promise<number> {
  const dir = neededSlice();
  const { positional, set } = parseOptions(args, [], ['--stop', '--restart']);
  if (positional.length > 2 || (set.has('--stop') && (set.has('--restart') || positional.length > 0))) {
    fail(`usage: ${NAME} serve [port] [api origin] [--restart] | ${NAME} serve --stop`);
  }
  if (set.has('--stop')) {
    await stopAll(dir);
    return 0;
  }
  const [portArg, apiArg] = positional;
  const worktree = readLine(file(dir, 'worktree'));
  const loaded = loadConfig(worktree);
  const kind = kindOf(dir);
  const serving: Serving = { dir, worktree, loaded, ownApi: kind !== 'ui' && loaded.config.app.api?.slice !== undefined };
  const apiOnly = kind === 'api' && serving.ownApi;
  let port: string | undefined = portArg;
  let api: string | undefined = apiArg;
  if (set.has('--restart')) {
    const previous = await stopServer(dir);
    await stopSliceApi(dir);
    port ??= previous.port;
    api ??= previous.api;
    serving.apiPort = recordedApiPort(dir);
  } else if (alreadyServing(serving, apiOnly)) {
    return 0;
  }
  if (loaded.config.app.server === 'developer' && !serving.ownApi) {
    fail(`app.server is "developer": the person runs the dev server. Open ${loaded.config.app.url ?? 'the app URL'}`);
  }
  await withSlot(serving, async () => {
    if (apiOnly) {
      await sliceApi(serving, '');
    } else if (loaded.config.app.server === 'developer') {
      const own = await sliceApi(serving, loaded.config.app.url ?? '');
      say(`app.server is "developer": the person's dev server must run from ${worktree} and call ${own ?? 'the slice API'} to show this slice`);
    } else if (loaded.config.app.server === 'dev-server') {
      await serveDev(serving, port);
    } else {
      await serveBuild(serving, port, api);
    }
  });
  return 0;
}
