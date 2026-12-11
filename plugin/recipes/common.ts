// What the database recipes share. A recipe is a script the config names in app.api.database, as
// `node @recipes/<name>.ts <action> [options]`. It runs in the main checkout. On `create` it prints
// only `KEY=value` lines on stdout, for the slice API's environment; everything else goes to stderr.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { parseArgs, type ParseArgsConfig } from 'node:util';

import { spawnSpec } from '../src/procs.ts';

export const ACTIONS = ['create', 'drop', 'refresh'] as const;
export type Action = (typeof ACTIONS)[number];

// Exit 2: wrong use. Exit 3: the template is missing, so the person must run a refresh.
export class RecipeError extends Error {
  readonly code: number;
  constructor(message: string, code = 1) {
    super(message);
    this.code = code;
  }
}

export type Options = NonNullable<ParseArgsConfig['options']>;
export type Values = ReturnType<typeof parseArgs>['values'];

export function readArgs(argv: string[], options: Options, usage: string): { action: Action; values: Values } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({ args: argv, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new RecipeError(`${(error as Error).message}\n${usage}`, 2);
  }
  const action = parsed.positionals[0];
  if (parsed.positionals.length !== 1 || !ACTIONS.some((known) => known === action)) {
    throw new RecipeError(usage, 2);
  }
  return { action: action as Action, values: parsed.values };
}

export function text(values: Values, key: string): string | undefined {
  const value = values[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function needText(values: Values, key: string, usage: string): string {
  const value = text(values, key);
  if (value === undefined) throw new RecipeError(`--${key} is missing\n${usage}`, 2);
  return value;
}

export function list(values: Values, key: string): string[] {
  const value = values[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

// A command given as a JSON list, such as '["docker","exec","-i","db","psql"]', or one word.
export function commandArg(value: string | undefined, fallback: string[]): string[] {
  if (value === undefined) return fallback;
  if (!value.trimStart().startsWith('[')) return [value];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((part) => typeof part === 'string')) {
    throw new RecipeError(`${value} must be a JSON list of strings`, 2);
  }
  return parsed as string[];
}

// The value of KEY in a dotenv file: `--url-from apps/api/.env:DATABASE_URL`.
export function valueFromEnvFile(spec: string): { key: string; value: string } {
  const at = spec.lastIndexOf(':');
  if (at <= 0) throw new RecipeError(`${spec} must be <file>:<KEY>`, 2);
  const path = spec.slice(0, at);
  const key = spec.slice(at + 1);
  if (process.env[key]) return { key, value: process.env[key] ?? '' };
  let content = '';
  try {
    content = readFileSync(path, 'utf8');
  } catch {
    throw new RecipeError(`cannot read ${path}`);
  }
  for (const line of content.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (match?.[1] === key) return { key, value: (match[2] ?? '').replace(/^(['"])(.*)\1$/, '$2') };
  }
  throw new RecipeError(`${path} has no ${key}`);
}

export type RunResult = { status: number; stdout: string; stderr: string };

export function runCommand(command: string[], options: { env?: NodeJS.ProcessEnv; input?: string; inherit?: boolean } = {}): RunResult {
  const spec = spawnSpec(command);
  const result = spawnSync(spec.file, spec.args, {
    env: options.env ?? process.env,
    input: options.input,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: options.inherit ? ['ignore', 'inherit', 'inherit'] : 'pipe',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  const error = result.error ? `cannot run ${command[0] ?? ''}: ${result.error.message}` : '';
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}${error}` };
}

// Pipes the first command's output into the second, as `a | b`.
export function pipeCommands(from: string[], to: string[], env: NodeJS.ProcessEnv): Promise<{ status: number; stderr: string }> {
  return new Promise((done) => {
    const first = spawnSpec(from);
    const second = spawnSpec(to);
    const source = spawn(first.file, first.args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: first.windowsVerbatimArguments });
    const sink = spawn(second.file, second.args, { env, stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true, windowsVerbatimArguments: second.windowsVerbatimArguments });
    let stderr = '';
    let sourceStatus: number | undefined;
    let sinkStatus: number | undefined;
    const finish = (): void => {
      if (sourceStatus !== undefined && sinkStatus !== undefined) done({ status: sourceStatus || sinkStatus, stderr });
    };
    source.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    sink.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    source.stdout.pipe(sink.stdin);
    source.on('error', (error) => {
      stderr += `cannot run ${from[0] ?? ''}: ${error.message}\n`;
      sourceStatus = 1;
      sink.stdin.end();
      finish();
    });
    sink.on('error', (error) => {
      stderr += `cannot run ${to[0] ?? ''}: ${error.message}\n`;
      sinkStatus = 1;
      finish();
    });
    source.on('close', (code) => {
      sourceStatus ??= code ?? 1;
      finish();
    });
    sink.on('close', (code) => {
      sinkStatus ??= code ?? 1;
      finish();
    });
  });
}

export function log(line: string): void {
  process.stderr.write(`${line}\n`);
}

export async function main(run: (argv: string[]) => Promise<void> | void): Promise<void> {
  try {
    await run(process.argv.slice(2));
  } catch (error) {
    if (error instanceof RecipeError) {
      log(error.message);
      process.exitCode = error.code;
      return;
    }
    throw error;
  }
}
