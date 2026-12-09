import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { duplicatedStyles } from '../plugin/src/gate/duplicate-styles.ts';
import { git, removeDir, tempDir, write } from './helpers.ts';

const CARD = '.card { color: red; padding: 4px; margin: 2px; }\n';
const CARD_REPEAT = '.tile { margin: 2px; color: red;\n  padding: 4px; }\n';
const LAYOUT_ONLY = '.row { display: flex; gap: 4px; align-items: center; }\n';

describe('duplicated styles', () => {
  let repo: string;

  beforeEach(() => {
    repo = tempDir();
    git(repo, 'init', '-q');
    write(`${repo}/src/ui/a.scss`, CARD);
    write(`${repo}/src/ui/layout-a.scss`, LAYOUT_ONLY);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'base');
  });

  afterEach(() => removeDir(repo));

  const run = (files: string[]): string[] =>
    duplicatedStyles({ root: 'src/ui', base: 'HEAD', files, cwd: repo });

  it('reports a body added that another file already has', () => {
    write(`${repo}/src/ui/b.scss`, CARD_REPEAT);
    const found = run(['src/ui/b.scss']);
    assert.equal(found.length, 1);
    assert.match(found[0] ?? '', /src\/ui\/a\.scss: \.card/);
    assert.match(found[0] ?? '', /src\/ui\/b\.scss: \.tile/);
  });

  it('ignores a layout-only body', () => {
    write(`${repo}/src/ui/layout-b.scss`, LAYOUT_ONLY);
    assert.deepEqual(run(['src/ui/layout-b.scss']), []);
  });

  it('does not blame a repeat that was already at the base', () => {
    write(`${repo}/src/ui/b.scss`, CARD_REPEAT);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'repeat');
    write(`${repo}/src/ui/b.scss`, `${CARD_REPEAT}.other { color: blue; }\n`);
    assert.deepEqual(run(['src/ui/b.scss']), []);
  });
});
