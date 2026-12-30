import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { ConfigError, parseConfig } from '../plugin/src/config.ts';
import { stopTree } from '../plugin/src/procs.ts';
import { git, read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

type Json = Record<string, unknown>;

// Listens on PORT (or its first argument), allows the origins in CORS_ORIGIN, and writes what it
// saw at start to INFO.
const FAKE_SERVER = `import http from 'node:http';
import { writeFileSync } from 'node:fs';
const port = Number(process.argv[2] ?? process.env.PORT);
writeFileSync(process.env.INFO, JSON.stringify({ cwd: process.cwd(), cors: process.env.CORS_ORIGIN ?? '', api: process.env.VITE_API_URL ?? '' }));
const allowed = (process.env.CORS_ORIGIN ?? '').split(',');
http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && allowed.includes(origin)) res.setHeader('access-control-allow-origin', origin);
  res.writeHead(req.method === 'OPTIONS' ? 204 : 200);
  res.end('ok');
}).listen(port);
`;

const APPEND_CWD = `import { appendFileSync } from 'node:fs';
appendFileSync(process.argv[2], process.argv[3] + ' ' + process.cwd() + '\\n');
`;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createServer();
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

function listen(port: number, handler: (origin: string | undefined) => string | undefined = () => undefined): Promise<Server> {
  return new Promise((done) => {
    const server = createServer((req, res) => {
      const allow = handler(req.headers.origin);
      if (allow) res.setHeader('access-control-allow-origin', allow);
      res.writeHead(200);
      res.end('ok');
    });
    server.listen(port, () => done(server));
  });
}

// A server in its own process: the test process cannot answer while it waits on a command.
async function serverProcess(script: string, port: number, info: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, [script, String(port)], { env: { ...process.env, INFO: info }, stdio: 'ignore' });
  for (let i = 0; i < 100 && !existsSync(info); i += 1) {
    await new Promise((done) => setTimeout(done, 50));
  }
  await new Promise((done) => setTimeout(done, 200));
  return child;
}

function close(server: Server): Promise<void> {
  return new Promise((done) => {
    server.closeAllConnections();
    server.close(() => done());
  });
}

describe('the app config', () => {
  const parse = (app: Json, extra: Json = {}) => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], app, ...extra }));
  const refuses = (app: Json, pattern: RegExp, extra: Json = {}): void => {
    assert.throws(() => parse(app, extra), (error: unknown) => error instanceof ConfigError && pattern.test(error.message));
  };

  it('reads app.api as a URL or an object', () => {
    assert.deepEqual(parse({ api: 'http://localhost:3000' }).app.api, { url: 'http://localhost:3000', prepare: [], env: {}, paths: [], httpTests: [] });
    const api = parse({ api: { url: 'http://localhost:3000/', start: ['pnpm', 'dev'], prepare: [['a'], ['b']], paths: ['api/**'] } }).app.api;
    assert.equal(api?.url, 'http://localhost:3000');
    assert.deepEqual(api?.prepare, [['a'], ['b']]);
  });

  it('refuses an API without a URL, and a prepare step that is not a command', () => {
    refuses({ api: { start: ['x'] } }, /app\.api\.url/);
    refuses({ api: { url: 'http://x', prepare: ['a'] } }, /app\.api\.prepare\[0\]/);
  });

  it('needs app.dev for the dev-server mode, with ports and a {port} placeholder', () => {
    refuses({ server: 'dev-server' }, /app\.dev must say/);
    refuses({ server: 'dev-server', dev: { command: ['vite'], ports: [] } }, /app\.dev\.ports/);
    refuses({ server: 'dev-server', dev: { command: ['vite'], ports: [4174] } }, /\{port\}/);
    const dev = parse({ server: 'dev-server', dev: { command: ['vite', '--port', '{port}'], ports: [4174, 4175] } }).app.dev;
    assert.deepEqual(dev?.ports, [4174, 4175]);
  });

  it('refuses a copy path outside the repo', () => {
    refuses({}, /copy/, { copy: ['/etc/hosts'] });
    assert.deepEqual(parse({}, { copy: ['apps/web/.env'] }).copy, ['apps/web/.env']);
  });
});

