// The readiness rows: the guardrails a repo must have before a slice may start. Each row passes,
// misses, or is waived in the config with a reason.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

import { isolatesSlices } from '../api-config.ts';
import { resolveCommand, type ApiConfig } from '../app-config.ts';
import { ALWAYS_GUARDED, type Config } from '../config.ts';
import { isFile } from '../files.ts';
import { git, gitLines, gitOk, gitOut } from '../git.ts';
import {
  COMMAND_NAMES,
  GENERIC,
  GENERIC_RULES,
  GUARDRAILS_DIR,
  GUARDRAIL_TEMPLATES,
  pointerProblems,
  waiverFor,
  type CommandName,
  type Guardrails,
  type RulePointer,
  type WaivableItem,
} from '../guardrails.ts';
import { parseLoginOutput } from '../login.ts';
import { NAME } from '../name.ts';
import { spawnSpec } from '../procs.ts';
import { miss, note, ok, type Emit, type Row } from './rows.ts';

export type Base = { ref: string; commit: string };

export type Readiness = {
  repo: string;
  config: Config;
  configDir: string;
  // Undefined when no base could be found; the rows that need one say so.
  base: Base | undefined;
  emit: Emit;
};

const OUTPUT_LINES = 20;
export const SUPPRESSION =
  'eslint-disable|oxlint-disable|biome-ignore|stylelint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|#[[:space:]]*noqa|#[[:space:]]*type:[[:space:]]*ignore';
const USUAL_GUARDED = 'the lockfile, the CI files, schema and migrations, auth, payments, and the lint and compiler config';

