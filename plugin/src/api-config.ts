// `app.api`: the shared API the slices use, and, with `slice`, an API of each slice's own, started
// from its worktree with its own database.
import { ConfigError, command, commands, isObject, optionalString, portList, stringList, stringMap, type Json, type JsonObject } from './json.ts';

// `matches`: a pattern the value must match. `fromDatabase`: the database's `create` command prints
// the variable, so it is known only after the database exists.
export type RequiredEnv = { name: string; matches?: RegExp; fromDatabase: boolean };

// The API a slice starts from its worktree. `{port}`, `{web}`, `{slice}` and `{db}` in the command
// and the env values stand for the chosen port, the dev server origin, the slice id and the
// database name.
export type SliceApiConfig = {
  ports: number[];
  // Run in order in the worktree after the database exists, such as the migrations.
  prepare: string[][];
  start: string[];
  // A path on the API that must answer before the API counts as started.
  ready: string;
  env: Record<string, string>;
  // Seconds to wait for the ready path, when set.
  readyTimeout?: number;
  // A pattern in the API's log that means it failed to start, for a start command that stays
  // alive after a crash, as a watch mode does.
  failPattern?: RegExp;
  requireEnv: RequiredEnv[];
  // The env files the API loads itself, as paths from the worktree root. `requireEnv` reads them.
  envFiles: string[];
};

// How a slice gets a database of its own. The commands run in the main checkout. `create` may print
// `KEY=value` lines, which join the slice API's environment and are never shown.
export type DatabaseConfig = {
  create: string[];
  drop: string[];
  // Only the person runs it, for example to copy the dev database into an idle template.
  refresh?: string[];
  env: Record<string, string>;
  // Patterns of commands that change a database, such as a migration tool. In a slice the hook
  // refuses them unless they run through `db run`, which points them at the slice's own database.
  guard: RegExp[];
};

// The adapter that makes API calls for the evidence, a name of a built-in or a module path. `vars`
// fill the adapter's variables; `{api}` and `{login.<key>}` stand for the slice API and a value the
// login command printed.
export type ClientConfig = {
  adapter: string;
  vars: Record<string, string>;
  options: JsonObject;
};

// The header `http` sends to log in, such as Authorization: Bearer {login.auth_token}.
export type ApiAuth = { header: string; value: string };

export type ApiConfig = {
  url: string;
  // Must pass in the main checkout before a start, for example that the database is local.
  check?: string[];
  // Run in order in the main checkout before each start, such as the migrations.
  prepare: string[][];
  start?: string[];
  // As in `slice`: a pattern in the log that means the start failed.
  failPattern?: RegExp;
  env: Record<string, string>;
  // The API's code and schema. They decide the slice kind.
  paths: string[];
  // Globs of the tests that call the API through HTTP. Each API criterion must name one.
  httpTests: string[];
  slice?: SliceApiConfig;
  database?: DatabaseConfig;
  client?: ClientConfig;
  auth?: ApiAuth;
  // An upper limit on the slices that run a server at once on this machine.
  maxSlices?: number;
};

function parseSlice(value: Json | undefined): SliceApiConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.api.slice must be an object with "ports" and "start"');
  const start = command(value.start, 'app.api.slice.start');
  if (!start) throw new ConfigError('app.api.slice.start is missing');
  const env = stringMap(value.env, 'app.api.slice.env');
  if (![...start, ...Object.values(env)].some((part) => part.includes('{port}'))) {
    throw new ConfigError('app.api.slice must pass the port: put {port} in app.api.slice.start or in an app.api.slice.env value');
  }
  const ready = optionalString(value.ready, 'app.api.slice.ready') ?? '/';
  return {
    ports: portList(value.ports, 'app.api.slice.ports'),
    prepare: commands(value.prepare, 'app.api.slice.prepare'),
    start,
    ready: ready.startsWith('/') ? ready : `/${ready}`,
    env,
    readyTimeout: readyTimeout(value.readyTimeout),
    failPattern: pattern(value.failPattern, 'app.api.slice.failPattern'),
    requireEnv: requiredEnv(value.requireEnv),
    envFiles: stringList(value.envFiles, 'app.api.slice.envFiles', []),
  };
}

function requiredEnv(value: Json | undefined): RequiredEnv[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ConfigError('app.api.slice.requireEnv must be a list of { "name", "matches", "fromDatabase" }');
  return value.map((entry, index) => {
    const where = `app.api.slice.requireEnv[${index}]`;
    if (!isObject(entry)) throw new ConfigError(`${where} must be an object with "name"`);
    const unknown = Object.keys(entry).filter((key) => !['name', 'matches', 'fromDatabase'].includes(key));
    if (unknown.length > 0) throw new ConfigError(`${where} has an unknown key: ${unknown.join(', ')}`);
    const name = optionalString(entry.name, `${where}.name`);
    if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new ConfigError(`${where}.name must be the name of an environment variable`);
    if (entry.fromDatabase !== undefined && typeof entry.fromDatabase !== 'boolean') throw new ConfigError(`${where}.fromDatabase must be true or false`);
    return { name, matches: pattern(entry.matches, `${where}.matches`), fromDatabase: entry.fromDatabase === true };
  });
}

