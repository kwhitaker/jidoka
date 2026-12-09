import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { GIT_IDENTITY, SRC, git, read, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');

type Run = { status: number; stdout: string; stderr: string };

class InitRepo {
  readonly root = tempDir('jidoka-init-');
  readonly repo = join(this.root, 'proj');
  readonly configHome = join(this.root, 'config');
  readonly userDir = join(this.configHome, 'jidoka', 'projects', 'proj');

  constructor() {
    git(this.root, 'init', '-q', '-b', 'main', 'proj');
    write(join(this.repo, 'README.md'), 'readme\n');
  }

  put(path: string, text: string): void {
    write(join(this.repo, path), text);
  }

  json(path: string, value: unknown): void {
    this.put(path, JSON.stringify(value, null, 2));
  }

  commit(): void {
    git(this.repo, 'add', '-A');
    git(this.repo, 'commit', '-q', '-m', 'Add the files');
  }

  run(args: string[]): Run {
    const run = spawnSync(process.execPath, [CLI, ...args], {
      cwd: this.repo,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_IDENTITY, XDG_CONFIG_HOME: this.configHome },
    });
    return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
  }

  init(...flags: string[]): Run {
    return this.run(['guardrails', 'init', ...flags]);
  }

  config(dir = this.userDir): any {
    return JSON.parse(read(join(dir, 'config.json')));
  }

  draft(name: string, dir = this.userDir): string {
    return read(join(dir, 'guardrails', name));
  }

  hasDraft(name: string, dir = this.userDir): boolean {
    return existsSync(join(dir, 'guardrails', name));
  }

  cleanup(): void {
    removeDir(this.root);
  }
}

function choiceLines(output: string): string[] {
  return output.split('\n').filter((line) => /^\s+\d+\. /.test(line));
}

// The indented lines under a section title of the report.
function section(output: string, title: string): string[] {
  const lines = output.split('\n');
  const start = lines.findIndex((line) => line.startsWith(title));
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !line.startsWith('  '));
  return (end < 0 ? rest : rest.slice(0, end)).map((line) => line.trim());
}

