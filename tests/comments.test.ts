import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { listAddedComments } from '../plugin/src/gate/comments.ts';
import { git, removeDir, tempDir, write } from './helpers.ts';

describe('added comments', () => {
  let repo: string;

  beforeEach(() => {
    repo = tempDir();
    git(repo, 'init', '-q');
    write(`${repo}/a.ts`, 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'base');
  });

  afterEach(() => removeDir(repo));

  async function listFor(source: string, keyPattern?: string): Promise<string[]> {
    write(`${repo}/a.ts`, `export const a = 1;\n${source}`);
    git(repo, 'commit', '-q', '-am', 'change');
    return listAddedComments({ base: 'HEAD~1', cwd: repo, keyPattern });
  }

  it('flags a comment naming a configured key', async () => {
    const lines = await listFor('// fixes ab-12 here\nexport const b = 2;\n', 'ab-\\d+');
    assert.equal(lines.length, 1);
    assert.match(lines[0] ?? '', /^BAD {2}names an issue, a PR, or a review \| a\.ts:2:/);
  });

  it('flags a comment naming a hash number', async () => {
    const lines = await listFor('// see #123\nexport const b = 2;\n', '#\\d+');
    assert.match(lines[0] ?? '', /^BAD /);
  });

  it('flags a divider comment', async () => {
    const lines = await listFor('// ==========\nexport const b = 2;\n');
    assert.match(lines[0] ?? '', /^BAD {2}divider or banner/);
  });

  it('accepts an ordinary comment', async () => {
    const lines = await listFor('// the cache is cold on first call\nexport const b = 2;\n');
    assert.deepEqual(lines, ['OK   a.ts:2: // the cache is cold on first call']);
  });

  it('does not list a directive', async () => {
    const lines = await listFor('// eslint-disable-next-line no-console\nexport const b = 2;\n');
    assert.deepEqual(lines, []);
  });
});
