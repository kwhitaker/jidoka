import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';

import { ConfigError, parseConfig } from '../plugin/src/config.ts';
import { loadSettings, opensEvidence, resolvedSkills, resolvedTiers, setSkill, settingsMaxSlices, type Settings } from '../plugin/src/settings.ts';
import { GIT_IDENTITY, PLUGIN, SRC, git, read, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const MINIMAL = { gate: [{ check: 'cleanTree' }] };

function config(extra: Record<string, unknown> = {}) {
  return parseConfig(JSON.stringify({ ...MINIMAL, ...extra }));
}

function refuses(extra: Record<string, unknown>, pattern: RegExp): void {
  assert.throws(() => config(extra), (error: unknown) => error instanceof ConfigError && pattern.test(error.message));
}

describe('settings file', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = tempDir('jidoka-settings-');
    file = join(dir, 'settings.json');
  });
  afterEach(() => removeDir(dir));

  it('gives empty skills and models for a missing file', () => {
    assert.deepEqual(loadSettings(file), { skills: { requirements: undefined, extraReview: undefined }, models: {}, openEvidence: false, maxSlices: undefined, memoryReserve: true });
  });

  it('reads openEvidence, and refuses a value that is not true or false', () => {
    write(file, JSON.stringify({ openEvidence: true }));
    assert.equal(loadSettings(file).openEvidence, true);
    write(file, JSON.stringify({ openEvidence: 'yes' }));
    assert.throws(() => loadSettings(file), (error: unknown) => error instanceof ConfigError && /openEvidence/.test(error.message));
  });

  it('refuses bad JSON and names the file', () => {
    write(file, '{ nope');
    assert.throws(() => loadSettings(file), (error: unknown) => error instanceof ConfigError && error.message.includes(file));
  });

  it('refuses an unknown skill key and names the file', () => {
    write(file, JSON.stringify({ skills: { planning: 'x' } }));
    assert.throws(() => loadSettings(file), (error: unknown) => error instanceof ConfigError && error.message.includes(file) && /planning/.test(error.message));
  });

  it('refuses a model entry with an unknown tier and names the file', () => {
    write(file, JSON.stringify({ models: { 'claude-code': { medium: 'sonnet' } } }));
    assert.throws(() => loadSettings(file), (error: unknown) => error instanceof ConfigError && error.message.includes(file) && /medium/.test(error.message));
  });

  it('setSkill keeps unknown keys and returns the previous value', () => {
    write(file, JSON.stringify({ other: { a: 1 }, skills: { requirements: 'old', extraReview: 'review' } }));
    assert.equal(setSkill('requirements', 'new', file), 'old');
    assert.deepEqual(JSON.parse(read(file)), { other: { a: 1 }, skills: { requirements: 'new', extraReview: 'review' } });
  });

  it('setSkill returns undefined when nothing was set before', () => {
    assert.equal(setSkill('requirements', 'first', file), undefined);
    assert.deepEqual(JSON.parse(read(file)), { skills: { requirements: 'first' } });
  });
});

describe('opening the evidence page', () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.JIDOKA_OPEN_EVIDENCE;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.JIDOKA_OPEN_EVIDENCE;
    else process.env.JIDOKA_OPEN_EVIDENCE = saved;
  });

  it('follows the setting when the environment value is not set', () => {
    delete process.env.JIDOKA_OPEN_EVIDENCE;
    assert.equal(opensEvidence({ openEvidence: false }), false);
    assert.equal(opensEvidence({ openEvidence: true }), true);
  });

  it('lets the environment value win for one session', () => {
    process.env.JIDOKA_OPEN_EVIDENCE = '1';
    assert.equal(opensEvidence({ openEvidence: false }), true);
    process.env.JIDOKA_OPEN_EVIDENCE = '0';
    assert.equal(opensEvidence({ openEvidence: true }), false);
  });
});

