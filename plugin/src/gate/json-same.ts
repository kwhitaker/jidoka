// A JSON file whose parsed content is the same at both commits did not change in a way that
// matters, such as a tool that sorts its keys. Object key order is ignored; array order is not.
import { isDeepStrictEqual } from 'node:util';

import { git } from '../git.ts';

function parsedAt(worktree: string, commit: string, path: string): { ok: true; value: unknown } | { ok: false } {
  const shown = git(worktree, ['show', `${commit}:${path}`]);
  if (shown.status !== 0) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(shown.stdout) as unknown };
  } catch {
    return { ok: false };
  }
}

export function sameJson(worktree: string, base: string, path: string): boolean {
  if (!path.toLowerCase().endsWith('.json')) return false;
  const before = parsedAt(worktree, base, path);
  const after = parsedAt(worktree, 'HEAD', path);
  return before.ok && after.ok && isDeepStrictEqual(before.value, after.value);
}
