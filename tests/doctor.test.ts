import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { nodeIsRecent } from '../plugin/src/doctor/machine.ts';
import { GIT_IDENTITY, SRC, fakeCommand, git, removeDir, tempDir, withPath, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const PASS = [process.execPath, '-e', 'process.exit(0)'];
const FAIL = [process.execPath, '-e', "console.log('boom'); process.exit(3)"];
const LOGIN_OK = [process.execPath, '-e', "console.log(JSON.stringify({ auth_token: 'secret-' + 'token' }))"];
const LOGIN_DOWN = [process.execPath, '-e', "console.error('the API did not answer'); process.exit(3)"];
const WRITE_MARKER = [process.execPath, '-e', "require('fs').writeFileSync('ran.txt', 'ran'); process.exit(1)"];

type Row = { status: string; what: string; detail: string[] };
type Run = { status: number; out: string; rows: Row[]; last: string };
type Json = Record<string, unknown>;

function parseRows(out: string): Row[] {
  const rows: Row[] = [];
  for (const line of out.split(/\r?\n/)) {
    const header = /^(ok|MISS|note|waived|n\/a)\s+(.*)$/.exec(line);
    if (header) {
      rows.push({ status: header[1] ?? '', what: header[2] ?? '', detail: [] });
    } else if (line.startsWith('        ')) {
      rows.at(-1)?.detail.push(line.trim());
    }
  }
  return rows;
}

// A repo with one commit on the base branch, and a private config folder for it.
class Project {
  readonly root = tempDir('jidoka-doctor-');
  readonly repo: string;
  readonly configDir: string;
  readonly env: NodeJS.ProcessEnv;

  constructor(options: { name?: string; branch?: string; configName?: string } = {}) {
    const name = options.name ?? 'proj';
    this.repo = join(this.root, name);
    git(this.root, 'init', '-q', '-b', options.branch ?? 'main', name);
    write(join(this.repo, 'README.md'), 'first\n');
    this.commit('Add the readme');
    const configHome = join(this.root, 'config');
    this.configDir = join(configHome, 'jidoka', 'projects', options.configName ?? name);
    this.env = {
      ...process.env,
      ...GIT_IDENTITY,
      JIDOKA_HOME: join(this.root, 'home'),
      XDG_CONFIG_HOME: configHome,
      JIDOKA_CHROMIUM: '',
      JIDOKA_OPEN_EVIDENCE: '',
      JIDOKA_NOTIFY: '0',
    };
    write(join(this.configDir, 'facts.md'), '# Test facts\n\nTests run with Vitest.\n');
    write(join(this.configDir, 'stack.md'), '# Stack decision\n\nWe use Angular.\n');
  }

  commit(message: string, files: Record<string, string> = {}): void {
    for (const [name, text] of Object.entries(files)) {
      write(join(this.repo, name), text);
    }
    git(this.repo, 'add', '-A');
    git(this.repo, 'commit', '-q', '-m', message);
  }

  // A config that passes every row; each key of `guardrails` replaces the default, and undefined
  // removes it.
  config(overrides: { guardrails?: Json; paths?: Json; app?: Json; copy?: string[]; gate?: unknown } = {}): void {
    const config = {
      ...(overrides.copy ? { copy: overrides.copy } : {}),
      gate: overrides.gate ?? 'gate.ts',
      paths: { guarded: ['package-lock.json'], ...overrides.paths },
      app: overrides.app ?? {},
      guardrails: {
        commands: { typecheck: PASS, lint: PASS, test: PASS, format: PASS },
        testing: 'generic',
        priorArt: 'generic',
        testFacts: '@config/facts.md',
        stack: { 'src/': '@config/stack.md' },
        ...overrides.guardrails,
      },
    };
    write(join(this.configDir, 'config.json'), JSON.stringify(config));
  }

  doctor(args: string[] = [], env: NodeJS.ProcessEnv = {}): Run {
    const run = spawnSync(process.execPath, [CLI, 'doctor', ...args], {
      cwd: this.repo,
      env: { ...this.env, ...env },
      encoding: 'utf8',
    });
    const out = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    const lines = (run.stdout ?? '').split(/\r?\n/).filter((line) => line.trim() !== '');
    return { status: run.status ?? 1, out, rows: parseRows(out), last: lines.at(-1) ?? '' };
  }

  // Doctor without the machine rows.
  readiness(args: string[] = []): Run {
    return this.doctor(['--skip-machine', ...args]);
  }

  cleanup(): void {
    removeDir(this.root);
  }
}

function row(run: Run, id: string): Row {
  const found = run.rows.find((candidate) => candidate.what === id || candidate.what.startsWith(`${id}:`));
  assert.ok(found, `no row "${id}" in:\n${run.out}`);
  return found;
}

function assertRow(run: Run, id: string, status: string): Row {
  const found = row(run, id);
  assert.equal(found.status, status, `row "${id}" is ${found.status}, not ${status}:\n${run.out}`);
  return found;
}

function assertNoMiss(run: Run): void {
  assert.deepEqual(run.rows.filter((candidate) => candidate.status === 'MISS'), [], run.out);
  assert.equal(run.status, 0, run.out);
}

function detailOf(found: Row): string {
  return found.detail.join('\n');
}

describe('doctor: a complete setup', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('is ready and exits 0 when every row passes', () => {
    project.config();
    const run = project.readiness();
    assertNoMiss(run);
    for (const id of ['config', 'base', 'typecheck', 'lint', 'test', 'format', 'suppressions', 'testing rules', 'test facts', 'prior-art rule', 'stack decisions', 'paths that always block']) {
      assertRow(run, id, 'ok');
    }
    assertRow(run, 'login', 'n/a');
    assert.equal(run.last, 'doctor: ready');
    assert.doesNotMatch(run.out, /Waivers used/);
  });

  it('prints the decision-record and enforcement rows as generic notes', () => {
    project.config();
    const run = project.readiness();
    assertRow(run, 'decision-record rules', 'note');
    assertRow(run, 'enforcement ladder', 'note');
    assert.match(row(run, 'decision-record rules').what, /generic/);
  });

  it('checks an own decision-record file and misses when it is unfilled', () => {
    write(join(project.configDir, 'records.md'), '{{? How do we decide?}}\n');
    project.config({ guardrails: { decisionRecords: '@config/records.md' } });
    const run = project.readiness();
    assertRow(run, 'decision-record rules', 'MISS');
    assert.equal(run.status, 1);
  });

  it('says machine checks were skipped', () => {
    project.config();
    assert.match(project.readiness().out, /machine checks skipped/);
  });
});

