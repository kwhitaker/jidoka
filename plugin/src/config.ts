import { basename, dirname, join } from 'node:path';

import { configHome } from './paths.ts';
import { isPathInside, parseApp, type AppCheck } from './app-config.ts';
import { isFile, readText } from './files.ts';
import { gitOut, mainCheckout } from './git.ts';
import { parseGuardrails, type Guardrails } from './guardrails.ts';
import { ConfigError, isObject, optionalString, section, stringList, type Json, type JsonObject } from './json.ts';
import { NAME } from './name.ts';
import { SLICE_KINDS, isSliceKind, type SliceKind } from './slice-kind.ts';

export type DataStep = {
  name?: string;
  check?: string;
  run?: string[];
  cwd?: string;
  // The slice kinds the step runs for; every kind when absent.
  kinds?: SliceKind[];
  // Run the command with the env of the slice's own database, as `db run` does.
  database?: boolean;
};

export type GateSpec = string | DataStep[];

export type RunnerSpec = 'vitest' | 'jest' | { module: string };

export type Config = {
  paths: {
    source: string;
    specSuffix: string[];
    scope: string[];
    guarded: string[];
  };
  testRunner: RunnerSpec;
  testCommand?: string[];
  // Runners for the specs under some paths, as in a monorepo with two runners. The first match wins.
  testRunners: PathRunner[];
  gates: Record<string, GateSpec>;
  commits: {
    subject?: string;
    // A regular expression every commit subject must match, for repos with a subject convention.
    subjectPattern?: string;
    maxBodyLines: number;
    bullets: boolean;
  };
  tracker: {
    kind: 'github' | 'linear' | 'none';
    // The issue key for a slice, where {number} is the number at the end of the slice id, as CF-{number}.
    key?: string;
    keyPattern?: string;
    mayChangeStatus: boolean;
  };
  workspace: 'worktree' | 'checkout';
  // Commands to run in a new slice workspace before the plan, such as the dependency install.
  setup: string[][];
  // Files git ignores that a new workspace needs, copied from the main checkout first.
  copy: string[];
  app: AppCheck;
  guardrails: Guardrails;
  models: Models;
  skills: Skills;
};

export type Tiers = { fast?: string; strong?: string };

// Tool name (as an adapter names itself) to its tiers.
export type Models = Record<string, Tiers>;

// The person's own skills for optional steps.
export type Skills = { requirements?: string; extraReview?: string };

export type LoadedConfig = {
  config: Config;
  dir: string;
  file: string;
};

export { ConfigError };
export type { AppCheck };

export const DEFAULT_GATE = 'default';
export const CONFIG_DIR = `.${NAME}`;
export const CONFIG_FILE = 'config.json';

// A slice must not be able to change the gate that judges it.
export const ALWAYS_GUARDED = [`${CONFIG_DIR}/**`];

function parseStep(value: Json, where: string): DataStep {
  if (!isObject(value)) {
    throw new ConfigError(`${where} must be an object`);
  }
  const step: DataStep = {
    name: optionalString(value.name, `${where}.name`),
    check: optionalString(value.check, `${where}.check`),
    cwd: optionalString(value.cwd, `${where}.cwd`),
  };
  if (value.run !== undefined) {
    step.run = stringList(value.run, `${where}.run`, []);
    if (step.run.length === 0) {
      throw new ConfigError(`${where}.run must name a command`);
    }
  }
  if ((step.check === undefined) === (step.run === undefined)) {
    throw new ConfigError(`${where} needs exactly one of "check" or "run"`);
  }
  if (step.run && !step.name) {
    throw new ConfigError(`${where} runs a command, so it needs a "name"`);
  }
  if (value.kinds !== undefined) {
    const kinds = stringList(value.kinds, `${where}.kinds`, []);
    const unknown = kinds.filter((kind) => !isSliceKind(kind));
    if (kinds.length === 0 || unknown.length > 0) {
      throw new ConfigError(`${where}.kinds must list slice kinds: ${SLICE_KINDS.join(', ')}`);
    }
    step.kinds = kinds.filter(isSliceKind);
  }
  if (value.database !== undefined) {
    if (typeof value.database !== 'boolean') throw new ConfigError(`${where}.database must be true or false`);
    if (value.database && !step.run) throw new ConfigError(`${where}.database needs a "run" command`);
    step.database = value.database;
  }
  return step;
}

