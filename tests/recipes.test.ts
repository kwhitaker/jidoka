import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { PLUGIN, read, removeDir, tempDir, write } from './helpers.ts';

const RECIPES = join(PLUGIN, 'recipes');

// A Postgres server in a JSON file: { dbs: { name: content }, busy: [names], flags: { name: text } }.
// It logs each call's arguments and whether PGPASSWORD was set.
const FAKE_PSQL = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const state = JSON.parse(readFileSync(process.env.FAKE_PG_STATE, 'utf8'));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_PG_LOG, JSON.stringify({ tool: 'psql', args, password: process.env.PGPASSWORD ?? null }) + '\\n');
const url = args[args.indexOf('-d') + 1];
const current = decodeURIComponent(new URL(url).pathname.slice(1));
const save = () => writeFileSync(process.env.FAKE_PG_STATE, JSON.stringify(state));
const fail = (text) => { process.stderr.write('ERROR:  ' + text + '\\n'); process.exit(1); };
if (!args.includes('-c')) {
  state.dbs[current] = readFileSync(0, 'utf8');
  save();
  process.exit(0);
}
const sql = args[args.indexOf('-c') + 1];
let m;
if ((m = /datname = '([^']+)'/.exec(sql))) {
  if (m[1] in state.dbs) process.stdout.write('1\\n');
} else if ((m = /^CREATE DATABASE "([^"]+)" TEMPLATE "([^"]+)"$/.exec(sql))) {
  if (state.busy.includes(m[2])) fail('source database "' + m[2] + '" is being accessed by other users');
  if (!(m[2] in state.dbs)) fail('template database "' + m[2] + '" does not exist');
  if (m[1] in state.dbs) fail('database "' + m[1] + '" already exists');
  state.dbs[m[1]] = state.dbs[m[2]];
} else if ((m = /^CREATE DATABASE "([^"]+)"$/.exec(sql))) {
  state.dbs[m[1]] = '';
} else if ((m = /^DROP DATABASE (?:IF EXISTS )?"([^"]+)"/.exec(sql))) {
  delete state.dbs[m[1]];
  delete state.flags[m[1]];
} else if ((m = /^ALTER DATABASE "([^"]+)" WITH (.*)$/.exec(sql))) {
  state.flags[m[1]] = m[2];
} else {
  fail('unknown statement ' + sql);
}
save();
`;

const FAKE_PG_DUMP = `import { appendFileSync, readFileSync } from 'node:fs';
const state = JSON.parse(readFileSync(process.env.FAKE_PG_STATE, 'utf8'));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_PG_LOG, JSON.stringify({ tool: 'pg_dump', args, password: process.env.PGPASSWORD ?? null }) + '\\n');
const db = decodeURIComponent(new URL(args[args.indexOf('-d') + 1]).pathname.slice(1));
process.stdout.write('dump of ' + state.dbs[db]);
`;

type Run = { status: number; stdout: string; stderr: string };
type PgState = { dbs: Record<string, string>; busy: string[]; flags: Record<string, string> };
type Call = { tool: string; args: string[]; password: string | null };

function recipe(name: string, args: string[], options: { cwd: string; env?: NodeJS.ProcessEnv }): Run {
  const run = spawnSync(process.execPath, [join(RECIPES, `${name}.ts`), ...args], {
    cwd: options.cwd,
    env: options.env ?? process.env,
    encoding: 'utf8',
  });
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

describe('the postgres-template recipe', () => {
  const SECRET = 's3cret-pw';
  const SOURCE = `postgresql://app:${SECRET}@127.0.0.1:5432/shop?schema=public`;
  let root: string;
  let stateFile: string;
  let logFile: string;
  let env: NodeJS.ProcessEnv;
  let tools: string[];

  beforeEach(() => {
    root = tempDir('jidoka-pg-');
    stateFile = join(root, 'state.json');
    logFile = join(root, 'calls.log');
    write(join(root, 'psql.mjs'), FAKE_PSQL);
    write(join(root, 'pg_dump.mjs'), FAKE_PG_DUMP);
    write(join(root, 'apps', 'api', '.env'), `PORT=3000\nDATABASE_URL="${SOURCE}"\n`);
    setState({ dbs: { postgres: '', shop: 'rows of shop' }, busy: [], flags: {} });
    env = { ...process.env, FAKE_PG_STATE: stateFile, FAKE_PG_LOG: logFile, DATABASE_URL: '' };
    tools = [
      '--psql',
      JSON.stringify([process.execPath, join(root, 'psql.mjs')]),
      '--pg-dump',
      JSON.stringify([process.execPath, join(root, 'pg_dump.mjs')]),
    ];
  });

  afterEach(() => removeDir(root));

  function setState(state: PgState): void {
    write(stateFile, JSON.stringify(state));
  }

  function state(): PgState {
    return JSON.parse(read(stateFile)) as PgState;
  }

  function calls(): Call[] {
    return existsSync(logFile) ? read(logFile).trim().split('\n').map((line) => JSON.parse(line) as Call) : [];
  }

  function pg(action: string, ...extra: string[]): Run {
    return recipe('postgres-template', [action, '--url-from', 'apps/api/.env:DATABASE_URL', ...tools, ...extra], { cwd: root, env });
  }

  it('clones an idle source into a template that refuses connections', () => {
    const run = pg('refresh');
    assert.equal(run.status, 0, run.stderr);
    assert.equal(state().dbs.shop_slice_template, 'rows of shop');
    assert.equal(state().flags.shop_slice_template, 'IS_TEMPLATE true ALLOW_CONNECTIONS false');
    assert.equal(calls().some((call) => call.tool === 'pg_dump'), false);
  });

  it('copies a source that has connections with pg_dump', () => {
    setState({ dbs: { postgres: '', shop: 'rows of shop' }, busy: ['shop'], flags: {} });
    const run = pg('refresh');
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stderr, /has connections, so the copy uses pg_dump/);
    assert.equal(state().dbs.shop_slice_template, 'dump of rows of shop');
  });

  it('replaces an old template on refresh', () => {
    setState({ dbs: { postgres: '', shop: 'new rows', shop_slice_template: 'old rows' }, busy: [], flags: { shop_slice_template: 'IS_TEMPLATE true' } });
    assert.equal(pg('refresh').status, 0);
    assert.equal(state().dbs.shop_slice_template, 'new rows');
    const statements = calls().map((call) => call.args[call.args.indexOf('-c') + 1]);
    assert.ok(statements.indexOf('ALTER DATABASE "shop_slice_template" WITH IS_TEMPLATE false') < statements.indexOf('DROP DATABASE "shop_slice_template" WITH (FORCE)'));
  });

  it('creates a slice database from the template and prints its URL with the same password and query', () => {
    assert.equal(pg('refresh').status, 0);
    const run = pg('create', '--db', 'shop_ab_1');
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, `DATABASE_URL=postgresql://app:${SECRET}@127.0.0.1:5432/shop_ab_1?schema=public\n`);
    assert.equal(state().dbs.shop_ab_1, 'rows of shop');
  });

  it('prints another key with --print', () => {
    assert.equal(pg('refresh').status, 0);
    assert.match(pg('create', '--db', 'shop_ab_1', '--print', 'SLICE_DB').stdout, /^SLICE_DB=postgresql:/);
  });

  it('prints the libpq variables with --libpq, so psql needs no URL', () => {
    assert.equal(pg('refresh').status, 0);
    const run = pg('create', '--db', 'shop_ab_1', '--libpq');
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split('\n').slice(1), ['PGHOST=127.0.0.1', 'PGPORT=5432', 'PGUSER=app', 'PGDATABASE=shop_ab_1', `PGPASSWORD=${SECRET}`]);
  });

  it('passes the password only in PGPASSWORD, and never a query string to psql', () => {
    assert.equal(pg('refresh').status, 0);
    assert.equal(pg('create', '--db', 'shop_ab_1').status, 0);
    for (const call of calls()) {
      assert.equal(call.password, SECRET);
      assert.equal(call.args.some((arg) => arg.includes(SECRET)), false, call.args.join(' '));
      assert.equal(call.args.some((arg) => arg.includes('schema=')), false, call.args.join(' '));
    }
  });

  it('refuses a create without a template, with exit 3 and no database', () => {
    const run = pg('create', '--db', 'shop_ab_1');
    assert.equal(run.status, 3);
    assert.match(run.stderr, /template shop_slice_template does not exist/);
    assert.equal('shop_ab_1' in state().dbs, false);
  });

  it('refuses a create when the database already exists', () => {
    assert.equal(pg('refresh').status, 0);
    assert.equal(pg('create', '--db', 'shop_ab_1').status, 0);
    const again = pg('create', '--db', 'shop_ab_1');
    assert.equal(again.status, 1);
    assert.match(again.stderr, /already exists/);
  });

  it('drops a slice database, and refuses to drop the source', () => {
    assert.equal(pg('refresh').status, 0);
    assert.equal(pg('create', '--db', 'shop_ab_1').status, 0);
    assert.equal(pg('drop', '--db', 'shop_ab_1').status, 0);
    assert.equal('shop_ab_1' in state().dbs, false);
    const source = pg('drop', '--db', 'shop');
    assert.equal(source.status, 1);
    assert.match(source.stderr, /it is the source database/);
    assert.equal(state().dbs.shop, 'rows of shop');
  });

  it('hides the password in an error from psql', () => {
    write(join(root, 'failing.mjs'), `console.error('bad login for ${SECRET}'); process.exit(2);\n`);
    const failing = [process.execPath, join(root, 'failing.mjs')];
    const run = recipe('postgres-template', ['create', '--db', 'x', '--url', SOURCE, '--psql', JSON.stringify(failing)], { cwd: root, env });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /bad login for \*\*\*/);
    assert.equal(run.stderr.includes(SECRET), false);
  });

  it('refuses a URL that is not Postgres, and a missing key', () => {
    assert.match(recipe('postgres-template', ['drop', '--db', 'x', '--url', 'mysql://h/db'], { cwd: root, env }).stderr, /not a postgres URL/);
    assert.match(recipe('postgres-template', ['drop', '--db', 'x', '--url-from', 'apps/api/.env:MISSING'], { cwd: root, env }).stderr, /has no MISSING/);
    assert.equal(recipe('postgres-template', ['move'], { cwd: root, env }).status, 2);
  });
});

