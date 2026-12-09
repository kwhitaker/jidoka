import { basename, dirname, join } from 'node:path';

import { configHome } from './paths.ts';
import { isFile, readText } from './files.ts';
import { gitOut, mainCheckout } from './git.ts';
import { parseGuardrails, type Guardrails } from './guardrails.ts';
import { ConfigError, isObject, optionalString, section, stringList, type Json, type JsonObject } from './json.ts';
import { NAME } from './name.ts';

export type DataStep = {
  name?: string;
  check?: string;
  run?: string[];
  cwd?: string;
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
    keyPattern?: string;
    mayChangeStatus: boolean;
  };
  workspace: 'worktree' | 'checkout';
  // Commands to run in a new slice workspace before the plan, such as the dependency install.
  setup: string[][];
  app: AppCheck;
  guardrails: Guardrails;
  models: Models;
  skills: Skills;
};

// How the in-app check reaches the running app. `developer`: the person runs the dev server and
// the agent never starts one. `gate-build`: the agent serves the gate's build.
export type AppCheck = {
  server: 'developer' | 'gate-build';
  url?: string;
  build?: string;
  api?: string;
  login?: string[];
  // The variants each screen capture needs, such as { "theme": "dark", "locale": "en" }.
  captures: Record<string, string>[];
  howTo?: string;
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

function parseCaptures(value: Json | undefined): Record<string, string>[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ConfigError('app.captures must be a list of objects such as { "theme": "dark" }');
  }
  return value.map((entry, index) => {
    if (!isObject(entry) || !Object.values(entry).every((part) => typeof part === 'string')) {
      throw new ConfigError(`app.captures[${index}] must be an object of strings`);
    }
    return entry as Record<string, string>;
  });
}

function parseApp(app: JsonObject): AppCheck {
  return {
    server: oneOf(app.server, ['developer', 'gate-build'] as const, 'gate-build', 'app.server'),
    url: optionalString(app.url, 'app.url'),
    build: optionalString(app.build, 'app.build'),
    api: optionalString(app.api, 'app.api'),
    login: app.login === undefined ? undefined : stringList(app.login, 'app.login', []),
    captures: parseCaptures(app.captures),
    howTo: optionalString(app.howTo, 'app.howTo'),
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
  const app = section(raw, 'app');
  const maxBodyLines = commits.maxBodyLines ?? 3;
  if (typeof maxBodyLines !== 'number' || maxBodyLines < 0) {
    throw new ConfigError('commits.maxBodyLines must be a number of 0 or more');
  }
  const keyPattern = regex(optionalString(tracker.keyPattern, 'tracker.keyPattern'), 'tracker.keyPattern');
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
    gates: parseGates(raw.gate),
    commits: {
      subject: optionalString(commits.subject, 'commits.subject'),
      subjectPattern,
      maxBodyLines,
      bullets: commits.bullets === true,
    },
    tracker: {
      kind: oneOf(tracker.kind, ['github', 'linear', 'none'] as const, 'none', 'tracker.kind'),
      keyPattern,
      mayChangeStatus: tracker.mayChangeStatus === true,
    },
    workspace: oneOf(raw.workspace, ['worktree', 'checkout'] as const, 'worktree', 'workspace'),
    setup: parseSetup(raw.setup),
    app: parseApp(app),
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