function parseGateSpec(value: Json, where: string): GateSpec {
  if (typeof value === 'string') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((step, index) => parseStep(step, `${where}[${index}]`));
  }
  throw new ConfigError(`${where} must be a module path or a list of steps`);
}

function parseGates(value: Json | undefined): Record<string, GateSpec> {
  if (value === undefined) {
    throw new ConfigError('"gate" is missing: give a module path, a list of steps, or named gates');
  }
  if (isObject(value)) {
    const gates: Record<string, GateSpec> = {};
    for (const [name, spec] of Object.entries(value)) {
      gates[name] = parseGateSpec(spec, `gate.${name}`);
    }
    if (Object.keys(gates).length === 0) {
      throw new ConfigError('"gate" names no gates');
    }
    return gates;
  }
  return { [DEFAULT_GATE]: parseGateSpec(value, 'gate') };
}

function parseTiers(value: Json | undefined, where: string): Tiers {
  if (!isObject(value)) {
    throw new ConfigError(`${where} must be an object with "fast" and/or "strong"`);
  }
  for (const key of Object.keys(value)) {
    if (key !== 'fast' && key !== 'strong') {
      throw new ConfigError(`${where}.${key} is not a tier; the tiers are "fast" and "strong"`);
    }
  }
  return {
    fast: optionalString(value.fast, `${where}.fast`),
    strong: optionalString(value.strong, `${where}.strong`),
  };
}

export function parseModels(raw: JsonObject, where = 'models'): Models {
  const models: Models = {};
  for (const [tool, tiers] of Object.entries(section(raw, 'models', where))) {
    models[tool] = parseTiers(tiers, `${where}.${tool}`);
  }
  return models;
}

export function parseSkills(raw: JsonObject, where = 'skills'): Skills {
  const value = section(raw, 'skills', where);
  for (const key of Object.keys(value)) {
    if (key !== 'requirements' && key !== 'extraReview') {
      throw new ConfigError(`${where}.${key} is not a known step; the steps are "requirements" and "extraReview"`);
    }
  }
  return {
    requirements: optionalString(value.requirements, `${where}.requirements`),
    extraReview: optionalString(value.extraReview, `${where}.extraReview`),
  };
}

function parseSetup(value: Json | undefined): string[][] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ConfigError('setup must be a list of commands, each a list of strings');
  }
  return value.map((command, index) => {
    const list = stringList(command, `setup[${index}]`, []);
    if (list.length === 0) {
      throw new ConfigError(`setup[${index}] must name a command`);
    }
    return list;
  });
}

function parseCopy(value: Json | undefined): string[] {
  const list = stringList(value, 'copy', []);
  for (const path of list) {
    if (path.trim() === '' || !isPathInside(path)) {
      throw new ConfigError(`copy: "${path}" must be a path inside the repo, relative to its root`);
    }
  }
  return list;
}

export type PathRunner = { paths: string[]; runner: RunnerSpec; command?: string[] };

function parsePathRunners(value: Json | undefined): PathRunner[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ConfigError('testRunners must be a list of { "paths", "runner", "command" }');
  return value.map((entry, index) => {
    const where = `testRunners[${index}]`;
    if (!isObject(entry) || entry.runner === undefined) throw new ConfigError(`${where} needs "paths" and "runner"`);
    const paths = stringList(entry.paths, `${where}.paths`, []);
    if (paths.length === 0) throw new ConfigError(`${where}.paths must list at least one glob`);
    const runner: PathRunner = { paths, runner: parseRunner(entry.runner) };
    if (entry.command !== undefined) runner.command = stringList(entry.command, `${where}.command`, []);
    return runner;
  });
}

function parseRunner(value: Json | undefined): RunnerSpec {
  if (value === undefined) {
    return 'vitest';
  }
  if (value === 'vitest' || value === 'jest') {
    return value;
  }
  if (isObject(value) && typeof value.module === 'string') {
    return { module: value.module };
  }
  throw new ConfigError('testRunner must be "vitest", "jest", or { "module": "<path>" }');
}

function oneOf<T extends string>(value: Json | undefined, allowed: readonly T[], fallback: T, where: string): T {
  if (value === undefined) {
    return fallback;
  }
  const found = allowed.find((option) => option === value);
  if (found === undefined) {
    throw new ConfigError(`${where} must be one of: ${allowed.join(', ')}`);
  }
  return found;
}

