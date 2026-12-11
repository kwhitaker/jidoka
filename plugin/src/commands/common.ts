import { NAME, envValue } from '../name.ts';
import { readLine } from '../files.ts';
import { file, findSlice, seenAgeSeconds, sliceDirs, sliceId, stateOf } from '../slice.ts';

export class CliError extends Error {}

export type Command = (args: string[]) => number | void | Promise<number | void>;

export function say(text = ''): void {
  process.stdout.write(`${text}\n`);
}

export function warn(text: string): void {
  process.stderr.write(`${text}\n`);
}

export function fail(message: string): never {
  throw new CliError(message);
}

function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

// The command again, from each active slice's worktree, so the person can copy the right line.
function sliceHints(): string[] {
  const command = [NAME, ...process.argv.slice(2)].map(shellWord).join(' ');
  return sliceDirs().map((dir) => {
    const worktree = readLine(file(dir, 'worktree'));
    return `  ${sliceId(dir)}:  cd ${shellWord(worktree)} && ${command}`;
  });
}

export function neededSlice(): string {
  const dir = findSlice(process.cwd());
  if (!dir) {
    const hints = sliceHints();
    const where = hints.length === 0 ? 'No slice is active.' : `Run it from the worktree of the slice it is for:\n${hints.join('\n')}`;
    fail(`no slice is registered for ${process.cwd()}. ${where}`);
  }
  return dir;
}

const DEFAULT_SEEN_LIMIT = 600;

// The hooks touch `seen` only for a registered session. When none has for a while, the session
// that runs this command most likely restarted and is not gated.
export function warnUnregistered(dir: string): void {
  if (stateOf(dir) !== 'running') {
    return;
  }
  const limit = Number(envValue('SEEN_LIMIT')) || DEFAULT_SEEN_LIMIT;
  const age = seenAgeSeconds(dir);
  if (age <= limit) {
    return;
  }
  warn(
    `${NAME}: WARNING no gated session used this slice in the last ${Math.floor(age / 60)} min. ` +
      'If this session restarted, the gate does not apply to it. Run: ' +
      `${NAME} start --session <session id>, or ${NAME} start --session hook if you cannot learn the id`,
  );
}

// Options of the form --name value, plus flags without a value. Positional arguments keep their order.
export function parseOptions(
  args: string[],
  valued: readonly string[],
  flags: readonly string[] = [],
): { positional: string[]; values: Map<string, string>; set: Set<string> } {
  const positional: string[] = [];
  const values = new Map<string, string>();
  const set = new Set<string>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] ?? '';
    if (valued.includes(arg)) {
      const value = args[i + 1];
      if (value === undefined) {
        fail(`${arg} needs a value`);
      }
      values.set(arg, value);
      i += 1;
    } else if (flags.includes(arg)) {
      set.add(arg);
    } else if (arg.startsWith('--')) {
      fail(`unknown option ${arg}`);
    } else {
      positional.push(arg);
    }
  }
  return { positional, values, set };
}

export function sliceFile(dir: string, name: string): string {
  return file(dir, name);
}