describe('the copy recipe', () => {
  let root: string;
  let dir: string;

  beforeEach(() => {
    root = tempDir('jidoka-copy-');
    dir = join(root, 'copies');
    write(join(root, 'data', 'app.db'), 'main data');
    write(join(root, 'data', 'app.db-wal'), 'wal');
  });

  afterEach(() => removeDir(root));

  function copy(action: string, ...extra: string[]): Run {
    return recipe('copy', [action, '--source', 'data/app.db', '--dir', dir, ...extra], { cwd: root });
  }

  it('refreshes the template, creates a copy with its side files, prints its URL, and drops it', () => {
    assert.equal(copy('refresh').status, 0);
    assert.equal(read(join(dir, 'template.db')), 'main data');
    const created = copy('create', '--db', 'app_ab_1', '--print', 'DATABASE_URL', '--value', 'file:{path}');
    assert.equal(created.status, 0, created.stderr);
    const path = join(dir, 'app_ab_1.db');
    assert.equal(created.stdout, `DATABASE_URL=file:${path}\n`);
    assert.equal(read(path), 'main data');
    assert.equal(read(`${path}-wal`), 'wal');
    assert.equal(copy('drop', '--db', 'app_ab_1').status, 0);
    assert.equal(existsSync(path), false);
    assert.equal(existsSync(`${path}-wal`), false);
  });

  it('copies a folder', () => {
    write(join(root, 'store', 'a.json'), '{}');
    const run = recipe('copy', ['refresh', '--source', 'store', '--dir', dir], { cwd: root });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(recipe('copy', ['create', '--source', 'store', '--dir', dir, '--db', 's1'], { cwd: root }).status, 0);
    assert.equal(read(join(dir, 's1', 'a.json')), '{}');
  });

  it('refuses a create without a template, and a name with a path in it', () => {
    assert.equal(copy('create', '--db', 'app_ab_1').status, 3);
    assert.equal(copy('refresh').status, 0);
    assert.equal(copy('create', '--db', '../escape').status, 2);
  });
});

