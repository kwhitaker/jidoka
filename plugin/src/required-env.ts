// `app.api.slice.requireEnv`: the variables that must be set, or match a pattern, before the slice
// API starts. An API that finds one missing may fall back to a production default. No message holds
// a value, because a value may be a secret.
import { join } from 'node:path';
import { parseEnv } from 'node:util';

import type { SliceApiConfig } from './api-config.ts';
import { isFile, readText } from './files.ts';

export type EnvCheck = {
  slice: SliceApiConfig;
  // The environment jidoka gives the API.
  env: NodeJS.ProcessEnv;
  // The checkout that holds `envFiles`.
  root: string;
  // False before the database exists: the variables its `create` command prints are not known yet.
  database: boolean;
};

// The API loads these files itself, and dotenv keeps a variable that is already set. So an earlier
// file wins over a later one, and the environment wins over both.
function fileEnv(slice: SliceApiConfig, root: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const path of slice.envFiles) Object.assign(env, { ...parseEnv(readText(join(root, path))), ...env });
  return env;
}

export function requiredEnvProblems({ slice, env, root, database }: EnvCheck): string[] {
  if (slice.requireEnv.length === 0) return [];
  const known = { ...fileEnv(slice, root), ...env };
  const where = ['the slice API environment', ...slice.envFiles.map((path) => (isFile(join(root, path)) ? path : `${path} (no such file)`))].join(' or ');
  const problems: string[] = [];
  for (const { name, matches, fromDatabase } of slice.requireEnv) {
    if (fromDatabase && !database) continue;
    const value = known[name];
    if (!value) problems.push(`${name} is not set in ${where}`);
    else if (matches && !matches.test(value)) problems.push(`${name} does not match ${matches.source}`);
  }
  return problems;
}
