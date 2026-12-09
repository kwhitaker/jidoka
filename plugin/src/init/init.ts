// `guardrails init`: draft each missing guardrail from what the repo already does, and list each
// open choice without settling it. It writes to the user-level config folder unless asked to
// write into the repo, and it never overwrites a key or a file that is already there.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { CONFIG_DIR, CONFIG_FILE, configCandidates, repoName } from '../config.ts';
import { isFile, readText, writeText } from '../files.ts';
import { git } from '../git.ts';
import { COMMAND_NAMES } from '../guardrails.ts';
import type { Json, JsonObject } from '../json.ts';
import { configHome } from '../paths.ts';
import { SUPPRESSION } from '../doctor/readiness.ts';
import { draftCommand } from './commands.ts';
import { priorArtDraft, sharedFolders, stackDraft, testFactsDraft } from './drafts.ts';
import { candidateRecords, repoRules, type RepoRules } from './repo-rules.ts';
import { survey, type Survey } from './survey.ts';

export type InitResult = {
  target: string;
  configFile: string;
  added: string[];
  wrote: string[];
  kept: string[];
  read: string[];
  choices: string[];
  warnings: string[];
};

type Draft = { file: string; text: string };

type Plan = { config: JsonObject; added: string[]; drafts: Draft[]; choices: string[] };

function object(parent: JsonObject, key: string): JsonObject {
  const value = parent[key];
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value;
  const created: JsonObject = {};
  parent[key] = created;
  return created;
}

function setMissing(plan: Plan, parent: JsonObject, key: string, value: Json, label: string): boolean {
  if (parent[key] !== undefined) return false;
  parent[key] = value;
  plan.added.push(label);
  return true;
}

function draftPath(name: string): string {
  return `@config/guardrails/${name}`;
}

function planCommands(plan: Plan, found: Survey): void {
  const commands = object(object(plan.config, 'guardrails'), 'commands');
  for (const name of COMMAND_NAMES) {
    if (commands[name] !== undefined) continue;
    const drafted = draftCommand(found, name);
    if (drafted) {
      setMissing(plan, commands, name, drafted.command, `guardrails.commands.${name}`);
      plan.choices.push(`Confirm the ${name} command \`${drafted.command.join(' ')}\` (from ${drafted.from}). Doctor runs it on the base and refuses if it fails.`);
    } else {
      plan.choices.push(`Name a ${name} command in guardrails.commands.${name}. Init found none in package.json or the tool config.`);
    }
  }
}

function planTesting(plan: Plan, found: Survey, rules: RepoRules): void {
  const guardrails = object(plan.config, 'guardrails');
  if (rules.testing.length > 0) {
    if (setMissing(plan, guardrails, 'testing', rules.testing, 'guardrails.testing')) {
      plan.choices.push(`Confirm that ${rules.testing.join(', ')} holds the repo's testing rules. Where it is silent, the generic testing rules apply.`);
    }
  } else if (guardrails.testing === undefined) {
    plan.choices.push('Decide on the testing rules: set guardrails.testing to "generic" to adopt the generic rules, or point it at the repo\'s own.');
  }
  if (guardrails.testFacts === undefined) {
    const commands = object(guardrails, 'commands');
    const testCommand = Array.isArray(commands.test) ? commands.test.filter((part): part is string => typeof part === 'string') : undefined;
    plan.drafts.push({ file: 'test-facts.md', text: testFactsDraft(found, testCommand) });
    setMissing(plan, guardrails, 'testFacts', draftPath('test-facts.md'), 'guardrails.testFacts');
    const elsewhere = rules.testing.length > 0 ? `, or point guardrails.testFacts at ${rules.testing.join(', ')} if it already holds these facts` : '';
    plan.choices.push(`Answer the open questions in the drafted test facts page${elsewhere}.`);
  }
}

function planPriorArt(plan: Plan, found: Survey, rules: RepoRules): void {
  const guardrails = object(plan.config, 'guardrails');
  if (guardrails.priorArt !== undefined) return;
  if (rules.priorArt.length > 0) {
    setMissing(plan, guardrails, 'priorArt', rules.priorArt, 'guardrails.priorArt');
    plan.choices.push(`Confirm that ${rules.priorArt.join(' and ')} hold the repo's prior-art rule.`);
    return;
  }
  plan.drafts.push({ file: 'prior-art.md', text: priorArtDraft(found, sharedFolders(found)) });
  setMissing(plan, guardrails, 'priorArt', [draftPath('prior-art.md')], 'guardrails.priorArt');
  plan.choices.push('The repo has no prior-art rule. Adopting one is the team\'s decision: answer the drafted page, or set guardrails.priorArt to "generic".');
}

