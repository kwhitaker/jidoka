// A database per slice built from the repo's own commands, with no data copied: for example create
// an empty database, migrate it, and seed it.
//
//   create   runs each --step in order with the --set values in its environment, then prints the
//            --set values as KEY=value lines for the slice API.
//   drop     runs each --step in order.
//   refresh  has nothing to do: there is no template.
//
// The tool fills {db} and {slice} in every argument before the recipe runs, so a step or a --set
// value can name the slice's database: --set DATABASE_URL=postgresql://localhost/{db}.
import { RecipeError, commandArg, list, log, main, readArgs, runCommand } from './common.ts';

const USAGE = `usage: node migrate-seed.ts <create|drop|refresh> [--set KEY=value]... [--step <JSON list>]...`;

const OPTIONS = {
  set: { type: 'string', multiple: true },
  step: { type: 'string', multiple: true },
} as const;

function sets(values: string[]): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of values) {
    const at = pair.indexOf('=');
    if (at <= 0) throw new RecipeError(`--set ${pair} must be KEY=value`, 2);
    result[pair.slice(0, at)] = pair.slice(at + 1);
  }
  return result;
}

function runSteps(steps: string[], env: NodeJS.ProcessEnv): void {
  for (const step of steps) {
    const command = commandArg(step, []);
    log(`step: ${command.join(' ')}`);
    const run = runCommand(command, { env, inherit: false });
    process.stderr.write(run.stdout);
    process.stderr.write(run.stderr);
    if (run.status !== 0) throw new RecipeError(`the step ${command.join(' ')} failed (exit ${run.status})`);
  }
}

await main((argv) => {
  const { action, values } = readArgs(argv, OPTIONS, USAGE);
  if (action === 'refresh') {
    log('nothing to refresh: this recipe builds each database from the commands, with no template');
    return;
  }
  const set = sets(list(values, 'set'));
  const steps = list(values, 'step');
  if (steps.length === 0) throw new RecipeError(`give at least one --step\n${USAGE}`, 2);
  runSteps(steps, { ...process.env, ...set });
  if (action === 'create') {
    for (const [key, value] of Object.entries(set)) process.stdout.write(`${key}=${value}\n`);
  }
});
