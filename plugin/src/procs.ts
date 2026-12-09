import { spawn, spawnSync } from 'node:child_process';
import { closeSync, openSync, realpathSync, statSync } from 'node:fs';
import { delimiter, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readText } from './files.ts';

export type SpawnSpec = { file: string; args: string[]; windowsVerbatimArguments: boolean };

const IS_WINDOWS = process.platform === 'win32';

function isFileSync(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function findOnWindows(name: string): string | undefined {
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasPath = isAbsolute(name) || /[\\/]/.test(name);
  const folders = hasPath ? [''] : (process.env.PATH ?? process.env.Path ?? '').split(delimiter);
  const names = extname(name) ? [name, ...extensions.map((ext) => name + ext)] : extensions.map((ext) => name + ext);
  for (const folder of folders.filter((item) => item !== '' || hasPath)) {
    for (const candidate of names) {
      const full = folder === '' ? candidate : join(folder, candidate);
      if (isFileSync(full)) return full;
    }
  }
  return undefined;
}

function quoteForCmd(argument: string): string {
  return `"${argument.replaceAll('"', '""').replaceAll('%', '%%')}"`;
}

export function spawnSpec(command: string[]): SpawnSpec {
  const [name = '', ...rest] = command;
  if (!IS_WINDOWS) return { file: name, args: rest, windowsVerbatimArguments: false };
  const found = findOnWindows(name) ?? name;
  if (/\.(cmd|bat)$/i.test(found)) {
    const line = [found, ...rest].map(quoteForCmd).join(' ');
    return {
      file: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', `"${line}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { file: found, args: rest, windowsVerbatimArguments: false };
}

export function startDetached(
  logPath: string,
  command: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): number {
  const spec = spawnSpec(command);
  const log = openSync(logPath, 'a');
  try {
    const child = spawn(spec.file, spec.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      stdio: ['ignore', log, log],
    });
    child.on('error', () => {});
    child.unref();
    if (child.pid === undefined) throw new Error(`cannot start ${command[0] ?? ''}`);
    return child.pid;
  } finally {
    closeSync(log);
  }
}

export function isRunning(pid: number | string): boolean {
  const value = typeof pid === 'number' ? pid : /^\d+$/.test(pid.trim()) ? Number(pid) : NaN;
  if (!Number.isInteger(value) || value <= 0) return false;
  try {
    process.kill(value, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function runningFromFile(pidFile: string): boolean {
  try {
    return isRunning(readText(pidFile).trim());
  } catch {
    return false;
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // already gone
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

export async function stopTree(pid: number): Promise<void> {
  if (!isRunning(pid)) return;
  if (IS_WINDOWS) {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true });
    return;
  }
  signalGroup(pid, 'SIGTERM');
  for (let i = 0; i < 50; i++) {
    if (!isRunning(pid)) return;
    await sleep(200);
  }
  signalGroup(pid, 'SIGKILL');
}

async function main(argv: string[]): Promise<number> {
  const [action, first, ...rest] = argv;
  if (action === 'start' && first && rest.length > 0) {
    console.log(startDetached(first, rest));
    return 0;
  }
  if (action === 'running' && first && rest.length === 0) return isRunning(first) ? 0 : 1;
  if (action === 'stop' && first && rest.length === 0) {
    await stopTree(Number(first));
    return 0;
  }
  console.error('usage: procs.ts start <log file> <command> [args...] | running <pid> | stop <pid>');
  return 2;
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  process.exitCode = await main(process.argv.slice(2));
}
