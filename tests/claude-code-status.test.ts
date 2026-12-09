import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  activeFolder,
  engineFor,
  register,
  sessionFromTranscript,
  type ModuleApi,
} from '../plugin/adapters/claude-code/status.ts';
import { envName } from '../plugin/src/name.ts';
import { stateHome } from '../plugin/src/paths.ts';
import { PLUGIN, removeDir, tempDir, write } from './helpers.ts';

const STATUS = join(PLUGIN, 'adapters', 'claude-code', 'status.ts');

type Fake = { api: ModuleApi; shown: (string | undefined)[]; timers: (() => void)[] };

function fakeApi(env: Record<string, string>, transcript = '/x/y/s1.jsonl'): Fake {
  const shown: (string | undefined)[] = [];
  const timers: (() => void)[] = [];
  const api: ModuleApi = {
    fs: {
      read: (path) => readFile(path, 'utf8'),
      stat: async (path) => ({ mtimeMs: (await stat(path)).mtimeMs }),
      exists: async (path) => {
        try {
          await stat(path);
          return true;
        } catch {
          return false;
        }
      },
      list: async (path) =>
        (await readdir(path, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          kind: entry.isDirectory() ? 'dir' : 'file',
        })),
    },
    env: { get: async (key) => env[key] },
    session: { info: async () => ({ transcriptPath: transcript }) },
    clock: {
      now: async () => Date.now(),
      every: (_ms, run) => {
        timers.push(run);
      },
    },
    ui: {
      status: (text) => {
        shown.push(text);
      },
    },
  };
  return { api, shown, timers };
}

function normal(path: string): string {
  return path.replaceAll('\\', '/');
}

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !check(); i += 1) {
    await new Promise((done) => setTimeout(done, 20));
  }
}

