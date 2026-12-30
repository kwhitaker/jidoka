import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';

import { changedSinceRed } from '../plugin/src/gate/frozen-tests.ts';
import { testFingerprint } from '../plugin/src/test-block.ts';
import { removeDir, tempDir, write } from './helpers.ts';

const SPEC = `describe('Form', () => {
  it('saves', () => {
    // the button is async
    const text = \`
one
\`;
    expect(save(text)).toBe('ok');
  });

  it.each([
    [1],
    [2],
  ])('loads %s rows', (count) => {
    expect(load(count)).toBe(count);
  });
});
`;

function same(before: string, after: string, title = 'saves'): void {
  assert.ok(testFingerprint(before, title));
  assert.equal(testFingerprint(after, title), testFingerprint(before, title));
}

function differs(before: string, after: string, title = 'saves'): void {
  assert.ok(testFingerprint(before, title));
  assert.notEqual(testFingerprint(after, title), testFingerprint(before, title));
}

describe('testFingerprint', () => {
  it('a new test before or after it changes nothing', () => {
    const more = "  it('more', () => {\n    expect(1).toBe(1);\n  });\n";
    same(SPEC, SPEC.replace("  it('saves'", `${more}  it('saves'`));
    same(SPEC, SPEC.replace(/\}\);\n$/, `\n${more}});\n`), 'loads 2 rows');
  });

  it('a one-line test last in its describe does not take in the end of the describe', () => {
    const one = "describe('a', () => {\n  it('saves', () => expect(1).toBe(2));\n});\n";
    same(one, one.replace(/\}\);\n$/, "  it('b', () => expect(1).toBe(1));\n});\n"));
  });

  it('formatting, line ends and comment lines change nothing', () => {
    same(SPEC, SPEC.replace("expect(save(text)).toBe('ok');", 'expect(\n      save(text),\n    ).toBe("ok")'));
    same(SPEC, SPEC.replace('    // the button is async\n', ''));
    same(SPEC, SPEC.replaceAll('\n', '\r\n'));
  });

  it('a changed, removed or commented-out assertion changes it', () => {
    differs(SPEC, SPEC.replace("toBe('ok')", 'toBeDefined()'));
    differs(SPEC, SPEC.replace("    expect(save(text)).toBe('ok');\n", ''));
    differs(SPEC, SPEC.replace('    expect(save', '    // expect(save'));
    differs(SPEC, SPEC.replace("it('saves'", "it.skip('saves'"));
  });

  it('a change to the cases or the body of a table test changes it', () => {
    differs(SPEC, SPEC.replace('    [2],\n', ''), 'loads 1 rows');
    differs(SPEC, SPEC.replace('toBe(count)', 'toBeTruthy()'), 'loads 1 rows');
  });

  it('finds a title that the formatter put on its own line', () => {
    const wrapped = "it(\n  'saves',\n  async () => {\n    expect(1).toBe(2);\n  },\n);\n";
    differs(wrapped, wrapped.replace('toBe(2)', 'toBe(1)'));
  });

  it('gives nothing for a title it cannot find or finds twice', () => {
    assert.equal(testFingerprint('it(name, () => {});\n', 'saves'), undefined);
    assert.equal(testFingerprint(SPEC + SPEC, 'saves'), undefined);
  });
});

describe('changedSinceRed', () => {
  let dir: string;
  let log: string;
  const line = (text: string): string =>
    `RED\tt\tsrc/a.spec.ts\tsaves\tAssertionError\t${testFingerprint(text, 'saves')}\n`;

  beforeEach(() => {
    dir = tempDir();
    log = join(dir, 'tdd.log');
    write(join(dir, 'src/a.spec.ts'), SPEC);
    write(log, line(SPEC));
  });

  afterEach(() => removeDir(dir));

  it('passes an unchanged test and names a changed one', () => {
    assert.deepEqual(changedSinceRed(log, dir), []);
    write(join(dir, 'src/a.spec.ts'), SPEC.replace("toBe('ok')", 'toBeDefined()'));
    assert.match(changedSinceRed(log, dir).join('\n'), /"saves" in src\/a\.spec\.ts changed after its red/);
  });

  it('names a test that is gone', () => {
    write(join(dir, 'src/a.spec.ts'), SPEC.replace("it('saves'", "it('stores'"));
    assert.match(changedSinceRed(log, dir).join('\n'), /was removed, renamed or moved/);
  });

  it('compares with the last red, not the first', () => {
    const fixed = SPEC.replace("toBe('ok')", "toBe('saved')");
    write(join(dir, 'src/a.spec.ts'), fixed);
    write(log, line(SPEC) + line(fixed));
    assert.deepEqual(changedSinceRed(log, dir), []);
  });

  it('passes a red from before fingerprints', () => {
    write(log, 'RED\tt\tsrc/a.spec.ts\tsaves\tAssertionError\n');
    write(join(dir, 'src/a.spec.ts'), '');
    assert.deepEqual(changedSinceRed(log, dir), []);
  });
});
