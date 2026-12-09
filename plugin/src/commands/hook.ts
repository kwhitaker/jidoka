import { readFileSync } from 'node:fs';

import { handleHook, type HookEvent, type HookKind } from '../hook.ts';
import { NAME } from '../name.ts';
import { fail, say } from './common.ts';

const KINDS: readonly HookKind[] = ['session-start', 'stop', 'notify', 'prompt', 'tool'];

type Input = {
  session?: unknown;
  cwd?: unknown;
  detail?: unknown;
  runningSubagents?: unknown;
  blockLimit?: unknown;
};

// The core hook decision for an adapter that cannot import TypeScript: a normalised event as JSON
// on stdin, the result as JSON on stdout.
export function hook(args: string[]): number {
  const kind = KINDS.find((value) => value === args[0]);
  if (!kind || args.length !== 1) {
    fail(`usage: ${NAME} hook <${KINDS.join('|')}> < event.json`);
  }
  let input: Input = {};
  if (kind !== 'session-start') {
    try {
      input = JSON.parse(readFileSync(0, 'utf8')) as Input;
    } catch {
      say(JSON.stringify({ block: false }));
      return 0;
    }
  }
  const event: HookEvent = {
    kind,
    session: typeof input.session === 'string' ? input.session : '',
    cwd: typeof input.cwd === 'string' ? input.cwd : process.cwd(),
    detail: typeof input.detail === 'string' ? input.detail : undefined,
    runningSubagents: Array.isArray(input.runningSubagents)
      ? input.runningSubagents.filter((item): item is string => typeof item === 'string')
      : undefined,
  };
  const blockLimit = typeof input.blockLimit === 'number' ? input.blockLimit : undefined;
  say(JSON.stringify(handleHook(event, { blockLimit })));
  return 0;
}