describe('Claude Code status module', () => {
  let root: string;

  beforeEach(() => {
    root = tempDir('jidoka-status-');
  });

  afterEach(() => {
    removeDir(root);
  });

  function writeSlice(state: string): string {
    const home = join(root, 'state');
    const worktree = join(root, 'worktree');
    mkdirSync(worktree, { recursive: true });
    const dir = join(home, 'active', 'ab-1');
    write(join(dir, 'sessions'), 's1\n');
    write(join(dir, 'state'), `${state}\n`);
    write(join(dir, 'step'), '7\tTests\n');
    write(join(dir, 'started'), `${Math.floor(Date.now() / 1000) - 300}\n`);
    write(join(dir, 'worktree'), `${worktree}\n`);
    return home;
  }

  describe('register', () => {
    it('registers one session.start handler', () => {
      const events: string[] = [];
      register((event) => {
        events.push(event);
      });
      assert.deepEqual(events, ['session.start']);
    });

    async function start(fake: Fake): Promise<{ order: string[]; result: unknown }> {
      let handler: Parameters<Parameters<typeof register>[0]>[1] | undefined;
      register((_event, run) => {
        handler = run;
      });
      const order: string[] = [];
      const result = await handler?.(fake.api, { kind: 'start' }, async () => {
        order.push(`next shown=${fake.shown.length}`);
        return 'next-result';
      });
      return { order, result };
    }

    it('calls next first, returns its result, then shows the slice line', async () => {
      const home = writeSlice('running');
      const fake = fakeApi({ [envName('HOME')]: home }, '/t/projects/s1.jsonl');
      const { order, result } = await start(fake);
      assert.deepEqual(order, ['next shown=0']);
      assert.equal(result, 'next-result');
      assert.match(fake.shown.at(-1) ?? '', /^ab-1 · .*running · 7\/13 Tests/);
    });

    it('shows nothing for a session with no slice', async () => {
      const home = writeSlice('running');
      const fake = fakeApi({ [envName('HOME')]: home }, '/t/projects/other.jsonl');
      await start(fake);
      assert.equal(fake.shown.at(-1), undefined);
    });

    it('refreshes the line on the timer', async () => {
      const home = writeSlice('running');
      const fake = fakeApi({ [envName('HOME')]: home }, '/t/projects/s1.jsonl');
      await start(fake);
      write(join(home, 'active', 'ab-1', 'state'), 'passed\n');
      for (const run of fake.timers) {
        run();
      }
      await until(() => /passed/.test(fake.shown.at(-1) ?? ''));
      assert.match(fake.shown.at(-1) ?? '', /passed/);
    });
  });

  describe('engineFor', () => {
    it('reads a missing file as empty text and a missing path as absent', async () => {
      const engine = engineFor(fakeApi({}).api);
      assert.equal(await engine.read(join(root, 'none')), '');
      assert.equal(await engine.exists(join(root, 'none')), false);
      assert.equal(await engine.ageSeconds(join(root, 'none'), Date.now()), undefined);
      assert.deepEqual(await engine.listDirs(join(root, 'none')), []);
    });
  });

  describe('sessionFromTranscript', () => {
    it('takes the file name of a POSIX path', () => {
      assert.equal(sessionFromTranscript('/x/y/abc.jsonl'), 'abc');
    });

    it('takes the file name of a Windows path', () => {
      assert.equal(sessionFromTranscript('C:\\x\\abc.jsonl'), 'abc');
    });
  });

  describe('activeFolder', () => {
    it('uses the state override when it is set', async () => {
      const folder = await activeFolder(fakeApi({ JIDOKA_HOME: '/custom/home' }).api);
      assert.equal(folder, '/custom/home/active');
    });

    it('uses LOCALAPPDATA on Windows', async () => {
      const env = { OS: 'Windows_NT', LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local', USERPROFILE: 'C:\\Users\\dev' };
      assert.equal(await activeFolder(fakeApi(env).api), 'C:/Users/dev/AppData/Local/jidoka/active');
    });

    it('uses XDG_STATE_HOME elsewhere', async () => {
      const env = { XDG_STATE_HOME: '/s/state', HOME: '/h' };
      assert.equal(await activeFolder(fakeApi(env).api), '/s/state/jidoka/active');
    });

    it('falls back to the home folder', async () => {
      assert.equal(await activeFolder(fakeApi({ HOME: '/h' }).api), '/h/.local/state/jidoka/active');
    });

    describe('against the core', () => {
      const KEYS = ['JIDOKA_HOME', 'LOCALAPPDATA', 'XDG_STATE_HOME', 'HOME', 'USERPROFILE', 'OS'];
      const saved: Record<string, string | undefined> = {};

      beforeEach(() => {
        for (const key of KEYS) {
          saved[key] = process.env[key];
        }
      });

      afterEach(() => {
        for (const key of KEYS) {
          if (saved[key] === undefined) {
            delete process.env[key];
          } else {
            process.env[key] = saved[key];
          }
        }
      });

      function currentEnv(): Record<string, string> {
        const env: Record<string, string> = {};
        for (const key of KEYS) {
          const value = process.env[key];
          if (value) env[key] = value;
        }
        return env;
      }

      async function agrees(): Promise<void> {
        const folder = await activeFolder(fakeApi(currentEnv()).api);
        assert.equal(normal(resolve(folder)), normal(join(stateHome(), 'active')));
      }

      it('agrees with the override', async () => {
        process.env.JIDOKA_HOME = join(root, 'override');
        await agrees();
      });

      it('agrees with the platform state folder', async () => {
        delete process.env.JIDOKA_HOME;
        process.env.HOME = join(root, 'home');
        process.env.USERPROFILE = join(root, 'home');
        process.env.XDG_STATE_HOME = join(root, 'xdg');
        process.env.LOCALAPPDATA = join(root, 'local');
        await agrees();
      });

      it('agrees without any state variable', async () => {
        delete process.env.JIDOKA_HOME;
        delete process.env.XDG_STATE_HOME;
        delete process.env.LOCALAPPDATA;
        process.env.HOME = join(root, 'home');
        process.env.USERPROFILE = join(root, 'home');
        await agrees();
      });
    });
  });

  describe('module graph', () => {
    it('uses the same literal name for the state override as the core', () => {
      assert.ok(readFileSync(STATUS, 'utf8').includes(`'${envName('HOME')}'`));
      assert.equal(envName('HOME'), 'JIDOKA_HOME');
    });

    it('imports no Node module, directly or through another file', () => {
      const seen = new Set<string>();
      const nodeImports: string[] = [];
      const visit = (file: string): void => {
        if (seen.has(file)) return;
        seen.add(file);
        const source = readFileSync(file, 'utf8');
        const pattern = /(?:^|\n)\s*(?:import|export)\s[^;'"]*?from\s+['"]([^'"]+)['"]|(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g;
        for (const match of source.matchAll(pattern)) {
          const specifier = match[1] ?? match[2] ?? '';
          if (specifier.startsWith('node:')) {
            nodeImports.push(`${file}: ${specifier}`);
          } else if (specifier.startsWith('.')) {
            visit(resolve(dirname(file), specifier));
          }
        }
      };
      visit(STATUS);
      assert.deepEqual(nodeImports, []);
      const names = [...seen].map((file) => normal(file).split('/').at(-1));
      for (const expected of ['status.ts', 'status-line.ts', 'steps.ts', 'text.ts', 'state-home.ts', 'name.ts']) {
        assert.ok(names.includes(expected), `${expected} is in the graph`);
      }
    });
  });
});
