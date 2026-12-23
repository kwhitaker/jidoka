// The commit each piece of evidence was saved at, so the gate can tell when the code changed after
// it. An API call holds its own stamp. A capture is an image, so its stamp is in evidence/commits.json.
import { basename, join } from 'node:path';

import { readText, writeText } from './files.ts';
import { gitLines, gitOk, gitOut } from './git.ts';
import { matchesGlob } from './glob.ts';
import { inScopePaths, isSpecPath, normalPrefix } from './guardrails.ts';

// `uncommitted`: the in-scope files whose content the commit does not hold.
export type Stamp = { commit: string; uncommitted: string[] };

const CAPTURE_STAMPS = 'commits.json';

// A brace pattern is not a glob here, so it covers its whole folder.
function covers(scope: string, path: string): boolean {
  const literal = normalPrefix(scope);
  if (literal === '' || path === literal || path.startsWith(`${literal}/`)) return true;
  if (scope.includes('{')) {
    const folder = scope.slice(0, scope.lastIndexOf('/', scope.search(/[*?{]/)) + 1);
    return path.startsWith(folder.replace(/^\.\//, ''));
  }
  return /[*?]/.test(scope) && matchesGlob(path, scope);
}

// With no In scope paths, every path counts. The running app never loads a spec, so none counts.
export function inScopeOnly(paths: string[], sliceMarkdown: string, specSuffix: string[]): string[] {
  const scope = inScopePaths(sliceMarkdown);
  return [...new Set(paths)].filter((path) => !isSpecPath(path, specSuffix) && (scope.length === 0 || scope.some((entry) => covers(entry, path)))).sort();
}

function names(worktree: string, args: string[]): string[] {
  return gitLines(worktree, ['-c', 'core.quotePath=false', ...args]);
}

export function stampNow(worktree: string, sliceDir: string, specSuffix: string[]): Stamp {
  const dirty = [
    ...names(worktree, ['diff', '--name-only', '--no-renames', 'HEAD']),
    ...names(worktree, ['ls-files', '--others', '--exclude-standard']),
  ];
  return {
    commit: gitOut(worktree, ['rev-parse', 'HEAD']),
    uncommitted: inScopeOnly(dirty, readText(join(sliceDir, 'slice.md')), specSuffix),
  };
}

function asStamp(value: unknown): Stamp | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { commit, uncommitted } = value as { commit?: unknown; uncommitted?: unknown };
  if (typeof commit !== 'string' || !/^[0-9a-f]{40,64}$/.test(commit)) return undefined;
  if (!Array.isArray(uncommitted) || !uncommitted.every((path) => typeof path === 'string')) return undefined;
  return { commit, uncommitted };
}

function readJson(path: string): Record<string, unknown> {
  try {
    const value = JSON.parse(readText(path)) as unknown;
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function writeCaptureStamp(sliceDir: string, name: string, stamp: Stamp): void {
  const path = join(sliceDir, 'evidence', CAPTURE_STAMPS);
  writeText(path, `${JSON.stringify({ ...readJson(path), [name]: stamp }, null, 2)}\n`);
}

export function readStamp(sliceDir: string, name: string): Stamp | undefined {
  const folder = join(sliceDir, 'evidence');
  return asStamp(name.endsWith('.api.json') ? readJson(join(folder, basename(name))) : readJson(join(folder, CAPTURE_STAMPS))[name]);
}

// The in-scope files that differ between the stamp and HEAD, or undefined when git no longer has
// the stamp's commit.
export function changedSince(worktree: string, stamp: Stamp, sliceMarkdown: string, specSuffix: string[]): string[] | undefined {
  if (!gitOk(worktree, ['cat-file', '-e', `${stamp.commit}^{commit}`])) return undefined;
  const changed = names(worktree, ['diff', '--name-only', '--no-renames', stamp.commit, 'HEAD']);
  return inScopeOnly([...changed, ...stamp.uncommitted], sliceMarkdown, specSuffix);
}
