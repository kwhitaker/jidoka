// `serve`: makes the slice's code reachable in the browser. With `gate-build` it serves the gate's
// build on a port, with /api forwarded to the API. With `dev-server` it starts the repo's dev server
// in the worktree on the first free port of `app.dev.ports`.
import { rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import { fillPlaceholders, type DevConfig } from '../app-config.ts';
import { loadConfig, type Config } from '../config.ts';
import { isFile, readLine, readText, writeText } from '../files.ts';
import { NAME, envValue } from '../name.ts';
import { answers, corsAllows, portIsFree } from '../net.ts';
import { SRC } from '../paths.ts';
import { isRunning, runningFromFile, startDetached, stopTree } from '../procs.ts';
import { file } from '../slice.ts';
import { fail, neededSlice, parseOptions, say, warn } from './common.ts';

const DEFAULT_DEV_WAIT_SECONDS = 180;
const PORT_FREE_WAIT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function portTaken(port: number): Promise<boolean> {
  return (await answers(`http://localhost:${port}/`)) || !(await portIsFree(port));
}

// Starts the server, waits until the port answers, and records it for `status` and `done`.
async function startServer(dir: string, command: string[], port: number, options: { cwd: string; env?: NodeJS.ProcessEnv; waitSeconds: number }): Promise<void> {
  const log = file(dir, 'serve.log');
  const pid = startDetached(log, command, { cwd: options.cwd, env: options.env });
  writeText(file(dir, 'serve.pid'), `${pid}\n`);
  writeText(file(dir, 'serve.port'), `${port}\n`);
  const started = Date.now();
  while (!(await answers(`http://localhost:${port}/`))) {
    if (!isRunning(pid) || Date.now() - started > options.waitSeconds * 1000) {
      warn(readText(log));
      rmSync(file(dir, 'serve.pid'), { force: true });
      rmSync(file(dir, 'serve.port'), { force: true });
      fail(`the server did not start on port ${port}. Its log: ${log}`);
    }
    await sleep(200);
  }
}

async function serveBuild(dir: string, worktree: string, config: Config, portArg: string | undefined, apiArg: string | undefined): Promise<void> {
  if (!portArg || !/^\d+$/.test(portArg)) {
    fail(`usage: ${NAME} serve <port> [api origin]`);
  }
  const port = Number(portArg);
  const buildSetting = config.app.build;
  const build = buildSetting ? (isAbsolute(buildSetting) ? buildSetting : join(worktree, buildSetting)) : file(dir, 'build');
  if (!isFile(join(build, 'index.html'))) {
    fail(`no build at ${build} yet; run '${NAME} check' first`);
  }
  if (await portTaken(port)) {
    fail(`something already answers on port ${port}. Choose another port`);
  }
  const api = apiArg ?? config.app.api?.url;
  if (api && !(await answers(`${api}/`))) {
    fail(`nothing answers at ${api}. Run '${NAME} api start' first`);
  }
  const command = [process.execPath, join(SRC, 'serve-build.ts'), build, String(port)];
  if (api) command.push(api);
  if (config.app.login) command.push('--login', JSON.stringify(config.app.login));
  await startServer(dir, command, port, { cwd: worktree, waitSeconds: 10 });
  if (apiArg) writeText(file(dir, 'serve.api'), `${apiArg}\n`);
  say(`serving on http://localhost:${port}${api ? ` (API: ${api})` : ''}`);
}

async function choosePort(dev: DevConfig, portArg: string | undefined): Promise<number> {
  if (portArg !== undefined) {
    if (!/^\d+$/.test(portArg)) fail(`usage: ${NAME} serve [port]`);
    const port = Number(portArg);
    if (await portTaken(port)) fail(`something already uses port ${port}. Choose another port`);
    return port;
  }
  for (const port of dev.ports) {
    if (!(await portTaken(port))) return port;
  }
  fail(`every port in app.dev.ports is in use (${dev.ports.join(', ')}). Ask the person to free one, or add ports to the config`);
}

// The browser calls the API from the dev server's origin, so the API must accept that origin.
async function checkCors(apiUrl: string, port: number): Promise<void> {
  const origin = `http://localhost:${port}`;
  const allowed = await corsAllows(apiUrl, origin);
  if (allowed === undefined) {
    fail(`nothing answers at ${apiUrl}. Run '${NAME} api start' first`);
  }
  if (!allowed) {
    fail(
      `the API at ${apiUrl} does not accept calls from ${origin} (CORS), so the app would load without data. ` +
        `An API that ${NAME} starts takes its allowed origins from app.api.env. An API the person started needs ${origin} in its own allowed origins`,
    );
  }
}

async function serveDev(dir: string, worktree: string, config: Config, portArg: string | undefined): Promise<void> {
  const dev = config.app.dev;
  if (!dev) fail('app.server is "dev-server", but the config has no app.dev');
  const port = await choosePort(dev, portArg);
  const api = config.app.api?.url;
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

type Stopped = { running: boolean; port?: string; api?: string };

// Stops the slice's server and forgets it. Returns the port and API origin it was started with, also
// when its process had already ended, and waits until that port is free.
async function stopServer(dir: string): Promise<Stopped> {
  const pidFile = file(dir, 'serve.pid');
  const port = readLine(file(dir, 'serve.port')) || undefined;
  const api = readLine(file(dir, 'serve.api')) || undefined;
  const running = runningFromFile(pidFile);
  if (running) {
    await stopTree(Number(readLine(pidFile)));
  }
  for (const name of ['serve.pid', 'serve.port', 'serve.api']) {
    rmSync(file(dir, name), { force: true });
  }
  if (port) {
    const until = Date.now() + PORT_FREE_WAIT_MS;
    while (Date.now() < until && (await portTaken(Number(port)))) {
      await sleep(200);
    }
  }
  return { running, port, api };
}

export async function serve(args: string[]): Promise<number> {
  const dir = neededSlice();
  const { positional, set } = parseOptions(args, [], ['--stop', '--restart']);
  if (positional.length > 2 || (set.has('--stop') && (set.has('--restart') || positional.length > 0))) {
    fail(`usage: ${NAME} serve [port] [api origin] [--restart] | ${NAME} serve --stop`);
  }
  if (set.has('--stop')) {
    const stopped = await stopServer(dir);
    say(stopped.running ? `stopped the server on port ${stopped.port ?? '?'}` : 'no server runs for this slice');
    return 0;
  }
  const [portArg, apiArg] = positional;
  const worktree = readLine(file(dir, 'worktree'));
  const { config } = loadConfig(worktree);
  let port: string | undefined = portArg;
  let api: string | undefined = apiArg;
  if (set.has('--restart')) {
    const previous = await stopServer(dir);
    port ??= previous.port;
    api ??= previous.api;
  } else if (runningFromFile(file(dir, 'serve.pid'))) {
    say(`already serving on http://localhost:${readLine(file(dir, 'serve.port'))}. To serve new code, run '${NAME} serve --restart'`);
    return 0;
  }
  if (config.app.server === 'developer') {
    fail(`app.server is "developer": the person runs the dev server. Open ${config.app.url ?? 'the app URL'}`);
  }
  if (config.app.server === 'dev-server') {
    await serveDev(dir, worktree, config, port);
  } else {
    await serveBuild(dir, worktree, config, port, api);
  }
  return 0;
}
