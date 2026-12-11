// What the hooks decide, for any tool. An adapter turns its tool's hook input into a HookEvent and
// the result into the tool's output. A session is gated only once a slice registers it; the hook
// finds the slice by session, not by folder, because most sessions stay in the main checkout.
//
// The Stop hook never runs the gate. It checks for a recorded pass on the current tree, so it
// never waits on the test lock or passes a tool's hook time limit.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { loadConfig } from './config.ts';
import { appendLine, epoch, exists, isoNow, lastLine, readLine, writeText } from './files.ts';
import { repeatWarning } from './history.ts';
import { NAME, envValue } from './name.ts';
import { notify } from './notify.ts';
import { PLUGIN_ROOT, stateHome } from './paths.ts';
import { runningFromFile } from './procs.ts';
import {
  claimForSession,
  failedSteps,
  file,
  findSliceBySession,
  fingerprint,
  markSeen,
  readGateRecord,
  setState,
  sliceDirs,
  sliceId,
  stateOf,
} from './slice.ts';

export type HookKind = 'session-start' | 'stop' | 'notify' | 'prompt' | 'tool' | 'command';

export type HookEvent = {
  kind: HookKind;
  session: string;
  cwd: string;
  // notify: what opened (a permission prompt, a question).
  detail?: string;
  // stop: descriptions of this session's subagents that still run, when the tool reports them.
  runningSubagents?: string[];
  // command: the shell command the session is about to run.
  command?: string;
};

export type HookOptions = {
  // The tool stops honouring a block after this many in a row. One block before that, the hook
  // marks the slice blocked itself, so the turn ends on a clear block instead of the tool's cap.
  blockLimit?: number;
};

export type HookResult = { block: false; message?: string } | { block: true; reason: string };

export const DEFAULT_REPEAT_LIMIT = 3;

const ALLOW: HookResult = { block: false };

export function repeatLimit(): number {
  const value = Number(envValue('REPEAT_LIMIT'));
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_REPEAT_LIMIT;
}

function clock(dir: string, kind: string, detail = ''): void {
  appendLine(file(dir, 'clock.log'), `${epoch()}\t${kind}\t${detail}`);
}

function resetBlocks(dir: string): void {
  writeText(file(dir, 'hook-blocks'), '0\n');
}

function countBlock(dir: string): number {
  const count = (Number(readLine(file(dir, 'hook-blocks'))) || 0) + 1;
  writeText(file(dir, 'hook-blocks'), `${count}\n`);
  return count;
}

function checkCommand(worktree: string): string {
  return `cd ${worktree} && ${NAME} check`;
}

function repeatAdvice(): string[] {
  return [
    'Stop changing code for this failure. In this session, print the failing test or check,',
    'its error, and each change you tried for it. Check the known fixes in the skill. If none applies:',
    '- If a subagent on the fast tier made those changes, take the step over on the strong tier,',
    '  and say so in the report.',
    '- If the strong tier already had three gate runs on this failure, run:',
    `    ${NAME} block "<the failure, and what you tried>"`,
    '  and then stop.',
  ];
}

function fixAdvice(): string[] {
  return [
    'Fix the failures, run the gate, and stop again. Do not weaken, skip, or delete a test to pass.',
    'If you cannot fix this, or you need a decision from the person, run:',
    `  ${NAME} block "<what you need>"`,
    'and then stop. A blocked slice is an accepted outcome.',
  ];
}

// Why the turn cannot end, given that there is no pass on the current tree.
function blockReason(dir: string, worktree: string, current: string): string {
  const record = readGateRecord(dir);
  if (runningFromFile(file(dir, 'gate.pid'))) {
    return [
      'A gate run for this slice is still in progress, so this turn cannot end yet.',
      'Wait for it to finish, then stop again.',
    ].join('\n');
  }
  if (!record || record.fingerprint !== current) {
    const what = record ? 'The tree changed since the last gate run' : 'The gate has not run on this slice';
    return [
      `${what}, so this turn cannot end yet. Run the gate (it can take minutes; use a long timeout`,
      'or run it in the background):',
      `  ${checkCommand(worktree)}`,
      'Then fix what it reports, or stop on a pass.',
    ].join('\n');
  }
  const lines = ['The slice gate failed on the current tree, so this turn cannot end yet.'];
  const failed = failedSteps(dir);
  if (failed.length > 0) {
    lines.push(`Failed: ${failed.join(', ')}. The full log is ${file(dir, 'gate.log')}.`);
  }
  const repeat = repeatWarning(dir, repeatLimit());
  lines.push('');
  if (repeat) {
    lines.push(repeat, '', ...repeatAdvice());
  } else {
    lines.push(...fixAdvice());
  }
  return lines.join('\n');
}

function blockAtLimit(dir: string, reason: string, count: number): HookResult {
  const failed = failedSteps(dir);
  const why =
    `the gate did not pass after ${count} attempts to end the turn` +
    (failed.length > 0 ? `; failing: ${failed.join(', ')}` : '');
  setState(dir, 'blocked');
  appendLine(file(dir, 'blocked.log'), `${isoNow()}  ${why}`);
  clock(dir, 'turn-end', 'blocked');
  resetBlocks(dir);
  notify('critical', `${sliceId(dir)} needs you`, why);
  return {
    block: false,
    message: `${NAME} marked the slice blocked: ${why}.\n\n${reason}`,
  };
}

