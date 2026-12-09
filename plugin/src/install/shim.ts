// The command shim for the person's own terminal. It runs the CLI of the plugin root the newest
// session recorded, so it follows the plugin when the tool moves it, and falls back to the root
// that installed it.
import { chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

import { isFile, readText, writeText } from '../files.ts';
import { NAME } from '../name.ts';
import { stateHome } from '../paths.ts';

export const SHIM_MARK = `${NAME} shim, written by '${NAME} install'`;

export type ShimResult =
  | { status: 'written' | 'unchanged'; path: string; onPath: boolean; pathHint: string[] }
  | { status: 'refused'; path: string; reason: string };

export function defaultBinDir(windows = process.platform === 'win32'): string {
  if (windows) {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    return join(local, NAME, 'bin');
  }
  return join(homedir(), '.local', 'bin');
}

export function shimText(pluginRoot: string, windows: boolean): string {
  const recorded = join(stateHome(), 'plugin-root');
  if (windows) {
    return [
      '@echo off',
      `rem ${SHIM_MARK}`,
      'setlocal',
      `set "ROOT=${pluginRoot}"`,
      `if exist "${recorded}" set /p ROOT=<"${recorded}"`,
      `if not exist "%ROOT%\\src\\cli.ts" set "ROOT=${pluginRoot}"`,
      'node "%ROOT%\\src\\cli.ts" %*',
      '',
    ].join('\r\n');
  }
  return [
    '#!/bin/sh',
    `# ${SHIM_MARK}`,
    `root=$(cat '${recorded}' 2>/dev/null)`,
    `[ -f "$root/src/cli.ts" ] || root='${pluginRoot}'`,
    'exec node "$root/src/cli.ts" "$@"',
    '',
  ].join('\n');
}

function onPath(dir: string): boolean {
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const wanted = resolve(dir).toLowerCase();
  return (process.env[pathKey] ?? '')
    .split(delimiter)
    .filter(Boolean)
    .some((entry) => resolve(entry).toLowerCase() === wanted);
}

function pathHint(dir: string, windows: boolean): string[] {
  if (windows) {
    return [
      'To run it in your own terminal, add that folder to your user PATH. In PowerShell:',
      `  [Environment]::SetEnvironmentVariable('Path', [Environment]::GetEnvironmentVariable('Path', 'User') + ';${dir}', 'User')`,
    ];
  }
  return ['To run it in your own terminal, add this line to your shell profile:', `  export PATH="$PATH:${dir}"`];
}

export function installShim(pluginRoot: string, binDir: string, windows = process.platform === 'win32'): ShimResult {
  const path = join(binDir, windows ? `${NAME}.cmd` : NAME);
  const text = shimText(pluginRoot, windows);
  if (isFile(path)) {
    const current = readText(path);
    if (!current.includes(SHIM_MARK)) {
      return { status: 'refused', path, reason: `${path} exists and ${NAME} did not write it; it stays as it is` };
    }
    if (current === text) {
      return { status: 'unchanged', path, onPath: onPath(binDir), pathHint: pathHint(binDir, windows) };
    }
  }
  mkdirSync(dirname(path), { recursive: true });
  writeText(path, text);
  if (!windows) chmodSync(path, 0o755);
  return { status: 'written', path, onPath: onPath(binDir), pathHint: pathHint(binDir, windows) };
}
