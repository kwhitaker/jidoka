import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { GIT_IDENTITY, SRC, git, removeDir, tempDir, write } from './helpers.ts';

const CLI = join(SRC, 'cli.ts');

type Decision = { block: boolean; message?: string };

// A file of N lines as the hook counts them: the text split on newlines, with no final newline.
function fileOf(count: number): string {
  return Array.from({ length: count }, (_, index) => `export const v${index} = ${index};`).join('\n');
}

describe('prior-art reminder hook', () => {
  let root: string;
  let repo: string;
  let configHome: string;

  beforeEach(() => {
    root = tempDir('jidoka-reminder-');
    repo = join(root, 'proj');
    configHome = join(root, 'config');
    git(root, 'init', '-q', '-b', 'main', 'proj');
    write(join(repo, 'README.md'), 'readme\n');
    write(join(repo, 'src', 'existing.ts'), 'export const a = 1;\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'Add the files');
  });

  afterEach(() => {
    removeDir(root);
  });

  function setConfig(config: Record<string, unknown>): void {
    const full = { gate: [{ check: 'cleanTree' }], ...config };
    write(join(configHome, 'jidoka', 'projects', 'proj', 'config.json'), JSON.stringify(full));
  }

  function newFile(input: string): { raw: string; decision: Decision } {
    const run = spawnSync(process.execPath, [CLI, 'hook', 'new-file'], {
      cwd: repo,
      input,
      encoding: 'utf8',
      env: { ...process.env, ...GIT_IDENTITY, XDG_CONFIG_HOME: configHome },
    });
    assert.equal(run.status, 0, run.stderr);
    return { raw: run.stdout.trim(), decision: JSON.parse(run.stdout) as Decision };
  }

  function remind(path: string, content: string, cwd = repo): Decision {
    return newFile(JSON.stringify({ cwd, path, content })).decision;
  }

  it('names the line count of a new file over 150 lines and stays quiet at 150', () => {
    setConfig({});
    const over = remind('src/big.ts', fileOf(151));
    assert.equal(over.block, false);
    assert.match(over.message ?? '', /has 151 lines/);
    assert.equal(remind('src/ok.ts', fileOf(150)).message, undefined);
  });

  it('accepts an absolute path', () => {
    setConfig({});
    assert.match(remind(join(repo, 'src', 'big.ts'), fileOf(151)).message ?? '', /has 151 lines/);
  });

  // macOS temp folders sit behind a link and Windows ones may use short names, while git prints
  // the real path.
  it('accepts a path that reaches the repo through a linked folder', () => {
    setConfig({});
    const linked = join(root, 'linked');
    symlinkSync(repo, linked, 'junction');
    assert.match(remind(join(linked, 'src', 'big.ts'), fileOf(151), linked).message ?? '', /has 151 lines/);
  });

  it('stays quiet for a file that already exists', () => {
    setConfig({});
    assert.deepEqual(remind('src/existing.ts', fileOf(300)), { block: false });
  });

  it('stays quiet for a spec file', () => {
    setConfig({});
    assert.deepEqual(remind('src/big.spec.ts', fileOf(300)), { block: false });
    assert.deepEqual(remind('src/big.test.ts', fileOf(300)), { block: false });
  });

  it('follows guardrails.reminder paths and lines', () => {
    setConfig({ guardrails: { reminder: { paths: ['client/**'], lines: 10 } } });
    assert.deepEqual(remind('server/x.ts', fileOf(20)), { block: false });
    const hit = remind('client/x.ts', fileOf(20));
    assert.match(hit.message ?? '', /has 20 lines/);
  });

  it('names the repo prior-art files when priorArt points at them', () => {
    setConfig({ guardrails: { priorArt: ['CLAUDE.md', 'docs/prior-art-rules.md'] } });
    const message = remind('src/big.ts', fileOf(151)).message ?? '';
    assert.match(message, /\(CLAUDE\.md and docs\/prior-art-rules\.md\)/);
  });

  it('names the generic prior-art page otherwise', () => {
    setConfig({});
    assert.match(remind('src/big.ts', fileOf(151)).message ?? '', /prior-art\.md/);
    setConfig({ guardrails: { priorArt: 'generic' } });
    assert.match(remind('src/big.ts', fileOf(151)).message ?? '', /prior-art\.md/);
  });

  it('never blocks: no config, a path outside the repo, and invalid input all pass', () => {
    assert.deepEqual(remind('src/big.ts', fileOf(300)), { block: false });
    setConfig({});
    assert.deepEqual(remind(join(root, 'elsewhere', 'big.ts'), fileOf(300)), { block: false });
    assert.deepEqual(remind('../elsewhere/big.ts', fileOf(300)), { block: false });
    assert.equal(newFile('this is not json').raw, '{"block":false}');
    assert.equal(newFile(JSON.stringify({ cwd: repo })).raw, '{"block":false}');
  });

  it('never blocks when the config is invalid', () => {
    write(join(configHome, 'jidoka', 'projects', 'proj', 'config.json'), JSON.stringify({ paths: {} }));
    assert.deepEqual(remind('src/big.ts', fileOf(300)), { block: false });
  });

  it('covers only src/ by default when paths.source is src', () => {
    setConfig({ paths: { source: 'src' } });
    assert.match(remind('src/deep/big.ts', fileOf(151)).message ?? '', /has 151 lines/);
    assert.deepEqual(remind('scripts/big.ts', fileOf(151)), { block: false });
    assert.deepEqual(remind('big.ts', fileOf(151)), { block: false });
  });
});