// The default base: the branch origin's HEAD names (the local branch when there is one), else main
// or master.
export function findBase(repo: string, given?: string): Base | undefined {
  let ref = given;
  if (!ref) {
    const remote = gitOut(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
    const branch = remote.replace(/^origin\//, '');
    const candidates = remote ? [branch, remote] : ['main', 'master'];
    ref = candidates.find((name) => gitOk(repo, ['rev-parse', '--verify', '--quiet', `${name}^{commit}`]));
  }
  if (!ref) return undefined;
  const commit = gitOut(repo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  return commit ? { ref, commit } : undefined;
}

function waived(item: WaivableItem, what: string, guardrails: Guardrails, emit: Emit): boolean {
  const waiver = waiverFor(guardrails, item);
  if (waiver) {
    emit({ status: 'waived', what, detail: [waiver.reason] });
  }
  return waiver !== undefined;
}

function run(command: string[], cwd: string): { status: number; output: string } {
  const spec = spawnSpec(command);
  const result = spawnSync(spec.file, spec.args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}`;
  return { status: result.status ?? 1, output };
}

function tail(output: string): string[] {
  return output.trimEnd().split(/\r?\n/).slice(-OUTPUT_LINES);
}

// Why the commands cannot run against the base in this checkout, if they cannot.
function basePrecondition(context: Readiness): string | undefined {
  const { repo, base } = context;
  if (!base) {
    return `no base found; pass --base <branch>`;
  }
  if (gitOut(repo, ['rev-parse', 'HEAD']) !== base.commit) {
    return `this checkout is not at ${base.ref}. The commands must pass on the base: git switch ${base.ref}, or run ${NAME} doctor in a checkout of it`;
  }
  if (gitLines(repo, ['status', '--porcelain', '--untracked-files=no']).length > 0) {
    return `this checkout has changes to tracked files, so it is not ${base.ref}. Commit or stash them first`;
  }
  return undefined;
}

function commandRow(context: Readiness, name: CommandName, precondition: string | undefined): Row {
  const command = context.config.guardrails.commands[name];
  if (!command) {
    return miss(name, `Name the ${name} command in guardrails.commands.${name}, as a list such as ["npm", "run", "${name}"]`);
  }
  const what = `${name}: ${command.join(' ')}`;
  if (precondition) {
    return miss(what, precondition);
  }
  process.stderr.write(`${NAME} doctor: running ${what}\n`);
  const result = run(command, context.repo);
  if (result.status === 0) {
    return ok(what);
  }
  return miss(what, `It exited ${result.status} on ${context.base?.ref}. It must pass on the base. Its last output:`, ...tail(result.output));
}

function commandRows(context: Readiness): void {
  const precondition = basePrecondition(context);
  for (const name of COMMAND_NAMES) {
    if (!waived(name, name, context.config.guardrails, context.emit)) {
      context.emit(commandRow(context, name, precondition));
    }
  }
}

function suppressionRow(context: Readiness): Row {
  const { repo, base, config } = context;
  const baseline = config.guardrails.suppressions;
  if (!base) {
    return miss('suppressions', 'no base found; pass --base <branch>');
  }
  if (baseline) {
    return gitOk(repo, ['cat-file', '-e', `${base.commit}:${baseline}`])
      ? ok(`suppressions: baseline ${baseline}`)
      : miss('suppressions', `The baseline ${baseline} is not in ${base.ref}. Commit it there, or fix guardrails.suppressions`);
  }
  const found = git(repo, ['grep', '-l', '-I', '-E', SUPPRESSION, base.commit, '--', '.', ':(exclude)*.md', ':(exclude)*.mdx', ':(exclude)*.txt']);
  const files = found.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => line.slice(base.commit.length + 1));
  if (files.length === 0) {
    return ok('suppressions: none at the base');
  }
  return miss(
    'suppressions',
    `${files.length} files in ${base.ref} have suppression comments, and the config names no baseline.`,
    'Record them in a baseline file and name it in guardrails.suppressions, so the gate can refuse growth. Files:',
    ...files.slice(0, 5).map((file) => `  ${file}`),
  );
}

function ruleRow(context: Readiness, item: 'testing' | 'priorArt', label: string): Row {
  const pointer = context.config.guardrails[item];
  if (!pointer) {
    const generic = join(GUARDRAILS_DIR, GENERIC_RULES[item]);
    return miss(label, `Point guardrails.${item} at the repo's own ${label}, or set it to "${GENERIC}" to adopt ${generic}`);
  }
  return pointerRow(context, label, pointer);
}

function pointerRow(context: Readiness, label: string, pointer: RulePointer): Row {
  if (pointer === GENERIC) {
    return ok(`${label}: generic`);
  }
  const problems = pointerProblems(pointer, context.repo, context.configDir);
  return problems.length === 0 ? ok(`${label}: ${pointer.join(', ')}`) : miss(label, ...problems);
}

function testFactsRow(context: Readiness): Row {
  const pointer = context.config.guardrails.testFacts;
  if (!pointer) {
    return miss('test facts', `Point guardrails.testFacts at the repo's test facts page. Template: ${join(GUARDRAIL_TEMPLATES, 'test-facts.md')}`);
  }
  return pointerRow(context, 'test facts', pointer);
}

function stackRow(context: Readiness): Row {
  const { stack } = context.config.guardrails;
  const prefixes = Object.keys(stack).sort();
  if (prefixes.length === 0) {
    return miss(
      'stack decisions',
      'Map each source folder to the decision records that cover it in guardrails.stack, such as { "src/ui/": "adr/07-ui-stack.md" }.',
      `Template: ${join(GUARDRAIL_TEMPLATES, 'stack-decision.md')}`,
    );
  }
  const problems = prefixes.flatMap((prefix) => pointerProblems(stack[prefix] ?? [], context.repo, context.configDir));
  if (problems.length > 0) {
    return miss('stack decisions', ...[...new Set(problems)]);
  }
  return ok('stack decisions', prefixes.map((prefix) => `${prefix || '(whole repo)'} -> ${(stack[prefix] ?? []).join(', ')}`));
}

function guardedRow(context: Readiness): Row {
  const own = context.config.paths.guarded.length - ALWAYS_GUARDED.length;
  if (own > 0) {
    return ok(`paths that always block: ${own}`);
  }
  return miss('paths that always block', `paths.guarded lists none. The usual set: ${USUAL_GUARDED}`);
}

// The login command often needs the app's API, which may not run while doctor does. A run that
// fails is a note. A command that cannot start, or that succeeds without login values, is a MISS.
// Its output is never shown: it holds a token.
function loginRow(context: Readiness): Row {
  const login = context.config.app.login;
  if (!login) {
    const { url, captures } = context.config.app;
    if (url === undefined && captures.length === 0) {
      return { status: 'n/a', what: 'login: the config has no app.login, so a slice has no in-app login' };
    }
    return note(
      'login: the config has an in-app check (app.url or app.captures) and no app.login',
      'A slice can check only the screens that need no login. If a screen needs one, set app.login to a command',
      'that prints the login state for a test account. A slice that needs a login proposes such a script in its plan at step 5.',
    );
  }
  const what = `login: ${login.join(' ')}`;
  const spec = spawnSpec(login);
  const result = spawnSync(spec.file, spec.args, {
    cwd: context.repo,
    encoding: 'utf8',
    timeout: 60_000,
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  if (result.error) {
    return miss(what, `It could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const first = (result.stderr ?? '').split('\n').find((line) => line.trim() !== '')?.slice(0, 200);
    return note(
      `${what} (could not log in now)`,
      `It exited ${result.status}${first ? `: ${first}` : ''}`,
      `If the app or its API is not running, this is expected. ${NAME} login runs it again at the in-app check.`,
    );
  }
  try {
    const login = parseLoginOutput(result.stdout ?? '');
    return ok(`${what} (${Object.keys(login.localStorage).length} localStorage keys, ${login.cookies.length} cookies)`);
  } catch (error) {
    return miss(
      what,
      `${error instanceof Error ? error.message : 'it printed no JSON object'}.`,
      'It must print one JSON object: string values for localStorage, and "cookies", a list of Set-Cookie lines.',
    );
  }
}

function optionalRuleRow(context: Readiness, item: 'decisionRecords' | 'enforcement', label: string): Row {
  const pointer = context.config.guardrails[item];
  if (!pointer || pointer === GENERIC) {
    return note(`${label}: generic`, `${join(GUARDRAILS_DIR, GENERIC_RULES[item])} applies`);
  }
  return pointerRow(context, label, pointer);
}

function emitRows(context: Readiness, rows: [WaivableItem, string, () => Row][]): void {
  for (const [item, label, check] of rows) {
    if (!waived(item, label, context.config.guardrails, context.emit)) {
      context.emit(check());
    }
  }
}

function fileRows(context: Readiness): void {
  emitRows(context, [
    ['testing', 'testing rules', () => ruleRow(context, 'testing', 'testing rules')],
    ['testFacts', 'test facts', () => testFactsRow(context)],
    ['priorArt', 'prior-art rule', () => ruleRow(context, 'priorArt', 'prior-art rule')],
    ['stack', 'stack decisions', () => stackRow(context)],
    ['guarded', 'paths that always block', () => guardedRow(context)],
  ]);
}

// The stack start: the files a new worktree copies, the API check, and the dev server ports. Each
// row shows only when the config uses it. The API check is cheap and changes nothing, so it runs.
function stackRows(context: Readiness): void {
  const { config, repo, configDir, emit } = context;
  if (config.copy.length > 0) {
    const problems = config.copy.flatMap((path) => {
      if (git(repo, ['check-ignore', '--quiet', '--', path]).status !== 0) return [`${path} is not ignored by git, so a slice could commit it`];
      return isFile(join(repo, path)) ? [] : [`${path} does not exist in this checkout, so ${NAME} setup cannot copy it`];
    });
    emit(problems.length === 0 ? ok(`copy: ${config.copy.join(', ')}`) : miss('copy', ...problems));
  }
  const api = config.app.api;
  if (api?.start) {
    const what = `api: ${api.url}, started with ${api.start.join(' ')}`;
    if (!api.check) {
      emit(note(what, 'app.api has no check, so nothing confirms that the API uses this machine\'s services before a start'));
    } else {
      const result = run(resolveCommand(api.check, configDir), repo);
      emit(result.status === 0 ? ok(what, ['check passes']) : miss(what, `app.api.check exited ${result.status}. Its last output:`, ...tail(result.output)));
    }
  } else if (api) {
    emit(note(`api: ${api.url}`, `app.api has no start command, so the person starts the API before the in-app check`));
  }
  if (config.app.server === 'dev-server' && config.app.dev) {
    emit(ok(`dev server: one per slice, on ports ${config.app.dev.ports.join(', ')}`));
  }
  if (api) sliceApiRows(api, emit);
}

// A slice API shares the machine's queues and caches with the main API unless its env keeps them
// apart, so a missing {slice} is a note, not a MISS: some APIs have no queue or cache.
function sliceApiRows(api: ApiConfig, emit: Emit): void {
  if (!api.slice) return;
  const paths = api.paths.join(', ');
  emit(ok(`slice API: for slices that change ${paths}, on ports ${api.slice.ports.join(', ')}`));
  if (api.database) {
    const refresh = api.database.refresh ? ` The person runs '${NAME} db refresh' when the template must change.` : '';
    emit(ok(`slice database: ${api.database.create.join(' ')}`, [`Dropped at done and abandon.${refresh}`]));
  } else {
    emit(note('slice database: none', 'app.api.database is not set, so each slice API uses the database its env names, which may be the shared one'));
  }
  if (!isolatesSlices(api)) {
    emit(
      note(
        'slice isolation: no env value of the slice API holds {slice}',
        'If the API uses a queue or a cache, give each slice its own: a Redis key prefix or database number, or a',
        'RabbitMQ vhost, with {slice} in app.api.slice.env. Otherwise a slice API may take the main API\'s jobs.',
      ),
    );
  }
}

function optionalRows(context: Readiness): void {
  context.emit(optionalRuleRow(context, 'decisionRecords', 'decision-record rules'));
  context.emit(optionalRuleRow(context, 'enforcement', 'enforcement ladder'));
}

export function readinessChecks(context: Readiness): void {
  commandRows(context);
  emitRows(context, [['suppressions', 'suppressions', () => suppressionRow(context)]]);
  fileRows(context);
  emitRows(context, [['login', 'login', () => loginRow(context)]]);
  stackRows(context);
  optionalRows(context);
}

// The rows that only read files: the rule pointers and their open questions, the stack map, and
// the guarded paths. `new` and `start` run these again; they never run the commands.
export function startRows(context: Readiness): void {
  fileRows(context);
  optionalRows(context);
}
