import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import assert from 'node:assert/strict';

export const REPO = resolve(import.meta.dirname, '..');
export const PLUGIN = join(REPO, 'plugin');
export const SRC = join(PLUGIN, 'src');

// A machine without a git identity cannot commit, and the tests commit.
export const GIT_IDENTITY: Record<string, string> = {
  GIT_AUTHOR_NAME: 'jidoka-test',
  GIT_AUTHOR_EMAIL: 'jidoka-test@example.com',
  GIT_COMMITTER_NAME: 'jidoka-test',
  GIT_COMMITTER_EMAIL: 'jidoka-test@example.com',
};

export function tempDir(prefix = 'jidoka-test-'): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function removeDir(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

export function write(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

export function read(path: string): string {
  return readFileSync(path, 'utf8');
}

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...GIT_IDENTITY },
  });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout;
}

// Puts a Node script in a folder as the command <name>, on every system. Windows cannot start a
// script from its first line, so the command there is a .cmd file.
export function fakeCommand(binDir: string, name: string, source: string): void {
  write(join(binDir, `${name}.mjs`), source);
  const launcher = join(binDir, name);
  write(launcher, `#!/bin/sh\nexec "${process.execPath}" "$(dirname "$0")/${name}.mjs" "$@"\n`);
  chmodSync(launcher, 0o755);
  write(join(binDir, `${name}.cmd`), `@"${process.execPath}" "%~dp0${name}.mjs" %*\r\n`);
}

export function withPath(binDir: string, env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [key]: `${binDir}${process.platform === 'win32' ? ';' : ':'}${env[key] ?? ''}` };
}

export function now(): number {
  return Math.floor(Date.now() / 1000);
}
