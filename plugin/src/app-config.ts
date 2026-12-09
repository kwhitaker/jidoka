// The `app` part of the config: how the in-app check reaches the running app, and the shared API
// the slices use.
import { isAbsolute, join } from 'node:path';

import { ConfigError, isObject, optionalString, section, stringList, type Json, type JsonObject } from './json.ts';

// `developer`: the person runs the dev server. `gate-build`: the agent serves the gate's build.
// `dev-server`: the tool starts one dev server per slice, on a port from `app.dev.ports`.
export const SERVER_MODES = ['developer', 'gate-build', 'dev-server'] as const;
export type ServerMode = (typeof SERVER_MODES)[number];

// One API per repo, shared by the slices and started from the main checkout.
export type ApiConfig = {
  url: string;
  // Must pass in the main checkout before a start, for example that the database is local.
  check?: string[];
  // Run in order in the main checkout before each start, such as the migrations.
  prepare: string[][];
  start?: string[];
  env: Record<string, string>;
  // The API's code and schema. A slice that changes them is not checked by the shared API.
  paths: string[];
};

// The per-slice dev server. `{port}` and `{api}` in the command and the env values stand for the
// chosen port and the API URL.
export type DevConfig = {
  command: string[];
  cwd?: string;
  ports: number[];
  env: Record<string, string>;
};

export type AppCheck = {
  server: ServerMode;
  url?: string;
  build?: string;
  api?: ApiConfig;
  dev?: DevConfig;
  login?: string[];
  // The variants each screen capture needs, such as { "theme": "dark", "locale": "en" }.
  captures: Record<string, string>[];
  howTo?: string;
};

function command(value: Json | undefined, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  const list = stringList(value, where, []);
  if (list.length === 0) throw new ConfigError(`${where} must name a command`);
  return list;
}

function commands(value: Json | undefined, where: string): string[][] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ConfigError(`${where} must be a list of commands, each a list of strings`);
  return value.map((entry, index) => command(entry, `${where}[${index}]`) ?? []);
}

function stringMap(value: Json | undefined, where: string): Record<string, string> {
  if (value === undefined) return {};
  if (!isObject(value) || !Object.values(value).every((part) => typeof part === 'string')) {
    throw new ConfigError(`${where} must be an object of strings`);
  }
  return value as Record<string, string>;
}

function parseApi(value: Json | undefined): ApiConfig | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return { url: value, prepare: [], env: {}, paths: [] };
  if (!isObject(value)) throw new ConfigError('app.api must be a URL or an object with "url"');
  const url = optionalString(value.url, 'app.api.url');
  if (!url) throw new ConfigError('app.api.url is missing');
  return {
    url: url.replace(/\/+$/, ''),
    check: command(value.check, 'app.api.check'),
    prepare: commands(value.prepare, 'app.api.prepare'),
    start: command(value.start, 'app.api.start'),
    env: stringMap(value.env, 'app.api.env'),
    paths: stringList(value.paths, 'app.api.paths', []),
  };
}

function parseDev(value: Json | undefined): DevConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.dev must be an object with "command" and "ports"');
  const ports = value.ports;
  if (!Array.isArray(ports) || ports.length === 0 || !ports.every((port) => Number.isInteger(port) && Number(port) > 0 && Number(port) < 65536)) {
    throw new ConfigError('app.dev.ports must be a list of port numbers');
  }
  const run = command(value.command, 'app.dev.command');
  if (!run) throw new ConfigError('app.dev.command is missing');
  const env = stringMap(value.env, 'app.dev.env');
  if (![...run, ...Object.values(env)].some((part) => part.includes('{port}'))) {
    throw new ConfigError('app.dev must pass the port: put {port} in app.dev.command or in an app.dev.env value');
  }
  return { command: run, cwd: optionalString(value.cwd, 'app.dev.cwd'), ports: ports.map(Number), env };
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

function serverMode(value: Json | undefined): ServerMode {
  if (value === undefined) return 'gate-build';
  const found = SERVER_MODES.find((mode) => mode === value);
  if (!found) throw new ConfigError(`app.server must be one of: ${SERVER_MODES.join(', ')}`);
  return found;
}

export function parseApp(raw: JsonObject): AppCheck {
  const app = section(raw, 'app');
  const server = serverMode(app.server);
  const dev = parseDev(app.dev);
  if (server === 'dev-server' && !dev) {
    throw new ConfigError('app.server is "dev-server", so app.dev must say how to start the dev server');
  }
  return {
    server,
    url: optionalString(app.url, 'app.url'),
    build: optionalString(app.build, 'app.build'),
    api: parseApi(app.api),
    dev,
    login: app.login === undefined ? undefined : stringList(app.login, 'app.login', []),
    captures: parseCaptures(app.captures),
    howTo: optionalString(app.howTo, 'app.howTo'),
  };
}

// A command from the config, with each argument that starts with "@config/" made a path in the
// config folder.
export function resolveCommand(parts: string[], configDir: string): string[] {
  return parts.map((part) => (part.startsWith('@config/') ? join(configDir, part.slice('@config/'.length)) : part));
}

export function fillPlaceholders(text: string, values: Record<string, string>): string {
  let result = text;
  for (const [key, value] of Object.entries(values)) {
    result = result.replaceAll(`{${key}}`, value);
  }
  return result;
}

export function isPathInside(path: string): boolean {
  return !isAbsolute(path) && !path.split(/[\\/]/).includes('..');
}
