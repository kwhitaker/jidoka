import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { claudeCodeCheck, versionAtLeast } from '../plugin/src/doctor/machine.ts';
import type { Row } from '../plugin/src/doctor/rows.ts';
import { GIT_IDENTITY, SRC, fakeCommand, git, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const PASS = [process.execPath, '-e', 'process.exit(0)'];
type ParsedRow = { status: string; what: string; detail: string[] };
type Run = { status: number; out: string; rows: ParsedRow[]; last: string };
type Json = Record<string, unknown>;

function parseRows(out: string): ParsedRow[] {
  const rows: ParsedRow[] = [];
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
  config(overrides: { guardrails?: Json; paths?: Json; app?: Json } = {}): void {
    const config = {
      gate: 'gate.ts',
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


function rowOf(run: Run, id: string): ParsedRow {
  const found = run.rows.find((candidate) => candidate.what === id || candidate.what.startsWith(`${id}:`));
  assert.ok(found, `no row "${id}" in:\n${run.out}`);
  return found;
}

describe('doctor: versionAtLeast', () => {
  const minimum = [2, 1, 287];

  it('accepts the minimum itself', () => {
    assert.equal(versionAtLeast('2.1.287', minimum), true);
  });

  it('refuses a lower patch', () => {
    assert.equal(versionAtLeast('2.1.286', minimum), false);
  });

  it('accepts a higher minor, even with a lower patch', () => {
    assert.equal(versionAtLeast('2.2.0', minimum), true);
  });

  it('accepts a higher major', () => {
    assert.equal(versionAtLeast('3.0.0', minimum), true);
    assert.equal(versionAtLeast('10.0.0', minimum), true);
  });

  it('refuses a lower minor, even with a higher patch', () => {
    assert.equal(versionAtLeast('2.0.999', minimum), false);
  });
});

describe('doctor: the Claude Code row', () => {
  const claudeFile = process.platform === 'win32' ? 'claude.cmd' : 'claude';
  let root: string;
  let saved: string | undefined;

  beforeEach(() => {
    root = tempDir('jidoka-claude-');
    saved = process.env.JIDOKA_CLAUDE;
  });
  afterEach(() => {
    if (saved === undefined) {
      delete process.env.JIDOKA_CLAUDE;
    } else {
      process.env.JIDOKA_CLAUDE = saved;
    }
    removeDir(root);
  });

  function check(printed: string | undefined): Row {
    if (printed !== undefined) {
      fakeCommand(root, 'claude', `process.stdout.write(${JSON.stringify(printed)});\n`);
      process.env.JIDOKA_CLAUDE = join(root, claudeFile);
    } else {
      process.env.JIDOKA_CLAUDE = join(root, 'no-such-claude');
    }
    const rows: Row[] = [];
    claudeCodeCheck((row) => rows.push(row));
    assert.equal(rows.length, 1);
    return rows[0] as Row;
  }

  it('passes with the version when Claude Code is new enough', () => {
    const found = check('2.1.337 (Claude Code)\n');
    assert.equal(found.status, 'ok');
    assert.equal(found.what, 'Claude Code 2.1.337');
  });

  it('misses and names the minimum version when Claude Code is too old', () => {
    const found = check('2.1.200 (Claude Code)\n');
    assert.equal(found.status, 'miss');
    assert.match(found.what, /2\.1\.200/);
    assert.match((found.detail ?? []).join('\n'), /2\.1\.287/);
  });

  it('misses when the command prints no version', () => {
    assert.equal(check('').status, 'miss');
  });

  it('is n/a when the command does not exist', () => {
    const found = check(undefined);
    assert.equal(found.status, 'n/a');
    assert.equal(found.what, 'Claude Code');
  });
});

describe('doctor: the requirements skill row', () => {
  let project: Project;
  let settings: string;

  beforeEach(() => {
    project = new Project();
    settings = join(project.root, 'config', 'jidoka', 'settings.json');
  });
  afterEach(() => {
    project.cleanup();
  });

  function ready(skills: Json | undefined = undefined): void {
    const config = {
      gate: 'gate.ts',
      paths: { guarded: ['package-lock.json'] },
      app: {},
      ...(skills ? { skills } : {}),
      guardrails: {
        commands: { typecheck: PASS, lint: PASS, test: PASS, format: PASS },
        testing: 'generic',
        priorArt: 'generic',
        testFacts: '@config/facts.md',
        stack: { 'src/': '@config/stack.md' },
      },
    };
    write(join(project.configDir, 'config.json'), JSON.stringify(config));
  }

  it('prints a note that tells how to name a skill, and stays ready, when none is named', () => {
    ready();
    const run = project.readiness();
    const found = rowOf(run, 'requirements skill');
    assert.equal(found.status, 'note');
    assert.match(found.detail.join('\n'), /requirements-skill/);
    assert.equal(run.last, 'doctor: ready');
    assert.equal(run.status, 0);
  });

  it('passes with the skill named in the user settings', () => {
    ready();
    write(settings, JSON.stringify({ skills: { requirements: 'x:y' } }));
    const run = project.readiness();
    assert.equal(rowOf(run, 'requirements skill').status, 'ok');
    assert.equal(rowOf(run, 'requirements skill').what, 'requirements skill: x:y');
    assert.equal(run.status, 0);
  });

  it('prefers the skill named in the repo config over the user settings', () => {
    ready({ requirements: 'a:b' });
    write(settings, JSON.stringify({ skills: { requirements: 'x:y' } }));
    const found = rowOf(project.readiness(), 'requirements skill');
    assert.equal(found.status, 'ok');
    assert.equal(found.what, 'requirements skill: a:b');
  });

  it('misses and exits 1 when the settings file is not valid JSON', () => {
    ready();
    write(settings, '{ nope');
    const run = project.readiness();
    assert.equal(rowOf(run, 'settings').status, 'MISS');
    assert.match(rowOf(run, 'settings').detail.join('\n'), /not valid JSON/);
    assert.equal(run.status, 1);
  });
});
