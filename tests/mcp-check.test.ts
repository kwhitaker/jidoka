import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { removeDir, SRC, tempDir, write } from './helpers.ts';

describe('mcp check', () => {
  let root: string;

  beforeEach(() => {
    root = tempDir();
  });

  afterEach(() => removeDir(root));

  function check(script: string) {
    const server = join(root, 'server.mjs');
    write(server, script);
    return spawnSync(
      process.execPath,
      [join(SRC, 'mcp-check.ts'), process.execPath, server],
      { encoding: 'utf8', timeout: 30_000 },
    );
  }

  it('passes when the server answers the handshake', () => {
    const result = check(
      [
        "process.stdin.once('data', () => {",
        '  console.log(\'{"result":{"serverInfo":{"name":"x"}}}\');',
        '});',
        'setTimeout(() => {}, 30000);',
      ].join('\n'),
    );
    assert.equal(result.status, 0);
  });

  it('fails with the output when the server exits', () => {
    const result = check('console.log("npm error EBADDEVENGINES");\nprocess.exit(1);\n');
    assert.equal(result.status, 1);
    assert.match(result.stdout, /EBADDEVENGINES/);
  });
});