function onStop(dir: string, event: HookEvent, options: HookOptions): HookResult {
  const running = (event.runningSubagents ?? []).filter(Boolean).join('; ');
  // While a subagent of this session runs, the tree is half done. Its result starts a new turn,
  // and the end of that turn is checked.
  if (running) {
    const waitLog = file(dir, 'wait.log');
    if (lastLine(waitLog).replace(/^\S*  /, '') !== running) {
      appendLine(waitLog, `${isoNow()}  ${running}`);
    }
    return ALLOW;
  }
  const state = stateOf(dir);
  if (state === 'planning' || state === 'blocked') {
    clock(dir, 'turn-end', state);
    return ALLOW;
  }
  const worktree = readLine(file(dir, 'worktree'));
  if (!exists(worktree)) {
    return {
      block: true,
      reason: `The slice worktree ${worktree} is gone. Run '${NAME} abandon ${sliceId(dir)}' or ask the person.`,
    };
  }
  const current = fingerprint(worktree, dir);
  const record = readGateRecord(dir);
  if (record?.result === 'pass' && record.fingerprint === current) {
    clock(dir, 'turn-end', 'passed');
    resetBlocks(dir);
    const notified = file(dir, 'notified');
    if (readLine(notified) !== current) {
      writeText(notified, `${current}\n`);
      notify('normal', `${sliceId(dir)} passed`, 'The session stopped with a gate pass.');
    }
    return ALLOW;
  }
  const reason = blockReason(dir, worktree, current);
  const count = countBlock(dir);
  if (options.blockLimit !== undefined && count >= options.blockLimit) {
    return blockAtLimit(dir, reason, count);
  }
  return { block: true, reason };
}

// Commands only the person runs. A gated session that runs one could accept its own change to the
// files the gate guards. The check reads the command text, so it stops a plain call, not a
// session that hides the name on purpose.
const PERSON_ONLY = new RegExp(`(^|[\\s;&|(/\\\\])(${NAME}(\\.cmd)?|cli\\.ts)\\s+(allow|db\\s+refresh)(\\s|$|[;&|)])`);

// A heredoc body is the text of a file or of stdin, and quoted text is an argument, such as a
// search pattern or a commit message. Neither is a command.
// The rest of the heredoc's first line stays: it can hold a command after the redirect.
const HEREDOC = /<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[\s\S]*?\n)?[ \t]*\2[ \t]*(?=\n|$)/g;

export function commandWords(command: string): string {
  return command.replace(HEREDOC, '<<heredoc$3').replace(/'[^']*'|"(?:[^"\\]|\\.)*"/g, '""');
}

export function isPersonOnly(command: string): boolean {
  return PERSON_ONLY.test(commandWords(command));
}

function refusePersonOnly(dir: string, event: HookEvent): HookResult {
  if (!isPersonOnly(event.command ?? '')) {
    return ALLOW;
  }
  appendLine(file(dir, 'refused.log'), `${isoNow()}  ${event.command ?? ''}`);
  return {
    block: true,
    reason: [
      `'${NAME} allow' and '${NAME} db refresh' are the person's commands. A gated session never runs them, in any form.`,
      `If the slice needs a guarded file or a changed config, run '${NAME} block' with what you need, and stop.`,
      'The person runs it in their own terminal.',
    ].join('\n'),
  };
}

const DB_RUN = new RegExp(`(${NAME}(\\.cmd)?|cli\\.ts)\\s+db\\s+run\\b`);

// A command in app.api.database.guard, such as a migration tool, would use the main checkout's
// database from the worktree's env file. Through `db run` it uses the slice's own.
function refuseUnguardedDatabase(dir: string, event: HookEvent): HookResult {
  const command = event.command ?? '';
  const unquoted = commandWords(command);
  if (DB_RUN.test(unquoted)) return ALLOW;
  let guard: RegExp[] = [];
  try {
    guard = loadConfig(readLine(file(dir, 'worktree'))).config.app.api?.database?.guard ?? [];
  } catch {
    return ALLOW;
  }
  const matched = guard.find((pattern) => pattern.test(unquoted));
  if (!matched) return ALLOW;
  appendLine(file(dir, 'refused.log'), `${isoNow()}  ${command}`);
  return {
    block: true,
    reason: [
      `This command changes a database (it matches ${matched.source} in app.api.database.guard).`,
      `Run it as '${NAME} db run -- <command>', so it uses the slice's own database, not the main checkout's.`,
      `The slice database exists after the first '${NAME} serve'.`,
    ].join('\n'),
  };
}

function sliceFor(event: HookEvent): string | undefined {
  if (!event.session) {
    return undefined;
  }
  return findSliceBySession(event.session) ?? claimForSession(event.session, event.cwd);
}

export function handleHook(event: HookEvent, options: HookOptions = {}): HookResult {
  if (event.kind === 'session-start') {
    mkdirSync(stateHome(), { recursive: true });
    writeFileSync(join(stateHome(), 'plugin-root'), `${PLUGIN_ROOT}\n`);
    return ALLOW;
  }
  // Most hook events come from sessions outside any slice: return before any git call.
  if (sliceDirs().length === 0) {
    return ALLOW;
  }
  const dir = sliceFor(event);
  if (!dir) {
    return ALLOW;
  }
  markSeen(dir);
  switch (event.kind) {
    case 'notify':
      clock(dir, 'wait-start', event.detail ?? '');
      return ALLOW;
    case 'prompt':
      clock(dir, 'resume', 'prompt');
      return ALLOW;
    case 'tool':
      if (lastLine(file(dir, 'clock.log')).split('\t')[1] === 'wait-start') {
        clock(dir, 'resume', 'tool');
      }
      return ALLOW;
    case 'stop':
      return onStop(dir, event, options);
    case 'command': {
      const refused = refusePersonOnly(dir, event);
      return refused.block ? refused : refuseUnguardedDatabase(dir, event);
    }
    default:
      return ALLOW;
  }
}