function planDecisionRules(plan: Plan, rules: RepoRules): void {
  const guardrails = object(plan.config, 'guardrails');
  if (rules.decisionReadme) setMissing(plan, guardrails, 'decisionRecords', rules.decisionReadme, 'guardrails.decisionRecords');
  if (rules.enforcement) setMissing(plan, guardrails, 'enforcement', rules.enforcement, 'guardrails.enforcement');
}

function planStack(plan: Plan, found: Survey, rules: RepoRules): void {
  const stack = object(object(plan.config, 'guardrails'), 'stack');
  const mapped = Object.keys(stack).map((prefix) => prefix.replace(/\/+$/, ''));
  for (const area of found.areas.filter((name) => !mapped.includes(name))) {
    const imports = found.imports[area] ?? [];
    const candidates = candidateRecords(rules, area, imports);
    if (candidates.length > 0) {
      plan.choices.push(`Map \`${area}/\` in guardrails.stack to the records that decide its stack. Records that name it or its packages: ${candidates.join(', ')}.`);
      continue;
    }
    const file = `stack-${area.replaceAll('/', '-')}.md`;
    plan.drafts.push({ file, text: stackDraft(area, imports) });
    setMissing(plan, stack, `${area}/`, draftPath(file), `guardrails.stack["${area}/"]`);
    const where = rules.decisionDir ? `No record in ${rules.decisionDir}/ names it.` : 'The repo has no decision records.';
    plan.choices.push(`Decide the stack for \`${area}/\` in the drafted record. ${where}`);
  }
}

function planSuppressions(plan: Plan, found: Survey, rules: RepoRules): void {
  const guardrails = object(plan.config, 'guardrails');
  if (rules.suppressionBaseline) {
    setMissing(plan, guardrails, 'suppressions', rules.suppressionBaseline, 'guardrails.suppressions');
    return;
  }
  const inline = git(found.repo, ['grep', '-l', '-I', '-E', SUPPRESSION, 'HEAD', '--', '.', ':(exclude)*.md', ':(exclude)*.mdx', ':(exclude)*.txt']).stdout.split('\n').filter(Boolean);
  if (inline.length > 0 && guardrails.suppressions === undefined) {
    plan.choices.push(`${inline.length} files have inline suppression comments. Record them in a baseline file and name it in guardrails.suppressions, or waive the item with a reason.`);
  }
}

const GUARDED_FILES = /^(package\.json|bun\.lockb?|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|package-lock\.json|tsconfig.*\.json|eslint\.config\..*|\.eslintrc.*|\.prettierrc.*|prettier\.config\..*|biome\.jsonc?|\.gitlab-ci\.yml|\.npmrc|\.nvmrc|mise\.toml|\.tool-versions)$/;

