// The slice's web server: start it on a port, wait until it answers, and stop it again.
import { rmSync } from 'node:fs';

import type { DevConfig } from '../app-config.ts';
import { readLine, readText, writeText } from '../files.ts';
import { NAME } from '../name.ts';
import { answers, corsAllows, portInUse } from '../net.ts';
import { isRunning, runningFromFile, startDetached, stopTree } from '../procs.ts';
import { file } from '../slice.ts';
import { fail, warn } from './common.ts';

const PORT_FREE_WAIT_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// Starts the server, waits until the port answers, and records it for `status` and `done`.
export async function startServer(dir: string, command: string[], port: number, options: { cwd: string; env?: NodeJS.ProcessEnv; waitSeconds: number }): Promise<void> {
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

export async function choosePort(dev: DevConfig, portArg: string | undefined): Promise<number> {
  if (portArg !== undefined) {
    if (!/^\d+$/.test(portArg)) fail(`usage: ${NAME} serve [port]`);
    const port = Number(portArg);
    if (await portInUse(port)) fail(`something already uses port ${port}. Choose another port`);
    return port;
  }
  for (const port of dev.ports) {
    if (!(await portInUse(port))) return port;
  }
  fail(`every port in app.dev.ports is in use (${dev.ports.join(', ')}). Ask the person to free one, or add ports to the config`);
}

// The browser calls the API from the dev server's origin, so the API must accept that origin.
export async function checkCors(apiUrl: string, port: number): Promise<void> {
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

export type Stopped = { running: boolean; port?: string; api?: string };

// Stops the slice's server and forgets it. Returns the port and API origin it was started with, also
// when its process had already ended, and waits until that port is free.
export async function stopServer(dir: string): Promise<Stopped> {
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
    while (Date.now() < until && (await portInUse(Number(port)))) {
      await sleep(200);
    }
  }
  return { running, port, api };
}
