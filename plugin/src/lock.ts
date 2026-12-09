import { spawn } from 'node:child_process';
import { constants } from 'node:os';
import { realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readText } from './files.ts';
import { envValue } from './name.ts';
import { isRunning, spawnSpec } from './procs.ts';

export const LOCK_BUSY = 75;

export type Lock = { release(): void };

const POLL_MS = 250;
const EMPTY_FILE_GRACE_MS = 10_000;

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function holderIsGone(path: string): boolean {
  let text: string;
  try {
    text = readText(path).trim();
  } catch {
    return false;
  }
  if (text === '') {
    try {
      return Date.now() - statSync(path).mtimeMs > EMPTY_FILE_GRACE_MS;
    } catch {
      return false;
    }
  }
  return !isRunning(text);
}

// Two processes can both judge the same file stale: the second rename may then move the first
// one's fresh lock away. The window is a few milliseconds and the lock only spaces out heavy jobs.
function takeOver(path: string): void {
  const moved = `${path}.stale-${process.pid}-${Date.now()}`;
  try {
    renameSync(path, moved);
    unlinkSync(moved);
  } catch {
    // another process took it first
  }
}

function tryCreate(path: string, pid: number): boolean {
  try {
    writeFileSync(path, `${pid}\n`, { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function makeLock(path: string, pid: number): Lock {
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    process.off('exit', release);
    try {
      if (readText(path).trim() === String(pid)) unlinkSync(path);
    } catch {
      // the file is already gone
    }
  };
  process.on('exit', release);
  return { release };
}

export async function acquireLock(
  path: string,
  options: { wait: boolean; pid?: number },
): Promise<Lock | undefined> {
  const pid = options.pid ?? process.pid;
  for (;;) {
    if (tryCreate(path, pid)) return makeLock(path, pid);
    if (holderIsGone(path)) {
      takeOver(path);
      continue;
    }
    if (!options.wait) return undefined;
    await sleep(POLL_MS);
  }
}

function runCommand(command: string[]): Promise<number> {
  const spec = spawnSpec(command);
  return new Promise((done) => {
    const child = spawn(spec.file, spec.args, {
      stdio: 'inherit',
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal);
    process.on('SIGINT', forward('SIGINT'));
    process.on('SIGTERM', forward('SIGTERM'));
    child.on('error', (error: NodeJS.ErrnoException) => {
      console.error(`lock.ts: ${error.message}`);
      done(error.code === 'ENOENT' ? 127 : 126);
    });
    child.on('close', (code, signal) => {
      if (signal) done(128 + (constants.signals[signal] ?? 0));
      else done(code ?? 1);
    });
  });
}

async function main(argv: string[]): Promise<number> {
  const [lockPath, ...command] = argv;
  if (!lockPath || command.length === 0) {
    console.error('usage: lock.ts <lock file> <command> [args...]');
    return 2;
  }
  const lock = await acquireLock(lockPath, { wait: envValue('LOCK_NOWAIT') !== '1' });
  if (!lock) return LOCK_BUSY;
  try {
    return await runCommand(command);
  } finally {
    lock.release();
  }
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
