import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { request as secureRequest } from 'node:https';
import { isAbsolute, join } from 'node:path';

import { loadConfig } from '../config.ts';
import { readLine, readText, isFile, writeText } from '../files.ts';
import { NAME } from '../name.ts';
import { SRC } from '../paths.ts';
import { isRunning, runningFromFile, startDetached } from '../procs.ts';
import { file } from '../slice.ts';
import { fail, neededSlice, say, warn } from './common.ts';

function answers(url: string, timeoutMs = 2000): Promise<boolean> {
  return new Promise((done) => {
    const send = url.startsWith('https:') ? secureRequest : request;
    const req = send(url, { method: 'GET', timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      res.resume();
      done(true);
    });
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
    req.on('error', () => done(false));
    req.end();
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

// Serves the gate's build of the app on a port, with /api forwarded to the API when one is set.
export async function serve(args: string[]): Promise<number> {
  const dir = neededSlice();
  const [port, apiArg] = args;
  if (!port || !/^\d+$/.test(port) || args.length > 2) {
    fail(`usage: ${NAME} serve <port> [api origin]`);
  }
  const worktree = readLine(file(dir, 'worktree'));
  const { config } = loadConfig(worktree);
  const buildSetting = config.app.build;
  const build = buildSetting ? (isAbsolute(buildSetting) ? buildSetting : join(worktree, buildSetting)) : file(dir, 'build');
  if (!isFile(join(build, 'index.html'))) {
    fail(`no build at ${build} yet; run '${NAME} check' first`);
  }
  if (runningFromFile(file(dir, 'serve.pid'))) {
    say(`already serving on http://localhost:${readLine(file(dir, 'serve.port'))}`);
    return 0;
  }
  if (await answers(`http://localhost:${port}/`)) {
    fail(`something already answers on port ${port}. Choose another port`);
  }
  const api = apiArg ?? config.app.api;
  if (api && !(await answers(`${api}/`))) {
    fail(`nothing answers at ${api}. Start the API first`);
  }
  const command = [process.execPath, join(SRC, 'serve-build.ts'), build, port];
  if (api) {
    command.push(api);
  }
  if (config.app.login) {
    command.push('--login', JSON.stringify(config.app.login));
  }
  const log = file(dir, 'serve.log');
  const pid = startDetached(log, command, { cwd: worktree });
  writeText(file(dir, 'serve.pid'), `${pid}\n`);
  writeText(file(dir, 'serve.port'), `${port}\n`);
  for (let n = 0; !(await answers(`http://localhost:${port}/`)); n += 1) {
    if (n > 50 || !isRunning(pid)) {
      warn(readText(log));
      rmSync(file(dir, 'serve.pid'), { force: true });
      rmSync(file(dir, 'serve.port'), { force: true });
      fail(`the server did not start on port ${port}`);
    }
    await sleep(200);
  }
  say(`serving on http://localhost:${port}${api ? ` (API: ${api})` : ''}`);
  return 0;
}
