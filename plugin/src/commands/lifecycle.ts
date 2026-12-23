import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { configHash, freezeProblem, readFreeze, writeFreeze } from '../config-hash.ts';
import { DEFAULT_GATE, type LoadedConfig } from '../config.ts';
import { httpTestMisses } from '../gate/http-tests.ts';
import { inScopePaths, sliceStack, waiverFor } from '../guardrails.ts';
import { appendLine, epoch, exists, isoNow, readLine, readLines, readText, writeText } from '../files.ts';
import { git, gitLines, gitOk, gitOut, mainCheckout, samePath, topLevel } from '../git.ts';
import { keyProblem, subjectPrefix } from '../issue-key.ts';
import { NAME } from '../name.ts';
import { notify } from '../notify.ts';
import { activeDir, TEMPLATES } from '../paths.ts';
import { apiScopePaths, chooseKind, kindOf, writeKind, type KindChoice } from '../slice-kind.ts';
import {
  FIRST_SLICE_STEP,
  LAST_STEP,
  SESSION_FROM_HOOK,
  STEP_NAMES,
  addSession,
  file,
  findSlice,
  hasPendingClaim,
  markSeen,
  sessionsOf,
  setPendingClaim,
  setState,
  sliceId,
} from '../slice.ts';
import { fail, neededSlice, parseOptions, say, warnUnregistered } from './common.ts';
import { writePruneHint } from './finish.ts';
import { allowConfig, configFor, requireDoctorRecord, requireFileRows } from './freeze.ts';

function checkSessionValue(session: string): void {
  if (session.includes('${') || session.includes('$(') || session.trim() === '') {
    fail(`--session got '${session}'; pass the session id itself, or '${SESSION_FROM_HOOK}'`);
  }
}

// Registers the session, or arms a claim that the next hook event of this repo takes.
function register(dir: string, worktree: string, session: string): void {
  if (session === SESSION_FROM_HOOK) {
    setPendingClaim(dir, worktree);
    say(`registration pending: the next ${NAME} hook event from this repository registers its session`);
  } else {
    addSession(dir, session);
  }
  markSeen(dir);
}

function repoSlug(worktree: string): string {
  const origin = git(worktree, ['remote', 'get-url', 'origin']);
  if (origin.status !== 0) {
    return '';
  }
  return origin.stdout
    .trim()
    .replace(/^(https?:\/\/[^/]+\/|[^@]+@[^:]+:)/, '')
    .replace(/\.git$/, '');
}

function fillTemplate(text: string, values: Record<string, string>): string {
  let result = text;
  for (const [key, value] of Object.entries(values)) {
    result = result.replaceAll(`{{${key}}}`, value);
  }
  return result;
}

function prefixLine(config: LoadedConfig['config'], id: string): string {
  const prefix = subjectPrefix(config, id);
  return prefix ? `\`${prefix}\`` : 'none; follow commits.subjectPattern or the repo convention';
}

