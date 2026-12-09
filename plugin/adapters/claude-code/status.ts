// The status line: a Claude Code hooks module that shows what this session's slice does now, under
// the prompt. It uses only the module's own APIs and the core's Node-free modules, and it starts no
// process, so it can refresh every few seconds.
import { envName } from '../../src/name.ts';
import { stateHomeFor } from '../../src/state-home.ts';
import { startStatusLine, type StatusEngine } from '../../src/status-line.ts';

// The parts of Claude Code's module API this file uses.
export type ModuleApi = {
  fs: {
    read(path: string): Promise<string>;
    stat(path: string): Promise<{ mtimeMs: number }>;
    exists(path: string): Promise<boolean>;
    list(path: string): Promise<{ name: string; kind: string }[]>;
  };
  env: { get(key: string): Promise<string | undefined> };
  session: { info(): Promise<{ transcriptPath: string }> };
  clock: { now(): Promise<number>; every(ms: number, run: () => void): void };
  ui: { status(text: string | undefined): void };
};

type Next = (event: unknown) => Promise<unknown>;
type On = (event: 'session.start', handler: ($: ModuleApi, event: unknown, next: Next) => Promise<unknown>) => void;

// The session id is the transcript's file name. It changes after a clear, so read it each time.
export function sessionFromTranscript(path: string): string {
  return (path.replaceAll('\\', '/').split('/').at(-1) ?? '').replace(/\.jsonl$/, '');
}

export function engineFor($: ModuleApi): StatusEngine {
  return {
    async read(path) {
      try {
        return await $.fs.read(path);
      } catch {
        return '';
      }
    },
    async ageSeconds(path, nowMs) {
      try {
        return Math.floor((nowMs - (await $.fs.stat(path)).mtimeMs) / 1000);
      } catch {
        return undefined;
      }
    },
    async exists(path) {
      try {
        return await $.fs.exists(path);
      } catch {
        return false;
      }
    },
    async sessionId() {
      return sessionFromTranscript((await $.session.info()).transcriptPath);
    },
    async listDirs(path) {
      try {
        return (await $.fs.list(path)).filter((entry) => entry.kind === 'dir').map((entry) => entry.name);
      } catch {
        return [];
      }
    },
    now: () => $.clock.now(),
    every: (ms, run) => $.clock.every(ms, run),
    show: (text) => $.ui.status(text),
  };
}

export async function activeFolder($: ModuleApi): Promise<string> {
  // Claude Code lists the variables a module reads, so each name is a literal. A test checks that
  // the first one matches the core's name for it.
  const values = new Map<string, string | undefined>([
    [envName('HOME'), await $.env.get('JIDOKA_HOME')],
    ['LOCALAPPDATA', await $.env.get('LOCALAPPDATA')],
    ['XDG_STATE_HOME', await $.env.get('XDG_STATE_HOME')],
    ['HOME', await $.env.get('HOME')],
    ['USERPROFILE', await $.env.get('USERPROFILE')],
    ['OS', await $.env.get('OS')],
  ]);
  const windows = values.get('OS') === 'Windows_NT';
  const home = (windows ? values.get('USERPROFILE') : values.get('HOME')) ?? values.get('HOME') ?? '';
  const root = stateHomeFor((key) => values.get(key) || undefined, windows, home);
  return `${root.replaceAll('\\', '/')}/active`;
}

export const register = (on: On): void => {
  on('session.start', async ($, event, next) => {
    const result = await next(event);
    await startStatusLine(engineFor($), await activeFolder($));
    return result;
  });
};
