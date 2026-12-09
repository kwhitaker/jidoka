// The Claude Code adapter's hooks. It turns Claude Code's hook input into the core's normalised
// event, and the core's result into the output Claude Code expects.
// usage: hook.ts <session-start|prompt|stop|notify|tool|new-file|command>, with the hook input on stdin.
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { NAME } from '../../src/name.ts';
import { activeDir } from '../../src/paths.ts';

export const TOOL = 'claude-code';
export const SUPPORT_LEVEL = 3;
// Claude Code ends a long run of Stop blocks on its own. Its code reads the cap from
// CLAUDE_CODE_STOP_HOOK_BLOCK_CAP with 8 as the default. The core marks the slice blocked at the cap,
// so the turn ends on a clear block.
export const DEFAULT_BLOCK_CAP = 8;

export type ClaudeInput = {
  session_id?: unknown;
  cwd?: unknown;
  prompt?: unknown;
  notification_type?: unknown;
  tool_name?: unknown;
  tool_input?: { file_path?: unknown; content?: unknown; command?: unknown };
  background_tasks?: unknown;
};

type Output = Record<string, unknown> | undefined;

const KINDS = ['session-start', 'prompt', 'stop', 'notify', 'tool', 'new-file', 'command'] as const;
type Kind = (typeof KINDS)[number];

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function runningSubagents(input: ClaudeInput): string[] {
  if (!Array.isArray(input.background_tasks)) return [];
  return input.background_tasks
    .filter((task): task is Record<string, unknown> => typeof task === 'object' && task !== null)
    .filter((task) => task.type === 'subagent' && task.status === 'running')
    .map((task) => text(task.description) || 'subagent');
}

export function blockCap(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.CLAUDE_CODE_STOP_HOOK_BLOCK_CAP);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_BLOCK_CAP;
}

export function invokesSkill(prompt: string): boolean {
  return new RegExp(`^\\s*/${NAME}:implement(\\s|$)`).test(prompt);
}

function context(event: string, additionalContext: string): Output {
  return { hookSpecificOutput: { hookEventName: event, additionalContext } };
}

// The one line the skill reads: its session id, the support level, and how a tier reaches a
// subagent in this tool.
async function adapterLine(session: string, cwd: string): Promise<string> {
  const { tiersFor } = await import('./tiers.ts');
  const tiers = tiersFor(cwd);
  const tier = (name: string, model: string | undefined): string =>
    model ? `${name} → pass model "${model}" when you start the subagent` : `${name} → leave the model unset (the session's model)`;
  return (
    `${NAME}: session id ${session}. Support level ${SUPPORT_LEVEL} (Claude Code adapter). ` +
    `Tiers: ${tier('fast', tiers.fast)}; ${tier('strong', tiers.strong)}.`
  );
}

function hasActiveSlices(): boolean {
  try {
    return readdirSync(activeDir()).length > 0;
  } catch {
    return false;
  }
}

export async function respond(kind: Kind, input: ClaudeInput): Promise<Output> {
  const session = text(input.session_id);
  const cwd = text(input.cwd) || process.cwd();
  if (kind === 'new-file') {
    if (text(input.tool_name) !== 'Write') return undefined;
    const { priorArtReminder } = await import('../../src/reminder.ts');
    const message = priorArtReminder({ cwd, path: text(input.tool_input?.file_path), content: text(input.tool_input?.content) });
    return message ? context('PreToolUse', message) : undefined;
  }
  const line = kind === 'prompt' && session && invokesSkill(text(input.prompt)) ? await adapterLine(session, cwd) : undefined;
  // Most events come from sessions outside any slice: leave before loading the core.
  if (kind !== 'session-start' && !hasActiveSlices()) {
    return line ? context('UserPromptSubmit', line) : undefined;
  }
  const { handleHook } = await import('../../src/hook.ts');
  const result = handleHook(
    {
      kind,
      session,
      cwd,
      detail: kind === 'notify' ? text(input.notification_type) : undefined,
      runningSubagents: kind === 'stop' ? runningSubagents(input) : undefined,
      command: kind === 'command' ? text(input.tool_input?.command) : undefined,
    },
    kind === 'stop' ? { blockLimit: blockCap() } : {},
  );
  if (result.block && kind === 'command') {
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: result.reason } };
  }
  if (result.block) {
    return { decision: 'block', reason: result.reason };
  }
  if (line) {
    return context('UserPromptSubmit', line);
  }
  return result.message ? { systemMessage: result.message } : undefined;
}

function readInput(): ClaudeInput {
  try {
    const value = JSON.parse(readFileSync(0, 'utf8')) as unknown;
    return typeof value === 'object' && value !== null ? (value as ClaudeInput) : {};
  } catch {
    return {};
  }
}

async function main(argv: string[]): Promise<void> {
  const kind = KINDS.find((value) => value === argv[0]);
  if (!kind) {
    process.stderr.write(`usage: hook.ts <${KINDS.join('|')}>\n`);
    process.exitCode = 1;
    return;
  }
  try {
    const output = await respond(kind, readInput());
    if (output) process.stdout.write(`${JSON.stringify(output)}\n`);
  } catch (error) {
    // A broken hook must not trap the session; the error goes to Claude Code's hook log.
    process.stderr.write(`${NAME} hook ${kind}: ${error instanceof Error ? error.message : String(error)}\n`);
  }
}

function isMain(): boolean {
  try {
    return realpathSync(process.argv[1] ?? '') === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  await main(process.argv.slice(2));
}