export function newSlice(args: string[]): void {
  const { positional, values } = parseOptions(args, ['--gate', '--base', '--session', '--worktree']);
  const id = positional[0] ?? '';
  const base = values.get('--base') ?? '';
  const session = values.get('--session') ?? '';
  if (!id || !base || !session || positional.length > 1) {
    fail(
      `usage: ${NAME} new <id> --base <branch> --session <session id | ${SESSION_FROM_HOOK}> [--gate <name>] [--worktree <path>]`,
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) {
    fail(`slice id '${id}' must be letters, digits, dots, dashes or underscores`);
  }
  checkSessionValue(session);
  const worktree = topLevel(values.get('--worktree') ?? process.cwd());
  if (!worktree) {
    fail(`${values.get('--worktree') ?? process.cwd()} is not a git worktree`);
  }
  const loaded = configFor(worktree);
  const gate = values.get('--gate') ?? DEFAULT_GATE;
  if (!loaded.config.gates[gate]) {
    fail(`the config has no gate named '${gate}'. Gates: ${Object.keys(loaded.config.gates).join(', ')}`);
  }
  const main = mainCheckout(worktree);
  if (loaded.config.workspace === 'worktree' && main && samePath(worktree, main)) {
    fail(`${worktree} is the main checkout; a slice needs its own worktree`);
  }
  if (!gitOk(worktree, ['rev-parse', '--verify', '--quiet', base])) {
    fail(`base ${base} does not exist in ${worktree}`);
  }
  if (findSlice(worktree)) {
    fail(`a slice is already registered for ${worktree}`);
  }
  const problem = keyProblem(loaded.config, id);
  if (problem) {
    fail(problem);
  }
  const hash = configHash(loaded);
  requireDoctorRecord(worktree, hash);
  requireFileRows(worktree, loaded);
  const dir = join(activeDir(), id);
  if (exists(dir)) {
    fail(`${dir} already exists`);
  }
  mkdirSync(join(dir, 'evidence'), { recursive: true });
  writeText(file(dir, 'worktree'), `${worktree}\n`);
  writeText(file(dir, 'gate'), `${gate}\n`);
  writeText(file(dir, 'base'), `${base}\n`);
  writeText(file(dir, 'branch'), `${gitOut(worktree, ['branch', '--show-current'])}\n`);
  const slug = repoSlug(worktree);
  writeText(file(dir, 'repo'), slug ? `${slug}\n` : '');
  writeText(file(dir, 'started'), `${epoch()}\n`);
  writeFreeze(dir, hash);
  register(dir, worktree, session);
  writeText(file(dir, 'state'), 'planning\n');
  const stepName = STEP_NAMES[FIRST_SLICE_STEP] ?? '';
  writeText(file(dir, 'step'), `${FIRST_SLICE_STEP}\t${stepName}\n`);
  writeText(file(dir, 'steps.log'), `${isoNow()}\t${epoch()}\t${FIRST_SLICE_STEP}\t${stepName}\n`);
  const template = readText(join(TEMPLATES, 'slice.md'));
  writeText(file(dir, 'slice.md'), fillTemplate(template, { id, worktree, base, gate, prefix: prefixLine(loaded.config, id) }));
  writeText(file(dir, 'report.md'), readText(join(TEMPLATES, 'report.md')));
  say(dir);
  const prefix = subjectPrefix(loaded.config, id);
  if (prefix) {
    say(`commit subjects start with: ${prefix}`);
  }
  writePruneHint();
}

export function start(args: string[]): void {
  const dir = neededSlice();
  const { values } = parseOptions(args, ['--session']);
  const session = values.get('--session');
  if (session !== undefined) {
    checkSessionValue(session);
    register(dir, readLine(file(dir, 'worktree')), session);
  }
  if (sessionsOf(dir).length === 0) {
    if (hasPendingClaim(dir)) {
      fail(
        'no session is registered yet: the pending registration takes effect at the next hook event. ' +
          `Run any command, then '${NAME} start' again`,
      );
    }
    fail(`no session is registered; run '${NAME} start --session <session id>'`);
  }
  const sliceMd = readText(file(dir, 'slice.md'));
  if (sliceMd.includes('{{')) {
    fail('slice.md still has unfilled {{placeholders}}');
  }
  const worktree = readLine(file(dir, 'worktree'));
  const loaded = configFor(worktree);
  checkFreeze(dir, worktree, loaded);
  checkStack(worktree, loaded, sliceMd);
  requireFileRows(worktree, loaded);
  recordKind(dir, loaded, sliceMd);
  checkHttpTests(dir, worktree, loaded);
  setState(dir, 'running');
  say(`the gate is now enforced for ${readLine(file(dir, 'worktree'))}`);
}

// The slice compares with its own record of the config, which only the person changes. A slice
// from before that record compares with the doctor record and keeps it.
function checkFreeze(dir: string, worktree: string, loaded: LoadedConfig): void {
  const current = configHash(loaded);
  if (!readFreeze(dir)) {
    requireDoctorRecord(worktree, current);
    writeFreeze(dir, current);
    return;
  }
  requireDoctorRecord(worktree, current, { hash: false });
  const problem = freezeProblem(dir, current);
  if (problem.length > 0) {
    fail(problem.join('\n'));
  }
}

// The kind decides which API the slice runs against. Without a slice API in the config, a slice that
// changes API code runs against the shared API, which runs the main checkout's code.
function recordKind(dir: string, loaded: LoadedConfig, sliceMd: string): void {
  let choice: KindChoice;
  try {
    choice = chooseKind(sliceMd, loaded.config);
  } catch (error) {
    fail((error as Error).message);
  }
  writeKind(dir, choice.kind);
  const how = choice.overridden ? `set in slice.md; the paths say ${choice.derived}` : 'from the In scope paths';
  say(`slice kind: ${choice.kind} (${how})`);
  if (choice.kind === 'ui') return;
  const api = loaded.config.app.api;
  if (api?.slice) {
    say(`${NAME} serve starts an API of this slice's own from its worktree${api.database ? ', with its own database' : ''}`);
    return;
  }
  const hits = apiScopePaths(inScopePaths(sliceMd), api?.paths ?? []);
  say(
    `note: these In scope paths are API code or schema: ${hits.join(', ')}. The shared API runs the main checkout's code, ` +
      'so the in-app check does not show this change. Say so in the report, and check it with tests',
  );
}

// The gate checks this again. Here it stops the slice before the code exists.
function checkHttpTests(dir: string, worktree: string, loaded: LoadedConfig): void {
  const misses = httpTestMisses({ sliceDir: dir, worktree, kind: kindOf(dir), config: loaded.config, planned: true });
  if (misses.length > 0) {
    fail([...misses, 'Fix the criteria table in slice.md. Only a waiver for httpTests in the config lifts this rule'].join('\n'));
  }
}

// A slice into an area with no recorded stack decision stops before the gate turns on.
function checkStack(worktree: string, loaded: LoadedConfig, sliceMd: string): void {
  const waiver = waiverFor(loaded.config.guardrails, 'stack');
  if (waiver) {
    say(`stack check waived in the config: ${waiver.reason}`);
    return;
  }
  const paths = inScopePaths(sliceMd);
  if (paths.length === 0) {
    fail('slice.md lists no paths under "## In scope"; name the paths this slice may change');
  }
  const stack = sliceStack(paths, loaded.config, worktree, loaded.dir);
  if (stack.uncovered.length > 0) {
    fail(
      `this area has no recorded stack decision: ${stack.uncovered.join(', ')}. ` +
        `Block the slice and ask for a decision record, mapped in guardrails.stack in ${loaded.file}`,
    );
  }
  if (stack.problems.length > 0) {
    fail(`the stack decision records for this slice are not ready: ${stack.problems.join('; ')}`);
  }
  if (stack.records.length > 0) {
    say(`stack decisions for this slice (read them before you plan): ${stack.records.join(', ')}`);
  }
}

// Lets the slice change one file the config guard refuses, or accepts a changed config. Only the
// person runs this.
export function allow(args: string[]): void {
  if (args.length === 1 && args[0] === '--config') {
    allowConfig();
    return;
  }
  const dir = neededSlice();
  if (args.length !== 1 || !args[0] || args[0].startsWith('--')) {
    fail(`usage: ${NAME} allow <path or glob from the worktree root> | ${NAME} allow --config`);
  }
  const path = args[0].replaceAll('\\', '/');
  const allowed = file(dir, 'allowed-config');
  if (!readLines(allowed).includes(path)) {
    appendLine(allowed, path);
  }
  say(`the gate now accepts changes to ${/[*?]/.test(path) ? 'the paths that match ' : ''}${path} in this slice`);
}

// Moves the slice's own commits onto a new base, for example after the issue it waited on landed.
export function moveBase(args: string[]): void {
  const dir = neededSlice();
  if (args.length !== 1 || !args[0]) {
    fail(`usage: ${NAME} base <new base>`);
  }
  const next = args[0];
  const worktree = readLine(file(dir, 'worktree'));
  const previous = readLine(file(dir, 'base'));
  if (!gitOk(worktree, ['rev-parse', '--verify', '--quiet', next])) {
    fail(`base ${next} does not exist in ${worktree}; run git fetch first`);
  }
  if (gitLines(worktree, ['status', '--porcelain']).length > 0) {
    fail(`commit the work in ${worktree} first`);
  }
  if (gitOk(worktree, ['rev-parse', '--verify', '--quiet', '@{upstream}'])) {
    fail('the slice branch is already pushed; moving it needs a force-push, so ask the person');
  }
  const forkPoint = git(worktree, ['merge-base', previous, 'HEAD']);
  if (forkPoint.status !== 0) {
    fail(`${previous} and HEAD have no common commit`);
  }
  const rebase = git(worktree, ['rebase', '--quiet', '--onto', next, forkPoint.stdout.trim()]);
  if (rebase.status !== 0) {
    const conflicts = gitLines(worktree, ['diff', '--name-only', '--diff-filter=U']);
    git(worktree, ['rebase', '--abort']);
    if (conflicts.length > 0) {
      fail(
        `the slice's commits conflict with ${next} in ${conflicts.join(', ')}; nothing changed. ` +
          `Run ${NAME} block with the conflict`,
      );
    }
    const said = `${rebase.stdout} ${rebase.stderr}`.replace(/\s+/g, ' ').trim();
    fail(`git rebase onto ${next} failed; nothing changed. git said: ${said}`);
  }
  writeText(file(dir, 'base'), `${next}\n`);
  say(`the slice is now on ${next} (was ${previous})`);
}

export function block(args: string[]): void {
  const dir = neededSlice();
  if (args.length === 0) {
    fail(`usage: ${NAME} block <what you need>`);
  }
  const why = args.join(' ');
  setState(dir, 'blocked');
  appendLine(file(dir, 'blocked.log'), `${isoNow()}  ${why}`);
  notify('critical', `${sliceId(dir)} needs you`, why);
  say(`slice marked blocked; the gate will not run until '${NAME} start'`);
}

// Before 'new' there is no slice to show the note, so a note then records nothing and succeeds.
export function note(args: string[]): void {
  if (args.length === 0) {
    fail(`usage: ${NAME} note <what you do now>`);
  }
  const dir = findSlice(process.cwd());
  if (!dir) {
    return;
  }
  appendLine(file(dir, 'notes.log'), `${isoNow()}  ${args.join(' ')}`);
}

export function step(args: string[]): void {
  const dir = neededSlice();
  warnUnregistered(dir);
  const n = Number(args[0]);
  if (!/^\d+$/.test(args[0] ?? '') || n < 1 || n > LAST_STEP) {
    fail(`usage: ${NAME} step <1-${LAST_STEP}> [name]`);
  }
  const stepFile = file(dir, 'step');
  // The status line reads this file's age as the time on the step, so a repeat must not reset it.
  if (readLine(stepFile).split('\t')[0] === String(n)) {
    return;
  }
  const name = args[1] ?? STEP_NAMES[n] ?? '';
  writeText(stepFile, `${n}\t${name}\n`);
  appendLine(file(dir, 'steps.log'), `${isoNow()}\t${epoch()}\t${n}\t${name}`);
}