describe('doctor: config and base', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('misses config and exits 1 when the repo has no config', () => {
    const run = project.readiness();
    const found = assertRow(run, 'config', 'MISS');
    assert.match(detailOf(found), /guardrails init/);
    assert.equal(run.status, 1);
    assert.match(run.last, /^doctor: not ready/);
  });

  it('misses config when the config is not valid JSON', () => {
    write(join(project.configDir, 'config.json'), '{ nope');
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'config', 'MISS')), /not valid JSON/);
    assert.equal(run.status, 1);
  });

  it('misses config when the config has a guardrails error', () => {
    project.config({ guardrails: { testFacts: 'generic' } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'config', 'MISS')), /testFacts has no generic version/);
    assert.equal(run.status, 1);
  });

  it('finds the config by the folder name of a repo with no origin', () => {
    const other = new Project({ name: 'some-folder' });
    other.config();
    assertNoMiss(other.readiness());
    other.cleanup();
  });

  it('finds the config by the repo name in origin', () => {
    const other = new Project({ name: 'checkout', configName: 'widgets' });
    git(other.repo, 'remote', 'add', 'origin', 'https://example.com/acme/widgets.git');
    other.config();
    assertRow(other.readiness(), 'config', 'ok');
    other.cleanup();
  });

  it('uses master when there is no main', () => {
    const other = new Project({ branch: 'master' });
    other.config();
    const run = other.readiness();
    assert.match(row(run, 'base').what, /^base: master /);
    assertNoMiss(run);
    other.cleanup();
  });

  it('uses the branch origin HEAD names', () => {
    const other = new Project({ name: 'checkout', configName: 'widgets', branch: 'trunk' });
    git(other.repo, 'remote', 'add', 'origin', 'https://example.com/acme/widgets.git');
    git(other.repo, 'update-ref', 'refs/remotes/origin/trunk', 'HEAD');
    git(other.repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/trunk');
    other.config();
    const run = other.readiness();
    assert.match(row(run, 'base').what, /^base: trunk /);
    assertNoMiss(run);
    other.cleanup();
  });

  it('misses base when no main, master or origin HEAD exists and none is given', () => {
    const other = new Project({ branch: 'trunk' });
    other.config();
    const run = other.readiness();
    assert.match(detailOf(assertRow(run, 'base', 'MISS')), /pass --base/);
    assert.equal(run.status, 1);
    other.cleanup();
  });

  it('takes the base from --base', () => {
    const other = new Project({ branch: 'trunk' });
    other.config();
    const run = other.readiness(['--base', 'trunk']);
    assert.match(row(run, 'base').what, /^base: trunk /);
    assertNoMiss(run);
    other.cleanup();
  });

  it('misses base when --base is not a commit here', () => {
    project.config();
    const run = project.readiness(['--base', 'no-such-branch']);
    assert.match(detailOf(assertRow(run, 'base', 'MISS')), /no-such-branch is not a commit/);
    assert.equal(run.status, 1);
  });

  it('misses every command row when there is no base', () => {
    project.config();
    const run = project.readiness(['--base', 'no-such-branch']);
    for (const id of ['typecheck', 'lint', 'test', 'format']) {
      assert.match(detailOf(assertRow(run, id, 'MISS')), /no base found/);
    }
  });
});

