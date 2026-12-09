import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';

import { activeDir } from './paths.ts';
import {
  appendLine,
  epoch,
  exists,
  isDir,
  mtimeSeconds,
  readLine,
  readLines,
  readText,
  sha256,
  touch,
  writeText,
} from './files.ts';
import { commonDir, git, gitLines, gitOut, samePath, topLevel } from './git.ts';
import { envValue } from './name.ts';

// The steps of the implement skill, by number. The status line and `step` read these.
export const STEP_NAMES = [
  '',
  'Read the issue',
  'Choose the base',
  'Workspace',
  'Slice file',
  'Plan',
  'Start',
  'Tests',
  'Implement',
  'Simplify',
  'Check in the app',
  'Fresh review',
  'Report',
  'Stop',
];
export const LAST_STEP = STEP_NAMES.length - 1;
export const FIRST_SLICE_STEP = 4;

export type SliceState = 'planning' | 'running' | 'blocked' | 'passed';

export type GateRecord = {
  result: 'pass' | 'fail';
  head: string;
  fingerprint: string;
  time: string;
};

// The value of --session that asks the next hook event of this repo to register its session.
export const SESSION_FROM_HOOK = 'hook';
const CLAIM_LIMIT_SECONDS = 600;

export function file(dir: string, name: string): string {
  return join(dir, name);
}

export function sliceId(dir: string): string {
  return basename(dir);
}

export function sliceDirs(): string[] {
  const active = activeDir();
  let names: string[];
  try {
    names = readdirSync(active);
  } catch {
    return [];
  }
  return names
    .sort()
    .map((name) => join(active, name))
    .filter((dir) => isDir(dir) && exists(join(dir, 'worktree')));
}

export function worktreeOf(dir: string): string {
  return readLine(file(dir, 'worktree'));
}

export function findSlice(path: string): string | undefined {
  const top = topLevel(path);
  if (!top) {
    return undefined;
  }
  return sliceDirs().find((dir) => samePath(worktreeOf(dir), top));
}

export function sessionsOf(dir: string): string[] {
  return readLines(file(dir, 'sessions'));
}

export function findSliceBySession(session: string): string | undefined {
  if (!session) {
    return undefined;
  }
  return sliceDirs().find((dir) => sessionsOf(dir).includes(session));
}

export function addSession(dir: string, session: string): void {
  if (!sessionsOf(dir).includes(session)) {
    appendLine(file(dir, 'sessions'), session);
  }
}

export function stateOf(dir: string): string {
  return readLine(file(dir, 'state'));
}

// Every move into or out of `blocked` is logged with its time, for the timeline.
export function setState(dir: string, next: SliceState): void {
  const previous = stateOf(dir);
  if (next === 'blocked' && previous !== 'blocked') {
    appendLine(file(dir, 'blocks'), `${epoch()} block`);
  } else if (next !== 'blocked' && previous === 'blocked') {
    appendLine(file(dir, 'blocks'), `${epoch()} unblock`);
  }
  writeText(file(dir, 'state'), `${next}\n`);
}

// A pending registration: the next hook event from a session no slice holds, in the same
// repository, within CLAIM_LIMIT_SECONDS, becomes this slice's session.
export function setPendingClaim(dir: string, worktree: string): void {
  writeText(file(dir, 'pending-session'), `${epoch()}\t${commonDir(worktree) ?? worktree}\n`);
}

export function hasPendingClaim(dir: string): boolean {
  return exists(file(dir, 'pending-session'));
}

function claimLimit(): number {
  const value = Number(envValue('CLAIM_LIMIT'));
  return Number.isFinite(value) && value > 0 ? value : CLAIM_LIMIT_SECONDS;
}

export function claimForSession(session: string, cwd: string): string | undefined {
  const pending = sliceDirs().filter((dir) => hasPendingClaim(dir));
  if (pending.length === 0 || !session) {
    return undefined;
  }
  const cwdCommon = commonDir(cwd);
  if (!cwdCommon) {
    return undefined;
  }
  for (const dir of pending) {
    const [since, repo] = readLine(file(dir, 'pending-session')).split('\t');
    if (epoch() - Number(since) > claimLimit() || !repo || !samePath(repo, cwdCommon)) {
      continue;
    }
    addSession(dir, session);
    appendLine(file(dir, 'claims.log'), `${epoch()}\t${session}`);
    rmSync(file(dir, 'pending-session'), { force: true });
    return dir;
  }
  return undefined;
}

export function seenAgeSeconds(dir: string): number {
  return epoch() - (mtimeSeconds(file(dir, 'seen')) ?? 0);
}

export function markSeen(dir: string): void {
  touch(file(dir, 'seen'));
}

function readMaybe(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function untrackedFiles(worktree: string): string[] {
  return gitLines(worktree, ['ls-files', '--others', '--exclude-standard']).sort();
}

// What every gate step except "report written" judges: the commit, tracked changes, untracked
// files, and the slice files those steps read.
export function codeFingerprint(worktree: string, dir: string): string {
  const parts = [
    gitOut(worktree, ['rev-parse', 'HEAD']),
    git(worktree, ['diff', 'HEAD']).stdout,
    untrackedFiles(worktree).join('\n'),
    ...['slice.md', 'tdd.log', 'allowed-config'].map((name) => readMaybe(file(dir, name))),
  ];
  return sha256(parts.join('\n'));
}

function evidenceFiles(dir: string): string[] {
  const root = file(dir, 'evidence');
  if (!isDir(root)) {
    return [];
  }
  const found: string[] = [];
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (entry.isFile() && !(folder === root && entry.name === 'index.html')) {
        found.push(path.slice(root.length + 1).replaceAll('\\', '/'));
      }
    }
  };
  walk(root);
  return found.sort();
}

// Everything the gate judges: the code fingerprint, the report, and the evidence files.
export function fingerprint(worktree: string, dir: string): string {
  const parts = [codeFingerprint(worktree, dir), readMaybe(file(dir, 'report.md')), evidenceFiles(dir).join('\n')];
  return sha256(parts.join('\n'));
}

export function readGateRecord(dir: string): GateRecord | undefined {
  const text = readText(file(dir, 'gate.json'));
  if (!text) {
    return undefined;
  }
  try {
    const value = JSON.parse(text) as Partial<GateRecord>;
    if ((value.result === 'pass' || value.result === 'fail') && typeof value.fingerprint === 'string') {
      return { result: value.result, head: value.head ?? '', fingerprint: value.fingerprint, time: value.time ?? '' };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function writeGateRecord(dir: string, record: GateRecord): void {
  writeText(file(dir, 'gate.json'), `${JSON.stringify(record, null, 2)}\n`);
}

export function hasCachedPass(dir: string, current: string): boolean {
  const record = readGateRecord(dir);
  return record?.result === 'pass' && record.fingerprint === current;
}

// The failed step names of the newest gate log.
export function failedSteps(dir: string): string[] {
  return [...readText(file(dir, 'gate.log')).matchAll(/^FAIL (.+) \(\d+s\)$/gm)].map((match) => match[1] ?? '');
}
