// One line of doctor's output. Only a MISS makes doctor refuse.
export type RowStatus = 'ok' | 'miss' | 'note' | 'waived' | 'n/a';

export type Row = { status: RowStatus; what: string; detail?: string[] };

export type Emit = (row: Row) => void;

export function ok(what: string, detail?: string[]): Row {
  return { status: 'ok', what, detail };
}

export function miss(what: string, ...detail: string[]): Row {
  return { status: 'miss', what, detail };
}

export function note(what: string, ...detail: string[]): Row {
  return { status: 'note', what, detail };
}

const LABELS: Record<RowStatus, string> = {
  ok: 'ok',
  miss: 'MISS',
  note: 'note',
  waived: 'waived',
  'n/a': 'n/a',
};

export function formatRow(row: Row): string {
  const lines = [`${LABELS[row.status].padEnd(7)} ${row.what}`];
  for (const line of row.detail ?? []) {
    lines.push(`        ${line}`);
  }
  return lines.join('\n');
}
