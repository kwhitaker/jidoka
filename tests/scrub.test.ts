import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

const SCRUB = resolve(import.meta.dirname, '../scripts/scrub.ts');
const WORD = 'zorblax';

const scratch = mkdtempSync(join(tmpdir(), 'jidoka-scrub-'));
let repo = '';
let list = '';
let counter = 0;

function git(...args: string[]): void {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function commitAll(message: string): void {
  git('add', '-A');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', message);
}

function scrub(env: Record<string, string> = {}): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [SCRUB], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, JIDOKA_SCRUB_LIST: undefined, JIDOKA_SCRUB_WORDS: list, ...env },
  });
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  counter += 1;
  repo = join(scratch, `repo-${counter}`);
  list = join(scratch, `list-${counter}`);
  spawnSync('git', ['init', '-q', repo]);
  writeFileSync(list, `# test list\n${WORD}\n/\\bTK-\\d+/\n`);
  writeFileSync(join(repo, 'readme.md'), 'clean text\n');
  commitAll('Add the readme');
});

after(() => rmSync(scratch, { recursive: true, force: true }));

describe('scrub', () => {
  it('passes a clean repo', () => {
    const result = scrub();
    assert.equal(result.status, 0, result.output);
  });

  it('refuses a planted word in the working tree, without printing the word', () => {
    writeFileSync(join(repo, 'notes.md'), `one\nsee ${WORD.toUpperCase()} here\n`);
    const result = scrub();
    assert.equal(result.status, 1);
    assert.match(result.output, /notes\.md:2 matches rule on line 2/);
    assert.doesNotMatch(result.output.toLowerCase(), new RegExp(WORD));
  });

  it('refuses a word that only history still holds', () => {
    writeFileSync(join(repo, 'old.md'), `${WORD}\n`);
    commitAll('Add a file');
    rmSync(join(repo, 'old.md'));
    commitAll('Remove the file');
    const result = scrub();
    assert.equal(result.status, 1);
    assert.match(result.output, /history old\.md/);
  });

  it('refuses a word in a commit message, and a regular expression rule', () => {
    writeFileSync(join(repo, 'a.md'), 'a\n');
    commitAll('Fix TK-123');
    const result = scrub();
    assert.equal(result.status, 1);
    assert.match(result.output, /commit [0-9a-f]{10}:\d+ matches rule on line 3/);
  });

  it('refuses a word in a file path', () => {
    writeFileSync(join(repo, `${WORD}-gate.ts`), 'x\n');
    const result = scrub();
    assert.equal(result.status, 1);
    assert.match(result.output, /path "/);
  });

  it('refuses when the list is missing', () => {
    const result = scrub({ JIDOKA_SCRUB_WORDS: join(scratch, 'no-such-list') });
    assert.equal(result.status, 2);
    assert.match(result.output, /no scrub list/);
  });

  it('refuses a list inside the repo', () => {
    const inside = join(repo, 'words');
    writeFileSync(inside, `${WORD}\n`);
    const result = scrub({ JIDOKA_SCRUB_WORDS: inside });
    assert.equal(result.status, 2);
    assert.match(result.output, /inside the repo/);
  });

  it('refuses an empty list from CI', () => {
    const result = scrub({ JIDOKA_SCRUB_LIST: '' });
    assert.equal(result.status, 2);
    assert.match(result.output, /SCRUB_WORDS secret/);
  });

  it('reads the list text from JIDOKA_SCRUB_LIST', () => {
    writeFileSync(join(repo, 'b.md'), 'quux\n');
    const result = scrub({ JIDOKA_SCRUB_LIST: 'quux\n' });
    assert.equal(result.status, 1);
  });
});
