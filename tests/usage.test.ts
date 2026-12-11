import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { measureTrees, parseMeminfo, parsePs, parseVmStat, parseWindows, treeBytes } from '../plugin/src/memory.ts';
import { stopTree } from '../plugin/src/procs.ts';
import { DEFAULT_LIMIT, reserveBytes, slotLimit, type SlotInput, type UsageRecord } from '../plugin/src/usage.ts';
import { git, read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

const GB = 1024 ** 3;

describe('memory readings', () => {
  it('reads MemAvailable from /proc/meminfo', () => {
    assert.equal(parseMeminfo('MemTotal:       32000000 kB\nMemAvailable:   15000000 kB\n'), 15000000 * 1024);
    assert.equal(parseMeminfo('MemTotal: 1 kB\n'), undefined);
  });

  it('adds the free, inactive, speculative and purgeable pages from vm_stat', () => {
    const text = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:  100.\nPages active: 999.\nPages inactive: 50.\nPages speculative: 10.\nPages purgeable: 5.\n';
    assert.equal(parseVmStat(text), 165 * 16384);
  });

  it('sums a process group and its descendants once each', () => {
    const rows = parsePs(['  10   1  10  1000', '  11  10  10  2000', '  12  11  12   500', '  20   1  20  9000'].join('\n'));
    assert.equal(treeBytes(rows, [10]), (1000 + 2000 + 500) * 1024);
    assert.equal(treeBytes(rows, [10, 20]), (1000 + 2000 + 500 + 9000) * 1024);
    assert.equal(treeBytes(rows, []), 0);
  });

  it('builds the tree from parent pids on Windows', () => {
    const rows = parseWindows('10 1 1000\r\n11 10 2000\r\n12 11 500\r\n20 1 9000\r\n');
    assert.equal(treeBytes(rows, [10]), 3500);
  });

  it('measures a running process tree on this system', async () => {
    const child = spawn(process.execPath, ['-e', 'const keep = Buffer.alloc(64 * 1024 * 1024, 1); setTimeout(() => keep.length, 60000)'], {
      detached: true,
      stdio: 'ignore',
    });
    try {
      await new Promise((done) => setTimeout(done, 700));
      assert.ok(measureTrees([child.pid ?? 0]) > 32 * 1024 * 1024);
    } finally {
      await stopTree(child.pid ?? 0);
    }
  });
});

describe('the slot limit', () => {
  const record = (bytes: number[], shared?: number): UsageRecord => ({
    runs: { 'full-stack': bytes.map((value, index) => ({ bytes: value, time: '', slice: `s${index}` })) },
    shared: shared === undefined ? undefined : { bytes: shared, time: '' },
  });
  const input = (overrides: Partial<SlotInput>): SlotInput => ({
    kind: 'full-stack',
    record: record([2 * GB]),
    available: 20 * GB,
    total: 32 * GB,
    reserve: true,
    holders: [],
    sharedRunning: true,
    ...overrides,
  });

  it('keeps the larger of 4 GB and a quarter of the memory', () => {
    assert.equal(reserveBytes(8 * GB, true), 4 * GB);
    assert.equal(reserveBytes(32 * GB, true), 8 * GB);
    assert.equal(reserveBytes(32 * GB, false), 0);
  });

  it('is 2 until a run is recorded, and the repo value caps it', () => {
    assert.equal(slotLimit(input({ record: { runs: {} } })).limit, DEFAULT_LIMIT);
    assert.equal(slotLimit(input({ record: { runs: {} }, repoMax: 1 })).limit, 1);
  });

  it('divides what is left after the reserve by the peak of the last runs', () => {
    assert.equal(slotLimit(input({})).limit, 6);
    assert.equal(slotLimit(input({ record: record([1 * GB, 1 * GB, 1 * GB, 1 * GB, 1 * GB, 3 * GB]) })).limit, 4);
    assert.equal(slotLimit(input({ reserve: false })).limit, 10);
    assert.equal(slotLimit(input({ repoMax: 3 })).limit, 3);
  });

  it('counts the holders and what they may still grow', () => {
    const holders = [{ slice: 'a', kind: 'full-stack' as const, current: 1 * GB, where: ':3101' }];
    assert.equal(slotLimit(input({ holders })).limit, 6);
  });

  it('leaves room for the shared API a ui slice needs when it does not run yet', () => {
    const ui: UsageRecord = { runs: { ui: [{ bytes: 1 * GB, time: '', slice: 'u' }] }, shared: { bytes: 4 * GB, time: '' } };
    assert.equal(slotLimit(input({ kind: 'ui', record: ui, sharedRunning: false })).limit, 8);
    assert.equal(slotLimit(input({ kind: 'ui', record: ui, sharedRunning: true })).limit, 12);
  });

  it('gives at least one slot, and the settings number wins', () => {
    assert.equal(slotLimit(input({ available: 1 * GB })).limit, 1);
    const set = slotLimit(input({ settingsMax: 9, repoMax: 2 }));
    assert.equal(set.limit, 9);
    assert.match(set.why, /user settings/);
  });
});

describe('slots in serve', () => {
  let box: Sandbox;
  let devPorts: number[];

  function freePort(): Promise<number> {
    return new Promise((done) => {
      const server = createServer();
      server.listen(0, () => {
        const { port } = server.address() as AddressInfo;
        server.close(() => done(port));
      });
    });
  }

  beforeEach(async () => {
    box = new Sandbox();
    devPorts = [await freePort(), await freePort()];
    const server = join(box.root, 'server.mjs');
    write(server, "import http from 'node:http';\nhttp.createServer((q, s) => s.end('ok')).listen(Number(process.argv[2]));\n");
    const path = join(box.configDir, 'config.json');
    const config = JSON.parse(read(path)) as Record<string, unknown>;
    write(path, JSON.stringify({ ...config, app: { server: 'dev-server', dev: { command: [process.execPath, server, '{port}'], ports: devPorts } } }));
    write(join(box.root, 'config', 'jidoka', 'settings.json'), JSON.stringify({ maxSlices: 1 }));
    box.acceptConfig();
    box.env = { ...box.env, JIDOKA_DEV_WAIT: '20', JIDOKA_USAGE_INTERVAL: '1' };
  });

  afterEach(() => {
    box.jidoka(['serve', '--stop']);
    box.jidoka(['serve', '--stop'], { cwd: join(box.root, 'main-ab-2') });
    box.cleanup();
  });

  it('refuses past the limit, names the holder, and frees the slot at serve --stop', async () => {
    box.newSlice();
    const second = join(box.root, 'main-ab-2');
    git(box.main, 'worktree', 'add', '-q', '-b', 'feature/ab-2', second, box.base);
    assert.equal(box.jidoka(['new', 'ab-2', '--gate', 'fake', '--base', box.base, '--session', 's2'], { cwd: second }).status, 0);
    const first = box.jidoka(['serve']);
    assert.equal(first.status, 0, first.stderr);
    const refused = box.jidoka(['serve'], { cwd: second });
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /no free slot for another slice of main on this machine: 1 of 1 are in use by ab-1 \(ui, :\d+\)/);
    assert.match(refused.stderr, /maxSlices in the user settings/);
    await new Promise((done) => setTimeout(done, 1500));
    assert.match(box.jidoka(['serve', '--stop']).stdout, /stopped the server/);
    const usage = JSON.parse(read(join(box.home, 'api', 'main-usage.json'))) as UsageRecord;
    assert.ok((usage.runs.ui?.[0]?.bytes ?? 0) > 0);
    assert.equal(existsSync(box.sliceFile('slot')), false);
    const taken = box.jidoka(['serve'], { cwd: second });
    assert.equal(taken.status, 0, taken.stderr);
  });
});
