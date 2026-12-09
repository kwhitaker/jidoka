import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { parseConfig } from '../plugin/src/config.ts';
import { fileProblem, inScopePaths, recordsFor } from '../plugin/src/guardrails.ts';
import { ConfigError } from '../plugin/src/json.ts';
import { removeDir, tempDir, write } from './helpers.ts';

function parse(extra: Record<string, unknown> = {}) {
  return parseConfig(JSON.stringify({ gate: 'gate.ts', ...extra }));
}

function parseGuardrails(guardrails: unknown) {
  return parse({ guardrails }).guardrails;
}

function refuses(guardrails: unknown, message: RegExp): void {
  assert.throws(
    () => parseGuardrails(guardrails),
    (error) => error instanceof ConfigError && message.test(error.message),
  );
}

describe('guardrails config: waivers', () => {
  it('refuses a waiver for an item that cannot be waived', () => {
    refuses({ waivers: [{ item: 'browser', reason: 'no browser here' }] }, /waivers\[0\]\.item must be one of/);
  });

  it('refuses a waiver with an empty reason', () => {
    refuses({ waivers: [{ item: 'lint', reason: '' }] }, /waives lint without a reason/);
  });

  it('refuses a waiver whose reason is only spaces', () => {
    refuses({ waivers: [{ item: 'lint', reason: '   ' }] }, /waives lint without a reason/);
  });

  it('refuses a waiver with no reason at all', () => {
    refuses({ waivers: [{ item: 'login' }] }, /waives login without a reason/);
  });

  it('refuses a waiver that is not an object', () => {
    refuses({ waivers: ['lint'] }, /waivers\[0\] must be an object/);
  });

  it('refuses a waivers value that is not a list', () => {
    refuses({ waivers: { item: 'lint', reason: 'x' } }, /waivers must be a list/);
  });

  it('names the index of the bad waiver', () => {
    refuses({ waivers: [{ item: 'lint', reason: 'fine' }, { item: 'nope', reason: 'x' }] }, /waivers\[1\]\.item/);
  });

  it('keeps a valid waiver and trims its reason', () => {
    const { waivers } = parseGuardrails({ waivers: [{ item: 'stack', reason: '  legacy repo  ' }] });
    assert.deepEqual(waivers, [{ item: 'stack', reason: 'legacy repo' }]);
  });
});

describe('guardrails config: rule pointers', () => {
  it('refuses "generic" for test facts', () => {
    refuses({ testFacts: 'generic' }, /testFacts has no generic version/);
  });

  it('reads one path or a list of paths for test facts', () => {
    assert.deepEqual(parseGuardrails({ testFacts: 'facts.md' }).testFacts, ['facts.md']);
    assert.deepEqual(parseGuardrails({ testFacts: ['a.md', 'b.md'] }).testFacts, ['a.md', 'b.md']);
  });

  it('accepts "generic" for the testing and prior-art rules', () => {
    const guardrails = parseGuardrails({ testing: 'generic', priorArt: 'generic' });
    assert.equal(guardrails.testing, 'generic');
    assert.equal(guardrails.priorArt, 'generic');
  });

  it('refuses an empty list of paths', () => {
    refuses({ testing: [] }, /testing must name at least one path/);
  });

  it('refuses a blank path', () => {
    refuses({ priorArt: ['a.md', ' '] }, /priorArt must name at least one path, and no empty ones/);
  });

  it('leaves unset pointers undefined', () => {
    const guardrails = parseGuardrails(undefined);
    assert.equal(guardrails.testing, undefined);
    assert.equal(guardrails.testFacts, undefined);
    assert.equal(guardrails.priorArt, undefined);
  });

  it('refuses a guardrails value that is not an object', () => {
    refuses('yes', /guardrails must be an object/);
  });
});

describe('guardrails config: commands', () => {
  it('refuses a command name it does not know', () => {
    refuses({ commands: { build: ['npm', 'run', 'build'] } }, /commands\.build is not one of: typecheck, lint, test, format/);
  });

  it('refuses an empty command list', () => {
    refuses({ commands: { lint: [] } }, /commands\.lint must name a command/);
  });

  it('refuses a command that is a string and not a list', () => {
    refuses({ commands: { lint: 'npm run lint' } }, /commands\.lint must be a list of strings/);
  });

  it('keeps the four command names it knows', () => {
    const commands = parseGuardrails({
      commands: { typecheck: ['tsc'], lint: ['eslint', '.'], test: ['npm', 'test'], format: ['prettier', '--check', '.'] },
    }).commands;
    assert.deepEqual(commands, {
      typecheck: ['tsc'],
      lint: ['eslint', '.'],
      test: ['npm', 'test'],
      format: ['prettier', '--check', '.'],
    });
  });
});

