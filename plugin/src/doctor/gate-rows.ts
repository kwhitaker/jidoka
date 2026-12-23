// The gate's own commands, run once on the base. A step that fails there fails for every slice it
// runs for, so doctor finds it before the first slice does. Steps that run on the slice database
// need a database of their own, so they run only with --database, on a scratch database. The slice
// prepare runs on it first, as it does on each new slice database.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

import { fillPlaceholders, resolveCommand } from '../app-config.ts';
import { repoName, type DataStep } from '../config.ts';
import { createDatabase, databaseName, dropDatabase, readEnvFile, type DatabaseContext } from '../database.ts';
import { NAME } from '../name.ts';
import { requiredEnvProblems } from '../required-env.ts';
import { composeEnv } from '../slice-api.ts';
import { file } from '../slice.ts';
import { basePrecondition, run, tail, type Readiness } from './readiness.ts';
import { miss, note, ok } from './rows.ts';

type RunStep = DataStep & { run: string[] };

function sameCommand(a: string[], b: string[] | undefined): boolean {
  return b !== undefined && a.length === b.length && a.every((part, i) => part === b[i]);
}

// Each run step once, across every gate. A step that only repeats a guardrail command is left
// out: the command rows already ran it on the base.
function runSteps(context: Readiness): RunStep[] {
  const commands = Object.values(context.config.guardrails.commands);
  const seen = new Set<string>();
  const found: RunStep[] = [];
  for (const spec of Object.values(context.config.gates)) {
    if (typeof spec === 'string') continue;
    for (const step of spec) {
      if (!step.run) continue;
      const key = JSON.stringify([step.run, step.cwd ?? '', step.database === true]);
      if (seen.has(key)) continue;
      seen.add(key);
      const repeats = !step.cwd && !step.database && commands.some((command) => sameCommand(step.run ?? [], command));
      if (!repeats) found.push({ ...step, run: step.run });
    }
  }
  return found;
}

function label(step: RunStep): string {
  const kinds = step.kinds ? ` (${step.kinds.join(', ')} slices)` : '';
  return `gate step ${step.name ?? step.run[0]}${kinds}: ${step.run.join(' ')}`;
}

function stepRow(context: Readiness, step: RunStep, env: NodeJS.ProcessEnv | undefined): void {
  const what = label(step);
  process.stderr.write(`${NAME} doctor: running ${what}\n`);
  const cwd = step.cwd ? (isAbsolute(step.cwd) ? step.cwd : join(context.repo, step.cwd)) : context.repo;
  const result = run(step.run, cwd, env);
  if (result.status === 0) {
    context.emit(ok(what));
    return;
  }
  context.emit(
    miss(
      what,
      `It exited ${result.status} on ${context.base?.ref}, so every slice it runs for fails the gate. Fix it on the base, or change the step in the config. Its last output:`,
      ...tail(result.output),
    ),
  );
}

type Scratch = { env: NodeJS.ProcessEnv; values: Record<string, string>; close: () => void };