describe('doctor: the four commands', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  for (const name of ['typecheck', 'lint', 'test', 'format']) {
    const others = Object.fromEntries(['typecheck', 'lint', 'test', 'format'].filter((other) => other !== name).map((other) => [other, PASS]));

    it(`misses ${name} when the config does not name it`, () => {
      project.config({ guardrails: { commands: others } });
      const run = project.readiness();
      assert.match(detailOf(assertRow(run, name, 'MISS')), new RegExp(`guardrails\\.commands\\.${name}`));
      assert.equal(run.status, 1);
    });

    it(`misses ${name} with the tail of its output when it exits non-zero`, () => {
      project.config({ guardrails: { commands: { ...others, [name]: FAIL } } });
      const run = project.readiness();
      const detail = detailOf(assertRow(run, name, 'MISS'));
      assert.match(detail, /exited 3/);
      assert.match(detail, /boom/);
      assert.equal(run.status, 1);
    });

    it(`passes ${name} when it exits 0`, () => {
      project.config({ guardrails: { commands: { ...others, [name]: PASS } } });
      const run = project.readiness();
      assertRow(run, name, 'ok');
      assertNoMiss(run);
    });

    it(`waives ${name} and does not run it`, () => {
      project.config({
        guardrails: {
          commands: { ...others, [name]: WRITE_MARKER },
          waivers: [{ item: name, reason: `${name} is slow here` }],
        },
      });
      const run = project.readiness();
      const found = assertRow(run, name, 'waived');
      assert.match(detailOf(found), new RegExp(`${name} is slow here`));
      assert.equal(existsSync(join(project.repo, 'ran.txt')), false);
      assertNoMiss(run);
    });
  }

  it('shows only the last 20 lines of a failing command', () => {
    const noisy = [process.execPath, '-e', "for (let i = 1; i <= 30; i++) console.log('out-' + String(i).padStart(2, '0')); process.exit(1)"];
    project.config({ guardrails: { commands: { typecheck: PASS, lint: noisy, test: PASS, format: PASS } } });
    const detail = detailOf(assertRow(project.readiness(), 'lint', 'MISS'));
    assert.match(detail, /out-30/);
    assert.match(detail, /out-11/);
    assert.doesNotMatch(detail, /out-10/);
  });

  it('shows the error output of a failing command', () => {
    const failing = [process.execPath, '-e', "console.error('type error in a.ts'); process.exit(2)"];
    project.config({ guardrails: { commands: { typecheck: failing, lint: PASS, test: PASS, format: PASS } } });
    assert.match(detailOf(assertRow(project.readiness(), 'typecheck', 'MISS')), /type error in a\.ts/);
  });

  it('runs the commands in the repo root', () => {
    const where = [process.execPath, '-e', `process.exit(process.cwd().endsWith('proj') ? 0 : 1)`];
    project.config({ guardrails: { commands: { typecheck: where, lint: PASS, test: PASS, format: PASS } } });
    assertRow(project.readiness(), 'typecheck', 'ok');
  });
});

