// `rules` and `config`: what the skill reads about the repo it works in, so its text can stay the
// same for every repo and tool.
import { join } from 'node:path';

import { ConfigError, loadConfig, repoName, type LoadedConfig, type Models } from '../config.ts';
import { topLevel } from '../git.ts';
import { GENERIC, GENERIC_RULES, GUARDRAILS_DIR, recordsFor, resolvePointer, type RulePointer } from '../guardrails.ts';
import { NAME } from '../name.ts';
import { configHome } from '../paths.ts';
import { loadSettings, resolvedSkills, resolvedTiers, type Settings } from '../settings.ts';
import { fail, say } from './common.ts';

function loaded(): { repo: string; project: LoadedConfig } {
  const repo = topLevel(process.cwd());
  if (!repo) {
    fail(`${process.cwd()} is not inside a git checkout`);
  }
  try {
    return { repo, project: loadConfig(repo) };
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
}

function settings(): Settings {
  try {
    return loadSettings();
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
}

type RuleKey = keyof typeof GENERIC_RULES;

function ruleFiles(key: RuleKey, pointer: RulePointer | undefined, repo: string, configDir: string): string[] {
  if (pointer === undefined || pointer === GENERIC) {
    return [join(GUARDRAILS_DIR, GENERIC_RULES[key])];
  }
  return pointer.map((path) => resolvePointer(path, repo, configDir));
}

export function rules(args: string[]): void {
  const forPaths: string[] = [];
  let collecting = false;
  for (const arg of args) {
    if (arg === '--for') {
      collecting = true;
    } else if (collecting) {
      forPaths.push(arg);
    } else {
      fail(`usage: ${NAME} rules [--for <path>...]`);
    }
  }
  if (collecting && forPaths.length === 0) {
    fail(`usage: ${NAME} rules [--for <path>...]`);
  }
  const { repo, project } = loaded();
  const { guardrails } = project.config;
  const lines: string[] = [];
  const add = (label: string, files: string[]): void => {
    for (const path of files) lines.push(`${label}\t${path}`);
  };
  add('testing', ruleFiles('testing', guardrails.testing, repo, project.dir));
  add('testFacts', (guardrails.testFacts ?? []).map((path) => resolvePointer(path, repo, project.dir)));
  add('priorArt', ruleFiles('priorArt', guardrails.priorArt, repo, project.dir));
  add('decisionRecords', ruleFiles('decisionRecords', guardrails.decisionRecords, repo, project.dir));
  add('enforcement', ruleFiles('enforcement', guardrails.enforcement, repo, project.dir));
  const prefixes = new Set<string>();
  const uncovered: string[] = [];
  if (collecting) {
    for (const path of forPaths) {
      const found = recordsFor(path, guardrails.stack);
      if (found) prefixes.add(found.prefix);
      else uncovered.push(path);
    }
  } else {
    for (const prefix of Object.keys(guardrails.stack)) prefixes.add(prefix);
  }
  for (const prefix of prefixes) {
    add(`stack ${prefix === '' ? '.' : prefix}`, (guardrails.stack[prefix] ?? []).map((path) => resolvePointer(path, repo, project.dir)));
  }
  for (const path of uncovered) {
    lines.push(`no stack record\t${path}`);
  }
  say(lines.join('\n'));
}

function allTiers(project: LoadedConfig, user: Settings): Models {
  const tools = new Set([...Object.keys(user.models), ...Object.keys(project.config.models)]);
  const models: Models = {};
  for (const tool of tools) {
    models[tool] = resolvedTiers(tool, project.config, user);
  }
  return models;
}

export function config(args: string[]): void {
  if (args.length > 0) {
    fail(`usage: ${NAME} config`);
  }
  const { repo, project } = loaded();
  const user = settings();
  const { config: c } = project;
  const view = {
    configFile: project.file,
    // Where a slice keeps what must stay out of the repo, such as a login script.
    userConfigDir: join(configHome(), 'projects', repoName(repo)),
    tracker: c.tracker,
    commits: c.commits,
    workspace: c.workspace,
    setup: c.setup,
    gates: c.gates,
    app: c.app,
    skills: resolvedSkills(c, user),
    models: allTiers(project, user),
    paths: { scope: c.paths.scope, guarded: c.paths.guarded },
    waivers: c.guardrails.waivers,
  };
  // JSON writes a RegExp as {}, which would hide the pattern.
  say(JSON.stringify(view, (_key, value: unknown) => (value instanceof RegExp ? value.source : value), 2));
}
