// An API criterion needs two checks: a saved call, which shows this slice works, and a test through
// HTTP that stays in the repo, which keeps it working. `start` and the gate both read the cells.
import { join } from 'node:path';

import type { Config } from '../config.ts';
import { gitLines } from '../git.ts';
import { matchesAny } from '../glob.ts';
import { isSpecPath, waiverFor } from '../guardrails.ts';
import type { SliceKind } from '../slice-kind.ts';
import { namesCall, plainWords } from './criteria-evidence.ts';
import { criteriaRows } from './criteria-specs.ts';

export type HttpTestOptions = {
  sliceDir: string;
  worktree: string;
  kind: SliceKind;
  config: Config;
  // At the start a named test may not exist yet. At the gate it must.
  planned: boolean;
};

export function httpTestsRequired(kind: SliceKind, config: Config): boolean {
  return kind !== 'ui' && (config.app.api?.httpTests.length ?? 0) > 0 && !waiverFor(config.guardrails, 'httpTests');
}

function namedTests(cell: string, suffixes: string[]): string[] {
  return (cell.match(/[\w./@[\]-]+/g) ?? []).filter((word) => isSpecPath(word, suffixes));
}

// A name without a folder can match several files, and then each must be an HTTP-level test.
function isHttpTest(name: string, tracked: string[], globs: string[], planned: boolean): boolean {
  const found = tracked.filter((path) => path === name || path.endsWith(`/${name}`));
  if (found.length > 0) return found.every((path) => matchesAny(path, globs));
  if (!planned) return false;
  return name.includes('/') ? matchesAny(name, globs) : globs.some((glob) => matchesAny(name, [glob.split('/').at(-1) ?? glob]));
}

export function httpTestMisses(options: HttpTestOptions): string[] {
  const { kind, config } = options;
  if (!httpTestsRequired(kind, config)) return [];
  const suffixes = config.paths.specSuffix;
  const globs = config.app.api?.httpTests ?? [];
  const tracked = gitLines(options.worktree, ['-c', 'core.quotePath=false', 'ls-files']).filter((path) => isSpecPath(path, suffixes));
  const misses: string[] = [];
  for (const { number, cell } of criteriaRows(join(options.sliceDir, 'slice.md'))) {
    if (/\bby hand\b/i.test(plainWords(cell, suffixes))) continue;
    const call = namesCall(cell, kind, suffixes);
    const test = namedTests(cell, suffixes).some((name) => isHttpTest(name, tracked, globs, options.planned));
    if (call && !test) {
      misses.push(`criterion ${number} is checked by an API call, so "Checked by" must also name an HTTP-level test (${globs.join(', ')}), by its path when two files have the name`);
    } else if (test && !call) {
      misses.push(`criterion ${number} names an HTTP-level test, so "Checked by" must also name the saved call: add "and a call to the API"`);
    }
  }
  return misses;
}