describe('doctor: the gate steps', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  const NEEDS_DB = [process.execPath, '-e', "process.exit(process.env.DATABASE_URL === 'fake://proj_doctor' ? 0 : 4)"];
  const CREATE = [process.execPath, '-e', "console.log('DATABASE_URL=fake://' + process.argv[1]); require('fs').writeFileSync('created.txt', process.argv[1])", '{db}'];
  const DROP = [process.execPath, '-e', "require('fs').writeFileSync('dropped.txt', process.argv[1])", '{db}'];

  function apiWith(database: Json | undefined, prepare: string[][] = []): Json {
    const slice = { ports: [3999], prepare, start: PASS, ready: '/health', env: { PORT: '{port}' } };
    return { api: { url: 'http://localhost:3999', paths: ['api/**'], httpTests: ['api/http/**'], slice, ...(database ? { database } : {}) } };
  }

  it('runs each gate step once on the base, and misses one that fails there', () => {
    project.config({
      gate: [
        { name: 'unit tests', run: PASS },
        { name: 'api types', run: [process.execPath, '-e', 'process.exit(0)', 'types'], kinds: ['api'] },
        { name: 'api lint', run: FAIL, kinds: ['api', 'full-stack'] },
      ],
    });
    const run = project.readiness();
    assert.equal(run.rows.some((found) => found.what.startsWith('gate step unit tests')), false, run.out);
    assertRow(run, 'gate step api types (api slices)', 'ok');
    const detail = detailOf(assertRow(run, 'gate step api lint (api, full-stack slices)', 'MISS'));
    assert.match(detail, /every slice it runs for fails the gate/);
    assert.match(detail, /boom/);
    assert.equal(run.status, 1);
  });

  it('only notes a database step without --database', () => {
    project.config({ gate: [{ name: 'migrations', run: NEEDS_DB, database: true }], app: apiWith({ create: CREATE, drop: DROP }) });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'gate step migrations', 'note')), /doctor --database/);
    assert.equal(existsSync(join(project.repo, 'created.txt')), false);
  });

  it('runs a database step on a scratch database with --database, then drops it', () => {
    project.config({ gate: [{ name: 'migrations', run: NEEDS_DB, database: true }], app: apiWith({ create: CREATE, drop: DROP }) });
    const run = project.readiness(['--database']);
    assertRow(run, 'gate step migrations', 'ok');
    assert.equal(existsSync(join(project.repo, 'created.txt')), true);
    assert.equal(existsSync(join(project.repo, 'dropped.txt')), true);
  });

  it('drops the scratch database when a database step fails', () => {
    project.config({ gate: [{ name: 'migrations', run: FAIL, database: true }], app: apiWith({ create: CREATE, drop: DROP }) });
    assertRow(project.readiness(['--database']), 'gate step migrations', 'MISS');
    assert.equal(existsSync(join(project.repo, 'dropped.txt')), true);
  });

  it('runs the slice prepare on the scratch database before the database steps', () => {
    const prepare = [[process.execPath, '-e', "require('fs').writeFileSync('prepared.txt', process.env.DATABASE_URL)"]];
    const needsPrepare = [process.execPath, '-e', "process.exit(require('fs').existsSync('prepared.txt') ? 0 : 5)"];
    const app = apiWith({ create: CREATE, drop: DROP }, prepare);
    project.config({ gate: [{ name: 'migrations', run: needsPrepare, database: true }], app });
    const run = project.readiness(['--database']);
    assertRow(run, 'slice prepare', 'ok');
    assertRow(run, 'gate step migrations', 'ok');
    assert.equal(readFileSync(join(project.repo, 'prepared.txt'), 'utf8'), 'fake://proj_doctor');
  });

  it('misses the slice prepare when it fails on the scratch database, and skips the database steps', () => {
    const app = apiWith({ create: CREATE, drop: DROP }, [PASS, FAIL]);
    project.config({ gate: [{ name: 'migrations', run: NEEDS_DB, database: true }], app });
    const run = project.readiness(['--database']);
    const detail = detailOf(assertRow(run, 'slice prepare', 'MISS'));
    assert.match(detail, /every new slice database/);
    assert.match(detail, /boom/);
    assert.match(detailOf(assertRow(run, 'gate step migrations', 'MISS')), /slice prepare failed/);
    assert.equal(existsSync(join(project.repo, 'dropped.txt')), true);
    assert.equal(run.status, 1);
  });

  it('runs the slice prepare with --database when no gate step needs a database', () => {
    const app = apiWith({ create: CREATE, drop: DROP }, [PASS]);
    project.config({ app });
    assertRow(project.readiness(['--database']), 'slice prepare', 'ok');
    assert.equal(existsSync(join(project.repo, 'dropped.txt')), true);
  });

  it('only notes the slice prepare without --database', () => {
    const app = apiWith({ create: CREATE, drop: DROP }, [PASS]);
    project.config({ app });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'slice prepare', 'note')), /doctor --database/);
    assert.equal(existsSync(join(project.repo, 'created.txt')), false);
  });

  it('does not run the slice prepare when the config has no database', () => {
    const app = apiWith(undefined, [FAIL]);
    project.config({ app });
    const run = project.readiness(['--database']);
    assert.equal(run.rows.some((found) => found.what.startsWith('slice prepare')), false, run.out);
  });

  function requiring(requireEnv: Json[], database?: Json, prepare: string[][] = []): Json {
    const app = apiWith(database, prepare) as { api: { slice: Json } };
    app.api.slice = { ...app.api.slice, requireEnv, envFiles: ['api.env'] };
    return app;
  }

  it('misses a required slice API variable that is not set or does not match, and shows no value', () => {
    const app = requiring([{ name: 'QUEUE_URL', matches: '^redis://localhost' }, { name: 'PORT', matches: '^3999$' }]);
    project.config({ app });
    assert.match(detailOf(assertRow(project.readiness(), 'slice API environment', 'MISS')), /QUEUE_URL is not set/);
    write(join(project.repo, 'api.env'), 'QUEUE_URL=redis://prod.example.com\n');
    const wrong = project.readiness();
    assert.match(detailOf(assertRow(wrong, 'slice API environment', 'MISS')), /QUEUE_URL does not match/);
    assert.doesNotMatch(wrong.out, /prod\.example/);
    assert.equal(wrong.status, 1);
    write(join(project.repo, 'api.env'), 'QUEUE_URL=redis://localhost:6379\n');
    assertRow(project.readiness(), 'slice API environment', 'ok');
  });

  it('checks a variable from the database only with --database, and before the slice prepare', () => {
    const marker = [process.execPath, '-e', "require('fs').writeFileSync('prepared.txt', 'x')"];
    const entry = (matches: string): Json[] => [{ name: 'DATABASE_URL', matches, fromDatabase: true }];
    project.config({ app: requiring(entry('^real://'), { create: CREATE, drop: DROP }, [marker]) });
    assertRow(project.readiness(), 'slice API environment from the database', 'note');
    const run = project.readiness(['--database']);
    assert.match(detailOf(assertRow(run, 'slice API environment from the database', 'MISS')), /DATABASE_URL does not match/);
    assertRow(run, 'slice prepare', 'MISS');
    assert.equal(existsSync(join(project.repo, 'prepared.txt')), false);
    assert.equal(existsSync(join(project.repo, 'dropped.txt')), true);
    project.config({ app: requiring(entry('^fake://'), { create: CREATE, drop: DROP }) });
    assertRow(project.readiness(['--database']), 'slice API environment from the database', 'ok');
  });

  it('misses a database step when the config has no database', () => {
    project.config({ gate: [{ name: 'migrations', run: NEEDS_DB, database: true }], app: apiWith(undefined) });
    assert.match(detailOf(assertRow(project.readiness(['--database']), 'gate step migrations', 'MISS')), /app\.api\.database is not set/);
  });
});

describe('doctor: the commands need a clean checkout of the base', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
    project.config();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('refuses to run the commands when HEAD is not the base', () => {
    git(project.repo, 'switch', '-q', '-c', 'feature');
    project.commit('Change the readme', { 'README.md': 'second\n' });
    const run = project.readiness(['--base', 'main']);
    for (const id of ['typecheck', 'lint', 'test', 'format']) {
      const detail = detailOf(assertRow(run, id, 'MISS'));
      assert.match(detail, /not at main/);
    }
    assert.equal(run.status, 1);
  });

  it('refuses to run the commands when a tracked file has changes', () => {
    write(join(project.repo, 'README.md'), 'edited\n');
    const run = project.readiness();
    for (const id of ['typecheck', 'lint', 'test', 'format']) {
      assert.match(detailOf(assertRow(run, id, 'MISS')), /changes to tracked files/);
    }
    assert.equal(run.status, 1);
  });

  it('does not run a command when the checkout is not the base', () => {
    project.config({ guardrails: { commands: { typecheck: WRITE_MARKER, lint: PASS, test: PASS, format: PASS } } });
    write(join(project.repo, 'README.md'), 'edited\n');
    project.readiness();
    assert.equal(existsSync(join(project.repo, 'ran.txt')), false);
  });

  it('ignores an untracked file', () => {
    write(join(project.repo, 'scratch.txt'), 'x\n');
    assertNoMiss(project.readiness());
  });

  it('still lets a waived command row pass when the checkout is not the base', () => {
    write(join(project.repo, 'README.md'), 'edited\n');
    project.config({ guardrails: { waivers: [{ item: 'lint', reason: 'lint is waived' }] } });
    const run = project.readiness();
    assertRow(run, 'lint', 'waived');
    assertRow(run, 'test', 'MISS');
  });
});

