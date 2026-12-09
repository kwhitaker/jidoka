import { resolve } from 'node:path';

import { ConfigError } from '../config.ts';
import { installPlugin, registerMarketplace, type Step } from '../install/claude-code.ts';
import { defaultBinDir, installShim } from '../install/shim.ts';
import { NAME } from '../name.ts';
import { PLUGIN_ROOT } from '../paths.ts';
import { opensEvidenceNow, setSkill, settingsFile } from '../settings.ts';
import { fail, parseOptions, say } from './common.ts';

const TOOLS = ['claude-code'] as const;

const LABELS: Record<Step['status'], string> = {
  done: 'done',
  already: 'already',
  note: 'note',
  refused: 'REFUSED',
  failed: 'FAILED',
};

function show(step: Step): void {
  say(`${LABELS[step.status].padEnd(8)}${step.what}`);
  for (const line of step.detail ?? []) say(`        ${line}`);
}

function requirementsSkill(name: string | undefined): Step {
  const what = `requirements skill in ${settingsFile()}`;
  if (name === undefined) {
    return {
      status: 'note',
      what: 'requirements skill: none named, so the skill runs its own short requirements pass',
      detail: [
        `To name one of your own skills later: ${NAME} install --tool claude-code --requirements-skill <name>`,
        `or set "skills": { "requirements": "<name>" } in ${settingsFile()}`,
      ],
    };
  }
  try {
    const previous = setSkill('requirements', name);
    if (previous === name) return { status: 'already', what: `${what}: ${name}` };
    return { status: 'done', what: `${what}: ${previous ? `${previous} → ` : ''}${name}` };
  } catch (error) {
    if (error instanceof ConfigError) return { status: 'failed', what, detail: [error.message] };
    throw error;
  }
}

export function install(args: string[]): number {
  const { positional, values } = parseOptions(args, ['--tool', '--requirements-skill', '--bin']);
  const tool = values.get('--tool');
  if (positional.length > 0 || !TOOLS.some((known) => known === tool)) {
    fail(`usage: ${NAME} install --tool <${TOOLS.join('|')}> [--requirements-skill <name>] [--bin <folder>]`);
  }
  const repoRoot = resolve(PLUGIN_ROOT, '..');
  const steps: Step[] = [registerMarketplace(repoRoot)];
  if (steps[0]?.status === 'done' || steps[0]?.status === 'already') {
    steps.push(installPlugin());
  }
  for (const step of steps) show(step);

  const shim = installShim(PLUGIN_ROOT, values.get('--bin') ?? defaultBinDir());
  if (shim.status === 'refused') {
    show({ status: 'refused', what: `command shim ${shim.path}`, detail: [shim.reason] });
  } else {
    show({ status: shim.status === 'written' ? 'done' : 'already', what: `command shim ${shim.path}`, detail: shim.onPath ? [] : shim.pathHint });
  }

  const skill = requirementsSkill(values.get('--requirements-skill'));
  show(skill);
  if (!opensEvidenceNow().open) {
    show({
      status: 'note',
      what: 'evidence page: not opened when a slice finishes, so parallel slices do not take your focus',
      detail: [`To open it, set "openEvidence": true in ${settingsFile()}`],
    });
  }

  const failed = [...steps, skill].some((step) => step.status === 'refused' || step.status === 'failed') || shim.status === 'refused';
  say('');
  say(failed ? `install: not complete. Fix each REFUSED or FAILED line, then run it again` : `install: done. Start a new Claude Code session, then run '${NAME} doctor' in a repo`);
  return failed ? 1 : 0;
}