function readyTimeout(value: Json | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ConfigError('app.api.slice.readyTimeout must be a whole number of seconds, 1 or more');
  }
  return value;
}

function pattern(value: Json | undefined, where: string): RegExp | undefined {
  const source = optionalString(value, where);
  if (source === undefined) return undefined;
  try {
    return new RegExp(source);
  } catch {
    throw new ConfigError(`${where} is not a valid regular expression`);
  }
}

function parseDatabase(value: Json | undefined): DatabaseConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.api.database must be an object with "create" and "drop"');
  const create = command(value.create, 'app.api.database.create');
  const drop = command(value.drop, 'app.api.database.drop');
  if (!create || !drop) throw new ConfigError('app.api.database needs both "create" and "drop"');
  const guard = stringList(value.guard, 'app.api.database.guard', []).map((pattern, index) => {
    try {
      return new RegExp(pattern);
    } catch {
      throw new ConfigError(`app.api.database.guard[${index}] is not a valid regular expression`);
    }
  });
  return { create, drop, refresh: command(value.refresh, 'app.api.database.refresh'), env: stringMap(value.env, 'app.api.database.env'), guard };
}

function parseClient(value: Json | undefined): ClientConfig | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.api.client must be an object with "adapter"');
  const adapter = optionalString(value.adapter, 'app.api.client.adapter');
  if (!adapter) throw new ConfigError('app.api.client.adapter is missing');
  const options: JsonObject = {};
  for (const [key, part] of Object.entries(value)) {
    if (key !== 'adapter' && key !== 'vars') options[key] = part;
  }
  return { adapter, vars: stringMap(value.vars, 'app.api.client.vars'), options };
}

function parseAuth(value: Json | undefined): ApiAuth | undefined {
  if (value === undefined) return undefined;
  if (!isObject(value)) throw new ConfigError('app.api.auth must be an object with "header" and "value"');
  const header = optionalString(value.header, 'app.api.auth.header');
  const text = optionalString(value.value, 'app.api.auth.value');
  if (!header || !text) throw new ConfigError('app.api.auth needs both "header" and "value"');
  return { header, value: text };
}

function parseMaxSlices(value: Json | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || Number(value) < 1) throw new ConfigError('app.api.maxSlices must be a whole number of 1 or more');
  return Number(value);
}

export function parseApi(value: Json | undefined): ApiConfig | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string') return { url: value.replace(/\/+$/, ''), prepare: [], env: {}, paths: [], httpTests: [] };
  if (!isObject(value)) throw new ConfigError('app.api must be a URL or an object with "url"');
  const url = optionalString(value.url, 'app.api.url');
  if (!url) throw new ConfigError('app.api.url is missing');
  const api: ApiConfig = {
    url: url.replace(/\/+$/, ''),
    check: command(value.check, 'app.api.check'),
    prepare: commands(value.prepare, 'app.api.prepare'),
    start: command(value.start, 'app.api.start'),
    failPattern: pattern(value.failPattern, 'app.api.failPattern'),
    env: stringMap(value.env, 'app.api.env'),
    paths: stringList(value.paths, 'app.api.paths', []),
    httpTests: stringList(value.httpTests, 'app.api.httpTests', []),
    slice: parseSlice(value.slice),
    database: parseDatabase(value.database),
    client: parseClient(value.client),
    auth: parseAuth(value.auth),
    maxSlices: parseMaxSlices(value.maxSlices),
  };
  if (api.slice && api.paths.length === 0) {
    throw new ConfigError('app.api.slice needs app.api.paths: the paths decide which slices get an API of their own');
  }
  if (api.database && !api.slice) {
    throw new ConfigError('app.api.database needs app.api.slice: only a slice API uses a database of its own');
  }
  if (!api.database && api.slice?.requireEnv.some((entry) => entry.fromDatabase)) {
    throw new ConfigError('app.api.slice.requireEnv has a fromDatabase variable, but app.api.database is not set');
  }
  return api;
}

// True when the env of a slice API keeps its queues and caches apart from other APIs with {slice}.
export function isolatesSlices(api: ApiConfig): boolean {
  const values = [...Object.values(api.slice?.env ?? {}), ...Object.values(api.database?.env ?? {})];
  return values.some((value) => value.includes('{slice}'));
}