describe('doctor: suppressions', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('passes when the base has no suppression comments', () => {
    project.config();
    assert.match(row(project.readiness(), 'suppressions').what, /none at the base/);
  });

  it('misses an inline eslint-disable in a .ts file at the base and lists the file', () => {
    project.commit('Add a suppression', { 'src/a.ts': '// eslint-disable-next-line no-console\nconsole.log(1);\n' });
    project.config();
    const run = project.readiness();
    const found = assertRow(run, 'suppressions', 'MISS');
    assert.match(detailOf(found), /1 files? in main have suppression comments/);
    assert.match(detailOf(found), /src\/a\.ts/);
    assert.equal(run.status, 1);
  });

  it('misses a @ts-ignore in a .ts file at the base', () => {
    project.commit('Add a suppression', { 'src/a.ts': '// @ts-ignore\nconst a: number = "x";\n' });
    project.config();
    assertRow(project.readiness(), 'suppressions', 'MISS');
  });

  it('passes when the same text is only in .md, .mdx and .txt files', () => {
    project.commit('Document suppressions', {
      'docs/rules.md': 'Never write // eslint-disable-next-line.\n',
      'docs/page.mdx': 'Avoid @ts-ignore.\n',
      'notes.txt': 'eslint-disable is banned\n',
    });
    project.config();
    assertRow(project.readiness(), 'suppressions', 'ok');
  });

  it('ignores a suppression that is only in the working tree and not at the base', () => {
    write(join(project.repo, 'src/a.ts'), '// eslint-disable-next-line\n');
    project.config();
    assertRow(project.readiness(), 'suppressions', 'ok');
  });

  it('passes with a named baseline that is committed at the base, even with suppressions present', () => {
    project.commit('Add a suppression and its baseline', {
      'src/a.ts': '// eslint-disable-next-line no-console\nconsole.log(1);\n',
      'suppressions.json': '{}\n',
    });
    project.config({ guardrails: { suppressions: 'suppressions.json' } });
    const found = assertRow(project.readiness(), 'suppressions', 'ok');
    assert.match(found.what, /baseline suppressions\.json/);
  });

  it('misses a named baseline that is not committed at the base', () => {
    write(join(project.repo, 'suppressions.json'), '{}\n');
    project.config({ guardrails: { suppressions: 'suppressions.json' } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'suppressions', 'MISS')), /suppressions\.json is not in main/);
    assert.equal(run.status, 1);
  });

  it('waives suppressions with a reason', () => {
    project.commit('Add a suppression', { 'src/a.ts': '// eslint-disable-next-line\n' });
    project.config({ guardrails: { waivers: [{ item: 'suppressions', reason: 'old code, tracked in the backlog' }] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'suppressions', 'waived')), /old code, tracked in the backlog/);
    assertNoMiss(run);
  });
});

type PointerCase = { key: string; id: string; item: string; generic: boolean };

const POINTER_CASES: PointerCase[] = [
  { key: 'testing', id: 'testing rules', item: 'testing', generic: true },
  { key: 'priorArt', id: 'prior-art rule', item: 'priorArt', generic: true },
  { key: 'testFacts', id: 'test facts', item: 'testFacts', generic: false },
];

