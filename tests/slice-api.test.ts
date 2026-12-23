import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { parseConfig } from '../plugin/src/config.ts';
import { databaseName } from '../plugin/src/database.ts';
import { isAllowed } from '../plugin/src/glob.ts';
import { commandWords, isPersonOnly } from '../plugin/src/hook.ts';
import { derivedKind } from '../plugin/src/slice-kind.ts';
import { git, read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

type Json = Record<string, unknown>;

// Listens on PORT (or its first argument), allows the origins in CORS_ORIGIN, and writes the env it
// saw at start to INFO.
const FAKE_SERVER = `import http from 'node:http';
import { writeFileSync } from 'node:fs';
const port = Number(process.argv[2] ?? process.env.PORT);
const keys = ['PORT', 'CORS_ORIGIN', 'VITE_API_URL', 'DATABASE_URL', 'STAGE', 'FROM_MAP'];
writeFileSync(process.env.INFO, JSON.stringify({ cwd: process.cwd(), env: Object.fromEntries(keys.map((key) => [key, process.env[key] ?? ''])) }));
const allowed = (process.env.CORS_ORIGIN ?? '').split(',');
http.createServer((req, res) => {
  const origin = req.headers.origin;
  if (origin && allowed.includes(origin)) res.setHeader('access-control-allow-origin', origin);
  res.writeHead(req.method === 'OPTIONS' ? 204 : 200);
  res.end('ok');
}).listen(port);
`;

// Appends "<label> <cwd> <DATABASE_URL>" to a log, and fails when a file named in FAIL_IF exists.
const STEP = `import { appendFileSync, existsSync } from 'node:fs';
if (process.env.FAIL_IF && existsSync(process.env.FAIL_IF)) process.exit(5);
appendFileSync(process.argv[2], process.argv[3] + ' ' + process.cwd() + ' ' + (process.env.DATABASE_URL ?? '') + '\\n');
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

describe('slice kinds, allow globs and person-only commands', () => {
  it('derives the kind from the In scope paths', () => {
    assert.equal(derivedKind(['server/a.ts', 'server/**'], ['server/**']), 'api');
    assert.equal(derivedKind(['server/a.ts', 'client/b.ts'], ['server/**']), 'full-stack');
    assert.equal(derivedKind(['client/b.ts'], ['server/**']), 'ui');
    assert.equal(derivedKind(['server/a.ts'], []), 'ui');
  });

  it('names a database from the repo and the slice id, without repeating the repo', () => {
    assert.equal(databaseName('shop', 'AB-12'), 'shop_ab_12');
    assert.equal(databaseName('shop', 'shop-12'), 'shop_12');
    assert.equal(databaseName('9lives', 'x'), 'db_9lives_x');
    assert.equal(databaseName('shop', 'x'.repeat(80)).length, 63);
  });

  it('matches allowed globs, and keeps a plain entry to one exact path', () => {
    assert.equal(isAllowed('db/migrations/20261211_x/migration.sql', ['db/migrations/**']), true);
    assert.equal(isAllowed('apps/a/package.json', ['package.json']), false);
    assert.equal(isAllowed('package.json', ['package.json']), true);
  });

  it('reads the kinds of a gate data step, and refuses an unknown kind', () => {
    const parse = (step: Json) => parseConfig(JSON.stringify({ gate: [step] }));
    const gate = parse({ name: 'api tests', run: ['x'], kinds: ['api', 'full-stack'] }).gates.default;
    assert.deepEqual(Array.isArray(gate) ? gate[0]?.kinds : undefined, ['api', 'full-stack']);
    assert.throws(() => parse({ check: 'cleanTree', kinds: ['backend'] }), /kinds must list slice kinds/);
  });

  it('reads no command in the body of a heredoc, but keeps the line that starts it', () => {
    const write = "cat <<'EOF' > slice.md\nRun prisma migrate dev, then jidoka allow 'x'.\nEOF\ngit add slice.md";
    assert.equal(commandWords(write), 'cat <<heredoc > slice.md\ngit add slice.md');
    assert.equal(isPersonOnly(write), false);
    assert.equal(isPersonOnly('cat <<EOF > notes.md && jidoka allow README.md\ntext\nEOF'), true);
    assert.equal(commandWords('cat <<-END\nEND\nls'), 'cat <<heredoc\nls');
  });

  it('treats db refresh as the person\'s command', () => {
    assert.equal(isPersonOnly('jidoka db refresh'), true);
    assert.equal(isPersonOnly('cd /w && jidoka db  refresh'), true);
    assert.equal(isPersonOnly('jidoka db status'), false);
    assert.equal(isPersonOnly('grep "jidoka db refresh" notes.md'), false);
  });
});

describe('the slice API', () => {
  let box: Sandbox;
  let tools: string;
  let steps: string;
  let apiInfo: string;
  let devInfo: string;
  let apiPorts: number[];
  let sharedPort: number;
  let devPort: number;

  beforeEach(async () => {
    box = new Sandbox();
    tools = join(box.root, 'tools');
    steps = join(box.root, 'steps.log');
    apiInfo = join(box.root, 'api-info.json');
    devInfo = join(box.root, 'dev-info.json');
    write(join(tools, 'server.mjs'), FAKE_SERVER);
    write(join(tools, 'step.mjs'), STEP);
    write(join(tools, 'crash.mjs'), "console.log('Error: Cannot find module x');\nconsole.log('The application exited with code 1. Waiting for file changes before restarting...');\nsetInterval(() => {}, 1000);\n");
    apiPorts = [await freePort(), await freePort()];
    sharedPort = await freePort();
    devPort = await freePort();
    box.env = { ...box.env, JIDOKA_API_WAIT: '20', JIDOKA_DEV_WAIT: '20', FAIL_IF: join(box.root, 'FAIL') };
  });

  afterEach(async () => {
    box.jidoka(['serve', '--stop']);
    box.jidoka(['api', 'stop'], { cwd: box.main });
    box.cleanup();
  });

  function stepCommand(label: string): string[] {
    return [process.execPath, join(tools, 'step.mjs'), steps, label];
  }

  function seedStep(label: string): string {
    return JSON.stringify(stepCommand(label));
  }

  function config(overrides: Json = {}, server = 'dev-server'): void {
    const path = join(box.configDir, 'config.json');
    const base = JSON.parse(read(path)) as Json;
    const recipe = [process.execPath, '@recipes/migrate-seed.ts'];
    const app = {
      server,
      dev: { command: [process.execPath, join(tools, 'server.mjs'), '{port}'], ports: [devPort], env: { VITE_API_URL: '{api}', INFO: devInfo } },
      api: {
        url: `http://localhost:${sharedPort}`,
        start: [process.execPath, join(tools, 'server.mjs')],
        env: { PORT: String(sharedPort), INFO: join(box.root, 'shared-info.json'), CORS_ORIGIN: 'http://localhost:1' },
        paths: ['server/**'],
        slice: {
          ports: apiPorts,
          prepare: [stepCommand('migrate')],
          start: [process.execPath, join(tools, 'server.mjs')],
          env: { PORT: '{port}', CORS_ORIGIN: '{web}', INFO: apiInfo, STAGE: 'jidoka-{slice}' },
        },
        database: {
          create: [...recipe, 'create', '--set', 'DATABASE_URL=fake://{db}', '--step', seedStep('create')],
          drop: [...recipe, 'drop', '--set', 'DATABASE_URL=fake://{db}', '--step', seedStep('drop')],
          refresh: [...recipe, 'refresh'],
          env: { FROM_MAP: '{db}' },
        },
        ...overrides,
      },
    };
    write(path, JSON.stringify({ ...base, app }));
    box.acceptConfig();
  }

  function stepLines(): string[] {
    return existsSync(steps) ? read(steps).trim().split(/\r?\n/) : [];
  }

  function startSlice(scope: string[], extra = ''): ReturnType<Sandbox['jidoka']> {
    box.newSlice();
    write(box.sliceFile('slice.md'), `# Slice\n\n${extra}## In scope\n${scope.map((path) => `- \`${path}\``).join('\n')}\n`);
    return box.jidoka(['start']);
  }

  function info(path: string): { cwd: string; env: Record<string, string> } {
    return JSON.parse(read(path)) as { cwd: string; env: Record<string, string> };
  }

  function sameRepo(a: string, b: string): boolean {
    return git(a, 'rev-parse', '--show-toplevel').trim() === git(b, 'rev-parse', '--show-toplevel').trim();
  }

  it('records the kind at start, and a Kind line in slice.md wins', () => {
    config();
    const started = startSlice(['server/routes.ts']);
    assert.equal(started.status, 0, started.stderr);
    assert.match(started.stdout, /slice kind: api \(from the In scope paths\)/);
    assert.match(started.stdout, /an API of this slice's own/);
    assert.equal(read(box.sliceFile('kind')).trim(), 'api');
    write(box.sliceFile('slice.md'), '# Slice\n\n- Kind: full-stack\n\n## In scope\n- `server/routes.ts`\n');
    assert.match(box.jidoka(['start']).stdout, /slice kind: full-stack \(set in slice\.md; the paths say api\)/);
    write(box.sliceFile('slice.md'), '# Slice\n\n- Kind: backend\n\n## In scope\n- `server/routes.ts`\n');
    const refused = box.jidoka(['start']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /Use one of: ui, api, full-stack/);
  });

  it('refuses to start while an API criterion names only the call or only the HTTP-level test', () => {
    config({ httpTests: ['server/http/**/*.http.test.ts'] });
    box.newSlice();
    const start = (cell: string): ReturnType<Sandbox['jidoka']> => {
      const table = `| # | Criterion | Source | Checked by |\n|---|---|---|---|\n| 1 | Saves | issue | ${cell} |\n`;
      write(box.sliceFile('slice.md'), `# Slice\n\n## In scope\n- \`server/**\`\n\n## Acceptance criteria\n\n${table}`);
      return box.jidoka(['start']);
    };
    const callOnly = start('a call to the API');
    assert.equal(callOnly.status, 1);
    assert.match(callOnly.stderr, /criterion 1 .*must also name an HTTP-level test/);
    assert.equal(box.state(), 'planning');
    assert.match(start('`save.http.test.ts`: "saves"').stderr, /must also name the saved call/);
    const both = start('`save.http.test.ts`: "saves", and a call to the API');
    assert.equal(both.status, 0, both.stderr);
  });

  it('serves an api slice with only its own API and database, and done drops the database', () => {
    config();
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 0, served.stderr);
    assert.match(served.stdout, /created the database main_ab_1/);
    assert.match(served.stdout, new RegExp(`slice API on http://localhost:${apiPorts[0]}`));
    assert.equal(existsSync(devInfo), false);
    const api = info(apiInfo);
    assert.ok(sameRepo(api.cwd, box.worktree));
    assert.deepEqual(
      { PORT: api.env.PORT, DATABASE_URL: api.env.DATABASE_URL, STAGE: api.env.STAGE, FROM_MAP: api.env.FROM_MAP, CORS_ORIGIN: api.env.CORS_ORIGIN },
      { PORT: String(apiPorts[0]), DATABASE_URL: 'fake://main_ab_1', STAGE: 'jidoka-ab-1', FROM_MAP: 'main_ab_1', CORS_ORIGIN: '' },
    );
    const [create, migrate] = stepLines();
    assert.match(create ?? '', /^create /);
    assert.ok(sameRepo((create ?? '').split(' ')[1] ?? '', box.main));
    assert.match(migrate ?? '', /^migrate .* fake:\/\/main_ab_1$/);
    assert.ok(sameRepo((migrate ?? '').split(' ')[1] ?? '', box.worktree));
    assert.match(box.jidoka(['serve']).stdout, /already serving \(slice API: http:\/\/localhost:/);
    const done = box.jidoka(['done', 'ab-1']);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /stopped the slice API/);
    assert.match(done.stdout, /dropped the database main_ab_1/);
    assert.match(stepLines().at(-1) ?? '', /^drop .* fake:\/\/main_ab_1$/);
  });

  it('keeps the database across a restart and a stop', () => {
    config();
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    assert.equal(box.jidoka(['serve']).status, 0);
    const restarted = box.jidoka(['serve', '--restart']);
    assert.equal(restarted.status, 0, restarted.stderr);
    assert.match(restarted.stdout, /keeps its database main_ab_1/);
    assert.match(restarted.stdout, new RegExp(`slice API on http://localhost:${apiPorts[0]}`));
    assert.match(box.jidoka(['serve', '--stop']).stdout, /stopped the slice API/);
    assert.equal(stepLines().filter((line) => line.startsWith('create ')).length, 1);
  });

  it('points the dev server of a full-stack slice at the slice API, which accepts its origin', () => {
    config();
    assert.equal(startSlice(['server/routes.ts', 'client/page.ts']).status, 0);
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 0, served.stderr);
    assert.match(served.stdout, new RegExp(`dev server on http://localhost:${devPort} \\(API: http://localhost:${apiPorts[0]}\\)`));
    assert.equal(info(devInfo).env.VITE_API_URL, `http://localhost:${apiPorts[0]}`);
    assert.equal(info(apiInfo).env.CORS_ORIGIN, `http://localhost:${devPort}`);
  });

  it('refuses when the database cannot be made, and starts no API', () => {
    config();
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    write(join(box.root, 'FAIL'), '');
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 1);
    assert.match(served.stderr, /creating the database main_ab_1 failed/);
    assert.match(served.stderr, /db refresh/);
    assert.equal(existsSync(apiInfo), false);
    assert.equal(existsSync(box.sliceFile('database')), false);
  });

  it('marks a database that done cannot drop, and prune drops it later', () => {
    config();
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    assert.equal(box.jidoka(['serve']).status, 0);
    write(join(box.root, 'FAIL'), '');
    const done = box.jidoka(['done', 'ab-1']);
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stderr, /database main_ab_1 is still there/);
    const archive = join(box.home, 'archive');
    const [archived] = readdirSync(archive);
    assert.equal(read(join(archive, archived ?? '', 'database-left')).trim(), 'main_ab_1');
    assert.equal(existsSync(join(archive, archived ?? '', 'api.env')), false);
    assert.match(box.jidoka(['prune'], { cwd: box.main }).stdout, /its database main_ab_1 is still there/);
    write(join(box.root, 'FAIL'), '');
    box.env = { ...box.env, FAIL_IF: join(box.root, 'NO-SUCH-FILE') };
    const pruned = box.jidoka(['prune', '--yes'], { cwd: box.main });
    assert.equal(pruned.status, 0, pruned.stderr);
    assert.match(pruned.stdout, /dropped the database main_ab_1/);
    assert.equal(existsSync(join(archive, archived ?? '', 'database-left')), false);
  });

  it('runs only the gate steps for the slice kind', () => {
    config();
    const path = join(box.configDir, 'config.json');
    const raw = JSON.parse(read(path)) as Json;
    const fails = [process.execPath, '-e', 'process.exit(1)'];
    write(path, JSON.stringify({ ...raw, gate: { fake: [{ name: 'api checks', run: fails, kinds: ['api'] }, { check: 'cleanTree' }] } }));
    box.acceptConfig();
    assert.equal(startSlice(['client/page.ts']).status, 0);
    const ui = box.jidoka(['check']);
    assert.equal(ui.status, 0, ui.stdout + ui.stderr);
    write(box.sliceFile('slice.md'), '# Slice\n\n## In scope\n- `server/routes.ts`\n');
    assert.equal(box.jidoka(['start']).status, 0);
    const api = box.jidoka(['check', '--force']);
    assert.equal(api.status, 2, api.stdout + api.stderr);
    assert.match(api.stdout + api.stderr, /api checks/);
  });

  it('runs a gate step with database set on the slice database, and fails it before serve made one', () => {
    config();
    const path = join(box.configDir, 'config.json');
    const raw = JSON.parse(read(path)) as Json;
    const check = [process.execPath, '-e', "process.exit(String(process.env.DATABASE_URL).startsWith('fake://') ? 0 : 1)"];
    write(path, JSON.stringify({ ...raw, gate: { fake: [{ name: 'schema matches migrations', run: check, kinds: ['api'], database: true }, { check: 'cleanTree' }] } }));
    box.acceptConfig();
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const before = box.jidoka(['check']);
    assert.equal(before.status, 2, before.stdout + before.stderr);
    assert.match(before.stdout + before.stderr, /no database yet\. Run 'jidoka serve' first/);
    assert.equal(box.jidoka(['serve']).status, 0);
    const after = box.jidoka(['check', '--force']);
    assert.equal(after.status, 0, after.stdout + after.stderr);
  });

  it('refuses database on a step that runs no command', () => {
    assert.throws(() => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree', database: true }] })), /database needs a "run" command/);
  });

  it('stops waiting as soon as the log matches failPattern, and shows the end of the log', () => {
    config({ slice: {
      ports: apiPorts,
      start: [process.execPath, join(tools, 'crash.mjs'), '{port}'],
      failPattern: 'exited with code [1-9]',
      readyTimeout: 600,
    } });
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const started = Date.now();
    box.env = { ...box.env, JIDOKA_API_WAIT: '' };
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 1);
    assert.ok(Date.now() - started < 15000, 'serve stopped early');
    assert.match(served.stderr, /its log matches app\.api\.slice\.failPattern \(exited with code \[1-9\]\)/);
    assert.match(served.stderr, /Cannot find module x/);
    assert.equal(existsSync(box.sliceFile('api.pid')), false);
  });

  it('refuses a readyTimeout that is not a whole number of seconds', () => {
    const parse = (readyTimeout: unknown) => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], app: { api: { url: 'http://localhost:1', start: ['x'], paths: ['s/**'], slice: { ports: [1], start: ['x', '{port}'], readyTimeout } } } }));
    assert.throws(() => parse(0), /readyTimeout must be a whole number/);
    assert.equal(parse(90).app.api?.slice?.readyTimeout, 90);
  });

  function requiring(requireEnv: Json[], extra: Json = {}): void {
    config({ slice: {
      ports: apiPorts,
      prepare: [stepCommand('migrate')],
      start: [process.execPath, join(tools, 'server.mjs')],
      env: { PORT: '{port}', CORS_ORIGIN: '{web}', INFO: apiInfo },
      requireEnv,
      ...extra,
    } });
  }

  it('refuses to serve while a required variable is missing or wrong, before it makes a database', () => {
    requiring([{ name: 'QUEUE_URL', matches: '^redis://localhost' }, { name: 'MAIL_KEY' }], { envFiles: ['server.env'] });
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const missing = box.jidoka(['serve']);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /QUEUE_URL is not set in the slice API environment or server\.env \(no such file\)/);
    assert.match(missing.stderr, /MAIL_KEY is not set/);
    write(join(box.worktree, 'server.env'), 'QUEUE_URL=redis://prod.example.com # localhost\nMAIL_KEY="k"\n');
    const wrong = box.jidoka(['serve']);
    assert.equal(wrong.status, 1);
    assert.match(wrong.stderr, /QUEUE_URL does not match \^redis/);
    assert.doesNotMatch(wrong.stderr, /prod\.example|MAIL_KEY/);
    assert.deepEqual(stepLines(), []);
    assert.equal(existsSync(apiInfo), false);
  });

  it('serves when an env file or the shell gives an allowed value, and the shell wins', () => {
    requiring([{ name: 'QUEUE_URL', matches: '^redis://localhost' }], { envFiles: ['server.env'] });
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    write(join(box.worktree, 'server.env'), 'QUEUE_URL=redis://localhost:6379\n');
    const shell = box.jidoka(['serve'], { env: { QUEUE_URL: 'redis://prod.example.com' } });
    assert.equal(shell.status, 1);
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 0, served.stderr);
  });

  it('checks a variable from the database after create and before the migrations, and in db run', () => {
    requiring([{ name: 'DATABASE_URL', matches: '^real://', fromDatabase: true }]);
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const refused = box.jidoka(['serve']);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /DATABASE_URL does not match/);
    assert.deepEqual(stepLines().map((line) => line.split(' ')[0]), ['create']);
    const ran = box.jidoka(['db', 'run', '--', process.execPath, '-e', "console.log('ran')"]);
    assert.equal(ran.status, 1);
    assert.doesNotMatch(ran.stdout, /ran/);
  });

  it('lets db run pass when a required variable holds the web origin, which only serve knows', () => {
    requiring([{ name: 'CORS_ORIGIN', matches: '^http://localhost:' }]);
    assert.equal(startSlice(['server/routes.ts', 'client/page.ts']).status, 0);
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 0, served.stderr);
    const ran = box.jidoka(['db', 'run', '--', process.execPath, '-e', '']);
    assert.equal(ran.status, 0, ran.stderr);
  });

  it('config prints the pattern a required variable must match', () => {
    requiring([{ name: 'QUEUE_URL', matches: '^redis://localhost' }]);
    const shown = JSON.parse(box.jidoka(['config']).stdout) as { app: { api: { slice: { requireEnv: Json[] } } } };
    const printed = new RegExp(String(shown.app.api.slice.requireEnv[0]?.matches));
    assert.equal(printed.test('redis://localhost:6379'), true);
    assert.equal(printed.test('redis://prod.example.com'), false);
  });

  it('refuses a bad requireEnv entry', () => {
    const parse = (requireEnv: unknown) => parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], app: { api: { url: 'http://localhost:1', paths: ['s/**'], slice: { ports: [1], start: ['x', '{port}'], requireEnv } } } }));
    assert.throws(() => parse({ A: 'x' }), /requireEnv must be a list/);
    assert.throws(() => parse([{ matches: 'x' }]), /requireEnv\[0\]\.name must be/);
    assert.throws(() => parse([{ name: 'A', matches: '(' }]), /requireEnv\[0\]\.matches is not a valid regular expression/);
    assert.throws(() => parse([{ name: 'A', match: 'x' }]), /unknown key: match/);
    assert.throws(() => parse([{ name: 'A', fromDatabase: true }]), /app\.api\.database is not set/);
  });

  it('refuses a guarded database command outside db run, and db run points it at the slice database', () => {
    config({ database: {
      create: [process.execPath, '@recipes/migrate-seed.ts', 'create', '--set', 'DATABASE_URL=fake://{db}', '--step', seedStep('create')],
      drop: [process.execPath, '@recipes/migrate-seed.ts', 'drop', '--step', seedStep('drop')],
      guard: ['prisma\\s+(migrate|db)\\b'],
    } });
    assert.equal(startSlice(['server/routes.ts']).status, 0);
    const hook = (command: string): string => {
      const input = JSON.stringify({ session_id: Sandbox.SESSION, cwd: box.worktree, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
      const result = spawnSync(process.execPath, [join('plugin', 'adapters', 'claude-code', 'hook.ts'), 'command'], { input, env: box.env, encoding: 'utf8' });
      return result.stdout;
    };
    assert.match(hook('cd apps/api && pnpm exec prisma migrate dev --name beat'), /"deny".*jidoka db run -- <command>/);
    assert.equal(hook('jidoka db run -- pnpm exec prisma migrate dev --name beat'), '');
    assert.equal(hook('grep -rn "prisma migrate" docs'), '');
    assert.equal(hook('pnpm exec prisma generate'), '');
    assert.equal(hook("cat <<'EOF' > notes.md\nRun prisma migrate dev through db run.\nEOF"), '');

    const printUrl = ['db', 'run', '--', process.execPath, '-e', 'console.log(process.env.DATABASE_URL)'];
    assert.match(box.jidoka(printUrl).stderr, /no database yet\. Run 'jidoka serve' first/);
    const served = box.jidoka(['serve']);
    assert.equal(served.status, 0, served.stdout + served.stderr);
    const ran = box.jidoka(printUrl);
    assert.equal(ran.status, 0, ran.stderr);
    assert.match(ran.stdout, new RegExp(`fake://${databaseName('main', 'ab-1')}`));
  });

  it('runs db refresh in the main checkout', () => {
    config({ database: undefined });
    const path = join(box.configDir, 'config.json');
    const raw = JSON.parse(read(path)) as { app: { api: Json } };
    raw.app.api.database = { create: stepCommand('create'), drop: stepCommand('drop'), refresh: stepCommand('refresh') };
    write(path, JSON.stringify(raw));
    box.acceptConfig();
    const run = box.jidoka(['db', 'refresh'], { cwd: box.worktree });
    assert.equal(run.status, 0, run.stderr);
    const [line] = stepLines();
    assert.match(line ?? '', /^refresh /);
    assert.ok(sameRepo((line ?? '').split(' ')[1] ?? '', box.main));
  });

  it('keeps a ui slice on the shared API, and done stops the shared API when only api slices remain', () => {
    config();
    const second = join(box.root, 'main-ab-2');
    git(box.main, 'worktree', 'add', '-q', '-b', 'feature/ab-2', second, box.base);
    assert.equal(startSlice(['client/page.ts']).status, 0);
    assert.equal(read(box.sliceFile('kind')).trim(), 'ui');
    const created = box.jidoka(['new', 'ab-2', '--gate', 'fake', '--base', box.base, '--session', 's2'], { cwd: second });
    assert.equal(created.status, 0, created.stderr);
    write(join(box.home, 'active', 'ab-2', 'kind'), 'api\n');
    assert.equal(box.jidoka(['api', 'start']).status, 0);
    const done = box.jidoka(['done', 'ab-1']);
    assert.match(done.stdout, /stopped the API that jidoka started/);
  });
});
