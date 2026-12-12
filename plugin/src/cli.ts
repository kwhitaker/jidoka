import { NAME } from './name.ts';
import { CliError, type Command, say, warn } from './commands/common.ts';
import { check } from './commands/check.ts';
import { api } from './commands/api.ts';
import { http } from './commands/api-call.ts';
import { abandon, done, prune } from './commands/finish.ts';
import { reference } from './commands/reference.ts';
import { dir, elapsed, evidence, find, line, path, status } from './commands/info.ts';
import { allow, block, moveBase, newSlice, note, start, step } from './commands/lifecycle.ts';
import { db } from './commands/db.ts';
import { doctor } from './commands/doctor.ts';
import { guardrails } from './commands/guardrails.ts';
import { hook } from './commands/hook.ts';
import { install } from './commands/install.ts';
import { login } from './commands/login.ts';
import { config, rules } from './commands/project.ts';
import { serve } from './commands/serve.ts';
import { setup } from './commands/setup.ts';
import { red, test } from './commands/tests.ts';

const USAGE = `${NAME}: run one issue as a gated slice. The skill says when to run each command.

One slice (run inside its worktree)
  new <id> --base <branch> --session <id|hook> [--gate <name>]
                              register the worktree and the session; the state starts as planning
  start [--session <id|hook>] turn the gate on (and register a new session after a restart)
  step <n> [name]             record the step of the skill you are on
  note "<text>"               record what you do now; the status line shows it
  red <spec> "<test>"... [--reason "<why>"]
                              run one spec; record each named test that fails on an assertion.
                              A test that already has a red is skipped unless --reason is given
  test <spec>                 run one spec under the test lock; record nothing
  check [--force]             run the gate
  block "<what you need>"     turn the gate off and record why
  base <branch>               move the slice's commits onto a new base and record it
  allow <path|glob>           (the person only) let the slice change files the gate guards, such as
                              'db/migrations/**'
  allow --config              (the person only) accept the config, gate and guardrail files as they are now
  serve [port] [api origin]   serve the slice: the gate's build on a port, or with app.server
                              "dev-server", a dev server on the first free port of app.dev.ports.
                              An api or full-stack slice also gets an API of its own (app.api.slice)
                              with its own database; an api slice gets only that
  serve --stop | --restart    stop the slice's server and API, or start them again on the same ports
  login [role] [--url <origin>] [--clear]
                              run app.login and give its values to the browser for the app's origin
                              (default: the server this slice runs, else app.url)
  ref <commit> [branch]       make a read-only worktree of a reference commit; prints its path
  api call <request> --as <n>-<what> [--var <name>=<value>]... [--role <role>]
                              run a request of the API client (app.api.client) against the slice API;
                              writes evidence/<slice>-<n>-<what>.api.json, secrets removed
  http <method> <path> --as <n>-<what> [--role <role>] [--body <file> | --form "name=value|@file"...] [--header "Name: value"]...
       [--expect <status>] [--no-auth]
                              one call to the slice API, kept as evidence the same way
  evidence collect <file>...  move captures the browser saved by bare file name into evidence/
  evidence [--open]           write the evidence page and print its file URL
  evidence --auto-open        the same, and open it only if "openEvidence" is true in the user settings
                              (${NAME.toUpperCase()}_OPEN_EVIDENCE=1 or 0 wins for one session)
  elapsed [--steps]           time so far: agent time, time waiting on you, and time blocked
  dir                         print the slice's state folder

All slices
  setup                       in a new worktree: copy the files git ignores that the config lists
                              from the main checkout, then run the setup commands
  api <start|status|stop>     the repo's shared API: start it from the main checkout if nothing
                              answers; stop only one that ${NAME} started
  db run -- <command>         run a command, such as a migration tool, on the slice's own database
  db refresh                  (the person only) run app.api.database.refresh in the main checkout,
                              such as a new template for slice databases
  status                      every active slice, its gate result and where it is served
  line [--color] [--session <id>] [path]
                              one line on what a slice does now
  done <id> [--worktree] [--delete-evidence]   stop the server and the slice API, drop the slice
                              database, archive the slice, and stop the shared API that ${NAME}
                              started once no other slice of the repo uses it
  abandon <id>                turn the gate off and archive a slice that will not finish
  prune [--older-than <days>] [--yes]          list or delete old archives, and drop the slice
                              databases a done could not drop
  doctor [--base <branch>] [--skip-machine] [--database]
                              check this machine and this repo's guardrails; refuses on any MISS.
                              new and start need its ready record; --database also runs the slice
                              prepare and the gate steps that need a database, on a scratch one it
                              drops after
  guardrails init [--repo]    draft the missing guardrails in the user config folder (or .jidoka/)
  rules [--for <path>...]     the guardrail files a slice loads here, one per line
  config                      the resolved project config and user settings, as JSON
  install --tool claude-code [--requirements-skill <name>]
                              register the plugin with the tool and put the ${NAME} command on the PATH
  path <root|templates|skill|guardrails>
                              print where the plugin keeps these
  hook <kind> < event.json    the hook decision for one normalised event (for adapters)
`;

const COMMANDS: Record<string, Command> = {
  new: newSlice,
  start,
  allow,
  base: moveBase,
  step,
  note,
  block,
  red,
  test,
  check,
  serve,
  login,
  ref: reference,
  evidence,
  status,
  line,
  done,
  abandon,
  prune,
  elapsed,
  dir,
  find,
  path,
  hook,
  doctor,
  guardrails,
  rules,
  config,
  install,
  api,
  http,
  db,
  setup,
};

async function main(argv: string[]): Promise<number> {
  const [name = '', ...rest] = argv;
  if (name === '' || name === 'help' || name === '-h' || name === '--help') {
    say(USAGE);
    return 0;
  }
  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) {
    warn(USAGE);
    return 1;
  }
  try {
    return (await command(rest)) ?? 0;
  } catch (error) {
    if (error instanceof CliError) {
      warn(`${NAME}: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

process.exitCode = await main(process.argv.slice(2));