for (const { key, id, item, generic } of POINTER_CASES) {
  describe(`doctor: ${id}`, () => {
    let project: Project;
    beforeEach(() => {
      project = new Project();
    });
    afterEach(() => {
      project.cleanup();
    });

    function withPointer(value: unknown, extra: Json = {}): Run {
      project.config({ guardrails: { [key]: value, ...extra } });
      return project.readiness();
    }

    it('misses when the config does not set it', () => {
      const run = withPointer(undefined);
      assert.match(detailOf(assertRow(run, id, 'MISS')), new RegExp(`guardrails\\.${key}`));
      assert.equal(run.status, 1);
    });

    if (generic) {
      it('passes when set to "generic"', () => {
        const run = withPointer('generic');
        assert.match(assertRow(run, id, 'ok').what, /generic/);
        assertNoMiss(run);
      });
    } else {
      it('reports "generic" as a config error', () => {
        const run = withPointer('generic');
        assert.match(detailOf(assertRow(run, 'config', 'MISS')), /no generic version/);
        assert.equal(run.status, 1);
      });
    }

    it('misses a file that does not exist', () => {
      const run = withPointer('docs/missing.md');
      assert.match(detailOf(assertRow(run, id, 'MISS')), /docs\/missing\.md does not exist/);
      assert.equal(run.status, 1);
    });

    it('misses an empty file', () => {
      write(join(project.repo, 'docs/empty.md'), '\n');
      assert.match(detailOf(assertRow(withPointer('docs/empty.md'), id, 'MISS')), /docs\/empty\.md is empty/);
    });

    it('misses a file with open markers and says how many', () => {
      write(join(project.repo, 'docs/open.md'), '# Rules\n{{? one}}\n{{? two}}\n');
      const run = withPointer('docs/open.md');
      assert.match(detailOf(assertRow(run, id, 'MISS')), /docs\/open\.md has 2 unanswered questions/);
      assert.equal(run.status, 1);
    });

    it('passes a filled file named from the repo root', () => {
      write(join(project.repo, 'docs/filled.md'), '# Rules\n\nWrite tests first.\n');
      const run = withPointer('docs/filled.md');
      assert.match(assertRow(run, id, 'ok').what, /docs\/filled\.md/);
      assertNoMiss(run);
    });

    it('passes a filled file named with @config/', () => {
      write(join(project.configDir, 'rules.md'), '# Rules\n\nWrite tests first.\n');
      const run = withPointer('@config/rules.md');
      assertRow(run, id, 'ok');
      assertNoMiss(run);
    });

    it('misses an @config/ file that does not exist in the config folder', () => {
      write(join(project.repo, 'rules.md'), '# Rules\n\nWrite tests first.\n');
      assert.match(detailOf(assertRow(withPointer('@config/rules.md'), id, 'MISS')), /@config\/rules\.md does not exist/);
    });

    it('checks each file of a list and reports only the bad ones', () => {
      write(join(project.repo, 'docs/a.md'), '# A\n\nDone.\n');
      write(join(project.repo, 'docs/b.md'), '{{? b}}\n');
      const detail = detailOf(assertRow(withPointer(['docs/a.md', 'docs/b.md']), id, 'MISS'));
      assert.match(detail, /docs\/b\.md has 1 unanswered question/);
      assert.doesNotMatch(detail, /docs\/a\.md/);
    });

    it('waives with a reason, even when the file is unfilled', () => {
      write(join(project.repo, 'docs/open.md'), '{{? one}}\n');
      const run = withPointer('docs/open.md', { waivers: [{ item, reason: `no ${id} yet` }] });
      assert.match(detailOf(assertRow(run, id, 'waived')), new RegExp(`no ${id} yet`));
      assertNoMiss(run);
    });
  });
}

describe('doctor: stack decisions', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('misses when the stack map is empty', () => {
    project.config({ guardrails: { stack: {} } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'stack decisions', 'MISS')), /guardrails\.stack/);
    assert.equal(run.status, 1);
  });

  it('misses a record that still has a marker', () => {
    write(join(project.configDir, 'open-stack.md'), '{{? Which framework?}}\n');
    project.config({ guardrails: { stack: { 'src/': '@config/open-stack.md' } } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'stack decisions', 'MISS')), /open-stack\.md has 1 unanswered question/);
    assert.equal(run.status, 1);
  });

  it('misses a record that does not exist', () => {
    project.config({ guardrails: { stack: { 'src/': 'adr/missing.md' } } });
    assert.match(detailOf(assertRow(project.readiness(), 'stack decisions', 'MISS')), /adr\/missing\.md does not exist/);
  });

  it('misses when only one of several records is unfilled', () => {
    write(join(project.configDir, 'open-stack.md'), '{{? q}}\n');
    project.config({ guardrails: { stack: { 'src/': '@config/stack.md', 'tools/': '@config/open-stack.md' } } });
    assertRow(project.readiness(), 'stack decisions', 'MISS');
  });

  it('passes with a filled record and prints the prefix and the record', () => {
    project.config({ guardrails: { stack: { 'src/': '@config/stack.md', './tools/': ['@config/stack.md'] } } });
    const run = project.readiness();
    const found = assertRow(run, 'stack decisions', 'ok');
    assert.ok(found.detail.includes('src -> @config/stack.md'), run.out);
    assert.ok(found.detail.includes('tools -> @config/stack.md'), run.out);
    assertNoMiss(run);
  });

  it('prints the whole-repo prefix by name', () => {
    project.config({ guardrails: { stack: { '.': '@config/stack.md' } } });
    const found = assertRow(project.readiness(), 'stack decisions', 'ok');
    assert.ok(found.detail.includes('(whole repo) -> @config/stack.md'));
  });

  it('waives with a reason, even with an empty map', () => {
    project.config({ guardrails: { stack: {}, waivers: [{ item: 'stack', reason: 'one folder, one framework' }] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'stack decisions', 'waived')), /one folder, one framework/);
    assertNoMiss(run);
  });
});

describe('doctor: paths that always block', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('misses when paths.guarded lists none', () => {
    project.config({ paths: { guarded: [] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'paths that always block', 'MISS')), /paths\.guarded lists none/);
    assert.equal(run.status, 1);
  });

  it('misses when paths is not set at all', () => {
    project.config({ paths: { guarded: undefined } });
    assertRow(project.readiness(), 'paths that always block', 'MISS');
  });

  it('passes with one guarded path and does not count the config folder the tool adds', () => {
    project.config({ paths: { guarded: ['pnpm-lock.yaml'] } });
    const run = project.readiness();
    assert.equal(assertRow(run, 'paths that always block', 'ok').what, 'paths that always block: 1');
    assertNoMiss(run);
  });

  it('waives with a reason', () => {
    project.config({ paths: { guarded: [] }, guardrails: { waivers: [{ item: 'guarded', reason: 'nothing risky here' }] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'paths that always block', 'waived')), /nothing risky here/);
    assertNoMiss(run);
  });
});