function planGuarded(plan: Plan, found: Survey): void {
  const paths = object(plan.config, 'paths');
  if (paths.guarded !== undefined) return;
  const guarded = found.files.filter((path) => !path.includes('/') && GUARDED_FILES.test(path));
  if (found.files.some((path) => path.startsWith('.github/'))) guarded.push('.github/**');
  if (found.files.some((path) => /(^|\/)migrations\//.test(path))) guarded.push('**/migrations/**');
  if (found.files.some((path) => /(^|\/)\.env/.test(path))) guarded.push('.env*');
  if (guarded.length === 0) {
    plan.choices.push('List the paths a slice may never change without your consent in paths.guarded: the lockfile, CI, schema, migrations, auth and payment code.');
    return;
  }
  setMissing(plan, paths, 'guarded', guarded, 'paths.guarded');
  plan.choices.push('Review paths.guarded, the paths a slice may never change without your consent. Add the auth, payment and schema code if the repo has it.');
}

function planGate(plan: Plan, found: Survey): void {
  if (plan.config.gate !== undefined) return;
  const commands = object(object(plan.config, 'guardrails'), 'commands');
  const steps: Json[] = [{ check: 'cleanTree' }];
  for (const name of ['typecheck', 'lint', 'test'] as const) {
    const command = commands[name];
    if (Array.isArray(command)) steps.push({ name, run: command });
  }
  if (found.formatter === 'prettier') steps.push({ check: 'prettierChanged' });
  for (const check of ['suppressionsNotGrown', 'noDisabledChecks', 'testCountNotLower', 'noConfigChanges', 'commentsAdded', 'commitMessages', 'criteriaSpecs', 'reportWritten']) {
    steps.push({ check });
  }
  setMissing(plan, plan.config, 'gate', steps, 'gate');
  const runner = ['vitest', 'jest'].find((name) => found.manifest?.deps[name] !== undefined);
  if (runner) setMissing(plan, plan.config, 'testRunner', runner, 'testRunner');
  plan.choices.push('Review the drafted gate: its steps run on every check of a slice.');
}

function variantKeys(captures: Json | undefined): string[] {
  if (!Array.isArray(captures)) return [];
  const keys = new Set<string>();
  for (const entry of captures) {
    if (typeof entry === 'object' && entry !== null && !Array.isArray(entry)) {
      for (const key of Object.keys(entry)) keys.add(key);
    }
  }
  return [...keys];
}

// The in-app check asks two things no file in the repo answers: how a slice logs in, and how it
// switches each capture variant. Init lists both, so the person answers before the first slice.
function planApp(plan: Plan): void {
  const app = object(plan.config, 'app');
  if (app.login === undefined) {
    plan.choices.push(
      'Decide whether checking the app needs a login. If it does, set app.login to a command that prints the login state as one JSON object of strings ' +
        '(the stored values the app reads, such as a token). It logs in a test account, never your own. Keep the script and its credentials in the user config folder, never in the repo. ' +
        'If no screen needs a login, leave app.login unset.',
    );
  }
  if (app.howTo !== undefined) return;
  const keys = variantKeys(app.captures);
  if (keys.length > 0) {
    plan.choices.push(`Say in app.howTo how to switch each capture variant (${keys.join(', ')}): a settings control, a URL parameter or a stored preference.`);
  } else {
    plan.choices.push('List the variants each screen capture needs in app.captures, such as { "theme": "dark", "locale": "en" }, and say in app.howTo how to switch each one.');
  }
}

function readConfig(file: string): JsonObject {
  if (!isFile(file)) return {};
  const parsed = JSON.parse(readText(file)) as Json;
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${file} is not a JSON object`);
  }
  return parsed;
}

export function guardrailsInit(repo: string, options: { inRepo: boolean }): InitResult {
  const target = options.inRepo ? join(repo, CONFIG_DIR) : join(configHome(), 'projects', repoName(repo));
  const configFile = join(target, CONFIG_FILE);
  const found = survey(repo);
  const rules = repoRules(repo, found);
  const plan: Plan = { config: readConfig(configFile), added: [], drafts: [], choices: [] };
  planCommands(plan, found);
  planTesting(plan, found, rules);
  planPriorArt(plan, found, rules);
  planDecisionRules(plan, rules);
  planStack(plan, found, rules);
  planSuppressions(plan, found, rules);
  planGuarded(plan, found);
  planGate(plan, found);
  planApp(plan);
  const warnings = configCandidates(repo)
    .filter((candidate) => candidate !== configFile && isFile(candidate))
    .map((candidate) => `${candidate} exists and is read first, so the config written here does not apply until it is moved or removed.`);
  const result: InitResult = { target, configFile, added: plan.added, wrote: [], kept: [], read: found.read, choices: plan.choices, warnings };
  write(plan, result);
  return result;
}

// Sections the planning created but left empty stay out of the written config.
function pruneEmpty(value: JsonObject): void {
  for (const [key, child] of Object.entries(value)) {
    if (typeof child === 'object' && child !== null && !Array.isArray(child)) {
      pruneEmpty(child);
      if (Object.keys(child).length === 0) delete value[key];
    }
  }
}

function write(plan: Plan, result: InitResult): void {
  pruneEmpty(plan.config);
  mkdirSync(join(result.target, 'guardrails'), { recursive: true });
  for (const draft of plan.drafts) {
    const file = join(result.target, 'guardrails', draft.file);
    if (isFile(file)) {
      result.kept.push(file);
    } else {
      writeText(file, draft.text);
      result.wrote.push(file);
    }
  }
  if (plan.added.length > 0) {
    writeText(result.configFile, `${JSON.stringify(plan.config, null, 2)}\n`);
    result.wrote.unshift(result.configFile);
  }
}
