// How many slices may serve at once, learned from what earlier slices used. Each slice's servers are
// measured while they run (usage-watch.ts). Their peak joins the repo's record when they stop. The
// limit leaves a reserve of memory for the rest of the machine.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { isoNow, readText, writeText } from './files.ts';
import { formatBytes } from './memory.ts';
import { stateHome } from './paths.ts';
import type { SliceKind } from './slice-kind.ts';

export type UsageRun = { bytes: number; time: string; slice: string };
export type UsageRecord = { runs: Partial<Record<SliceKind, UsageRun[]>>; shared?: { bytes: number; time: string } };

const KEPT_RUNS = 10;
const PEAK_OF_LAST = 5;
const GB = 1024 ** 3;
export const DEFAULT_LIMIT = 2;
const MIN_RESERVE = 4 * GB;
const RESERVE_SHARE = 0.25;

export function usageFile(repo: string): string {
  return join(stateHome(), 'api', `${repo}-usage.json`);
}

export function readUsage(repo: string): UsageRecord {
  try {
    const raw = JSON.parse(readText(usageFile(repo))) as Partial<UsageRecord>;
    return { runs: raw.runs ?? {}, shared: raw.shared };
  } catch {
    return { runs: {} };
  }
}

function writeUsage(repo: string, record: UsageRecord): void {
  const path = usageFile(repo);
  mkdirSync(dirname(path), { recursive: true });
  writeText(path, `${JSON.stringify(record, null, 2)}\n`);
}

export function recordRun(repo: string, kind: SliceKind, run: UsageRun): void {
  const record = readUsage(repo);
  record.runs[kind] = [...(record.runs[kind] ?? []), run].slice(-KEPT_RUNS);
  writeUsage(repo, record);
}

// The shared API's size, the largest seen.
export function recordShared(repo: string, bytes: number): void {
  const record = readUsage(repo);
  if (bytes > (record.shared?.bytes ?? 0)) {
    record.shared = { bytes, time: isoNow() };
    writeUsage(repo, record);
  }
}

export function peakFor(record: UsageRecord, kind: SliceKind): number | undefined {
  const runs = (record.runs[kind] ?? []).slice(-PEAK_OF_LAST);
  return runs.length === 0 ? undefined : Math.max(...runs.map((run) => run.bytes));
}

export function reserveBytes(total: number, on: boolean): number {
  return on ? Math.max(MIN_RESERVE, total * RESERVE_SHARE) : 0;
}

// A slice that holds a slot, with what its servers hold now.
export type Holder = { slice: string; kind: SliceKind; current: number; where: string };

export type SlotInput = {
  kind: SliceKind;
  record: UsageRecord;
  available: number;
  total: number;
  reserve: boolean;
  holders: Holder[];
  sharedRunning: boolean;
  repoMax?: number;
  settingsMax?: number;
};

export type SlotLimit = { limit: number; why: string };

// The limit for the repo. With a recorded peak, every slice that holds a slot may still grow to the
// peak of its kind, and a `ui` slice needs the shared API, which may not run yet:
//   more = (available - reserve - growth of the holders - shared API if not running) / peak
//   limit = holders + more, at least 1, at most the repo's maxSlices.
// The settings' exact number wins over all of this.
export function slotLimit(input: SlotInput): SlotLimit {
  if (input.settingsMax !== undefined) {
    return { limit: input.settingsMax, why: 'maxSlices in the user settings' };
  }
  const peak = peakFor(input.record, input.kind);
  const cap = (limit: number): number => (input.repoMax === undefined ? limit : Math.min(limit, input.repoMax));
  if (peak === undefined || peak <= 0) {
    return { limit: cap(DEFAULT_LIMIT), why: `no ${input.kind} slice has a recorded peak yet, so the limit is ${DEFAULT_LIMIT}` };
  }
  const reserve = reserveBytes(input.total, input.reserve);
  const growth = input.holders.reduce((sum, holder) => sum + Math.max(0, (peakFor(input.record, holder.kind) ?? holder.current) - holder.current), 0);
  const shared = input.kind === 'ui' && !input.sharedRunning ? (input.record.shared?.bytes ?? 0) : 0;
  const free = input.available - reserve - growth - shared;
  const more = Math.max(0, Math.floor(free / peak));
  const limit = cap(Math.max(1, input.holders.length + more));
  const parts = [`${formatBytes(input.available)} available`, `${formatBytes(reserve)} reserve`];
  if (growth > 0) parts.push(`${formatBytes(growth)} the running slices may still grow`);
  if (shared > 0) parts.push(`${formatBytes(shared)} for the shared API`);
  const capped = input.repoMax !== undefined && limit === input.repoMax ? `, capped by app.api.maxSlices (${input.repoMax})` : '';
  return {
    limit,
    why: `${parts.join(' - ')} leaves room for ${more} more ${input.kind} slices of ${formatBytes(peak)} each (the peak of the last runs)${capped}`,
  };
}
