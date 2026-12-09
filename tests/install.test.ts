import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';

import { REPO, PLUGIN, SRC, fakeCommand, read, removeDir, tempDir, withPath, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');
const WINDOWS = process.platform === 'win32';
const SHIM_NAME = WINDOWS ? 'jidoka.cmd' : 'jidoka';
const CLAUDE_NAME = WINDOWS ? 'claude.cmd' : 'claude';

const FAKE_CLAUDE = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const statePath = process.env.FAKE_CLAUDE_STATE;
const logPath = process.env.FAKE_CLAUDE_LOG;
appendFileSync(logPath, JSON.stringify(argv) + '\\n');
const state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { marketplaces: [], plugins: [] };
const save = () => writeFileSync(statePath, JSON.stringify(state));
const line = argv.filter((arg) => arg !== '--json' && arg !== '--scope' && arg !== 'user').join(' ');

if (argv[0] === '--version') {
  console.log('2.1.300 (Claude Code)');
} else if (line === 'plugin marketplace list') {
  if (process.env.FAKE_CLAUDE_FAIL === 'marketplace-list') {
    console.error('marketplace list exploded');
    process.exit(1);
  }
  console.log(JSON.stringify(state.marketplaces));
} else if (line === 'plugin list') {
  console.log(JSON.stringify(state.plugins));
} else if (argv[0] === 'plugin' && argv[1] === 'marketplace' && argv[2] === 'add') {
  state.marketplaces.push({ name: 'jidoka', source: 'directory', path: argv[3] });
  save();
} else if (argv[0] === 'plugin' && argv[1] === 'install') {
  state.plugins.push({ id: argv[2] });
  save();
} else {
  console.error('unexpected: ' + argv.join(' '));
  process.exit(2);
}
`;

type Run = { status: number | null; out: string };

class Sandbox {
  readonly root = tempDir('jidoka-install-');
  readonly home = join(this.root, 'home');
  readonly bin = join(this.root, 'bin');
  readonly fakeBin = join(this.root, 'fake');
  readonly state = join(this.root, 'claude-state.json');
  readonly log = join(this.root, 'claude.log');
  readonly jidokaHome = join(this.root, 'state');
  readonly configHome = join(this.root, 'config');

  constructor() {
    fakeCommand(this.fakeBin, 'claude', FAKE_CLAUDE);
    write(this.log, '');
    this.seed({ marketplaces: [], plugins: [] });
  }

  seed(state: { marketplaces: Record<string, unknown>[]; plugins: Record<string, unknown>[] }): void {
    write(this.state, JSON.stringify(state));
  }

  get settingsFile(): string {
    return join(this.configHome, 'jidoka', 'settings.json');
  }

  get shim(): string {
    return join(this.bin, SHIM_NAME);
  }

  env(extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOME: this.home,
      USERPROFILE: this.home,
      LOCALAPPDATA: join(this.home, 'AppData', 'Local'),
      XDG_CONFIG_HOME: this.configHome,
      JIDOKA_HOME: this.jidokaHome,
      JIDOKA_CLAUDE: join(this.fakeBin, CLAUDE_NAME),
      FAKE_CLAUDE_STATE: this.state,
      FAKE_CLAUDE_LOG: this.log,
      ...extra,
    };
  }

  install(args: string[] = [], extra: NodeJS.ProcessEnv = {}): Run {
    const result = spawnSync(
      process.execPath,
      [CLI, 'install', '--tool', 'claude-code', '--bin', this.bin, ...args],
      { cwd: this.root, env: this.env(extra), encoding: 'utf8' },
    );
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  run(args: string[]): Run {
    const result = spawnSync(process.execPath, [CLI, ...args], { cwd: this.root, env: this.env(), encoding: 'utf8' });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  calls(): string[][] {
    return read(this.log)
      .split('\n')
      .filter(Boolean)
      .map((entry) => JSON.parse(entry) as string[]);
  }

  count(...prefix: string[]): number {
    return this.calls().filter((call) => prefix.every((part, index) => call[index] === part)).length;
  }
}

function real(path: string): string {
  return realpathSync.native(path);
}

describe('install --tool claude-code', () => {
  let box: Sandbox;
  beforeEach(() => {
    box = new Sandbox();
  });
  afterEach(() => removeDir(box.root));

  it('a first install registers the marketplace, installs the plugin and writes the shim', () => {
    const run = box.install();
    assert.equal(run.status, 0, run.out);

    const adds = box.calls().filter((call) => call[1] === 'marketplace' && call[2] === 'add');
    assert.equal(adds.length, 1);
    const added = adds[0] ?? [];
    assert.equal(real(added[3] ?? ''), real(REPO));
    assert.ok(existsSync(join(real(REPO), '.claude-plugin', 'marketplace.json')));
    assert.deepEqual(added.slice(4), ['--scope', 'user']);

    const installs = box.calls().filter((call) => call[1] === 'install');
    assert.deepEqual(installs, [['plugin', 'install', 'jidoka@jidoka', '--scope', 'user']]);

    assert.ok(existsSync(box.shim));
    assert.match(read(box.shim), /jidoka shim, written by 'jidoka install'/);
  });

  it('a second install changes nothing', () => {
    assert.equal(box.install().status, 0);
    const shimBefore = readFileSync(box.shim);
    const callsBefore = box.calls().length;

    const run = box.install();
    assert.equal(run.status, 0, run.out);
    const added = box.calls().slice(callsBefore).filter((call) => call.includes('add') || call.includes('install'));
    assert.deepEqual(added, []);
    assert.deepEqual(readFileSync(box.shim), shimBefore);
    const already = run.out.split(/\r?\n/).filter((line) => line.startsWith('already'));
    assert.equal(already.length, 3, run.out);
    assert.match(already.join('\n'), /marketplace/);
    assert.match(already.join('\n'), /plugin jidoka@jidoka/);
    assert.match(already.join('\n'), /command shim/);
  });

  it('refuses a jidoka marketplace from a github source', () => {
    const seed = { marketplaces: [{ name: 'jidoka', source: 'github', repo: 'someone/jidoka' }], plugins: [] };
    box.seed(seed);
    const run = box.install();
    assert.equal(run.status, 1);
    assert.match(run.out, /REFUSED/);
    assert.equal(box.count('plugin', 'install'), 0);
    assert.equal(box.count('plugin', 'marketplace', 'add'), 0);
    assert.deepEqual(JSON.parse(read(box.state)), seed);
  });

  it('refuses a jidoka marketplace from a directory elsewhere', () => {
    const elsewhere = join(box.root, 'elsewhere');
    write(join(elsewhere, 'README.md'), 'x');
    const seed = { marketplaces: [{ name: 'jidoka', source: 'directory', path: elsewhere }], plugins: [] };
    box.seed(seed);
    const run = box.install();
    assert.equal(run.status, 1);
    assert.match(run.out, /REFUSED/);
    assert.equal(box.count('plugin', 'install'), 0);
    assert.deepEqual(JSON.parse(read(box.state)), seed);
  });

  it('refuses when a jidoka plugin from another marketplace is installed', () => {
    box.seed({ marketplaces: [], plugins: [{ id: 'jidoka@other' }] });
    const run = box.install();
    assert.equal(run.status, 1);
    assert.match(run.out, /REFUSED/);
    assert.equal(box.count('plugin', 'install'), 0);
    assert.deepEqual(JSON.parse(read(box.state)).plugins, [{ id: 'jidoka@other' }]);
  });

  it('leaves a command the user put in the bin folder as it is', () => {
    write(box.shim, '#!/bin/sh\necho mine\n');
    const run = box.install();
    assert.equal(run.status, 1);
    assert.match(run.out, /REFUSED/);
    assert.equal(read(box.shim), '#!/bin/sh\necho mine\n');
  });

  it('puts the PATH line in the output when the bin folder is not on PATH, and only then', () => {
    const missing = box.install();
    assert.equal(missing.status, 0, missing.out);
    assert.match(missing.out, /add (this line|that folder)|your own terminal/);
    assert.ok(missing.out.includes(box.bin));

    const found = box.install([], withPath(box.bin, box.env()));
    assert.equal(found.status, 0, found.out);
    assert.doesNotMatch(found.out, /your own terminal/);
  });

  it('a failing claude makes install fail', () => {
    const run = box.install([], { FAKE_CLAUDE_FAIL: 'marketplace-list' });
    assert.equal(run.status, 1);
    assert.match(run.out, /FAILED/);
    assert.equal(box.count('plugin', 'install'), 0);
  });

  it('a missing claude makes install fail', () => {
    const run = box.install([], { JIDOKA_CLAUDE: join(box.root, 'no-such-dir', 'claude') });
    assert.equal(run.status, 1);
    assert.match(run.out, /FAILED/);
  });

  it('exits 1 with the usage line when --tool is missing or unknown', () => {
    for (const args of [['install', '--bin', box.bin], ['install', '--tool', 'cursor', '--bin', box.bin]]) {
      const run = box.run(args);
      assert.equal(run.status, 1);
      assert.match(run.out, /usage: jidoka install --tool <claude-code>/);
    }
    assert.equal(existsSync(box.shim), false);
  });
});

describe('install: the requirements skill', () => {
  let box: Sandbox;
  beforeEach(() => {
    box = new Sandbox();
  });
  afterEach(() => removeDir(box.root));

  it('writes the skill name and keeps the other keys', () => {
    write(box.settingsFile, JSON.stringify({ models: { 'claude-code': { fast: 'haiku' } } }));
    const run = box.install(['--requirements-skill', 'my:skill']);
    assert.equal(run.status, 0, run.out);
    assert.deepEqual(JSON.parse(read(box.settingsFile)), {
      models: { 'claude-code': { fast: 'haiku' } },
      skills: { requirements: 'my:skill' },
    });
  });

  it('creates the settings file with only the skill', () => {
    assert.equal(box.install(['--requirements-skill', 'my:skill']).status, 0);
    assert.deepEqual(JSON.parse(read(box.settingsFile)), { skills: { requirements: 'my:skill' } });
  });

  it('reports already when the same name is set again', () => {
    assert.equal(box.install(['--requirements-skill', 'my:skill']).status, 0);
    const run = box.install(['--requirements-skill', 'my:skill']);
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /^already\s+requirements skill/m);
  });

  it('prints a note and writes no settings file when no skill is named', () => {
    const run = box.install();
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /^note\s+requirements skill/m);
    assert.match(run.out, /--requirements-skill <name>/);
    assert.equal(existsSync(box.settingsFile), false);
  });
});

describe('the installed shim', () => {
  let box: Sandbox;
  beforeEach(() => {
    box = new Sandbox();
    assert.equal(box.install().status, 0);
  });
  afterEach(() => removeDir(box.root));

  function runShim(args: string[]): Run {
    const env = withPath(dirname(process.execPath), box.env());
    const result = WINDOWS
      ? spawnSync('cmd.exe', ['/d', '/s', '/c', `"${box.shim}" ${args.join(' ')}`], { env, encoding: 'utf8', windowsVerbatimArguments: true })
      : spawnSync(box.shim, args, { env, encoding: 'utf8' });
    return { status: result.status, out: `${result.stdout}${result.stderr}` };
  }

  function fakeRoot(marker: string): string {
    const root = join(box.root, `root-${marker}`);
    write(join(root, 'src', 'cli.ts'), `console.log('${marker}');\n`);
    return root;
  }

  it('runs the CLI of the install-time root when no plugin root is recorded', () => {
    assert.equal(existsSync(join(box.jidokaHome, 'plugin-root')), false);
    const run = runShim(['help']);
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /run one issue as a gated slice/);
    assert.ok(existsSync(join(PLUGIN, 'src', 'cli.ts')));
  });

  it('follows the recorded plugin root when it holds a CLI', () => {
    write(join(box.jidokaHome, 'plugin-root'), fakeRoot('moved-marker'));
    const run = runShim(['help']);
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /moved-marker/);
  });

  it('falls back to the install-time root when the recorded root has no CLI', () => {
    write(join(box.jidokaHome, 'plugin-root'), join(box.root, 'gone'));
    const run = runShim(['help']);
    assert.equal(run.status, 0, run.out);
    assert.match(run.out, /run one issue as a gated slice/);
  });
});
