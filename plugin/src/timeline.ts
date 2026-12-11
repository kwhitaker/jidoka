import { join } from 'node:path';

import { epoch, formatDuration, readLine, readLines } from './files.ts';

type Kind = 'blocked' | 'permission' | 'end of turn';
type Wait = { start: number; stop: number; kind: Kind };

export interface ElapsedOptions {
  steps?: boolean;
  now?: number;
}

function readInt(path: string): number | undefined {
  const text = readLine(path);
  return /^-?\d+$/.test(text) ? Number(text) : undefined;
}

function clockWaits(events: string[][], end: number): Wait[] {
  const found: Wait[] = [];
  let open: { start: number; kind: Kind } | undefined;
  for (const event of events) {
    if (event.length < 2) {
      continue;
    }
    const at = Number.parseInt(event[0], 10);
    const [, kind, detail = ''] = event;
    if ((kind === 'turn-end' || kind === 'wait-start') && !open) {
      let label: Kind = 'end of turn';
      if (kind === 'wait-start') {
        label = 'permission';
      } else if (detail === 'blocked') {
        label = 'blocked';
      }
      open = { start: at, kind: label };
    } else if (kind === 'resume' && open) {
      found.push({ start: open.start, stop: at, kind: open.kind });
      open = undefined;
    }
  }
  if (open) {
    found.push({ start: open.start, stop: end, kind: open.kind });
  }
  return found;
}

function blockWaits(sliceDir: string, end: number): Wait[] {
  const found: Wait[] = [];
  let open: number | undefined;
  for (const line of readLines(join(sliceDir, 'blocks'))) {
    const [at, kind] = line.trim().split(/\s+/);
    if (kind === 'block' && open === undefined) {
      open = Number(at);
    } else if (kind === 'unblock' && open !== undefined) {
      found.push({ start: open, stop: Number(at), kind: 'blocked' });
      open = undefined;
    }
  }
  if (open !== undefined) {
    found.push({ start: open, stop: end, kind: 'blocked' });
  }
  return found;
}

function waits(sliceDir: string, end: number): Wait[] {
  const events = readLines(join(sliceDir, 'clock.log')).map((line) => line.split('\t'));
  return events.length > 0 ? clockWaits(events, end) : blockWaits(sliceDir, end);
}

function overlap(intervals: Wait[], start: number, stop: number): number {
  return intervals.reduce(
    (sum, w) => sum + Math.max(0, Math.min(w.stop, stop) - Math.max(w.start, start)),
    0,
  );
}

function blockReason(sliceDir: string, width = 60): string {
  const last = readLines(join(sliceDir, 'blocked.log')).at(-1);
  if (last === undefined) {
    return '';
  }
  const at = last.indexOf('  ');
  const reason = (at === -1 ? last : last.slice(at + 2)).trim();
  return reason.length <= width ? reason : `${reason.slice(0, width - 1).trimEnd()}…`;
}

function blockCount(sliceDir: string): number {
  return readLines(join(sliceDir, 'blocks')).filter((line) => line.trim().split(/\s+/)[1] === 'block').length;
}

function endTime(sliceDir: string, now: number): number {
  return readInt(join(sliceDir, 'finished')) ?? now;
}

function summary(sliceDir: string, now: number): string {
  const start = readInt(join(sliceDir, 'started')) ?? now;
  const end = endTime(sliceDir, now);
  const total = end - start;
  const found = waits(sliceDir, end);
  const blocked = found
    .filter((w) => w.kind === 'blocked')
    .reduce((sum, w) => sum + w.stop - w.start, 0);
  const kinds = new Map<string, number>();
  for (const w of found.filter((item) => item.kind !== 'blocked')) {
    kinds.set(w.kind, (kinds.get(w.kind) ?? 0) + w.stop - w.start);
  }
  const waited = [...kinds.values()].reduce((sum, seconds) => sum + seconds, 0);
  const runs = Math.max(0, readLines(join(sliceDir, 'gate-history.tsv')).length - 1);
  let out = `${formatDuration(total)} elapsed, ${formatDuration(total - waited - blocked)} agent, `;
  if (waited) {
    const parts = [...kinds]
      .filter(([, seconds]) => seconds)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([kind, seconds]) => `${kind} ${formatDuration(seconds)}`)
      .join(', ');
    out += `${formatDuration(waited)} waiting on you (${parts})`;
  } else {
    out += 'no wait on you';
  }
  if (blocked) {
    const reason = blockReason(sliceDir);
    const count = blockCount(sliceDir);
    if (count > 1) {
      out += `, blocked ${formatDuration(blocked)} in ${count} blocks${reason ? ` (last: ${reason})` : ''}`;
    } else {
      out += `, blocked ${formatDuration(blocked)}${reason ? ` (${reason})` : ''}`;
    }
  }
  if (runs) {
    out += `, ${runs} gate runs`;
  }
  return out;
}

function stepsTable(sliceDir: string, now: number): string {
  const end = endTime(sliceDir, now);
  const found = waits(sliceDir, end);
  const onYou = found.filter((w) => w.kind !== 'blocked');
  const blocked = found.filter((w) => w.kind === 'blocked');
  const rows = readLines(join(sliceDir, 'steps.log')).map((line) => line.split('\t'));
  const out = ['', 'Step                         Wall  On you  Blocked'];
  rows.forEach((row, i) => {
    if (row.length < 4) {
      return;
    }
    const start = Number(row[1]);
    const stop = i + 1 < rows.length ? Number(rows[i + 1][1]) : end;
    const label = `${row[2].padStart(2)} ${row[3]}`.slice(0, 28).padEnd(28);
    const wall = formatDuration(stop - start).padStart(5);
    const you = formatDuration(overlap(onYou, start, stop)).padStart(7);
    const block = formatDuration(overlap(blocked, start, stop)).padStart(8);
    out.push(`${label} ${wall} ${you} ${block}`);
  });
  const subagents = readLines(join(sliceDir, 'wait.log'));
  if (subagents.length > 0) {
    out.push('', 'Subagent waits (start, description)');
    out.push(...subagents.map((line) => `  ${line}`));
  }
  const history = readLines(join(sliceDir, 'gate-history.tsv'))
    .slice(1)
    .map((line) => line.split('\t'));
  if (history.length > 0) {
    const seconds = history.reduce((sum, row) => sum + (Number.parseInt(row[1], 10) || 0), 0);
    const failed = history.filter((row) => row[2] === 'fail').length;
    out.push(
      '',
      `Gate runs: ${history.length}, ${failed} failed, ${formatDuration(seconds)} in all (gate-history.tsv)`,
    );
  }
  return out.join('\n');
}

export function elapsed(sliceDir: string, options: ElapsedOptions = {}): string {
  const now = options.now ?? epoch();
  const text = summary(sliceDir, now);
  return options.steps ? `${text}\n${stepsTable(sliceDir, now)}` : text;
}
