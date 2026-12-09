// The user's own settings, for every repo: `settings.json` in the user config folder. It names the
// person's own skills for optional steps and the model tiers per tool. A repo config may override
// each key.
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { parseModels, parseSkills, type Config, type Models, type Skills, type Tiers } from './config.ts';
import { isFile, readText, writeText } from './files.ts';
import { ConfigError, isObject, type Json, type JsonObject } from './json.ts';
import { configHome } from './paths.ts';

export type Settings = { skills: Skills; models: Models };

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
    return { skills: parseSkills(raw), models: parseModels(raw) };
  } catch (error) {
    if (error instanceof ConfigError) {
      throw new ConfigError(`${path}: ${error.message}`);
    }
    throw error;
  }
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
