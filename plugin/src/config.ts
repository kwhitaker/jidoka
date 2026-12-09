import { basename, dirname, join } from 'node:path';

import { configHome } from './paths.ts';
import { isFile, readText } from './files.ts';
import { gitOut, mainCheckout } from './git.ts';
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
    maxBodyLines: number;
    bullets: boolean;
  };
  tracker: {
    kind: 'github' | 'linear' | 'none';
    keyPattern?: string;
    mayChangeStatus: boolean;
  };
  workspace: 'worktree' | 'checkout';
  app: {
    build?: string;
    api?: string;
    login?: string[];
    [key: string]: unknown;
  };
  guardrails: Record<string, unknown>;
  models: Record<string, unknown>;
};

export type LoadedConfig = {
  config: Config;
  dir: string;
  file: string;
};

export const DEFAULT_GATE = 'default';
export const CONFIG_DIR = `.${NAME}`;
export const CONFIG_FILE = 'config.json';

// A slice must not be able to change the gate that judges it.
const ALWAYS_GUARDED = [`${CONFIG_DIR}/**`];

export class ConfigError extends Error {}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: Json | undefined, where: string, fallback: string[]): string[] {
  if (value === undefined) {
    return fallback;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new ConfigError(`${where} must be a list of strings`);
  }
  return value as string[];
}

function optionalString(value: Json | undefined, where: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ConfigError(`${where} must be a string`);
  }
  return value;
}

function section(raw: JsonObject, key: string): JsonObject {
  const value = raw[key];
  if (value === undefined) {
    return {};
  }
  if (!isObject(value)) {
    throw new ConfigError(`${key} must be an object`);
  }
  return value;
}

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
  const keyPattern = optionalString(tracker.keyPattern, 'tracker.keyPattern');
  if (keyPattern !== undefined) {
    try {
      new RegExp(keyPattern);
    } catch {
      throw new ConfigError('tracker.keyPattern is not a valid regular expression');
    }
  }
  const testCommand = raw.testCommand === undefined ? undefined : stringList(raw.testCommand, 'testCommand', []);
  return {
    paths: {
      source: optionalString(paths.source, 'paths.source') ?? '.',
      specSuffix: stringList(paths.specSuffix, 'paths.specSuffix', ['.spec.ts', '.test.ts']),
      scope: stringList(paths.scope, 'paths.scope', []),
      guarded: [...ALWAYS_GUARDED, ...stringList(paths.guarded, 'paths.guarded', [])],
    },
    testRunner: parseRunner(raw.testRunner),
    testCommand,
    gates: parseGates(raw.gate),
    commits: {
      subject: optionalString(commits.subject, 'commits.subject'),
      maxBodyLines,
      bullets: commits.bullets === true,
    },
    tracker: {
      kind: oneOf(tracker.kind, ['github', 'linear', 'none'] as const, 'none', 'tracker.kind'),
      keyPattern,
      mayChangeStatus: tracker.mayChangeStatus === true,
    },
    workspace: oneOf(raw.workspace, ['worktree', 'checkout'] as const, 'worktree', 'workspace'),
    app: {
      ...app,
      build: optionalString(app.build, 'app.build'),
      api: optionalString(app.api, 'app.api'),
      login: app.login === undefined ? undefined : stringList(app.login, 'app.login', []),
    },
    guardrails: section(raw, 'guardrails'),
    models: section(raw, 'models'),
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