describe('guardrails init', () => {
  let box: InitRepo;

  beforeEach(() => {
    box = new InitRepo();
  });

  afterEach(() => {
    box.cleanup();
  });

  it('drafts for a bare repo at user level, writes nothing into the repo, and leaves doctor refusing', () => {
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    assert.ok(existsSync(join(box.userDir, 'config.json')));
    assert.ok(box.hasDraft('test-facts.md'));
    assert.ok(box.hasDraft('prior-art.md'));
    assert.equal(git(box.repo, 'status', '--porcelain'), '');
    const config = box.config();
    assert.equal(config.guardrails.testFacts, '@config/guardrails/test-facts.md');
    assert.deepEqual(config.guardrails.priorArt, ['@config/guardrails/prior-art.md']);
    for (const name of ['typecheck', 'lint', 'test', 'format']) {
      assert.match(run.stdout, new RegExp(`Name a ${name} command`));
    }
    assert.ok(choiceLines(run.stdout).length >= 4);
    assert.match(box.draft('test-facts.md'), /\{\{\?/);
    const doctor = box.run(['doctor', '--skip-machine']);
    assert.equal(doctor.status, 1, doctor.stdout);
  });

  it('drafts commands, test facts, prior art and stack pages for a bun and Vite-like repo', () => {
    box.json('package.json', {
      name: 'app',
      packageManager: 'bun@1.2.0',
      scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run' },
      dependencies: { react: '^19.0.0', fastify: '^5.0.0' },
      devDependencies: { vitest: '^3.0.0', prettier: '^3.0.0', '@playwright/test': '^1.50.0' },
    });
    box.put('client/App.tsx', "import { useState } from 'react';\nexport const App = () => useState(0);\n");
    box.put('server/main.ts', "import Fastify from 'fastify';\nexport const app = Fastify();\n");
    box.put('.prettierrc.json', '{}\n');
    box.put('bun.lock', '{}\n');
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    const config = box.config();
    assert.deepEqual(config.guardrails.commands.typecheck, ['bun', 'run', 'typecheck']);
    assert.deepEqual(config.guardrails.commands.lint, ['bun', 'run', 'lint']);
    assert.deepEqual(config.guardrails.commands.test, ['bun', 'run', 'test']);
    assert.deepEqual(config.guardrails.commands.format, ['bunx', 'prettier', '--check', '.']);

    const facts = box.draft('test-facts.md');
    assert.match(facts, /\*\*Runner:\*\* vitest \^3\.0\.0/);
    assert.match(facts, /Playwright: `bunx playwright test <file>`/);
    assert.match(facts, /`bun run test`/);
    assert.match(facts, /\{\{\? spec-location:/);

    const priorArt = box.draft('prior-art.md');
    assert.match(priorArt, /\*\*Framework:\*\* react \^19\.0\.0/);
    assert.match(priorArt, /`bun info <name> <field>`/);
    assert.doesNotMatch(priorArt, /\{\{\? (framework|registry|framework-version):/);

    assert.equal(config.guardrails.stack['client/'], '@config/guardrails/stack-client.md');
    assert.equal(config.guardrails.stack['server/'], '@config/guardrails/stack-server.md');
    assert.match(box.draft('stack-client.md'), /- `react`/);
    assert.match(box.draft('stack-server.md'), /- `fastify`/);
    assert.ok(config.paths.guarded.includes('package.json'));
    assert.ok(config.paths.guarded.includes('bun.lock'));
    assert.equal(config.testRunner, 'vitest');
    assert.ok(Array.isArray(config.gate));
  });

  it('lists a decision record as an open choice instead of drafting a stack page', () => {
    box.json('package.json', { name: 'app', dependencies: { react: '^19.0.0' } });
    box.put('client/App.tsx', "import { useState } from 'react';\nexport const App = () => useState(0);\n");
    box.put('adr/README.md', '# Decisions\n');
    box.put('adr/01-ui.md', '# Enforce the UI stack\n\nThe `client/` folder is built with react.\n');
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    const config = box.config();
    assert.equal(box.hasDraft('stack-client.md'), false);
    assert.equal(config.guardrails.stack, undefined);
    assert.match(run.stdout, /Map `client\/` in guardrails\.stack to the records[^\n]*adr\/01-ui\.md/);
    assert.equal(config.guardrails.decisionRecords, 'adr/README.md');
    assert.equal(config.guardrails.enforcement, 'adr/01-ui.md');
  });

  it('does not set enforcement when no record title mentions it', () => {
    box.put('adr/README.md', '# Decisions\n');
    box.put('adr/01-ui.md', '# Choose a UI library\n');
    box.commit();
    assert.equal(box.init().status, 0);
    const config = box.config();
    assert.equal(config.guardrails.decisionRecords, 'adr/README.md');
    assert.equal(config.guardrails.enforcement, undefined);
  });

  it('points priorArt and testing at the rule files the repo already has', () => {
    box.put('CLAUDE.md', '# Project\n\n## Prior art\n\nSearch first.\n');
    box.put('.claude/skills/testing/SKILL.md', '# Testing\n\nWrite specs.\n');
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    const config = box.config();
    assert.deepEqual(config.guardrails.priorArt, ['CLAUDE.md']);
    assert.deepEqual(config.guardrails.testing, ['.claude/skills/testing/SKILL.md']);
    assert.equal(box.hasDraft('prior-art.md'), false);
    assert.ok(box.hasDraft('test-facts.md'));
  });

  it('does not take plans or specs for testing rules', () => {
    box.put('.cursor/rules/testing-standards.mdc', '# Testing\n\nWrite specs.\n');
    box.put('docs/plans/2026-01-01-search-test-plan.md', '# Test plan\n\nSteps.\n');
    box.put('docs/specs/test-matrix.md', '# Test matrix\n');
    box.put('docs/notes/testing-ideas.md', '# Ideas\n');
    box.commit();
    assert.equal(box.init().status, 0);
    assert.deepEqual(box.config().guardrails.testing, ['.cursor/rules/testing-standards.mdc']);
  });

  it('finds an ESLint suppression baseline with a longer name', () => {
    box.json('eslint-design-system-suppressions.json', { 'src/a.ts': { 'some-rule': { count: 1 } } });
    box.commit();
    assert.equal(box.init().status, 0);
    assert.equal(box.config().guardrails.suppressions, 'eslint-design-system-suppressions.json');
  });

  it('asks whether the app needs a login, and how to switch the capture variants', () => {
    box.commit();
    const choices = choiceLines(box.init().stdout).join('\n');
    assert.match(choices, /needs a login/);
    assert.match(choices, /app\.login/);
    assert.match(choices, /never in the repo/);
    assert.match(choices, /app\.captures/);
    assert.match(choices, /app\.howTo/);
  });

  it('names the variants of app.captures and drops the login choice when app.login is set', () => {
    write(
      join(box.userDir, 'config.json'),
      JSON.stringify({ app: { login: ['login.mjs'], captures: [{ theme: 'dark', locale: 'en' }, { theme: 'light' }] } }),
    );
    box.commit();
    const choices = choiceLines(box.init().stdout).join('\n');
    assert.doesNotMatch(choices, /needs a login/);
    assert.match(choices, /app\.howTo how to switch each capture variant \(theme, locale\)/);
  });

  it('asks nothing about the app when app.login and app.howTo are set', () => {
    write(join(box.userDir, 'config.json'), JSON.stringify({ app: { login: ['login.mjs'], howTo: 'Settings, Theme.' } }));
    box.commit();
    const choices = choiceLines(box.init().stdout).join('\n');
    assert.doesNotMatch(choices, /app\.login|app\.howTo/);
  });

  it('keeps an existing config key and an existing draft file', () => {
    box.commit();
    write(
      join(box.userDir, 'config.json'),
      JSON.stringify({ guardrails: { commands: { lint: ['make', 'lint'] } } }),
    );
    write(join(box.userDir, 'guardrails', 'test-facts.md'), 'Custom facts.\n');
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(box.config().guardrails.commands.lint, ['make', 'lint']);
    assert.equal(box.draft('test-facts.md'), 'Custom facts.\n');
    const kept = join(box.userDir, 'guardrails', 'test-facts.md');
    assert.deepEqual(section(run.stdout, 'Kept'), [kept]);
    assert.ok(!section(run.stdout, 'Wrote:').some((line) => line.endsWith('test-facts.md')));
  });

  it('writes to .jidoka in the repo with --repo and nothing at user level', () => {
    box.commit();
    const run = box.init('--repo');
    assert.equal(run.status, 0, run.stderr);
    const repoDir = join(box.repo, '.jidoka');
    assert.ok(existsSync(join(repoDir, 'config.json')));
    assert.ok(box.hasDraft('test-facts.md', repoDir));
    assert.ok(box.hasDraft('prior-art.md', repoDir));
    assert.equal(existsSync(box.configHome), false);
  });

  it('warns when a repo config is read before the user-level one', () => {
    box.put('.jidoka/config.json', '{}\n');
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /Warnings:/);
    assert.match(run.stdout, /config\.json exists and is read first/);
  });

  it('ignores the npm placeholder test script', () => {
    box.json('package.json', {
      name: 'app',
      scripts: { test: 'echo "Error: no test specified" && exit 1' },
    });
    box.commit();
    const run = box.init();
    assert.equal(run.status, 0, run.stderr);
    assert.equal(box.config().guardrails.commands?.test, undefined);
    assert.match(run.stdout, /Name a test command/);
  });
});