describe('the slice limits in the settings', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = tempDir('jidoka-settings-');
    file = join(dir, 'settings.json');
  });
  afterEach(() => removeDir(dir));

  it('reads an exact limit for every repo or by repo, and the reserve switch', () => {
    write(file, JSON.stringify({ maxSlices: 3, memoryReserve: false }));
    const all = loadSettings(file);
    assert.equal(settingsMaxSlices(all, 'shop'), 3);
    assert.equal(all.memoryReserve, false);
    write(file, JSON.stringify({ maxSlices: { shop: 2 } }));
    const byRepo = loadSettings(file);
    assert.equal(settingsMaxSlices(byRepo, 'shop'), 2);
    assert.equal(settingsMaxSlices(byRepo, 'blog'), undefined);
    assert.equal(byRepo.memoryReserve, true);
  });

  it('refuses a limit below 1 and a reserve that is not true or false', () => {
    write(file, JSON.stringify({ maxSlices: 0 }));
    assert.throws(() => loadSettings(file), /maxSlices must be/);
    write(file, JSON.stringify({ memoryReserve: 'no' }));
    assert.throws(() => loadSettings(file), /memoryReserve must be/);
  });
});

describe('resolving skills and tiers', () => {
  const settings: Settings = {
    skills: { requirements: 'user:req', extraReview: 'user:review' },
    models: { 'claude-code': { fast: 'haiku', strong: 'opus' } },
    openEvidence: false,
    memoryReserve: true,
  };

  it('lets the repo config win key by key', () => {
    const repo = config({ skills: { requirements: 'repo:req' } });
    assert.deepEqual(resolvedSkills(repo, settings), { requirements: 'repo:req', extraReview: 'user:review' });
  });

  it('takes a key the repo leaves unset from the settings', () => {
    assert.deepEqual(resolvedSkills(config(), settings), { requirements: 'user:req', extraReview: 'user:review' });
    const repo = config({ models: { 'claude-code': { fast: 'sonnet' } } });
    assert.deepEqual(resolvedTiers('claude-code', repo, settings), { fast: 'sonnet', strong: 'opus' });
  });

  it('gives an empty object for a tool with no entry', () => {
    assert.deepEqual(resolvedTiers('other-tool', config(), settings), {});
  });
});

describe('parseConfig', () => {
  it('accepts model tiers per tool', () => {
    assert.deepEqual(config({ models: { 'claude-code': { fast: 'sonnet' } } }).models, { 'claude-code': { fast: 'sonnet', strong: undefined } });
  });

  it('accepts skills', () => {
    assert.equal(config({ skills: { extraReview: 'my:review' } }).skills.extraReview, 'my:review');
  });

  it('accepts setup as a list of commands', () => {
    assert.deepEqual(config({ setup: [['npm', 'ci'], ['npx', 'playwright', 'install']] }).setup, [['npm', 'ci'], ['npx', 'playwright', 'install']]);
    refuses({ setup: 'npm ci' }, /setup must be a list/);
    refuses({ setup: [[]] }, /setup\[0\]/);
  });

  it('accepts a commit subject pattern and refuses an invalid regex', () => {
    assert.equal(config({ commits: { subjectPattern: '^[A-Z]+-\\d+ ' } }).commits.subjectPattern, '^[A-Z]+-\\d+ ');
    refuses({ commits: { subjectPattern: '(' } }, /commits\.subjectPattern/);
  });

  it('defaults app.server to gate-build and accepts developer', () => {
    assert.equal(config().app.server, 'gate-build');
    assert.equal(config({ app: { server: 'developer' } }).app.server, 'developer');
    assert.equal(config({ app: { server: 'gate-build' } }).app.server, 'gate-build');
    refuses({ app: { server: 'docker' } }, /app\.server/);
  });

  it('accepts app.captures as a list of string maps and refuses other shapes', () => {
    assert.deepEqual(config({ app: { captures: [{ theme: 'dark', locale: 'en' }, { theme: 'light' }] } }).app.captures, [
      { theme: 'dark', locale: 'en' },
      { theme: 'light' },
    ]);
    assert.deepEqual(config().app.captures, []);
    refuses({ app: { captures: { theme: 'dark' } } }, /app\.captures/);
    refuses({ app: { captures: ['dark'] } }, /app\.captures\[0\]/);
    refuses({ app: { captures: [{ theme: 1 }] } }, /app\.captures\[0\]/);
  });
});