describe('the shared API, setup and the dev server', () => {
  let box: Sandbox;
  let apiPort: number;
  let tools: string;
  let calls: string;
  let apiInfo: string;

  beforeEach(async () => {
    box = new Sandbox();
    apiPort = await freePort();
    tools = join(box.root, 'tools');
    calls = join(box.root, 'calls.log');
    apiInfo = join(box.root, 'api-info.json');
    write(join(tools, 'server.mjs'), FAKE_SERVER);
    write(join(tools, 'append.mjs'), APPEND_CWD);
    box.env = { ...box.env, JIDOKA_API_WAIT: '20', JIDOKA_DEV_WAIT: '20' };
  });

  afterEach(async () => {
    box.jidoka(['api', 'stop'], { cwd: box.main });
    box.cleanup();
  });

  function apiUrl(): string {
    return `http://localhost:${apiPort}`;
  }

  function step(label: string): string[] {
    return [process.execPath, join(tools, 'append.mjs'), calls, label];
  }

  function configure(app: Json, extra: Json = {}): void {
    const path = join(box.configDir, 'config.json');
    const config = JSON.parse(read(path)) as Json;
    write(path, JSON.stringify({ ...config, ...extra, app }));
    box.acceptConfig();
  }

  function apiConfig(overrides: Json = {}): Json {
    return {
      url: apiUrl(),
      check: step('check'),
      prepare: [step('migrate'), step('generate')],
      start: [process.execPath, join(tools, 'server.mjs')],
      env: { PORT: String(apiPort), INFO: apiInfo, CORS_ORIGIN: 'http://localhost:1' },
      ...overrides,
    };
  }

  function callLines(): string[] {
    return existsSync(calls) ? read(calls).trim().split(/\r?\n/) : [];
  }

  describe('api', () => {
    it('checks, prepares in order, and starts the API from the main checkout with its env', () => {
      configure({ api: apiConfig() });
      const started = box.jidoka(['api', 'start']);
      assert.equal(started.status, 0, started.stderr);
      assert.match(started.stdout, /the API answers at/);
      assert.deepEqual(callLines().map((line) => line.split(' ')[0]), ['check', 'migrate', 'generate']);
      const info = JSON.parse(read(apiInfo)) as { cwd: string; cors: string };
      assert.equal(info.cors, 'http://localhost:1');
      assert.equal(git(info.cwd, 'rev-parse', '--show-toplevel').trim(), git(box.main, 'rev-parse', '--show-toplevel').trim());
      assert.match(box.jidoka(['api', 'status']).stdout, /started by jidoka/);
      const stopped = box.jidoka(['api', 'stop']);
      assert.match(stopped.stdout, /stopped the API/);
      assert.match(box.jidoka(['api', 'status']).stdout, /nothing answers/);
    });

    it('refuses to start when the check fails, and runs no prepare step', () => {
      configure({ api: apiConfig({ check: [process.execPath, '-e', "console.log('the database is not local'); process.exit(3)"] }) });
      const started = box.jidoka(['api', 'start']);
      assert.equal(started.status, 1);
      assert.match(started.stderr, /check failed/);
      assert.match(started.stderr, /the database is not local/);
      assert.deepEqual(callLines(), []);
      assert.equal(existsSync(apiInfo), false);
    });

    it('refuses to start when a prepare step fails', () => {
      configure({ api: apiConfig({ prepare: [step('migrate'), [process.execPath, '-e', 'process.exit(2)']] }) });
      const started = box.jidoka(['api', 'start']);
      assert.equal(started.status, 1);
      assert.match(started.stderr, /prepare failed/);
      assert.equal(existsSync(apiInfo), false);
    });

    it('uses an API that already answers, and never stops it', async () => {
      configure({ api: apiConfig() });
      const theirs = await serverProcess(join(tools, 'server.mjs'), apiPort, join(box.root, 'theirs.json'));
      try {
        const started = box.jidoka(['api', 'start']);
        assert.equal(started.status, 0, started.stderr);
        assert.match(started.stdout, /did not start it/);
        assert.deepEqual(callLines(), []);
        assert.match(box.jidoka(['api', 'stop']).stdout, /left alone/);
        assert.match(box.jidoka(['api', 'status']).stdout, /did not start it/);
      } finally {
        theirs.kill();
      }
    });

    it('reports the log when the API ends without answering, and keeps no record', () => {
      configure({ api: apiConfig({ start: [process.execPath, '-e', "console.log('port in use'); process.exit(1)"] }) });
      const started = box.jidoka(['api', 'start']);
      assert.equal(started.status, 1);
      assert.match(started.stderr, /did not answer/);
      assert.match(started.stderr, /port in use/);
      assert.equal(readdirSync(join(box.home, 'api')).some((name) => name.endsWith('.json')), false);
    });

    it('stops waiting as soon as the log matches failPattern, although the process still runs', () => {
      const crashed = "console.log('Exited with error code 134'); setInterval(() => {}, 1000)";
      configure({ api: apiConfig({ start: [process.execPath, '-e', crashed], failPattern: 'Exited with error code' }) });
      box.env = { ...box.env, JIDOKA_API_WAIT: '600' };
      const begun = Date.now();
      const started = box.jidoka(['api', 'start']);
      assert.equal(started.status, 1);
      assert.match(started.stderr, /its log matches app\.api\.failPattern \(Exited with error code\)/);
      assert.ok(Date.now() - begun < 60_000);
      assert.equal(readdirSync(join(box.home, 'api')).some((name) => name.endsWith('.json')), false);
    });

    it('refuses a failPattern that is not a regular expression', () => {
      assert.throws(() => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], app: { api: { url: 'http://x', failPattern: '(' } } })), /app\.api\.failPattern is not a valid/);
    });

    it('stops at done only after the last active slice of the repo', () => {
      configure({ api: apiConfig() });
      box.newSlice();
      const second = join(box.root, 'main-ab-2');
      git(box.main, 'worktree', 'add', '-q', '-b', 'feature/ab-2', second, box.base);
      const created = box.jidoka(['new', 'ab-2', '--gate', 'fake', '--base', box.base, '--session', 's2'], { cwd: second });
      assert.equal(created.status, 0, created.stderr);
      assert.equal(box.jidoka(['api', 'start']).status, 0);
      const first = box.jidoka(['done', 'ab-1']);
      assert.match(first.stdout, /keeps running: 1 other active slice/);
      assert.match(box.jidoka(['api', 'status']).stdout, /started by jidoka/);
      const last = box.jidoka(['done', 'ab-2'], { cwd: second });
      assert.match(last.stdout, /stopped the API/);
    });
  });

  it('start notes In scope paths that are API code', () => {
    configure({ api: apiConfig({ paths: ['server/**'] }) });
    box.newSlice();
    write(box.sliceFile('slice.md'), '# Slice\n\n## In scope\n- `server/routes.ts`\n- `client/a.ts`\n');
    const started = box.jidoka(['start']);
    assert.equal(started.status, 0, started.stderr);
    assert.match(started.stdout, /API code or schema: server\/routes\.ts\./);
  });

  describe('setup', () => {
    beforeEach(() => {
      write(join(box.main, '.gitignore'), '.env\nlocal/\n');
      git(box.main, 'add', '.gitignore');
      git(box.main, 'commit', '-q', '-m', 'Ignore the env file');
      write(join(box.main, '.env'), 'KEY=main\n');
      write(join(box.main, 'local', 'nested.env'), 'NESTED=1\n');
    });

    it('copies the ignored files from the main checkout, then runs the setup commands in the worktree', () => {
      configure({}, { copy: ['.env', 'local/nested.env'], setup: [step('install')] });
      const run = box.jidoka(['setup']);
      assert.equal(run.status, 0, run.stderr);
      assert.equal(read(join(box.worktree, '.env')), 'KEY=main\n');
      assert.equal(read(join(box.worktree, 'local', 'nested.env')), 'NESTED=1\n');
      const [install] = callLines();
      assert.match(install ?? '', /^install /);
      assert.equal(git((install ?? '').slice('install '.length), 'rev-parse', '--show-toplevel').trim(), git(box.worktree, 'rev-parse', '--show-toplevel').trim());
    });

    it('keeps a file the worktree already has', () => {
      configure({}, { copy: ['.env'] });
      write(join(box.worktree, '.env'), 'KEY=worktree\n');
      const run = box.jidoka(['setup']);
      assert.equal(run.status, 0, run.stderr);
      assert.match(run.stdout, /kept \.env/);
      assert.equal(read(join(box.worktree, '.env')), 'KEY=worktree\n');
    });

    it('refuses a file git does not ignore, or that is missing, and copies nothing', () => {
      configure({}, { copy: ['.env', 'README.md', 'local/missing.env'] });
      const run = box.jidoka(['setup']);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /README\.md is not ignored by git/);
      assert.match(run.stderr, /local\/missing\.env does not exist/);
      assert.equal(existsSync(join(box.worktree, '.env')), false);
    });

    it('refuses a copy path outside the repo in the config', () => {
      const path = join(box.configDir, 'config.json');
      write(path, JSON.stringify({ ...(JSON.parse(read(path)) as Json), copy: ['../secret.env'] }));
      const run = box.jidoka(['setup']);
      assert.equal(run.status, 1);
      assert.match(run.stderr, /inside the repo/);
    });
  });

  describe('serve with a dev server per slice', () => {
    let devInfo: string;

    beforeEach(() => {
      devInfo = join(box.root, 'dev-info.json');
    });

    async function devConfig(ports: number[], cors: string): Promise<void> {
      configure({
        server: 'dev-server',
        api: apiConfig({ env: { PORT: String(apiPort), INFO: apiInfo, CORS_ORIGIN: cors } }),
        dev: {
          command: [process.execPath, join(tools, 'server.mjs'), '{port}'],
          ports,
          env: { VITE_API_URL: '{api}', INFO: devInfo },
        },
        login: [process.execPath, '-e', "console.log(JSON.stringify({ token: 'fake' }))"],
      });
    }

    it('starts the dev server in the worktree on the first free port, with the API URL', async () => {
      const [taken, free] = [await freePort(), await freePort()];
      await devConfig([taken, free], `http://localhost:${free}`);
      box.newSlice();
      assert.equal(box.jidoka(['api', 'start']).status, 0);
      const blocker = await listen(taken);
      try {
        const served = box.jidoka(['serve']);
        assert.equal(served.status, 0, served.stderr);
        assert.match(served.stdout, new RegExp(`dev server on http://localhost:${free}`));
        assert.equal(read(box.sliceFile('serve.port')).trim(), String(free));
        const info = JSON.parse(read(devInfo)) as { cwd: string; api: string };
        assert.equal(info.api, apiUrl());
        assert.equal(git(info.cwd, 'rev-parse', '--show-toplevel').trim(), git(box.worktree, 'rev-parse', '--show-toplevel').trim());
        const login = box.jidoka(['login']);
        assert.equal(login.status, 0, login.stderr);
        assert.match(login.stdout, new RegExp(`for http://localhost:${free} `));
        assert.match(box.jidoka(['done', 'ab-1']).stdout, /stopped the slice server/);
      } finally {
        await close(blocker);
      }
    });

    it('restarts the dev server on the same port, and stops it', async () => {
      const port = await freePort();
      await devConfig([port], `http://localhost:${port}`);
      box.newSlice();
      assert.equal(box.jidoka(['api', 'start']).status, 0);
      assert.equal(box.jidoka(['serve']).status, 0);
      const firstPid = read(box.sliceFile('serve.pid')).trim();
      assert.match(box.jidoka(['serve']).stdout, /already serving .* serve --restart/);
      const restarted = box.jidoka(['serve', '--restart']);
      assert.equal(restarted.status, 0, restarted.stderr);
      assert.match(restarted.stdout, new RegExp(`dev server on http://localhost:${port}`));
      assert.notEqual(read(box.sliceFile('serve.pid')).trim(), firstPid);
      const stopped = box.jidoka(['serve', '--stop']);
      assert.match(stopped.stdout, new RegExp(`stopped the server on port ${port}`));
      assert.equal(existsSync(box.sliceFile('serve.pid')), false);
      assert.match(box.jidoka(['serve', '--stop']).stdout, /no server runs/);
    });

    it('restarts on the recorded port when the old server already ended', async () => {
      const port = await freePort();
      await devConfig([await freePort(), port], `http://localhost:${port}`);
      box.newSlice();
      assert.equal(box.jidoka(['api', 'start']).status, 0);
      assert.equal(box.jidoka(['serve', String(port)]).status, 0);
      await stopTree(Number(read(box.sliceFile('serve.pid')).trim()));
      const restarted = box.jidoka(['serve', '--restart']);
      assert.equal(restarted.status, 0, restarted.stderr);
      assert.match(restarted.stdout, new RegExp(`dev server on http://localhost:${port}`));
      box.jidoka(['serve', '--stop']);
    });

    it('refuses when the API does not accept the dev server origin, and starts nothing', async () => {
      const port = await freePort();
      await devConfig([port], 'http://localhost:1');
      box.newSlice();
      assert.equal(box.jidoka(['api', 'start']).status, 0);
      const served = box.jidoka(['serve']);
      assert.equal(served.status, 1);
      assert.match(served.stderr, new RegExp(`does not accept calls from http://localhost:${port}`));
      assert.equal(existsSync(devInfo), false);
    });

    it('refuses when the API does not answer', async () => {
      await devConfig([await freePort()], 'http://localhost:1');
      box.newSlice();
      const served = box.jidoka(['serve']);
      assert.equal(served.status, 1);
      assert.match(served.stderr, /api start/);
    });
  });
});
