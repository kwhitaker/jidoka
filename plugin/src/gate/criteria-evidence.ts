// Each criterion checked in the running app needs evidence that the report names: a capture for a
// ui slice, an API call for an api slice, either for a full-stack slice. A criterion that a spec
// checks needs none here, unless its "Checked by" cell also names the app or the API. A criterion
// checked "by hand" by the person needs none. Evidence saved before an in-scope file last changed
// fails, unless the report keeps it and says why.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { changedSince, readStamp } from '../evidence-commits.ts';
import { NAME } from '../name.ts';
import { isDir, readText } from '../files.ts';
import type { SliceKind } from '../slice-kind.ts';
import { criteriaRows } from './criteria-specs.ts';

const IMAGE = /\.(png|jpe?g|webp|gif)$/i;
const API_CALL = /\.api\.json$/i;

export type EvidenceOptions = { worktree: string; sliceDir: string; sliceId: string; kind: SliceKind; suffixes: string[]; httpTests?: boolean };

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// The cell without quoted test names, code spans and spec paths, which may hold any word.
export function plainWords(cell: string, suffixes: string[]): string {
  return cell
    .replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, ' ')
    .split(/\s+/)
    .filter((word) => !suffixes.some((suffix) => word.includes(suffix)))
    .join(' ');
}

export function checkedInApp(cell: string, suffixes: string[]): boolean {
  const words = plainWords(cell, suffixes);
  if (/\bby hand\b/i.test(words)) return false;
  const namesSpec = /\bspec\b/i.test(words) || suffixes.some((suffix) => cell.includes(suffix));
  if (!namesSpec) return cell.trim() !== '';
  return /\b(app|api|screen|capture|call)\b/i.test(words);
}

// True when the cell says that a call to the API checks the criterion.
export function namesCall(cell: string, kind: SliceKind, suffixes: string[]): boolean {
  if (!checkedInApp(cell, suffixes)) return false;
  return kind === 'api' || /\b(api|call)\b/i.test(plainWords(cell, suffixes));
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

const KEPT_HEADING = '## Evidence kept';
const SHOWN_FILES = 5;

// The lines "evidence/<file>: <reason>" under "## Evidence kept", by file name.
export function keptEvidence(report: string): Map<string, string> {
  const body = /^## Evidence kept[ \t]*\r?$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(report)?.[1] ?? '';
  const kept = new Map<string, string>();
  for (const line of body.split('\n')) {
    const match = /^\s*(?:[-*]\s+)?`?evidence\/([A-Za-z0-9._-]+?)`?\s*(?::(.*))?$/.exec(line.trimEnd());
    if (match?.[1]) kept.set(match[1], (match[2] ?? '').trim());
  }
  return kept;
}

function staleProblem(options: EvidenceOptions, name: string, sliceMarkdown: string): string | undefined {
  const stamp = readStamp(options.sliceDir, name);
  if (!stamp) return 'has no recorded commit';
  const changed = changedSince(options.worktree, stamp, sliceMarkdown, options.suffixes);
  const at = stamp.commit.slice(0, 10);
  if (!changed) return `was saved at ${at}, which git no longer has`;
  if (changed.length === 0) return undefined;
  const more = changed.length > SHOWN_FILES ? ` and ${changed.length - SHOWN_FILES} more` : '';
  return `was saved at ${at}, and these in-scope files changed after that commit: ${changed.slice(0, SHOWN_FILES).join(', ')}${more}`;
}

function staleMisses(options: EvidenceOptions, files: string[], report: string): string[] {
  const sliceMarkdown = readText(join(options.sliceDir, 'slice.md'));
  const kept = keptEvidence(report);
  const ofCriterion = new RegExp(`^${escapeRegExp(options.sliceId)}-\\d+-`);
  const misses: string[] = [];
  for (const name of files) {
    if (!ofCriterion.test(name) || !(IMAGE.test(name) || API_CALL.test(name)) || !report.includes(`evidence/${name}`)) continue;
    const problem = staleProblem(options, name, sliceMarkdown);
    if (!problem || kept.get(name)) continue;
    const fix = kept.has(name)
      ? `"${KEPT_HEADING}" in report.md names it without a reason. Say why the change does not affect it`
      : `Take it again, or keep it with a line "evidence/${name}: <why the change does not affect it>" under "${KEPT_HEADING}" in report.md`;
    misses.push(`evidence/${name} ${problem}. ${fix}`);
  }
  return misses;
}

export function evidenceMisses(options: EvidenceOptions): string[] {
  const folder = join(options.sliceDir, 'evidence');
  const files = isDir(folder) ? readdirSync(folder) : [];
  const report = readText(join(options.sliceDir, 'report.md'));
  const misses: string[] = [];
  for (const { number, cell } of criteriaRows(join(options.sliceDir, 'slice.md'))) {
    if (!checkedInApp(cell, options.suffixes)) continue;
    // Beside an HTTP-level test, a capture does not stand in for the call the criterion names.
    const want = wanted(options.httpTests && namesCall(cell, options.kind, options.suffixes) ? 'api' : options.kind);
    const prefix = new RegExp(`^${escapeRegExp(options.sliceId)}-${number}-`);
    const found = files.filter((file) => prefix.test(file) && want.test(file));
    if (found.length === 0) {
      misses.push(`criterion ${number} is checked in the running app, so it needs ${want.what} in evidence/: ${want.how}`);
    } else if (!found.some((file) => report.includes(`evidence/${file}`))) {
      misses.push(`criterion ${number}: report.md names none of ${found.map((file) => `evidence/${file}`).join(', ')}`);
    }
  }
  return [...misses, ...staleMisses(options, files, report)];
}
