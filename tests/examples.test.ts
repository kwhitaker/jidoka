import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseConfig } from '../plugin/src/config.ts';

const EXAMPLES = join(import.meta.dirname, '..', 'examples');

describe('examples', () => {
  const folders = readdirSync(EXAMPLES, { withFileTypes: true }).filter((entry) => entry.isDirectory());

  it('has at least one example', () => {
    assert.ok(folders.length > 0);
  });

  for (const folder of folders) {
    it(`${folder.name}: the config loads`, () => {
      const config = parseConfig(readFileSync(join(EXAMPLES, folder.name, 'config.json'), 'utf8'));
      assert.ok(Object.keys(config.gates).length > 0);
    });

    it(`${folder.name}: each @config file the config names exists`, () => {
      const text = readFileSync(join(EXAMPLES, folder.name, 'config.json'), 'utf8');
      for (const match of text.matchAll(/"@config\/([^"]+)"/g)) {
        assert.ok(existsSync(join(EXAMPLES, folder.name, match[1] ?? '')), `missing ${match[1]}`);
      }
    });
  }
});
