// Registers the plugin with Claude Code through its own plugin commands: a marketplace for this
// checkout, and the plugin from it, both at user scope. It never replaces a registration of the
// same name that points somewhere else.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';

import { NAME, envValue } from '../name.ts';
import { spawnSpec } from '../procs.ts';

export const PLUGIN_ID = `${NAME}@${NAME}`;

export type Step = { status: 'done' | 'already' | 'note' | 'refused' | 'failed'; what: string; detail?: string[] };

type Run = { status: number; stdout: string; stderr: string };

export function claudeCommand(): string {
  return envValue('CLAUDE') ?? 'claude';
}

function run(args: string[]): Run {
  const spec = spawnSpec([claudeCommand(), ...args]);
  const result = spawnSync(spec.file, spec.args, {
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  if (result.error) {
    return { status: 127, stdout: '', stderr: result.error.message };
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function listJson(args: string[]): Record<string, unknown>[] | string {
  const result = run([...args, '--json']);
  if (result.status !== 0) {
    return `'claude ${args.join(' ')} --json' failed: ${(result.stderr || result.stdout).trim()}`;
  }
  try {
    const value = JSON.parse(result.stdout) as unknown;
    return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null) : [];
  } catch {
    return `'claude ${args.join(' ')} --json' did not print JSON`;
  }
}

function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function samePlace(a: string, b: string): boolean {
  const left = real(a);
  const right = real(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function stepFrom(result: Run, what: string): Step {
  return result.status === 0
    ? { status: 'done', what }
    : { status: 'failed', what, detail: (result.stderr || result.stdout).trim().split('\n').slice(-5) };
}

export function registerMarketplace(repoRoot: string): Step {
  const what = `marketplace '${NAME}' at ${repoRoot}`;
  const listed = listJson(['plugin', 'marketplace', 'list']);
  if (typeof listed === 'string') return { status: 'failed', what, detail: [listed] };
  const found = listed.find((entry) => entry.name === NAME);
  if (found) {
    const where = [found.path, found.installLocation].find((value): value is string => typeof value === 'string');
    if (found.source === 'directory' && where !== undefined && samePlace(where, repoRoot)) {
      return { status: 'already', what };
    }
    return {
      status: 'refused',
      what,
      detail: [
        `A marketplace named '${NAME}' is already registered from ${where ?? String(found.repo ?? found.source)}.`,
        `${NAME} did not write it, so it stays. To replace it: claude plugin marketplace remove ${NAME}`,
      ],
    };
  }
  return stepFrom(run(['plugin', 'marketplace', 'add', repoRoot, '--scope', 'user']), what);
}

export function installPlugin(): Step {
  const what = `plugin ${PLUGIN_ID}`;
  const listed = listJson(['plugin', 'list']);
  if (typeof listed === 'string') return { status: 'failed', what, detail: [listed] };
  const ids = listed.map((entry) => entry.id).filter((id): id is string => typeof id === 'string');
  if (ids.includes(PLUGIN_ID)) {
    return { status: 'already', what };
  }
  const other = ids.find((id) => id.startsWith(`${NAME}@`));
  if (other) {
    return {
      status: 'refused',
      what,
      detail: [`${other} is already installed. ${NAME} did not install it, so it stays. To replace it: claude plugin uninstall ${other}`],
    };
  }
  return stepFrom(run(['plugin', 'install', PLUGIN_ID, '--scope', 'user']), what);
}
