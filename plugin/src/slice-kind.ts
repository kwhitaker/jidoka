// The slice kind decides which API a slice runs against and what evidence its criteria need.
// `ui`: no In scope path is API code, so the shared API serves it. `api`: every In scope path is API
// code, so it needs no screen. `full-stack`: both.
import type { Config } from './config.ts';
import { readLine, writeText } from './files.ts';
import { matchesAny } from './glob.ts';
import { inScopePaths } from './guardrails.ts';
import { file } from './slice.ts';

export const SLICE_KINDS = ['ui', 'api', 'full-stack'] as const;
export type SliceKind = (typeof SLICE_KINDS)[number];

export function isSliceKind(value: string): value is SliceKind {
  return (SLICE_KINDS as readonly string[]).includes(value);
}

// A folder glob such as `apps/api/**` stands for a path inside it.
function asPath(scope: string): string {
  return scope.replace(/\/\*\*$/, '/x');
}

export function apiScopePaths(scope: string[], apiPaths: string[]): string[] {
  return scope.filter((path) => matchesAny(asPath(path), apiPaths));
}

export function derivedKind(scope: string[], apiPaths: string[]): SliceKind {
  if (apiPaths.length === 0 || scope.length === 0) return 'ui';
  const hits = apiScopePaths(scope, apiPaths).length;
  if (hits === 0) return 'ui';
  return hits === scope.length ? 'api' : 'full-stack';
}

// The "- Kind: <kind>" line in the slice file's header list, when the person set one.
export function kindOverride(sliceMarkdown: string): SliceKind | string | undefined {
  const match = /^[-*]\s+Kind:\s*`?([A-Za-z-]+)`?\s*$/im.exec(sliceMarkdown);
  return match?.[1]?.toLowerCase();
}

export type KindChoice = { kind: SliceKind; derived: SliceKind; overridden: boolean };

export function chooseKind(sliceMarkdown: string, config: Pick<Config, 'app'>): KindChoice {
  const derived = derivedKind(inScopePaths(sliceMarkdown), config.app.api?.paths ?? []);
  const override = kindOverride(sliceMarkdown);
  if (override === undefined) return { kind: derived, derived, overridden: false };
  if (!isSliceKind(override)) {
    throw new Error(`slice.md says "Kind: ${override}". Use one of: ${SLICE_KINDS.join(', ')}`);
  }
  return { kind: override, derived, overridden: override !== derived };
}

// A slice from before kinds were recorded is a `ui` slice.
export function kindOf(dir: string): SliceKind {
  const value = readLine(file(dir, 'kind'));
  return isSliceKind(value) ? value : 'ui';
}

export function writeKind(dir: string, kind: SliceKind): void {
  writeText(file(dir, 'kind'), `${kind}\n`);
}
