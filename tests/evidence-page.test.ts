import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { join } from 'node:path';

import { writeEvidencePage } from '../plugin/src/evidence-page.ts';
import { read, removeDir, tempDir, write } from './helpers.ts';

describe('evidence page', () => {
  let sliceDir: string;

  beforeEach(() => {
    sliceDir = tempDir();
  });

  afterEach(() => {
    removeDir(sliceDir);
  });

  it('pairs light and dark and links the report to each shot', () => {
    for (const name of ['1-button-light.png', '1-button-dark.png', '2-empty.png']) {
      write(join(sliceDir, 'evidence', name), 'png');
    }
    write(
      join(sliceDir, 'report.md'),
      'See evidence/1-button-dark.png and evidence/missing.png <b>\n',
    );
    const out = writeEvidencePage(sliceDir);
    const page = read(out);
    assert.equal(out, join(sliceDir, 'evidence', 'index.html'));
    assert.equal(page.split('<figure>').length - 1, 2);
    assert.equal(page.split('class="pair"').length - 1, 1);
    assert.ok(page.includes('<a href="#shot-1-button-dark-png">evidence/1-button-dark.png</a>'));
    assert.ok(page.includes('evidence/missing.png &lt;b&gt;'));
    assert.ok(!page.includes('<script'));
  });
});
