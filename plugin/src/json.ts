// JSON values as the config loader reads them, and the checks that turn them into typed fields.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export class ConfigError extends Error {}

export function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function stringList(value: Json | undefined, where: string, fallback: string[]): string[] {
  if (value === undefined) {
    return fallback;
  }
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) {
    throw new ConfigError(`${where} must be a list of strings`);
  }
  return value as string[];
}

export function optionalString(value: Json | undefined, where: string): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== 'string') {
    throw new ConfigError(`${where} must be a string`);
  }
  return value;
}

// One path or a list of paths.
export function pathList(value: Json | undefined, where: string): string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const list = typeof value === 'string' ? [value] : stringList(value, where, []);
  if (list.length === 0 || list.some((item) => item.trim() === '')) {
    throw new ConfigError(`${where} must name at least one path, and no empty ones`);
  }
  return list;
}

export function section(raw: JsonObject, key: string, where = key): JsonObject {
  const value = raw[key];
  if (value === undefined) {
    return {};
  }
  if (!isObject(value)) {
    throw new ConfigError(`${where} must be an object`);
  }
  return value;
}

// A command: a non-empty list of strings.
export function command(value: Json | undefined, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  const list = stringList(value, where, []);
  if (list.length === 0) throw new ConfigError(`${where} must name a command`);
  return list;
}

export function commands(value: Json | undefined, where: string): string[][] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ConfigError(`${where} must be a list of commands, each a list of strings`);
  return value.map((entry, index) => command(entry, `${where}[${index}]`) ?? []);
}

export function stringMap(value: Json | undefined, where: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isObject(value) || !Object.values(value).every((part) => typeof part === 'string')) {
    throw new ConfigError(`${where} must be an object of strings`);
  }
  return value as Record<string, string>;
}

export function portList(value: Json | undefined, where: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((port) => Number.isInteger(port) && Number(port) > 0 && Number(port) < 65536)) {
    throw new ConfigError(`${where} must be a list of port numbers`);
  }
  return value.map(Number);
}