describe('guardrails config: stack', () => {
  it('drops a trailing slash from a prefix', () => {
    assert.deepEqual(parseGuardrails({ stack: { 'src/ui/': 'adr/ui.md' } }).stack, { 'src/ui': ['adr/ui.md'] });
  });

  it('drops a leading ./ from a prefix', () => {
    assert.deepEqual(parseGuardrails({ stack: { './lib/': ['adr/lib.md'] } }).stack, { lib: ['adr/lib.md'] });
  });

  it('turns "." and "./" into the whole-repo prefix', () => {
    assert.deepEqual(parseGuardrails({ stack: { '.': 'a.md' } }).stack, { '': ['a.md'] });
    assert.deepEqual(parseGuardrails({ stack: { './': 'a.md' } }).stack, { '': ['a.md'] });
  });

  it('turns backslashes in a prefix into slashes', () => {
    assert.deepEqual(parseGuardrails({ stack: { 'src\\ui\\': 'a.md' } }).stack, { 'src/ui': ['a.md'] });
  });

  it('refuses a record list that is empty', () => {
    refuses({ stack: { src: [] } }, /stack\["src"\] must name at least one path/);
  });

  it('refuses a stack that is not an object', () => {
    refuses({ stack: ['a.md'] }, /guardrails\.stack must be an object/);
  });

  it('defaults to an empty map', () => {
    assert.deepEqual(parseGuardrails({}).stack, {});
  });
});