function regex(value: string | undefined, where: string): string | undefined {
  if (value !== undefined) {
    try {
      new RegExp(value);
    } catch {
      throw new ConfigError(`${where} is not a valid regular expression`);
    }
  }
  return value;
}

export function parseConfig(text: string): Config {
  let raw: Json;
  try {
    raw = JSON.parse(text) as Json;
  } catch (error) {
    throw new ConfigError(`not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(raw)) {
    throw new ConfigError('the config must be a JSON object');
  }
  const paths = section(raw, 'paths');
  const commits = section(raw, 'commits');
  const tracker = section(raw, 'tracker');
  const maxBodyLines = commits.maxBodyLines ?? 3;
  if (typeof maxBodyLines !== 'number' || maxBodyLines < 0) {
    throw new ConfigError('commits.maxBodyLines must be a number of 0 or more');
  }
  const keyPattern = regex(optionalString(tracker.keyPattern, 'tracker.keyPattern'), 'tracker.keyPattern');
  const key = optionalString(tracker.key, 'tracker.key');
  if (key !== undefined && !key.includes('{number}')) {
    throw new ConfigError('tracker.key must contain {number}, as "ABC-{number}"');
  }
  const subjectPattern = regex(optionalString(commits.subjectPattern, 'commits.subjectPattern'), 'commits.subjectPattern');
  const testCommand = raw.testCommand === undefined ? undefined : stringList(raw.testCommand, 'testCommand', []);
  const source = optionalString(paths.source, 'paths.source') ?? '.';
  const specSuffix = stringList(paths.specSuffix, 'paths.specSuffix', ['.spec.ts', '.test.ts']);
  return {
    paths: {
      source,
      specSuffix,
      scope: stringList(paths.scope, 'paths.scope', []),
      guarded: [...ALWAYS_GUARDED, ...stringList(paths.guarded, 'paths.guarded', [])],
    },
    testRunner: parseRunner(raw.testRunner),
    testCommand,
    testRunners: parsePathRunners(raw.testRunners),
    gates: parseGates(raw.gate),
    commits: {
      subject: optionalString(commits.subject, 'commits.subject'),
      subjectPattern,
      maxBodyLines,
      bullets: commits.bullets === true,
    },
    tracker: {
      kind: oneOf(tracker.kind, ['github', 'linear', 'none'] as const, 'none', 'tracker.kind'),
      key,
      keyPattern,
      mayChangeStatus: tracker.mayChangeStatus === true,
    },
    workspace: oneOf(raw.workspace, ['worktree', 'checkout'] as const, 'worktree', 'workspace'),
    setup: parseSetup(raw.setup),
    copy: parseCopy(raw.copy),
    app: parseApp(raw),
    guardrails: parseGuardrails(raw.guardrails, { source, specSuffix }),
    models: parseModels(raw),
    skills: parseSkills(raw),
  };
}

// The name of the project folder in the user config: the repo name from origin, else the folder
// name of the main checkout.
export function repoName(worktree: string): string {
  const origin = gitOut(worktree, ['remote', 'get-url', 'origin']);
  const fromOrigin = origin
    .replace(/\/+$/, '')
    .replace(/\.git$/, '')
    .split(/[/:\\]/)
    .at(-1);
  if (fromOrigin) {
    return fromOrigin;
  }
  return basename(mainCheckout(worktree) ?? worktree);
}

export function configCandidates(worktree: string): string[] {
  return [join(worktree, CONFIG_DIR, CONFIG_FILE), join(configHome(), 'projects', repoName(worktree), CONFIG_FILE)];
}

export function findConfig(worktree: string): string | undefined {
  return configCandidates(worktree).find((path) => isFile(path));
}

export function loadConfig(worktree: string): LoadedConfig {
  const candidates = configCandidates(worktree);
  const file = candidates.find((path) => isFile(path));
  if (!file) {
    throw new ConfigError(`no ${NAME} config for this repo. Looked in:\n  ${candidates.join('\n  ')}`);
  }
  try {
    return { config: parseConfig(readText(file)), dir: dirname(file), file };
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(`${file}: ${error.message}`);
    }
    throw error;
  }
}
