import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { startStatusLine } from '../plugin/src/status-line.ts';
import type { StatusEngine } from '../plugin/src/status-line.ts';

const ACTIVE = '/home/dev/state/active';
const DIR = `${ACTIVE}/ab-1`;
const WORKTREE = '/work/repo-ab-1';
const STARTED = 1_000_000;
const NOW = (STARTED + 300) * 1000;

type Files = Record<string, { text: string; age?: number }>;

function slice(extra: Files): Files {
  return {
    [`${DIR}/sessions`]: { text: 's1\n' },
    [`${DIR}/started`]: { text: `${STARTED}\n` },
    [`${DIR}/worktree`]: { text: `${WORKTREE}\n` },
    [`${DIR}/state`]: { text: 'running\n' },
    [`${DIR}/step`]: { text: '7\tTests\n', age: 30 },
    ...extra,
  };
}

type Fake = {
  engine: StatusEngine;
  lines: (string | undefined)[];
  setSession(id: string): void;
  tick(): Promise<void>;
};

function fakeEngine(files: Files, initialSession = 's1'): Fake {
  let session = initialSession;
  const timers: (() => void)[] = [];
  const lines: (string | undefined)[] = [];
  const engine: StatusEngine = {
    read: async (path) => files[path]?.text ?? '',
    ageSeconds: async (path) => (path in files ? (files[path]?.age ?? 0) : undefined),
    exists: async (path) => path === WORKTREE || path in files,
    sessionId: async () => session,
    listDirs: async (path) => (path === ACTIVE ? ['ab-1'] : []),
    now: async () => NOW,
    every: (_ms, run) => {
      timers.push(run);
    },
    show: (text) => {
      lines.push(text);
    },
  };
  return {
    engine,
    lines,
    setSession: (id) => {
      session = id;
    },
    tick: async () => {
      for (const run of timers) {
        run();
      }
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

describe('status line', () => {
  let files: Files;

  beforeEach(() => {
    files = {};
  });

  it('a failed gate shows the failed steps, the run count and the newest note', async () => {
    files = slice({
      [`${DIR}/gate.json`]: { text: '{\n  "result": "fail"\n}\n' },
      [`${DIR}/gate.log`]: { text: 'gate steps: 18\n== unit tests\nFAIL unit tests (40s)\n' },
      [`${DIR}/gate-history.tsv`]: {
        text: 'time\tseconds\tresult\nx\t1\tpass\nx\t1\tfail\nx\t1\tfail\n',
      },
      [`${DIR}/notes.log`]: { text: '2026-12-07T10:00:00+0000  write the specs\n', age: 180 },
    });
    const fake = fakeEngine(files);
    await startStatusLine(fake.engine, ACTIVE);
    assert.equal(
      fake.lines.at(-1),
      'ab-1 · 5m · running · 7/13 Tests · gate FAIL ×2: unit tests · 3m ago: write the specs',
    );
  });

  it('a running gate shows its step and the number of steps', async () => {
    files = slice({
      [`${DIR}/gate.pid`]: { text: '42\n' },
      [`${DIR}/gate.log`]: {
        text: 'gate started\ngate steps: 18\n== work is committed\nok   work is committed (0s)\n== lockfile\n',
      },
    });
    const fake = fakeEngine(files);
    await startStatusLine(fake.engine, ACTIVE);
    assert.equal(fake.lines.at(-1), 'ab-1 · 5m · running · 7/13 Tests · gate 2/18: lockfile');
  });

  it('a blocked slice shows what it needs', async () => {
    files = slice({
      [`${DIR}/state`]: { text: 'blocked\n' },
      [`${DIR}/blocked.log`]: { text: '2026-12-07T10:00:00+0000  which API field?\n' },
    });
    const fake = fakeEngine(files);
    await startStatusLine(fake.engine, ACTIVE);
    assert.equal(
      fake.lines.at(-1),
      'ab-1 · 5m · blocked · 7/13 Tests · no gate run · needs you: which API field?',
    );
  });

  it('a session with no slice shows no status line', async () => {
    files = slice({});
    const fake = fakeEngine(files, 'other');
    await startStatusLine(fake.engine, ACTIVE);
    assert.equal(fake.lines.at(-1), undefined);
  });

  it('the line refreshes on a timer', async () => {
    files = slice({});
    const fake = fakeEngine(files);
    await startStatusLine(fake.engine, ACTIVE);
    files[`${DIR}/state`] = { text: 'passed\n' };
    await fake.tick();
    assert.equal(fake.lines.at(-1), 'ab-1 · 5m · passed · 7/13 Tests · no gate run');
  });
});
