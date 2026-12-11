// Each criterion checked in the running app needs evidence that the report names: a capture for a
// ui slice, an API call for an api slice, either for a full-stack slice. A criterion that a spec
// checks needs none here, unless its "Checked by" cell also names the app or the API. A criterion
// checked "by hand" by the person needs none.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { NAME } from '../name.ts';
import { isDir, readText } from '../files.ts';
import type { SliceKind } from '../slice-kind.ts';
import { criteriaRows } from './criteria-specs.ts';

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const API_CALL = /\.api\.json$/i;

export type EvidenceOptions = { sliceDir: string; sliceId: string; kind: SliceKind; suffixes: string[] };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The cell without quoted test names and code spans, which may hold any word.
function plainWords(cell: string): string {
  return cell.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, ' ');
}

export function checkedInApp(cell: string, suffixes: string[]): boolean {
  const words = plainWords(cell);
  if (/\bby hand\b/i.test(words)) return false;
  const namesSpec = /\bspec\b/i.test(words) || suffixes.some((suffix) => cell.includes(suffix));
  if (!namesSpec) return cell.trim() !== '';
  return /\b(app|api|screen|capture|call)\b/i.test(words);
}

function wanted(kind: SliceKind): { test: (file: string) => boolean; what: string; how: string } {
  if (kind === 'api') {
    return { test: (file) => API_CALL.test(file), what: 'an API call', how: `'${NAME} api call <request> --as <n>-<what>' or '${NAME} http <method> <path> --as <n>-<what>'` };
  }
  if (kind === 'ui') {
    return { test: (file) => IMAGE.test(file), what: 'a capture', how: 'a capture named <slice id>-<n>-<what>-<variants>.png' };
  }
  return { test: (file) => IMAGE.test(file) || API_CALL.test(file), what: 'a capture or an API call', how: `a capture, or '${NAME} api call' or '${NAME} http' with --as <n>-<what>` };
}

export function evidenceMisses(options: EvidenceOptions): string[] {
  const folder = join(options.sliceDir, 'evidence');
  const files = isDir(folder) ? readdirSync(folder) : [];
  const report = readText(join(options.sliceDir, 'report.md'));
  const want = wanted(options.kind);
  const misses: string[] = [];
  for (const { number, cell } of criteriaRows(join(options.sliceDir, 'slice.md'))) {
    if (!checkedInApp(cell, options.suffixes)) continue;
    const prefix = new RegExp(`^${escapeRegExp(options.sliceId)}-${number}-`);
    const found = files.filter((file) => prefix.test(file) && want.test(file));
    if (found.length === 0) {
      misses.push(`criterion ${number} is checked in the running app, so it needs ${want.what} in evidence/: ${want.how}`);
    } else if (!found.some((file) => report.includes(`evidence/${file}`))) {
      misses.push(`criterion ${number}: report.md names none of ${found.map((file) => `evidence/${file}`).join(', ')}`);
    }
  }
  return misses;
}