describe('guardrails config: reminder', () => {
  it('refuses reminder.lines of 0', () => {
    refuses({ reminder: { lines: 0 } }, /reminder\.lines must be a whole number of 1 or more/);
  });

  it('refuses a negative, fractional or text reminder.lines', () => {
    refuses({ reminder: { lines: -3 } }, /reminder\.lines/);
    refuses({ reminder: { lines: 2.5 } }, /reminder\.lines/);
    refuses({ reminder: { lines: '50' } }, /reminder\.lines/);
  });

  it('accepts reminder.lines of 1', () => {
    assert.equal(parseGuardrails({ reminder: { lines: 1 } }).reminder.lines, 1);
  });

  it('defaults to 150 lines', () => {
    assert.equal(parseGuardrails({}).reminder.lines, 150);
  });

  it('defaults the reminder paths to the code files of the whole repo', () => {
    const { paths } = parseGuardrails({}).reminder;
    assert.deepEqual(paths, ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.vue', '*.svelte']);
  });

  it('defaults the reminder paths to the code files under paths.source', () => {
    const { paths } = parse({ paths: { source: 'src/' } }).guardrails.reminder;
    assert.equal(paths[0], 'src/**/*.ts');
    assert.equal(paths.length, 10);
    assert.ok(paths.every((path) => path.startsWith('src/**/*.')));
  });

  it('excludes the spec files by default', () => {
    assert.deepEqual(parseGuardrails({}).reminder.exclude, ['*.spec.ts', '*.test.ts']);
  });

  it('excludes the configured spec suffixes by default', () => {
    const { exclude } = parse({ paths: { specSuffix: ['.e2e.ts'] } }).guardrails.reminder;
    assert.deepEqual(exclude, ['*.e2e.ts']);
  });

  it('keeps the paths and excludes the config gives', () => {
    const { paths, exclude } = parseGuardrails({ reminder: { paths: ['app/**/*.ts'], exclude: ['*.gen.ts'] } }).reminder;
    assert.deepEqual(paths, ['app/**/*.ts']);
    assert.deepEqual(exclude, ['*.gen.ts']);
  });
});

describe('guardrails config: defaults', () => {
  it('has no waivers, commands, baseline or optional rules when guardrails is absent', () => {
    const guardrails = parseGuardrails(undefined);
    assert.deepEqual(guardrails.waivers, []);
    assert.deepEqual(guardrails.commands, {});
    assert.equal(guardrails.suppressions, undefined);
    assert.equal(guardrails.decisionRecords, undefined);
    assert.equal(guardrails.enforcement, undefined);
  });

  it('refuses a suppressions baseline that is not a string', () => {
    refuses({ suppressions: ['a.json'] }, /suppressions must be a string/);
  });
});

describe('inScopePaths', () => {
  it('reads backticked paths', () => {
    const text = '# Slice\n\n## In scope\n\nChange `src/a.ts` and `src/b/**`.\n\n## Out of scope\n\n`src/c.ts`\n';
    assert.deepEqual(inScopePaths(text), ['src/a.ts', 'src/b/**']);
  });

  it('reads the first word of each line when nothing is backticked', () => {
    const text = '## In scope\n- src/a.ts the main file\n* src/b.ts\n1. src/c.ts\n2) src/d.ts\n\n## Notes\nignored\n';
    assert.deepEqual(inScopePaths(text), ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts']);
  });

  it('prefers backticked paths over plain words', () => {
    assert.deepEqual(inScopePaths('## In scope\n- touch `src/a.ts` only\n'), ['src/a.ts']);
  });

  it('reads the section when it is the last one in the file', () => {
    assert.deepEqual(inScopePaths('## In scope\n- src/a.ts'), ['src/a.ts']);
  });

  it('returns nothing when there is no In scope section', () => {
    assert.deepEqual(inScopePaths('# Slice\n\n## Goal\n`src/a.ts`\n'), []);
  });

  it('returns nothing for an empty section', () => {
    assert.deepEqual(inScopePaths('## In scope\n\n## Goal\n- src/a.ts\n'), []);
  });

  it('reads a section with Windows line endings', () => {
    assert.deepEqual(inScopePaths('## In scope\r\n- `src/a.ts`\r\n\r\n## Goal\r\n'), ['src/a.ts']);
  });
});

describe('recordsFor', () => {
  const stack = {
    '': ['repo.md'],
    src: ['src.md'],
    'src/ui': ['ui.md', 'ui-extra.md'],
    client: ['client.md'],
  };

  it('picks the records of the longest prefix that holds the path', () => {
    assert.deepEqual(recordsFor('src/ui/button.ts', stack), { prefix: 'src/ui', records: ['ui.md', 'ui-extra.md'] });
    assert.deepEqual(recordsFor('src/api/a.ts', stack), { prefix: 'src', records: ['src.md'] });
  });

  it('lets the empty prefix cover every path', () => {
    assert.deepEqual(recordsFor('tools/run.ts', stack), { prefix: '', records: ['repo.md'] });
  });

  it('returns nothing when no prefix holds the path', () => {
    assert.equal(recordsFor('tools/run.ts', { src: ['src.md'] }), undefined);
  });

  it('matches a path equal to the prefix', () => {
    assert.equal(recordsFor('src', { src: ['src.md'] })?.prefix, 'src');
  });

  it('does not match a folder that only shares the start of the prefix name', () => {
    assert.equal(recordsFor('client2/a.ts', { client: ['client.md'] }), undefined);
  });

  it('uses the literal prefix of a glob scope path', () => {
    assert.deepEqual(recordsFor('client/**', stack), { prefix: 'client', records: ['client.md'] });
    assert.deepEqual(recordsFor('client/app/**/*.ts', stack), { prefix: 'client', records: ['client.md'] });
    assert.deepEqual(recordsFor('src/ui/*.tsx', stack)?.prefix, 'src/ui');
  });

  it('falls back to a shorter prefix when the glob starts before the longer one', () => {
    assert.equal(recordsFor('src/*/a.ts', stack)?.prefix, 'src');
  });

  it('covers a glob that starts at the repo root only with the empty prefix', () => {
    assert.equal(recordsFor('**/*.ts', { src: ['src.md'] }), undefined);
    assert.equal(recordsFor('**/*.ts', stack)?.prefix, '');
  });

  it('ignores a leading ./ on the path', () => {
    assert.equal(recordsFor('./client/a.ts', stack)?.prefix, 'client');
  });
});

describe('fileProblem', () => {
  let dir: string;

  beforeEach(() => {
    dir = tempDir('jidoka-file-problem-');
  });

  afterEach(() => {
    removeDir(dir);
  });

  it('reports a file that does not exist, with the shown name', () => {
    assert.equal(fileProblem(join(dir, 'gone.md'), 'adr/gone.md'), 'adr/gone.md does not exist');
  });

  it('reports a folder as not a file', () => {
    assert.equal(fileProblem(dir, 'adr'), 'adr does not exist');
  });

  it('reports an empty file', () => {
    write(join(dir, 'empty.md'), '');
    assert.equal(fileProblem(join(dir, 'empty.md'), 'empty.md'), 'empty.md is empty');
  });

  it('reports a file with only whitespace as empty', () => {
    write(join(dir, 'blank.md'), '  \n\t\n');
    assert.equal(fileProblem(join(dir, 'blank.md'), 'blank.md'), 'blank.md is empty');
  });

  it('counts one open marker as one question', () => {
    write(join(dir, 'one.md'), '# Title\n\n{{? Which framework?}}\n');
    assert.equal(fileProblem(join(dir, 'one.md'), 'one.md'), 'one.md has 1 unanswered question ({{? markers)');
  });

  it('counts several open markers as questions', () => {
    write(join(dir, 'many.md'), '{{? a}}\n{{? b}} and {{? c}}\n');
    assert.equal(fileProblem(join(dir, 'many.md'), 'many.md'), 'many.md has 3 unanswered questions ({{? markers)');
  });

  it('returns nothing for a filled file', () => {
    write(join(dir, 'ok.md'), '# Decision\n\nWe use Vitest. A {{ plain }} brace pair is fine.\n');
    assert.equal(fileProblem(join(dir, 'ok.md'), 'ok.md'), undefined);
  });
});
