// The `app` part of the config: how the in-app check reaches the running app, and the shared API
// the slices use.
import { isAbsolute, join } from 'node:path';

import { parseApi, type ApiConfig } from './api-config.ts';
import { ConfigError, command, isObject, optionalString, portList, section, stringList, stringMap, type Json, type JsonObject } from './json.ts';
import { PLUGIN_ROOT } from './paths.ts';

export type { ApiConfig } from './api-config.ts';

// `developer`: the person runs the dev server. `gate-build`: the agent serves the gate's build.
// `dev-server`: the tool starts one dev server per slice, on a port from `app.dev.ports`.
export const SERVER_MODES = ['developer', 'gate-build', 'dev-server'] as const;
export type ServerMode = (typeof SERVER_MODES)[number];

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

function parseDev(value: Json | undefined): DevConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.dev must be an object with "command" and "ports"');
  const ports = portList(value.ports, 'app.dev.ports');
  const run = command(value.command, 'app.dev.command');
  if (!run) throw new ConfigError('app.dev.command is missing');
  const env = stringMap(value.env, 'app.dev.env');
  if (![...run, ...Object.values(env)].some((part) => part.includes('{port}'))) {
    throw new ConfigError('app.dev must pass the port: put {port} in app.dev.command or in an app.dev.env value');
  }
  return { command: run, cwd: optionalString(value.cwd, 'app.dev.cwd'), ports, env };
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

export const RECIPES = join(PLUGIN_ROOT, 'recipes');

// A command from the config, with each argument that starts with "@config/" made a path in the
// config folder, and "@recipes/" a path in the recipes the plugin ships.
export function resolveCommand(parts: string[], configDir: string): string[] {
  return parts.map((part) => {
    if (part.startsWith('@config/')) return join(configDir, part.slice('@config/'.length));
    if (part.startsWith('@recipes/')) return join(RECIPES, part.slice('@recipes/'.length));
    return part;
  });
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
