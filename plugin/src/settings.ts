// The user's own settings, for every repo: `settings.json` in the user config folder. It names the
// person's own skills for optional steps and the model tiers per tool, which a repo config may
// override key by key, and whether the evidence page opens when a slice finishes.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { parseModels, parseSkills, type Config, type Models, type Skills, type Tiers } from './config.ts';
import { isFile, readText, writeText } from './files.ts';
import { ConfigError, isObject, type Json, type JsonObject } from './json.ts';
import { envValue } from './name.ts';
import { configHome } from './paths.ts';

// `maxSlices` is an exact number of slices that may serve at once on this machine, for every repo
// or per repo name. `memoryReserve: false` drops the memory kept free for the rest of the machine.
export type Settings = {
  skills: Skills;
  models: Models;
  openEvidence: boolean;
  maxSlices?: number | Record<string, number>;
  memoryReserve: boolean;
};

export function settingsFile(): string {
  return join(configHome(), 'settings.json');
}

function readRaw(path: string): JsonObject {
  if (!isFile(path)) {
    return {};
  }
  let raw: Json;
  try {
    raw = JSON.parse(readText(path)) as Json;
  } catch (error) {
    throw new ConfigError(`${path}: not valid JSON: ${(error as Error).message}`);
  }
  if (!isObject(raw)) {
    throw new ConfigError(`${path}: the settings must be a JSON object`);
  }
  return raw;
}

export function loadSettings(path = settingsFile()): Settings {
  const raw = readRaw(path);
  try {
    if (raw.openEvidence !== undefined && typeof raw.openEvidence !== 'boolean') {
      throw new ConfigError('openEvidence must be true or false');
    }
    if (raw.memoryReserve !== undefined && typeof raw.memoryReserve !== 'boolean') {
      throw new ConfigError('memoryReserve must be true or false');
    }
    return {
      skills: parseSkills(raw),
      models: parseModels(raw),
      openEvidence: raw.openEvidence === true,
      maxSlices: parseMaxSlices(raw.maxSlices),
      memoryReserve: raw.memoryReserve !== false,
    };
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(`${path}: ${error.message}`);
    }
    throw error;
  }
}

function wholeNumber(value: Json | undefined): boolean {
  return Number.isInteger(value) && Number(value) >= 1;
}

function parseMaxSlices(value: Json | undefined): number | Record<string, number> | undefined {
  if (value === undefined) return undefined;
  if (wholeNumber(value)) return Number(value);
  if (isObject(value) && Object.values(value).every(wholeNumber)) {
    return Object.fromEntries(Object.entries(value).map(([repo, count]) => [repo, Number(count)]));
  }
  throw new ConfigError('maxSlices must be a whole number of 1 or more, or an object of such numbers by repo name');
}

// The exact limit the settings give for one repo, if any.
export function settingsMaxSlices(settings: Pick<Settings, 'maxSlices'>, repo: string): number | undefined {
  const value = settings.maxSlices;
  return typeof value === 'number' ? value : value?.[repo];
}

// Sets one skill and keeps every other key. Returns the value it replaced.
export function setSkill(step: keyof Skills, name: string, path = settingsFile()): string | undefined {
  const raw = readRaw(path);
  loadSettings(path);
  const skills: JsonObject = isObject(raw.skills) ? raw.skills : {};
  const previous = typeof skills[step] === 'string' ? skills[step] : undefined;
  skills[step] = name;
  raw.skills = skills;
  mkdirSync(dirname(path), { recursive: true });
  writeText(path, `${JSON.stringify(raw, null, 2)}\n`);
  return previous;
}

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined)) as Partial<T>;
}

// The repo config wins over the user settings, key by key.
export function resolvedSkills(config: Pick<Config, 'skills'>, settings: Settings): Skills {
  return { ...defined(settings.skills), ...defined(config.skills) };
}

export function resolvedTiers(tool: string, config: Pick<Config, 'models'>, settings: Settings): Tiers {
  return { ...defined(settings.models[tool] ?? {}), ...defined(config.models[tool] ?? {}) };
}

// Off unless the settings turn it on, because parallel slices must not pull the person's focus.
// The environment value, 1 or 0, wins for one session.
export function opensEvidence(settings: Pick<Settings, 'openEvidence'>): boolean {
  const value = envValue('OPEN_EVIDENCE');
  if (value === '1') return true;
  if (value === '0') return false;
  return settings.openEvidence;
}

// The setting, or false with the reason when the settings file cannot be read.
export function opensEvidenceNow(): { open: boolean; problem?: string } {
  try {
    return { open: opensEvidence(loadSettings()) };
  } catch (error) {
    if (error instanceof ConfigError) return { open: opensEvidence({ openEvidence: false }), problem: error.message };
    throw error;
  }
}
