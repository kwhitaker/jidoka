import { existsSync, rmSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { changedFiles, configHash, hashedFiles } from '../plugin/src/config-hash.ts';
import { parseConfig } from '../plugin/src/config.ts';
import { VERSION } from '../plugin/src/version.ts';
import { git, read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

type Json = Record<string, unknown>;

const PASS = [process.execPath, '-e', 'process.exit(0)'];
const FAIL = [process.execPath, '-e', 'process.exit(1)'];

describe('the config hash', () => {
  const dir = join('/', 'cfg');
  const file = join(dir, 'config.json');

  function labels(raw: Json): string[] {
    return hashedFiles({ config: parseConfig(JSON.stringify(raw)), dir, file }).map((entry) => entry.label);
  }

  it('takes the config, gate and runner modules, and the guardrail files outside the repo', () => {
    const absolute = join('/', 'shared', 'rules.md');
    const found = labels({
      gate: { main: 'gate.ts', steps: [{ check: 'cleanTree' }] },
      testRunner: { module: 'runner.ts' },
      guardrails: {
        testing: ['CLAUDE.md', absolute],
        priorArt: 'generic',
        testFacts: '@config/facts.md',
        stack: { 'src/': '@config/stack.md', 'lib/': 'docs/adr/1.md' },
      },
    });
    assert.deepEqual(found.sort(), ['@config/facts.md', '@config/stack.md', absolute, 'config', 'gate main: gate.ts', 'test runner: runner.ts'].sort());
  });

  it('lists each file once', () => {
    const found = labels({ gate: [{ check: 'cleanTree' }], guardrails: { testFacts: '@config/a.md', stack: { a: '@config/a.md' } } });
    assert.deepEqual(found.sort(), ['@config/a.md', 'config']);
  });

  it('names the changed, added and removed files', () => {
    assert.deepEqual(changedFiles(['a\t1', 'b\t2', 'c\t3'], ['a\t1', 'b\t9', 'd\t4']), ['b', 'c', 'd']);
  });
});

describe('the doctor record, the config freeze and allow --config', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
  });

  afterEach(() => {
    box.cleanup();
  });

  function configFile(): string {
    return join(box.configDir, 'config.json');
  }

  function config(): Json {
    return JSON.parse(read(configFile())) as Json;
  }

  function writeConfig(raw: Json): void {
    write(configFile(), JSON.stringify(raw));
  }

  function newSlice(): ReturnType<Sandbox['jidoka']> {
    return box.jidoka(['new', 'ab-1', '--gate', 'fake', '--base', box.base, '--session', Sandbox.SESSION]);
  }

  function readyConfig(commands: Json = { typecheck: PASS, lint: PASS, test: PASS, format: PASS }): void {
    const raw = config();
    writeConfig({ ...raw, guardrails: { ...Sandbox.GUARDRAILS, commands } });
  }

  describe('doctor', () => {
    it('writes a ready record that lets new start a slice', () => {
      rmSync(box.doctorRecord());
      readyConfig();
      const doctor = box.jidoka(['doctor', '--skip-machine'], { cwd: box.main });
      assert.equal(doctor.status, 0, doctor.stdout);
      assert.ok(doctor.stdout.includes(`record: ${box.doctorRecord()}`), doctor.stdout);
      const record = JSON.parse(read(box.doctorRecord())) as Json;
      assert.equal(record.ready, true);
      assert.equal(record.version, VERSION);
      assert.equal(record.machine, false);
      const loaded = { config: parseConfig(read(configFile())), dir: box.configDir, file: configFile() };
      assert.equal(record.hash, configHash(loaded).hash);
      const created = newSlice();
      assert.equal(created.status, 0, created.stderr);
      assert.equal((JSON.parse(read(box.sliceFile('config-freeze.json'))) as Json).hash, record.hash);
    });

    it('records the waivers it used', () => {
      rmSync(box.doctorRecord());
      const raw = config();
      const reason = 'formatting is not enforced here';
      writeConfig({
        ...raw,
        guardrails: { ...Sandbox.GUARDRAILS, commands: { typecheck: PASS, lint: PASS, test: PASS }, waivers: [{ item: 'format', reason }] },
      });
      const doctor = box.jidoka(['doctor', '--skip-machine'], { cwd: box.main });
      assert.equal(doctor.status, 0, doctor.stdout);
      assert.deepEqual((JSON.parse(read(box.doctorRecord())) as Json).waivers, [{ item: 'format', reason }]);
    });

    it('writes a record that is not ready, and new refuses it', () => {
      readyConfig({ typecheck: FAIL, lint: PASS, test: PASS, format: PASS });
      const doctor = box.jidoka(['doctor', '--skip-machine'], { cwd: box.main });
      assert.equal(doctor.status, 1);
      assert.equal((JSON.parse(read(box.doctorRecord())) as Json).ready, false);
      const created = newSlice();
      assert.equal(created.status, 1);
      assert.match(created.stderr, /was not ready/);
      assert.equal(existsSync(box.sliceDir()), false);
    });
  });

  describe('new', () => {
    it('refuses without a doctor record', () => {
      rmSync(box.doctorRecord());
      const created = newSlice();
      assert.equal(created.status, 1);
      assert.match(created.stderr, /doctor has no record/);
      assert.equal(existsSync(box.sliceDir()), false);
    });

    it('refuses a record from another version', () => {
      const record = JSON.parse(read(box.doctorRecord())) as Json;
      write(box.doctorRecord(), JSON.stringify({ ...record, version: 'older' }));
      const created = newSlice();
      assert.equal(created.status, 1);
      assert.match(created.stderr, /version older/);
    });

    it('refuses when the config changed after doctor, and names the file', () => {
      writeConfig({ ...config(), commits: { maxBodyLines: 9 } });
      const created = newSlice();
      assert.equal(created.status, 1);
      assert.match(created.stderr, /changed after the last jidoka doctor run/);
      assert.match(created.stderr, /: config\./);
    });

    it('refuses an unanswered question in a guardrail file, even with a matching record', () => {
      write(join(box.configDir, 'test-facts.md'), '# Test facts\n{{? which runner?}}\n');
      box.acceptConfig();
      const created = newSlice();
      assert.equal(created.status, 1);
      assert.match(created.stderr, /guardrails are not ready/);
      assert.match(created.stderr, /test-facts\.md has 1 unanswered question/);
    });
  });

  describe('the gate', () => {
    it('refuses a gate module changed after start, without loading it', () => {
      box.runningSlice();
      write(
        join(box.configDir, 'fake.ts'),
        "import { writeFileSync } from 'node:fs';\nwriteFileSync('imported.txt', 'x');\nexport default function gate({ step }) { step('unit tests', () => true); }\n",
      );
      const run = box.jidoka(['check']);
      assert.equal(run.status, 2);
      assert.match(run.stdout, /FAIL config unchanged since start/);
      assert.match(run.stdout, /gate fake: fake\.ts/);
      assert.match(run.stdout, /allow --config/);
      assert.equal(existsSync(join(box.worktree, 'imported.txt')), false);
    });

    it('refuses a guardrail file in the config folder changed after start', () => {
      box.runningSlice();
      write(join(box.configDir, 'stack.md'), '# Stack decision: anything goes\n');
      const run = box.jidoka(['check']);
      assert.equal(run.status, 2);
      assert.match(run.stdout, /@config\/stack\.md/);
    });

    it('ignores a change to a guardrail file inside the repo', () => {
      writeConfig({ ...config(), guardrails: { ...Sandbox.GUARDRAILS, testing: ['notes.md'] } });
      box.acceptConfig();
      box.runningSlice();
      write(join(box.worktree, 'notes.md'), 'other notes\n');
      box.changeTree('PASS');
      git(box.worktree, 'add', '-A');
      git(box.worktree, 'commit', '-q', '-m', 'Change the notes');
      const run = box.jidoka(['check']);
      assert.doesNotMatch(run.stdout, /config unchanged since start/);
      assert.equal(run.status, 0, run.stdout);
    });

    it('runs again once the person allows the changed config, and logs it', () => {
      box.runningSlice();
      box.changeTree('PASS');
      write(join(box.configDir, 'stack.md'), '# Stack decision: the whole repo, revised\n');
      assert.equal(box.jidoka(['check']).status, 2);
      const allowed = box.jidoka(['allow', '--config']);
      assert.equal(allowed.status, 0, allowed.stderr);
      assert.match(allowed.stdout, /@config\/stack\.md/);
      assert.match(read(box.sliceFile('config-allowed.log')), /@config\/stack\.md/);
      const run = box.jidoka(['check']);
      assert.doesNotMatch(run.stdout, /config unchanged since start/);
    });

    it('allow --config refuses a guardrail file with an open question and keeps the old record', () => {
      box.runningSlice();
      const before = read(box.sliceFile('config-freeze.json'));
      write(join(box.configDir, 'test-facts.md'), '{{? which runner?}}\n');
      const allowed = box.jidoka(['allow', '--config']);
      assert.equal(allowed.status, 1);
      assert.match(allowed.stderr, /guardrails are not ready/);
      assert.equal(read(box.sliceFile('config-freeze.json')), before);
    });
  });

  describe('start', () => {
    it('refuses a config changed while planning, until the person allows it', () => {
      box.newSlice();
      writeConfig({ ...config(), commits: { maxBodyLines: 9 } });
      const refused = box.jidoka(['start']);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /changed after the slice started:\n  config\n/);
      assert.equal(box.state(), 'planning');
      assert.equal(box.jidoka(['allow', '--config']).status, 0);
      const started = box.jidoka(['start']);
      assert.equal(started.status, 0, started.stderr);
      assert.equal(box.state(), 'running');
    });

    it('records the config for a slice that has no record, when doctor matches', () => {
      box.newSlice();
      rmSync(box.sliceFile('config-freeze.json'));
      const started = box.jidoka(['start']);
      assert.equal(started.status, 0, started.stderr);
      assert.ok(existsSync(box.sliceFile('config-freeze.json')));
    });

    it('refuses a slice with no record of its config when doctor does not match', () => {
      box.newSlice();
      rmSync(box.sliceFile('config-freeze.json'));
      writeConfig({ ...config(), commits: { maxBodyLines: 9 } });
      const started = box.jidoka(['start']);
      assert.equal(started.status, 1);
      assert.match(started.stderr, /changed after the last jidoka doctor run/);
    });
  });
});