function scratchDatabase(context: Readiness): Scratch | string {
  const api = context.config.app.api;
  const database = api?.database;
  if (!database) return 'app.api.database is not set, so there is no database to run the step on';
  const repo = repoName(context.repo);
  const values = { repo, slice: 'doctor', db: databaseName(repo, 'doctor'), port: '', web: '' };
  const dir = mkdtempSync(join(tmpdir(), `${NAME}-doctor-`));
  const dbContext: DatabaseContext = { dir, main: context.repo, configDir: context.configDir, values };
  try {
    createDatabase(database, dbContext);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    return (error as Error).message;
  }
  const env = composeEnv(api, readEnvFile(file(dir, 'api.env')), values);
  const close = (): void => {
    try {
      const name = dropDatabase(database, dbContext);
      if (name) process.stderr.write(`${NAME} doctor: dropped the scratch database ${name}\n`);
    } catch (error) {
      context.emit(miss(`scratch database ${values.db}`, 'It could not be dropped. Drop it by hand.', ...(error as Error).message.split('\n')));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  return { env, values, close };
}

// The slice prepare, only when slices get a database of their own: without one it would run on the
// shared database.
function prepareSteps(context: Readiness): string[][] {
  const api = context.config.app.api;
  return api?.database ? (api.slice?.prepare ?? []) : [];
}

const PREPARE = 'slice prepare';

// Undefined when every step passed; otherwise why the database steps cannot run.
function prepareRow(context: Readiness, prepare: string[][], scratch: Scratch): string | undefined {
  if (prepare.length === 0) return undefined;
  for (const step of prepare) {
    const command = resolveCommand(step, context.configDir).map((part) => fillPlaceholders(part, scratch.values));
    process.stderr.write(`${NAME} doctor: running ${PREPARE}: ${command.join(' ')}\n`);
    const result = run(command, context.repo, scratch.env);
    if (result.status !== 0) {
      const detail = `${command.join(' ')} exited ${result.status} on a scratch copy of the template, so every new slice database fails the same way and the slice API does not start. Its last output:`;
      context.emit(miss(PREPARE, detail, ...tail(result.output)));
      return 'not run, because the slice prepare failed on the scratch database';
    }
  }
  context.emit(ok(`${PREPARE}: ${prepare.length} ${prepare.length === 1 ? 'command' : 'commands'}`));
  return undefined;
}

// Runs before the prepare, which would change whatever database a wrong variable names.
function databaseEnvRow(context: Readiness, scratch: Scratch): string | undefined {
  const slice = context.config.app.api?.slice;
  const requireEnv = slice?.requireEnv.filter((entry) => entry.fromDatabase) ?? [];
  if (!slice || requireEnv.length === 0) return undefined;
  const problems = requiredEnvProblems({ slice: { ...slice, requireEnv }, env: scratch.env, root: context.repo, database: true });
  if (problems.length === 0) {
    context.emit(ok(`slice API environment from the database: ${requireEnv.map((entry) => entry.name).join(', ')}`));
    return undefined;
  }
  context.emit(miss('slice API environment from the database', ...problems));
  return 'not run, because the database gave the slice API a missing or wrong variable';
}

function databaseRows(context: Readiness, steps: RunStep[]): void {
  const prepare = prepareSteps(context);
  const fromDatabase = context.config.app.api?.slice?.requireEnv.some((entry) => entry.fromDatabase) ?? false;
  if (steps.length === 0 && prepare.length === 0 && !fromDatabase) return;
  if (!context.database) {
    const later = `To check it on a scratch copy, run ${NAME} doctor --database.`;
    if (fromDatabase) context.emit(note('slice API environment from the database', `The create command prints it, and ${NAME} serve checks it. ${later}`));
    if (prepare.length > 0) context.emit(note(PREPARE, `It runs on each new slice database. ${later}`));
    for (const step of steps) context.emit(note(label(step), `It runs on the slice database. ${later}`));
    return;
  }
  const scratch = scratchDatabase(context);
  if (typeof scratch === 'string') {
    if (fromDatabase) context.emit(miss('slice API environment from the database', `No scratch database: ${scratch}`));
    if (prepare.length > 0) context.emit(miss(PREPARE, `No scratch database: ${scratch}`));
    for (const step of steps) context.emit(miss(label(step), `No scratch database: ${scratch}`));
    return;
  }
  try {
    const wrongEnv = databaseEnvRow(context, scratch);
    if (wrongEnv && prepare.length > 0) context.emit(miss(PREPARE, wrongEnv));
    const failed = wrongEnv ?? prepareRow(context, prepare, scratch);
    for (const step of steps) {
      if (failed) context.emit(miss(label(step), failed));
      else stepRow(context, step, scratch.env);
    }
  } finally {
    scratch.close();
  }
}

export function gateRows(context: Readiness): void {
  const steps = runSteps(context);
  const precondition = basePrecondition(context);
  if (precondition) {
    for (const step of steps) context.emit(miss(label(step), precondition));
    return;
  }
  for (const step of steps.filter((item) => !item.database)) stepRow(context, step, undefined);
  databaseRows(context, steps.filter((item) => item.database));
}