describe('jidoka config and jidoka rules', () => {
  let root: string;
  let repo: string;
  let configDir: string;
  let env: NodeJS.ProcessEnv;

  beforeEach(() => {
    root = tempDir('jidoka-settings-cli-');
    repo = join(root, 'proj');
    git(root, 'init', '-q', '-b', 'main', 'proj');
    write(join(repo, 'README.md'), 'x\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'Add the readme');
    const configHome = join(root, 'config');
    configDir = join(configHome, 'jidoka', 'projects', 'proj');
    env = {
      ...process.env,
      ...GIT_IDENTITY,
      HOME: join(root, 'home'),
      USERPROFILE: join(root, 'home'),
      XDG_CONFIG_HOME: configHome,
      JIDOKA_HOME: join(root, 'state'),
    };
  });
  afterEach(() => removeDir(root));

  function cli(...args: string[]): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd: repo, env, encoding: 'utf8' });
    return { status: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  function writeConfig(extra: Record<string, unknown> = {}): void {
    write(join(configDir, 'config.json'), JSON.stringify({ ...MINIMAL, ...extra }));
  }

  it('config takes the skill from the settings unless the repo config sets it', () => {
    write(join(root, 'config', 'jidoka', 'settings.json'), JSON.stringify({ skills: { requirements: 'user:req', extraReview: 'user:review' } }));
    writeConfig({ skills: { extraReview: 'repo:review' } });
    const run = cli('config');
    assert.equal(run.status, 0, run.stderr);
    const view = JSON.parse(run.stdout) as { skills: Record<string, string> };
    assert.equal(view.skills.requirements, 'user:req');
    assert.equal(view.skills.extraReview, 'repo:review');
  });

  it('config names the user config folder, also when the config is in the repo', () => {
    write(join(repo, '.jidoka', 'config.json'), JSON.stringify(MINIMAL));
    const run = cli('config');
    assert.equal(run.status, 0, run.stderr);
    const view = JSON.parse(run.stdout) as { userConfigDir: string; configFile: string };
    assert.equal(view.userConfigDir, configDir);
    assert.match(view.configFile, /\.jidoka/);
  });

  it('config merges the model tiers of the settings and the repo config', () => {
    write(join(root, 'config', 'jidoka', 'settings.json'), JSON.stringify({ models: { 'claude-code': { fast: 'haiku', strong: 'opus' } } }));
    writeConfig({ models: { 'claude-code': { fast: 'sonnet' } } });
    const run = cli('config');
    assert.equal(run.status, 0, run.stderr);
    const view = JSON.parse(run.stdout) as { models: Record<string, Record<string, string>> };
    assert.deepEqual(view.models['claude-code'], { fast: 'sonnet', strong: 'opus' });
  });

  it('config fails and names the settings file when the settings are invalid', () => {
    const settingsPath = join(root, 'config', 'jidoka', 'settings.json');
    write(settingsPath, '{ nope');
    writeConfig();
    const run = cli('config');
    assert.equal(run.status, 1);
    assert.ok(run.stderr.includes(settingsPath), run.stderr);
  });

  it('rules points each label at the generic file when the config names no guardrails', () => {
    writeConfig();
    const run = cli('rules');
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split(/\r?\n/);
    assert.deepEqual(lines, [
      `testing\t${join(PLUGIN, 'guardrails', 'testing.md')}`,
      `priorArt\t${join(PLUGIN, 'guardrails', 'prior-art.md')}`,
      `decisionRecords\t${join(PLUGIN, 'guardrails', 'decision-records.md')}`,
      `enforcement\t${join(PLUGIN, 'guardrails', 'enforcement.md')}`,
    ]);
  });

  it('rules uses the repo path for a pointer and the stack record for a covered path', () => {
    writeConfig({ guardrails: { priorArt: ['docs/pa.md'], stack: { 'src/ui': '@config/stack-ui.md' } } });
    const run = cli('rules', '--for', 'src/ui/x.ts', 'src/api/y.ts');
    assert.equal(run.status, 0, run.stderr);
    const lines = run.stdout.trim().split(/\r?\n/);
    const priorArt = lines.find((line) => line.startsWith('priorArt\t'))?.split('\t')[1] ?? '';
    // git prints the real path of the repo; on macOS the temp folder /var is /private/var.
    assert.equal(realpathSync.native(dirname(dirname(priorArt))), realpathSync.native(repo), run.stdout);
    assert.equal(relative(dirname(dirname(priorArt)), priorArt), join('docs', 'pa.md'));
    assert.ok(lines.includes(`stack src/ui\t${join(configDir, 'stack-ui.md')}`), run.stdout);
    assert.ok(lines.includes('no stack record\tsrc/api/y.ts'), run.stdout);
  });
});
