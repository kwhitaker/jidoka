import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { configHash, writeFreeze } from '../plugin/src/config-hash.ts';
import { parseConfig } from '../plugin/src/config.ts';
import { VERSION } from '../plugin/src/version.ts';
import { GIT_IDENTITY, SRC, git, read, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');

// Fails while the worktree has no file named PASS. With WRITE_DURING_GATE present, it writes a file
// while it runs, as a build step that leaves output behind would.
const FAKE_GATE = `import { existsSync, writeFileSync } from 'node:fs';
export default function gate({ step }) {
  step('unit tests', () => {
    if (existsSync('WRITE_DURING_GATE')) {
      writeFileSync('written-by-gate.txt', String(Date.now()) + '\\n');
    }
    if (existsSync('PASS')) {
      return true;
    }
    return { passed: false, lines: [' FAIL  Project  src/app/x.spec.ts > Sheet > opens'] };
  });
}
`;

const CONFIG_GATE = `export default function gate({ step, lib }) {
  step('no config changes', () => lib.noConfigChanges(['README.md']));
}
`;

// Counts its code step runs in code-runs, so a test can see when only the report step ran.
const REPORT_GATE = `import { appendFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
export default function gate({ step, lib, slice }) {
  step('unit tests', () => {
    appendFileSync(join(slice.dir, 'code-runs'), 'run\\n');
    return existsSync('PASS');
  });
  step('report written', () => lib.reportWritten());
}
`;

export type Result = { status: number; stdout: string; stderr: string };

function result(run: SpawnSyncReturns<string>): Result {
  return { status: run.status ?? 1, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

// A repo with a short history, a slice worktree, a config with fake gates, and private state and
// config folders.
export class Sandbox {
  static readonly SESSION = 's1';
  // The guardrails a slice needs before it may start, all filled.
  static readonly GUARDRAILS = {
    testing: 'generic',
    priorArt: 'generic',
    testFacts: '@config/test-facts.md',
    stack: { '.': '@config/stack.md' },
  };
  readonly root: string;
  readonly main: string;
  readonly worktree: string;
  readonly home: string;
  readonly configDir: string;
  readonly base: string;
  env: NodeJS.ProcessEnv;

  constructor() {
    this.root = tempDir('jidoka-sandbox-');
    this.main = join(this.root, 'main');
    git(this.root, 'init', '-q', '-b', 'main', 'main');
    write(join(this.main, 'README.md'), 'first\n');
    write(join(this.main, 'notes.md'), 'notes\n');
    this.commitAll('Add the readme and notes');
    write(join(this.main, 'README.md'), 'second\n');
    this.commitAll('Change the readme');
    write(join(this.main, 'notes.md'), 'more notes\n');
    this.commitAll('Change the notes');
    this.base = git(this.main, 'rev-parse', 'HEAD').trim();
    this.worktree = join(this.root, 'main-ab-1');
    git(this.main, 'worktree', 'add', '-q', '-b', 'feature/ab-1-test', this.worktree, this.base);
    this.home = join(this.root, 'home');
    const configHome = join(this.root, 'config');
    this.configDir = join(configHome, 'jidoka', 'projects', 'main');
    write(
      join(this.configDir, 'config.json'),
      JSON.stringify({
        paths: { guarded: ['package.json'] },
        gate: { fake: 'fake.ts', 'fake-config': 'fake-config.ts', 'fake-report': 'fake-report.ts' },
        guardrails: Sandbox.GUARDRAILS,
      }),
    );
    write(join(this.configDir, 'stack.md'), '# Stack decision: the whole repo\n');
    write(join(this.configDir, 'test-facts.md'), '# Test facts\n');
    write(join(this.configDir, 'fake.ts'), FAKE_GATE);
    write(join(this.configDir, 'fake-config.ts'), CONFIG_GATE);
    write(join(this.configDir, 'fake-report.ts'), REPORT_GATE);
    this.env = {
      ...process.env,
      ...GIT_IDENTITY,
      JIDOKA_HOME: this.home,
      XDG_CONFIG_HOME: configHome,
      // A desktop notification from a test run is noise.
      JIDOKA_NOTIFY: '0',
      JIDOKA_OPEN_EVIDENCE: '',
      JIDOKA_LOCK_NOWAIT: '',
    };
    this.acceptConfig();
  }

  // What a ready doctor run and the person's 'allow --config' record: the hash of the config as it
  // is now. Writes the slice's own copy too when a slice exists.
  acceptConfig(): void {
    const file = join(this.configDir, 'config.json');
    const hash = configHash({ config: parseConfig(read(file)), dir: this.configDir, file });
    const record = { ...hash, version: VERSION, ready: true, machine: true, checkout: this.main, time: '', waivers: [] };
    write(join(this.home, 'doctor', 'main.json'), `${JSON.stringify(record)}\n`);
    if (existsSync(this.sliceDir())) {
      writeFreeze(this.sliceDir(), hash);
    }
  }

  doctorRecord(): string {
    return join(this.home, 'doctor', 'main.json');
  }

  private commitAll(message: string): void {
    git(this.main, 'add', '-A');
    git(this.main, 'commit', '-q', '-m', message);
  }

  jidoka(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): Result {
    return result(
      spawnSync(process.execPath, [CLI, ...args], {
        cwd: options.cwd ?? this.worktree,
        env: { ...this.env, ...options.env },
        encoding: 'utf8',
      }),
    );
  }

  // A hook event as an adapter passes it on. The session sits in the main checkout by default.
  hook(kind: string, payload: Record<string, unknown> = {}, env: NodeJS.ProcessEnv = {}): Result & { block: boolean; reason: string } {
    const event = { cwd: this.main, session: Sandbox.SESSION, ...payload };
    const run = result(
      spawnSync(process.execPath, [CLI, 'hook', kind], {
        cwd: typeof event.cwd === 'string' ? event.cwd : this.main,
        env: { ...this.env, ...env },
        input: JSON.stringify(event),
        encoding: 'utf8',
      }),
    );
    let decision: { block?: boolean; reason?: string; message?: string } = {};
    try {
      decision = JSON.parse(run.stdout) as typeof decision;
    } catch {
      decision = {};
    }
    return { ...run, block: decision.block === true, reason: decision.reason ?? decision.message ?? '' };
  }

  sliceDir(id = 'ab-1'): string {
    return join(this.home, 'active', id);
  }

  sliceFile(name: string): string {
    return join(this.sliceDir(), name);
  }

  newSlice(gate = 'fake', base = this.base): void {
    const created = this.jidoka(['new', 'ab-1', '--gate', gate, '--base', base, '--session', Sandbox.SESSION]);
    if (created.status !== 0) {
      throw new Error(created.stderr);
    }
    const sliceMd = this.sliceFile('slice.md');
    write(sliceMd, read(sliceMd).replace(/\{\{[^}]*\}\}/g, 'filled'));
  }

  runningSlice(gate = 'fake'): void {
    this.newSlice(gate);
    this.jidoka(['start']);
  }

  changeTree(name: string): void {
    write(join(this.worktree, name), name);
  }

  state(): string {
    return read(this.sliceFile('state')).trim();
  }

  cleanup(): void {
    removeDir(this.root);
  }
}
