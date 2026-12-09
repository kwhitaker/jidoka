// One line that says what a slice does now. `jidoka line` prints it, and a tool adapter can show
// it under the prompt. It reads state files only, through a reader the caller supplies, so an
// adapter can use its tool's own file API and refresh it every few seconds.
import { failsInARow } from './history.ts';
import { formatDuration, shorten } from './files.ts';
import { LAST_STEP } from './slice.ts';

export type StatusReader = {
  // The file's text, or '' when it is missing.
  read(path: string): Promise<string>;
  ageSeconds(path: string, nowMs: number): Promise<number | undefined>;
  exists(path: string): Promise<boolean>;
};

export type LineOptions = {
  color?: boolean;
  // True when the newest gate result is for an older tree. Only a caller with git can know.
  stale?: boolean;
};

type Colors = { red: string; green: string; yellow: string; dim: string; off: string };

const PLAIN: Colors = { red: '', green: '', yellow: '', dim: '', off: '' };
const ANSI: Colors = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', off: '\x1b[0m' };

function lastLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.replace(/\r$/, ''))
      .filter(Boolean)
      .at(-1) ?? ''
  );
}

function withoutTime(line: string): string {
  return line.replace(/^\S*  /, '');
}

async function gateSummary(reader: StatusReader, dir: string, c: Colors, stale: boolean): Promise<string> {
  const log = await reader.read(`${dir}/gate.log`);
  if (await reader.exists(`${dir}/gate.pid`)) {
    const steps = log.split('\n').filter((line) => line.startsWith('== '));
    if (steps.length === 0) {
      return `${c.yellow}gate queued${c.off}`;
    }
    const total = /^gate steps: (\d+)$/m.exec(log)?.[1] ?? '?';
    return `${c.yellow}gate ${steps.length}/${total}: ${steps.at(-1)?.slice(3).trim() ?? ''}${c.off}`;
  }
  const record = await reader.read(`${dir}/gate.json`);
  if (!record) {
    return 'no gate run';
  }
  const staleText = stale ? ' (stale)' : '';
  if (/"result": "pass"/.test(record)) {
    return `${c.green}gate pass${c.off}${staleText}`;
  }
  const failed = [...log.matchAll(/^FAIL (.*) \(\d+s\)$/gm)].map((match) => match[1]).join(', ');
  const fails = failsInARow(await reader.read(`${dir}/gate-history.tsv`));
  const times = fails >= 2 ? ` ×${fails}` : '';
  return `${c.red}gate FAIL${times}${c.off}${staleText}${failed ? `: ${failed}` : ''}`;
}

export async function sliceLine(reader: StatusReader, dir: string, nowMs: number, options: LineOptions = {}): Promise<string> {
  const c = options.color ? ANSI : PLAIN;
  const parts: string[] = [dir.split(/[\\/]/).at(-1) ?? ''];
  const started = Number((await reader.read(`${dir}/started`)).trim());
  if (started) {
    parts.push(formatDuration(Math.floor(nowMs / 1000) - started));
  }
  const state = (await reader.read(`${dir}/state`)).trim() || 'unknown';
  if (state === 'blocked') {
    parts.push(`${c.red}blocked${c.off}`);
  } else if (state === 'passed') {
    parts.push(`${c.green}passed${c.off}`);
  } else {
    parts.push(state);
  }

  const step = (await reader.read(`${dir}/step`)).trim();
  if (step) {
    const [n, name] = step.split('\t');
    const age = (await reader.ageSeconds(`${dir}/step`, nowMs)) ?? 0;
    parts.push(`${n}/${LAST_STEP} ${name ?? ''}${age >= 60 ? ` ${formatDuration(age)}` : ''}`);
  }

  const worktree = (await reader.read(`${dir}/worktree`)).trim();
  if (worktree && (await reader.exists(worktree))) {
    parts.push(await gateSummary(reader, dir, c, options.stale ?? false));
  } else {
    parts.push(`${c.red}worktree is gone${c.off}`);
  }

  if (state === 'blocked') {
    const last = withoutTime(lastLine(await reader.read(`${dir}/blocked.log`)));
    if (last) {
      parts.push(`${c.red}needs you:${c.off} ${shorten(last, 70)}`);
    }
  } else if (!(await reader.exists(`${dir}/gate.pid`))) {
    const last = withoutTime(lastLine(await reader.read(`${dir}/notes.log`)));
    const age = await reader.ageSeconds(`${dir}/notes.log`, nowMs);
    if (last && age !== undefined) {
      parts.push(`${c.yellow}${Math.floor(age / 60)}m ago:${c.off} ${shorten(last, 60)}`);
    }
  }

  const port = (await reader.read(`${dir}/serve.port`)).trim();
  if (port && (await reader.exists(`${dir}/serve.pid`))) {
    parts.push(`:${port}`);
  }
  return parts.join(` ${c.dim}·${c.off} `);
}

export type StatusEngine = StatusReader & {
  // The current session's id. It can change during a session, for example after a clear.
  sessionId(): Promise<string>;
  // Folder names directly inside a folder, or [] when it is missing.
  listDirs(path: string): Promise<string[]>;
  now(): Promise<number>;
  every(ms: number, run: () => void): void;
  show(text: string | undefined): void;
};

export const STATUS_REFRESH_MS = 5000;

async function findSlice(engine: StatusEngine, active: string, session: string): Promise<string | undefined> {
  for (const name of await engine.listDirs(active)) {
    const dir = `${active}/${name}`;
    const sessions = (await engine.read(`${dir}/sessions`)).split(/\r?\n/);
    if (sessions.includes(session)) {
      return dir;
    }
  }
  return undefined;
}

// Shows the line of this session's slice, or nothing, now and on every refresh.
export async function startStatusLine(engine: StatusEngine, active: string): Promise<void> {
  const refresh = async (): Promise<void> => {
    const session = await engine.sessionId();
    const dir = session ? await findSlice(engine, active, session) : undefined;
    engine.show(dir ? await sliceLine(engine, dir, await engine.now()) : undefined);
  };
  await refresh();
  engine.every(STATUS_REFRESH_MS, () => {
    void refresh();
  });
}
