import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';

import { criteriaMisses } from '../plugin/src/gate/criteria-specs.ts';
import { git, removeDir, tempDir, write } from './helpers.ts';

const SLICE = `# Slice

| # | Criterion | Source | Checked by |
|---|---|---|---|
| 1 | Saves | ticket | \`form.component.spec.ts\`: "saves the form" |
| 2 | Loads | ticket | \`form.component.spec.ts\`: "loads %s rows" |
| 3 | Looks right | mock | browser steps |
| 4 | Missing file | ticket | \`gone.component.spec.ts\`: "anything" |
`;

const SPEC = `describe('Form', () => {
  it('saves the form', () => {});
  it('loads \${count} rows', () => {});
});
`;

describe('criteria specs', () => {
  let repo: string;
  let sliceMd: string;
  let log: string;

  beforeEach(() => {
    repo = tempDir();
    git(repo, 'init', '-q');
    write(join(repo, 'src/ui/form.component.spec.ts'), SPEC);
    git(repo, 'add', '-A');
    sliceMd = join(repo, 'slice.md');
    write(sliceMd, SLICE);
    log = join(repo, 'tdd.log');
  });

  afterEach(() => {
    removeDir(repo);
  });

  function check(tddLog?: string): string[] {
    return criteriaMisses({
      sliceMd,
      root: 'src/ui',
      suffixes: ['.spec.ts'],
      tddLog,
      cwd: repo,
    });
  }

  it('names each missing spec file and skips browser checks', () => {
    assert.deepEqual(check(), [
      'criterion 4: no spec file named gone.component.spec.ts under src/ui',
      'criterion 4: no test "anything" in any .spec.ts file',
    ]);
  });

  it('a missing red fails and a recorded red passes', () => {
    write(sliceMd, SLICE.split('| 3 |')[0] as string);
    write(log, 'RED\tt\tsrc/ui/form.component.spec.ts\tsaves the form\tAssertionError\n');
    assert.deepEqual(check(log), [
      'criterion 2: no `jidoka red` line for "loads %s rows" in form.component.spec.ts',
    ]);
    appendFileSync(log, 'RED\tt\tsrc/ui/form.component.spec.ts\tloads 3 rows\tAssertionError\n');
    assert.deepEqual(check(log), []);
  });

  it('a test name not in the file is a miss', () => {
    write(
      sliceMd,
      SLICE.replace('saves the form', 'submits the form').split('| 2 |')[0] as string,
    );
    assert.ok(
      check().includes('criterion 1: no test "submits the form" in src/ui/form.component.spec.ts'),
    );
  });
});