describe('doctor: the stack start', () => {
  let project: Project;

  beforeEach(() => {
    project = new Project();
    project.commit('Ignore the env file', { '.gitignore': '.env\n' });
    write(join(project.repo, '.env'), 'KEY=1\n');
  });

  afterEach(() => {
    project.cleanup();
  });

  it('passes the copy row for an ignored file that exists, and misses a tracked or missing one', () => {
    project.config({ copy: ['.env'] });
    assertRow(project.readiness(), 'copy', 'ok');
    project.config({ copy: ['README.md', 'other.env'] });
    const found = assertRow(project.readiness(), 'copy', 'MISS');
    assert.match(detailOf(found), /README\.md is not ignored/);
  });

  it('runs app.api.check in the checkout and misses when it fails', () => {
    const api = { url: 'http://localhost:1', start: ['api'] };
    project.config({ app: { api: { ...api, check: PASS } } });
    assertRow(project.readiness(), 'api', 'ok');
    project.config({ app: { api: { ...api, check: FAIL } } });
    assert.match(detailOf(assertRow(project.readiness(), 'api', 'MISS')), /boom/);
  });

  it('notes an API without a check, or without a start command', () => {
    project.config({ app: { api: { url: 'http://localhost:1', start: ['api'] } } });
    assertRow(project.readiness(), 'api', 'note');
    project.config({ app: { api: 'http://localhost:1' } });
    assert.match(detailOf(assertRow(project.readiness(), 'api', 'note')), /person starts the API/);
  });

  it('misses app.api.httpTests when the config names API paths, and takes globs or a waiver', () => {
    const api = { url: 'http://localhost:1', paths: ['api/**'] };
    const id = 'HTTP-level tests';
    project.config({ app: { api } });
    assert.match(detailOf(assertRow(project.readiness(), id, 'MISS')), /app\.api\.httpTests/);
    project.config({ app: { api }, guardrails: { waivers: [{ item: 'httpTests', reason: 'the API needs hardware' }] } });
    assert.match(detailOf(assertRow(project.readiness(), id, 'waived')), /needs hardware/);
    project.config({ app: { api: { ...api, httpTests: ['api/http/**'] } } });
    assertRow(project.readiness(), id, 'note');
    project.commit('Add an HTTP test', { 'api/http/a.test.ts': 'x\n' });
    assertRow(project.readiness(), id, 'ok');
    project.config({ app: { api: { url: 'http://localhost:1' } } });
    assert.equal(project.readiness().rows.some((found) => found.what.startsWith(id)), false);
  });

  it('lists the dev server ports', () => {
    project.config({ app: { server: 'dev-server', dev: { command: ['vite', '--port', '{port}'], ports: [4174, 4175] } } });
    assert.match(assertRow(project.readiness(), 'dev server', 'ok').what, /4174, 4175/);
  });
});

describe('doctor: login', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('is n/a when the config has no app.login', () => {
    project.config();
    const run = project.readiness();
    assert.match(assertRow(run, 'login', 'n/a').what, /no app\.login/);
    assertNoMiss(run);
  });

  it('notes a missing app.login when the config has an in-app check', () => {
    for (const app of [{ url: 'http://localhost:5173' }, { captures: [{ theme: 'dark' }] }]) {
      project.config({ app });
      const run = project.readiness();
      const found = assertRow(run, 'login', 'note');
      assert.match(found.what, /in-app check/);
      assertNoMiss(run);
    }
  });

  it('passes when the login command prints login values, and never shows it', () => {
    project.config({ app: { login: LOGIN_OK } });
    const run = project.readiness();
    assert.match(assertRow(run, 'login', 'ok').what, /1 localStorage keys, 0 cookies/);
    assert.doesNotMatch(run.out, /secret-token/);
    assertNoMiss(run);
  });

  it('misses when the login command exits 0 without a JSON object', () => {
    project.config({ app: { login: PASS } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'login', 'MISS')), /JSON object/);
    assert.equal(run.status, 1);
  });

  it('notes a login that fails, since the API may not run during doctor', () => {
    project.config({ app: { login: LOGIN_DOWN } });
    const run = project.readiness();
    const found = assertRow(run, 'login', 'note');
    assert.match(found.what, /could not log in now/);
    const detail = detailOf(found);
    assert.match(detail, /exited 3/);
    assert.match(detail, /the API did not answer/);
    assertNoMiss(run);
  });

  it('misses when the login command cannot start', () => {
    project.config({ app: { login: [join(project.repo, 'no-such-login')] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'login', 'MISS')), /could not start/);
  });

  it('waives a failing login and does not run it', () => {
    project.config({ app: { login: WRITE_MARKER }, guardrails: { waivers: [{ item: 'login', reason: 'no login in this app' }] } });
    const run = project.readiness();
    assert.match(detailOf(assertRow(run, 'login', 'waived')), /no login in this app/);
    assert.equal(existsSync(join(project.repo, 'ran.txt')), false);
    assertNoMiss(run);
  });
});

