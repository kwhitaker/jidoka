import { topLevel } from '../git.ts';
import { guardrailsInit } from '../init/init.ts';
import { NAME } from '../name.ts';
import { fail, parseOptions, say } from './common.ts';

function list(title: string, items: string[], numbered = false): void {
  if (items.length === 0) return;
  say(title);
  items.forEach((item, index) => say(numbered ? `  ${index + 1}. ${item}` : `  ${item}`));
}

export function guardrails(args: string[]): number {
  const [sub, ...rest] = args;
  if (sub !== 'init') {
    fail(`usage: ${NAME} guardrails init [--repo]`);
  }
  const { positional, set } = parseOptions(rest, [], ['--repo']);
  if (positional.length > 0) {
    fail(`usage: ${NAME} guardrails init [--repo]`);
  }
  const repo = topLevel(process.cwd());
  if (!repo) {
    fail(`${process.cwd()} is not in a git checkout`);
  }
  const result = guardrailsInit(repo, { inRepo: set.has('--repo') });
  say(`guardrails init for ${repo}`);
  list('Read:', result.read);
  list('Wrote:', result.wrote);
  list('Kept (already there, not changed):', result.kept);
  list('Added to the config:', result.added);
  list('Warnings:', result.warnings);
  list('Open choices (doctor refuses until each is settled; init settles none of them):', result.choices, true);
  say('');
  say(`Next: settle each choice, then run '${NAME} doctor'.`);
  return 0;
}
