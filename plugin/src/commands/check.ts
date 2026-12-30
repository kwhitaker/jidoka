import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_GATE, loadConfig } from '../config.ts';
import { appendLine, epoch, isoNow, readLine, readText, writeText } from '../files.ts';
import { REPORT_STEP, reportSteps } from '../gate/report-steps.ts';
import { gitLines, gitOut } from '../git.ts';
import { appendHistory, repeatWarning } from '../history.ts';
import { repeatLimit } from '../hook.ts';
import { acquireLock } from '../lock.ts';
import { NAME, envValue } from '../name.ts';
import { SRC, stateHome, testLockPath } from '../paths.ts';
import { runningFromFile } from '../procs.ts';
import {
  codeFingerprint,
  failedSteps,
  file,
  fingerprint,
  hasCachedPass,
  setState,
  stateOf,
  writeGateRecord,
} from '../slice.ts';
import { neededSlice, say, warnUnregistered } from './common.ts';

const GATE_RUNNER = join(SRC, 'gate', 'run.ts');

// Runs the gate process, with its stdout and stderr appended to the log as they come.
function runGate(dir: string, worktree: string, log: string, reportOnly: boolean): Promise<number> {
  const args = [GATE_RUNNER, dir, ...(reportOnly ? ['--report-only'] : [])];
  return new Promise((done) => {
    const child = spawn(process.execPath, args, {
      cwd: worktree,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const write = (chunk: Buffer): void => appendFileSync(log, chunk);
    child.stdout.on('data', write);
    child.stderr.on('data', write);
    child.on('error', (error) => {
      appendLine(log, `cannot start the gate: ${error.message}`);
      done(1);
    });
    child.on('close', (code) => done(code ?? 1));
  });
}

// The steps that a report-only run repeats, so a failure in them alone needs no full run.
function repeatedSteps(dir: string, worktree: string): string[] {
  try {
    return reportSteps(loadConfig(worktree).config.gates[readLine(file(dir, 'gate')) || DEFAULT_GATE]);
  } catch {
    return [REPORT_STEP];
  }
}

function statusDiff(before: string[], after: string[]): string[] {
  const lines: string[] = [];
  for (const line of before) {
    if (!after.includes(line)) {
      lines.push(`< ${line}`);
    }
  }
  for (const line of after) {
    if (!before.includes(line)) {
      lines.push(`> ${line}`);
    }
  }
  return lines;
}

function printFailure(dir: string, log: string): void {
  say(`gate: FAIL (full log: ${log})`);
  const lines = readText(log)
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');
  for (const line of lines.filter((line) => line.startsWith('==') || line.startsWith('FAIL'))) {
    say(line);
  }
  say('--- last 40 lines ---');
  for (const line of lines.slice(-40)) {
    say(line);
  }
  const repeat = repeatWarning(dir, repeatLimit());
  if (repeat) {
    say(repeat);
  }
}

// Exit 0 on a pass, 2 on a fail. Writes gate.json and a history line.
export async function check(args: string[]): Promise<number> {
  const dir = neededSlice();
  warnUnregistered(dir);
  const force = args.includes('--force');
  const worktree = readLine(file(dir, 'worktree'));
  const pidFile = file(dir, 'gate.pid');
  if (runningFromFile(pidFile)) {
    say(`gate: FAIL (a gate run for this slice is already in progress, pid ${readLine(pidFile)}; wait for it to end)`);
    return 2;
  }
  const before = fingerprint(worktree, dir);
  if (!force && hasCachedPass(dir, before)) {
    say('gate: pass (unchanged since last run)');
    return 0;
  }
  const code = codeFingerprint(worktree, dir);
  // When only the report or the evidence changed since every other step passed on this code,
  // a full run would repeat that pass, so only "report written" runs.
  const reportOnly = !force && readLine(file(dir, 'code-passed')) === code;
  const log = file(dir, 'gate.log');
  const started = epoch();
  const statusBefore = gitLines(worktree, ['status', '--porcelain']);
  // The status line reads gate.pid to tell a running gate from a finished one. The log stays
  // empty while the gate waits for the test lock, which the status line shows as queued.
  writeText(pidFile, `${process.pid}\n`);
  writeText(log, '');
  let rc: number;
  try {
    if (reportOnly) {
      rc = await runGate(dir, worktree, log, true);
    } else {
      mkdirSync(stateHome(), { recursive: true });
      const lock = await acquireLock(testLockPath(), { wait: envValue('LOCK_NOWAIT') !== '1' });
      if (!lock) {
        say('gate: FAIL (another slice holds the test lock)');
        say(`Run '${NAME} check' yourself: it waits for the lock. Use a long timeout or run it in the background.`);
        return 2;
      }
      try {
        rc = await runGate(dir, worktree, log, false);
      } finally {
        lock.release();
      }
    }
  } finally {
    rmSync(pidFile, { force: true });
  }
  if (rc === 0 && fingerprint(worktree, dir) !== before) {
    appendLine(log, 'FAIL tree unchanged during the gate (0s)');
    appendLine(log, 'The files changed while the gate ran, so the pass is not for the tree you have now.');
    appendLine(log, 'If a gate step wrote these files, commit them. Then run the gate again.');
    for (const line of statusDiff(statusBefore, gitLines(worktree, ['status', '--porcelain']))) {
      appendLine(log, line);
    }
    rc = 1;
  }
  const result = rc === 0 ? 'pass' : 'fail';
  const failed = failedSteps(dir);
  const repeated = repeatedSteps(dir, worktree);
  const onlyReportFailed = failed.length > 0 && failed.every((name) => repeated.includes(name));
  if (rc === 0 || onlyReportFailed) {
    writeText(file(dir, 'code-passed'), `${code}\n`);
  } else {
    rmSync(file(dir, 'code-passed'), { force: true });
  }
  appendHistory(dir, { result, fingerprint: before, start: started, end: epoch() });
  writeGateRecord(dir, {
    result,
    head: gitOut(worktree, ['rev-parse', 'HEAD']),
    fingerprint: before,
    time: isoNow(),
  });
  if (rc === 0) {
    setState(dir, 'passed');
    say('gate: pass');
    return 0;
  }
  if (stateOf(dir) === 'passed') {
    setState(dir, 'running');
  }
  printFailure(dir, log);
  return 2;
}