describe('doctor: waivers used', () => {
  let project: Project;
  beforeEach(() => {
    project = new Project();
  });
  afterEach(() => {
    project.cleanup();
  });

  it('lists each waiver with its reason and counts them in the last line', () => {
    project.config({
      guardrails: {
        stack: {},
        waivers: [
          { item: 'stack', reason: 'one folder, one framework' },
          { item: 'lint', reason: 'lint is slow' },
        ],
      },
    });
    const run = project.readiness();
    assert.match(run.out, /Waivers used:\n {2}stack: one folder, one framework\n {2}lint: lint is slow\n/);
    assert.equal(run.last, 'doctor: ready, with 2 waivers');
    assert.equal(run.status, 0);
  });

  it('uses the singular for one waiver', () => {
    project.config({ guardrails: { waivers: [{ item: 'lint', reason: 'lint is slow' }] } });
    assert.equal(project.readiness().last, 'doctor: ready, with 1 waiver');
  });

  it('prints no waiver block and a plain ready line without waivers', () => {
    project.config();
    const run = project.readiness();
    assert.doesNotMatch(run.out, /Waivers used/);
    assert.equal(run.last, 'doctor: ready');
  });

  it('still refuses with waivers when another row misses', () => {
    project.config({
      paths: { guarded: [] },
      guardrails: { waivers: [{ item: 'lint', reason: 'lint is slow' }] },
    });
    const run = project.readiness();
    assert.match(run.out, /Waivers used:\n {2}lint: lint is slow/);
    assert.match(run.last, /^doctor: not ready/);
    assert.equal(run.status, 1);
  });
});

describe('doctor: nodeIsRecent', () => {
  it('accepts Node 22.18.0', () => {
    assert.equal(nodeIsRecent('22.18.0'), true);
  });

  it('refuses Node 22.17.9', () => {
    assert.equal(nodeIsRecent('22.17.9'), false);
  });

  it('accepts Node 24.0.0', () => {
    assert.equal(nodeIsRecent('24.0.0'), true);
  });

  it('refuses Node 21.99.0', () => {
    assert.equal(nodeIsRecent('21.99.0'), false);
  });

  it('accepts a version with a leading v', () => {
    assert.equal(nodeIsRecent('v22.19.1'), true);
    assert.equal(nodeIsRecent('v20.0.0'), false);
  });
});

const FAKE_NPX_ANSWERS = `process.stdin.once('data', () => {
  process.stdout.write('{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"fake"}}}\\n');
  setTimeout(() => process.exit(0), 50);
});
`;

const FAKE_NPX_FAILS = `process.stderr.write('fake npx cannot start\\n');
process.exit(1);
`;

describe('doctor: machine rows', () => {
  let project: Project;
  let bin: string;

  beforeEach(() => {
    project = new Project();
    project.config();
    bin = join(project.root, 'bin');
  });
  afterEach(() => {
    project.cleanup();
  });

  function machine(npx: string, env: NodeJS.ProcessEnv = {}): Run {
    fakeCommand(bin, 'npx', npx);
    return project.doctor([], withPath(bin, { ...project.env, ...env }));
  }

  it('passes "browser server starts" when the server answers the handshake', () => {
    const run = machine(FAKE_NPX_ANSWERS);
    assertRow(run, 'browser server starts', 'ok');
    assertRow(run, 'git', 'ok');
    assertRow(run, 'npx', 'ok');
    row(run, 'operating system');
    assertRow(run, `Node ${process.version}`, 'ok');
    assertNoMiss(run);
    assert.equal(run.last, 'doctor: ready');
  });

  it('misses "browser server starts" and exits 1 when the server exits at once', () => {
    const run = machine(FAKE_NPX_FAILS);
    const found = assertRow(run, 'browser server starts', 'MISS');
    assert.match(detailOf(found), /fake npx cannot start/);
    assert.equal(run.status, 1);
    assert.match(run.last, /^doctor: not ready/);
  });

  it('misses "browser" when JIDOKA_CHROMIUM is set to a path that is not a file', () => {
    const run = machine(FAKE_NPX_ANSWERS, { JIDOKA_CHROMIUM: join(project.root, 'no-such-chromium') });
    const found = assertRow(run, 'browser', 'MISS');
    assert.match(detailOf(found), /JIDOKA_CHROMIUM is set to .*no-such-chromium/);
    assert.equal(run.status, 1);
  });

  it('accepts JIDOKA_CHROMIUM set to an existing file', () => {
    const chromium = join(project.root, 'chromium');
    write(chromium, 'x');
    const run = machine(FAKE_NPX_ANSWERS, { JIDOKA_CHROMIUM: chromium });
    assert.equal(assertRow(run, 'browser', 'ok').what, `browser: ${chromium}`);
  });

  it('misses a package manager from package.json that is not installed', () => {
    project.commit('Add the manifest', { 'package.json': '{ "name": "x", "packageManager": "zzfake@1.0.0" }\n' });
    const run = machine(FAKE_NPX_ANSWERS);
    const found = assertRow(run, 'zzfake', 'MISS');
    assert.match(detailOf(found), /Install zzfake/);
    assert.equal(run.status, 1);
  });

  it('checks the package manager that the lockfile names when package.json has no field', () => {
    write(join(project.repo, 'zz.lock'), '');
    write(join(project.repo, 'package.json'), '{ "name": "x" }\n');
    const run = machine(FAKE_NPX_ANSWERS);
    assert.equal(run.rows.some((candidate) => candidate.what === 'zzfake'), false);
  });

  it('does not run the machine rows with --skip-machine', () => {
    const run = project.readiness();
    assert.equal(run.rows.some((candidate) => candidate.what === 'git'), false);
    assert.equal(run.rows.some((candidate) => candidate.what.startsWith('browser')), false);
  });
});
