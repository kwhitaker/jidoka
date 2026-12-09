import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

export type GitResult = { status: number; stdout: string; stderr: string };

export function git(cwd: string, args: string[]): GitResult {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

export function gitOut(cwd: string, args: string[]): string {
  return git(cwd, args).stdout.trim();
}

export function gitOk(cwd: string, args: string[]): boolean {
  return git(cwd, args).status === 0;
}

export function gitLines(cwd: string, args: string[]): string[] {
  return git(cwd, args)
    .stdout.split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');
}

// git prints forward slashes on every system; Node's paths use the native form.
function native(path: string): string {
  return resolve(path);
}

export function topLevel(path: string): string | undefined {
  const result = git(path, ['rev-parse', '--show-toplevel']);
  return result.status === 0 ? native(result.stdout.trim()) : undefined;
}

export function mainCheckout(path: string): string | undefined {
  const result = git(path, ['worktree', 'list', '--porcelain']);
  if (result.status !== 0) {
    return undefined;
  }
  const first = result.stdout.split('\n')[0] ?? '';
  return first.startsWith('worktree ') ? native(first.slice('worktree '.length)) : undefined;
}

export function commonDir(path: string): string | undefined {
  const result = git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  return result.status === 0 ? native(result.stdout.trim()) : undefined;
}

export function samePath(a: string, b: string): boolean {
  if (process.platform === 'win32' || process.platform === 'darwin') {
    return native(a).toLowerCase() === native(b).toLowerCase();
  }
  return native(a) === native(b);
}