describe('the migrate-seed recipe', () => {
  let root: string;

  beforeEach(() => {
    root = tempDir('jidoka-seed-');
  });

  afterEach(() => removeDir(root));

  function step(label: string): string {
    const script = `require('node:fs').appendFileSync('steps.log', '${label} ' + process.env.DATABASE_URL + '\\n')`;
    return JSON.stringify([process.execPath, '-e', script]);
  }

  it('runs the steps in order with the set values, then prints them', () => {
    const run = recipe('migrate-seed', ['create', '--set', 'DATABASE_URL=sqlite:./shop_ab_1.db', '--step', step('create'), '--step', step('migrate'), '--step', step('seed')], { cwd: root });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, 'DATABASE_URL=sqlite:./shop_ab_1.db\n');
    assert.equal(read(join(root, 'steps.log')), 'create sqlite:./shop_ab_1.db\nmigrate sqlite:./shop_ab_1.db\nseed sqlite:./shop_ab_1.db\n');
  });

  it('stops at the first failing step and prints nothing on stdout', () => {
    const run = recipe('migrate-seed', ['create', '--set', 'A=1', '--step', JSON.stringify([process.execPath, '-e', 'process.exit(4)']), '--step', step('never')], { cwd: root });
    assert.equal(run.status, 1);
    assert.equal(run.stdout, '');
    assert.equal(existsSync(join(root, 'steps.log')), false);
  });

  it('runs the drop steps, and has nothing to refresh', () => {
    assert.equal(recipe('migrate-seed', ['drop', '--step', step('drop')], { cwd: root }).status, 0);
    assert.match(read(join(root, 'steps.log')), /^drop /);
    const refresh = recipe('migrate-seed', ['refresh'], { cwd: root });
    assert.equal(refresh.status, 0);
    assert.match(refresh.stderr, /nothing to refresh/);
  });
});
