import assert from 'node:assert/strict';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { parseConfig } from '../plugin/src/config.ts';
import type { GateSlice } from '../plugin/src/gate/api.ts';
import { checkedInApp } from '../plugin/src/gate/criteria-evidence.ts';
import type { SliceKind } from '../plugin/src/slice-kind.ts';
import { createLibrary } from '../plugin/src/gate/library.ts';
import { fakeCommand, git, removeDir, tempDir, withPath, write } from './helpers.ts';

const SCSS = 'src/ui/a/a.component.scss';

function configWith(extra: Record<string, unknown> = {}): ReturnType<typeof parseConfig> {
  return parseConfig(
    JSON.stringify({ gate: [{ check: 'cleanTree' }], paths: { source: 'src' }, ...extra }),
  );
}

describe('gate library', () => {
  let root: string;
  let repo: string;
  let sliceDir: string;
  let base: string;

  beforeEach(() => {
    root = tempDir();
    repo = join(root, 'repo');
    sliceDir = join(root, 'slice');
    git(root, 'init', '-q', 'repo');
    write(join(repo, 'README.md'), 'base\n');
    commit('base');
    base = git(repo, 'rev-parse', 'HEAD').trim();
  });

  afterEach(() => removeDir(root));

  function commit(message: string): void {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', message);
  }

  function sliceFor(config = configWith(), id = 'ab-12', kind: SliceKind = 'ui'): GateSlice {
    const changed = git(repo, 'diff', '--name-only', '--diff-filter=ACMR', base, 'HEAD')
      .split('\n')
      .filter(Boolean);
    return { id, dir: sliceDir, worktree: repo, base, mergeBase: base, changed, config, configDir: root, kind };
  }

  it('style lint runs the repo stylelint on the changed files when a config exists', async () => {
    write(join(repo, 'pnpm-lock.yaml'), '');
    write(join(repo, 'stylelint.config.mjs'), 'export default {};\n');
    commit('lockfile');
    base = git(repo, 'rev-parse', 'HEAD').trim();
    write(join(repo, SCSS), '.title {\n  margin: 0;\n}\n');
    commit('scss');
    const bin = join(root, 'bin');
    fakeCommand(
      bin,
      'pnpm',
      'console.log("stylelint ran on: " + process.argv.slice(4).join(" "));\nprocess.exit(2);\n',
    );
    const result = await withPathEnv(bin, () => createLibrary(sliceFor()).styleLint({ root: 'src/ui' }));
    assert.equal(result.passed, false);
    assert.ok(result.lines.includes(`stylelint ran on: ${SCSS}`), result.lines.join('\n'));
  });

  it('style lint passes with a note when the repo has no stylelint config', async () => {
    write(join(repo, SCSS), '.title {\n  margin: 0;\n}\n');
    commit('scss');
    const result = await createLibrary(sliceFor()).styleLint({ root: 'src/ui' });
    assert.equal(result.passed, true);
    assert.match(result.lines.join('\n'), /no stylelint config/i);
  });

  describe('commit messages', () => {
    const subject = { commits: { subject: '{KEY}: ', maxBodyLines: 3 } };

    function check(message: string, extra: Record<string, unknown> = subject) {
      write(join(repo, 'a.txt'), `${message}\n`);
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', message);
      return createLibrary(sliceFor(configWith(extra))).commitMessages();
    }

    it('passes a subject with the key prefix', () => {
      assert.equal(check('AB-12: add a thing').passed, true);
    });

    it('fails a subject without the key prefix', () => {
      const result = check('add a thing');
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /must start with 'AB-12: '/);
    });

    it('fails a body longer than maxBodyLines', () => {
      const result = check('AB-12: add a thing\n\none\ntwo\nthree\nfour');
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /4 lines; the limit is 3/);
    });

    it('fails a bullet list in the body', () => {
      const result = check('AB-12: add a thing\n\n- one');
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /bullet/);
    });

    it('allows bullets when the config allows them', () => {
      const extra = { commits: { subject: '{KEY}: ', bullets: true } };
      assert.equal(check('AB-12: add a thing\n\n- one', extra).passed, true);
    });

    it('takes the key from tracker.key when the config sets it', () => {
      write(join(repo, 'a.txt'), 'x\n');
      git(repo, 'add', '-A');
      git(repo, 'commit', '-q', '-m', 'CASEFILE-5: add a thing');
      const extra = { commits: { subject: '{KEY}: ' }, tracker: { key: 'CF-{number}' } };
      const result = createLibrary(sliceFor(configWith(extra), 'casefile-5')).commitMessages();
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /must start with 'CF-5: '/);
    });

    it('checks the subject against subjectPattern', () => {
      const extra = { commits: { subjectPattern: '^(feat|fix)(\\([^)]+\\))?: \\S' } };
      assert.equal(check('feat(forms): add a thing', extra).passed, true);
      const result = check('add a thing', extra);
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /must match/);
    });
  });

  describe('suppression baseline', () => {
    const baseline = 'eslint-design-system-suppressions.json';
    const counts = (count: number) => JSON.stringify({ 'src/a.ts': { 'some-rule': { count } } });

    beforeEach(() => {
      write(join(repo, baseline), counts(2));
      commit('baseline');
      base = git(repo, 'rev-parse', 'HEAD').trim();
    });

    it('fails when the baseline the config names grows', () => {
      write(join(repo, baseline), counts(3));
      commit('more suppressions');
      const result = createLibrary(sliceFor(configWith({ guardrails: { suppressions: baseline } }))).suppressionsNotGrown();
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /at base 2, now 3/);
    });

    it('finds a longer ESLint baseline name without the config', () => {
      write(join(repo, baseline), counts(3));
      commit('more suppressions');
      assert.equal(createLibrary(sliceFor()).suppressionsNotGrown().passed, false);
    });

    it('passes when the baseline shrinks', () => {
      write(join(repo, baseline), counts(1));
      commit('fewer suppressions');
      assert.equal(createLibrary(sliceFor(configWith({ guardrails: { suppressions: baseline } }))).suppressionsNotGrown().passed, true);
    });
  });

  describe('config changes', () => {
    const guarded = { paths: { source: 'src', guarded: ['vitest.config.*'] } };

    beforeEach(() => {
      write(join(repo, 'vitest.config.ts'), 'export default {};\n');
      commit('config');
      base = git(repo, 'rev-parse', 'HEAD').trim();
      write(join(repo, 'vitest.config.ts'), 'export default { test: {} };\n');
      commit('change config');
    });

    it('fails a changed guarded file, then passes once it is allowed', () => {
      const lib = createLibrary(sliceFor(configWith(guarded)));
      const result = lib.noConfigChanges();
      assert.equal(result.passed, false);
      assert.ok(result.lines.includes('  vitest.config.ts'), result.lines.join('\n'));
      write(join(sliceDir, 'allowed-config'), 'vitest.config.ts\n');
      assert.equal(lib.noConfigChanges().passed, true);
    });

    it('counts a guarded JSON file with only its keys reordered as unchanged, but not a changed value or array order', () => {
      const jsonGuard = configWith({ paths: { source: 'src', guarded: ['suppressions.json'] } });
      write(join(repo, 'suppressions.json'), JSON.stringify({ b: { count: 2 }, a: { count: 1 }, list: [1, 2] }, null, 2));
      commit('suppressions');
      base = git(repo, 'rev-parse', 'HEAD').trim();
      write(join(repo, 'suppressions.json'), JSON.stringify({ a: { count: 1 }, b: { count: 2 }, list: [1, 2] }, null, 2));
      commit('sort');
      const sorted = createLibrary(sliceFor(jsonGuard)).noConfigChanges();
      assert.equal(sorted.passed, true, sorted.lines.join('\n'));
      assert.match(sorted.lines.join('\n'), /suppressions\.json: only the order of its JSON keys changed/);
      write(join(repo, 'suppressions.json'), JSON.stringify({ a: { count: 1 }, b: { count: 2 }, list: [2, 1] }, null, 2));
      commit('reorder an array');
      assert.equal(createLibrary(sliceFor(jsonGuard)).noConfigChanges().passed, false);
      write(join(repo, 'suppressions.json'), JSON.stringify({ a: { count: 1 }, b: { count: 3 }, list: [1, 2] }, null, 2));
      commit('grow a count');
      assert.equal(createLibrary(sliceFor(jsonGuard)).noConfigChanges().passed, false);
    });
  });

  describe('report', () => {
    const lib = (): ReturnType<typeof createLibrary> => createLibrary(sliceFor());

    it('fails while a TODO is left', () => {
      write(join(sliceDir, 'report.md'), 'Comments added: 0\nTODO write this\n');
      const result = lib().reportWritten();
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /TODO placeholders/);
    });

    it('fails when a named evidence file is missing', () => {
      write(join(sliceDir, 'report.md'), 'Comments added: 0\nSee evidence/shot.png\n');
      const result = lib().reportWritten();
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /evidence\/shot\.png/);
    });

    it('fails until the report names each test recorded red again', () => {
      write(
        join(sliceDir, 'tdd.log'),
        'RED\tt1\tsrc/a.spec.ts\tsaves\tAssertionError\nRED\tt2\tsrc/a.spec.ts\tsaves\tAssertionError\n' +
          'AGAIN\tt2\tsrc/a.spec.ts\tsaves\tthe spec clicked the wrong button\n',
      );
      write(join(sliceDir, 'report.md'), 'Comments added: 0\n');
      const result = lib().reportWritten();
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /does not name "saves" \(src\/a\.spec\.ts\) under "## Tests recorded red again"/);
      write(
        join(sliceDir, 'report.md'),
        'Comments added: 0\n## Acceptance criteria\n"saves"\n## Tests recorded red again\n\nNone\n## Deviations\nNone\n',
      );
      assert.equal(lib().reportWritten().passed, false);
      write(
        join(sliceDir, 'report.md'),
        'Comments added: 0\n## Tests recorded red again\n\n"saves": the spec clicked the wrong button.\n## Deviations\nNone\n',
      );
      assert.equal(lib().reportWritten().passed, true);
    });

    it('passes a complete report', () => {
      write(join(sliceDir, 'report.md'), 'Comments added: 1\nSee evidence/shot.png\n');
      write(join(sliceDir, 'comments-added.txt'), 'OK   a.ts:1: why\n');
      write(join(sliceDir, 'evidence', 'shot.png'), 'png');
      assert.equal(lib().reportWritten().passed, true);
    });
  });

  it('test count not lower fails when a test is removed', () => {
    write(join(repo, 'src/a.test.ts'), "it('one', () => {});\nit('two', () => {});\n");
    commit('tests');
    base = git(repo, 'rev-parse', 'HEAD').trim();
    write(join(repo, 'src/a.test.ts'), "it('one', () => {});\n");
    commit('remove a test');
    const result = createLibrary(sliceFor()).testCountNotLower();
    assert.equal(result.passed, false);
    assert.equal(result.lines[0], 'test cases at base: 2, now: 1');
  });

  describe('criteria evidence', () => {
    const TABLE = [
      '## Acceptance criteria',
      '',
      '| # | Criterion | Source | Checked by |',
      '|---|---|---|---|',
      '| 1 | A stale run fails | issue | `sweep.spec.ts`: "fails a stale run" |',
      '| 2 | The screen leaves the spinner | issue | in the app: restart the API during recognition |',
      '| 3 | The status endpoint says failed | issue | `sweep.spec.ts`: "marks it failed", and a call to the API |',
      '| 4 | The person checks the email | issue | by hand: owner |',
      '',
    ].join('\n');

    function evidenceFor(kind: SliceKind, files: string[], report: string): ReturnType<ReturnType<typeof createLibrary>['criteriaEvidence']> {
      write(join(sliceDir, 'slice.md'), TABLE);
      for (const name of files) write(join(sliceDir, 'evidence', name), 'x');
      write(join(sliceDir, 'report.md'), report);
      return createLibrary(sliceFor(configWith({ paths: { source: 'src', specSuffix: ['.spec.ts'] } }), 'ab-12', kind)).criteriaEvidence();
    }

    it('knows which criteria are checked in the running app', () => {
      const suffixes = ['.spec.ts'];
      assert.equal(checkedInApp('`sweep.spec.ts`: "fails a stale run"', suffixes), false);
      assert.equal(checkedInApp('`sweep.spec.ts`: "the app call fails"', suffixes), false);
      assert.equal(checkedInApp('in the app: open the list', suffixes), true);
      assert.equal(checkedInApp('`a.spec.ts`: "x", and in the app', suffixes), true);
      assert.equal(checkedInApp('by hand: owner', suffixes), false);
    });

    it('needs an API call for each app criterion of an api slice, and no capture', () => {
      const report = 'evidence/ab-12-2-spinner.api.json and evidence/ab-12-3-status.api.json';
      const result = evidenceFor('api', ['ab-12-2-spinner.api.json', 'ab-12-3-status.api.json'], report);
      assert.equal(result.passed, true, result.lines.join('\n'));
    });

    it('refuses an api slice that has only a capture, and names the commands', () => {
      const result = evidenceFor('api', ['ab-12-2-spinner.png', 'ab-12-3-status.api.json'], 'evidence/ab-12-2-spinner.png evidence/ab-12-3-status.api.json');
      assert.equal(result.passed, false);
      assert.match(result.lines.join('\n'), /criterion 2 is checked in the running app, so it needs an API call .*jidoka api call/);
    });

    it('needs a capture for a ui slice, and either for a full-stack slice', () => {
      const files = ['ab-12-2-spinner-light.png', 'ab-12-3-status.api.json'];
      const report = 'evidence/ab-12-2-spinner-light.png evidence/ab-12-3-status.api.json';
      assert.match(evidenceFor('ui', files, report).lines.join('\n'), /criterion 3 .* needs a capture/);
      assert.equal(evidenceFor('full-stack', files, report).passed, true);
    });

    it('refuses evidence the report does not name', () => {
      const result = evidenceFor('api', ['ab-12-2-spinner.api.json', 'ab-12-3-status.api.json'], 'evidence/ab-12-2-spinner.api.json');
      assert.match(result.lines.join('\n'), /criterion 3: report\.md names none of evidence\/ab-12-3-status\.api\.json/);
    });
  });
});

async function withPathEnv<T>(bin: string, action: () => Promise<T>): Promise<T> {
  const saved = { ...process.env };
  const next = withPath(bin);
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined) process.env[key] = value;
  }
  try {
    return await action();
  } finally {
    for (const key of Object.keys(next)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}
