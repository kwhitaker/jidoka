// Path globs for config: `**` crosses folders, `*` and `?` stay inside one, and a pattern with no
// slash matches the file name at any depth, as in .gitignore. Paths use forward slashes.

function toRegExp(pattern: string): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

export function matchesGlob(path: string, pattern: string): boolean {
  const normal = path.replaceAll('\\', '/');
  if (!pattern.includes('/')) {
    return toRegExp(pattern).test(normal.split('/').at(-1) ?? normal);
  }
  return toRegExp(pattern.replace(/^\.\//, '')).test(normal);
}

export function matchesAny(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesGlob(path, pattern));
}

// An entry of the person's allow list: a glob when it holds a glob character, else one exact path.
export function isAllowed(path: string, allowed: Iterable<string>): boolean {
  const normal = path.replaceAll('\\', '/');
  for (const entry of allowed) {
    if (/[*?]/.test(entry) ? matchesGlob(normal, entry) : entry === normal) return true;
  }
  return false;
}
