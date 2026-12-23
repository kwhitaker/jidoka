// The guardrails part of the config: pointers to the repo's own rules, the stack decision map,
// the four commands, the suppression baseline, the prior-art reminder, and the waivers.
import { isAbsolute, join } from 'node:path';

import { isFile, readText } from './files.ts';
import { ConfigError, isObject, optionalString, pathList, section, stringList, type Json, type JsonObject } from './json.ts';
import { PLUGIN_ROOT } from './paths.ts';

export const GUARDRAILS_DIR = join(PLUGIN_ROOT, 'guardrails');
export const GUARDRAIL_TEMPLATES = join(GUARDRAILS_DIR, 'templates');

// A team answers each of these in a drafted or templated file. A file that still holds one is
// not filled.
export const OPEN_MARKER = '{{?';

export const GENERIC = 'generic';

// A rule the repo may point at its own version of, or adopt as shipped.
export type RulePointer = typeof GENERIC | string[];

export const COMMAND_NAMES = ['typecheck', 'lint', 'test', 'format'] as const;
export type CommandName = (typeof COMMAND_NAMES)[number];

// The readiness items a waiver can name. The machine checks are not here: no reason makes a
// missing tool acceptable.
export const WAIVABLE = [...COMMAND_NAMES, 'suppressions', 'testing', 'testFacts', 'priorArt', 'stack', 'guarded', 'login', 'httpTests'] as const;
export type WaivableItem = (typeof WAIVABLE)[number];

export type Waiver = { item: WaivableItem; reason: string };

export type Guardrails = {
  testing?: RulePointer;
  testFacts?: string[];
  priorArt?: RulePointer;
  decisionRecords?: RulePointer;
  enforcement?: RulePointer;
  // Path prefix (no trailing slash, "" for the whole repo) to the records that cover it.
  stack: Record<string, string[]>;
  commands: Partial<Record<CommandName, string[]>>;
  suppressions?: string;
  reminder: { paths: string[]; exclude: string[]; lines: number };
  waivers: Waiver[];
};

// The generic file that stands in for each rule the repo does not point at.
export const GENERIC_RULES = {
  testing: 'testing.md',
  priorArt: 'prior-art.md',
  decisionRecords: 'decision-records.md',
  enforcement: 'enforcement.md',
} as const;

const CODE_FILES = ['*.ts', '*.tsx', '*.mts', '*.cts', '*.js', '*.jsx', '*.mjs', '*.cjs', '*.vue', '*.svelte'];
const DEFAULT_REMINDER_LINES = 150;

export function normalPrefix(path: string): string {
  const normal = path.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return normal === '.' ? '' : normal;
}

function rulePointer(value: Json | undefined, where: string): RulePointer | undefined {
  if (value === GENERIC) {
    return GENERIC;
  }
  return pathList(value, where);
}

function parseStack(raw: JsonObject): Record<string, string[]> {
  const stack: Record<string, string[]> = {};
  for (const [prefix, records] of Object.entries(section(raw, 'stack', 'guardrails.stack'))) {
    stack[normalPrefix(prefix)] = pathList(records, `guardrails.stack["${prefix}"]`) ?? [];
  }
  return stack;
}

function parseCommands(raw: JsonObject): Partial<Record<CommandName, string[]>> {
  const value = section(raw, 'commands', 'guardrails.commands');
  const commands: Partial<Record<CommandName, string[]>> = {};
  for (const key of Object.keys(value)) {
    const name = COMMAND_NAMES.find((known) => known === key);
    if (!name) {
      throw new ConfigError(`guardrails.commands.${key} is not one of: ${COMMAND_NAMES.join(', ')}`);
    }
    const command = stringList(value[key], `guardrails.commands.${key}`, []);
    if (command.length === 0) {
      throw new ConfigError(`guardrails.commands.${key} must name a command`);
    }
    commands[name] = command;
  }
  return commands;
}

function parseWaivers(value: Json | undefined): Waiver[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new ConfigError('guardrails.waivers must be a list of { "item", "reason" }');
  }
  return value.map((entry, index) => {
    const where = `guardrails.waivers[${index}]`;
    if (!isObject(entry)) {
      throw new ConfigError(`${where} must be an object with "item" and "reason"`);
    }
    const item = WAIVABLE.find((known) => known === entry.item);
    if (!item) {
      throw new ConfigError(`${where}.item must be one of: ${WAIVABLE.join(', ')}`);
    }
    const reason = optionalString(entry.reason, `${where}.reason`)?.trim() ?? '';
    if (reason === '') {
      throw new ConfigError(`${where} waives ${item} without a reason; every waiver needs one`);
    }
    return { item, reason };
  });
}

function parseReminder(raw: JsonObject, source: string, specSuffix: string[]): Guardrails['reminder'] {
  const value = section(raw, 'reminder', 'guardrails.reminder');
  const sourcePrefix = normalPrefix(source);
  const defaultPaths = sourcePrefix === '' ? CODE_FILES : CODE_FILES.map((name) => `${sourcePrefix}/**/${name}`);
  const lines = value.lines ?? DEFAULT_REMINDER_LINES;
  if (typeof lines !== 'number' || !Number.isInteger(lines) || lines < 1) {
    throw new ConfigError('guardrails.reminder.lines must be a whole number of 1 or more');
  }
  return {
    paths: stringList(value.paths, 'guardrails.reminder.paths', defaultPaths),
    exclude: stringList(value.exclude, 'guardrails.reminder.exclude', specSuffix.map((suffix) => `*${suffix}`)),
    lines,
  };
}

export function parseGuardrails(value: Json | undefined, paths: { source: string; specSuffix: string[] }): Guardrails {
  if (value !== undefined && !isObject(value)) {
    throw new ConfigError('guardrails must be an object');
  }
  const raw = value ?? {};
  const testFacts = raw.testFacts === GENERIC ? undefined : pathList(raw.testFacts, 'guardrails.testFacts');
  if (raw.testFacts === GENERIC) {
    throw new ConfigError('guardrails.testFacts has no generic version: test facts belong to the repo');
  }
  return {
    testing: rulePointer(raw.testing, 'guardrails.testing'),
    testFacts,
    priorArt: rulePointer(raw.priorArt, 'guardrails.priorArt'),
    decisionRecords: rulePointer(raw.decisionRecords, 'guardrails.decisionRecords'),
    enforcement: rulePointer(raw.enforcement, 'guardrails.enforcement'),
    stack: parseStack(raw),
    commands: parseCommands(raw),
    suppressions: optionalString(raw.suppressions, 'guardrails.suppressions'),
    reminder: parseReminder(raw, paths.source, paths.specSuffix),
    waivers: parseWaivers(raw.waivers),
  };
}

// Relative paths start at the repo root; "@config/" starts at the folder of the config file.
export function resolvePointer(path: string, repo: string, configDir: string): string {
  if (path.startsWith('@config/')) {
    return join(configDir, path.slice('@config/'.length));
  }
  return isAbsolute(path) ? path : join(repo, path);
}

export function waiverFor(guardrails: Guardrails, item: WaivableItem): Waiver | undefined {
  return guardrails.waivers.find((waiver) => waiver.item === item);
}

// What is wrong with one pointed-at file, or undefined when it is there and filled.
export function fileProblem(path: string, shown: string): string | undefined {
  if (!isFile(path)) {
    return `${shown} does not exist`;
  }
  const text = readText(path);
  if (text.trim() === '') {
    return `${shown} is empty`;
  }
  const open = text.split(OPEN_MARKER).length - 1;
  if (open > 0) {
    return `${shown} has ${open} unanswered ${open === 1 ? 'question' : 'questions'} (${OPEN_MARKER} markers)`;
  }
  return undefined;
}

export function pointerProblems(paths: string[], repo: string, configDir: string): string[] {
  return paths
    .map((path) => fileProblem(resolvePointer(path, repo, configDir), path))
    .filter((problem): problem is string => problem !== undefined);
}

// The paths a slice file lists under "## In scope": backticked paths, or else the first word of
// each line.
export function inScopePaths(sliceMarkdown: string): string[] {
  const match = /^## In scope[ \t]*\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(sliceMarkdown);
  const body = match?.[1] ?? '';
  const quoted = [...body.matchAll(/`([^`\s]+)`/g)].map((found) => found[1] ?? '');
  if (quoted.length > 0) {
    return quoted;
  }
  return body
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '').trim().split(/\s+/)[0] ?? '')
    .filter((word) => word !== '');
}

// The part of a scope path before its first glob character, as a prefix.
function scopePrefix(path: string): string {
  const literal = path.split(/[*?[{]/)[0] ?? '';
  return normalPrefix(literal);
}

function under(path: string, prefix: string): boolean {
  return prefix === '' || path === prefix || path.startsWith(`${prefix}/`);
}

// The stack records that cover one path: those of the longest mapped prefix that holds it.
export function recordsFor(path: string, stack: Record<string, string[]>): { prefix: string; records: string[] } | undefined {
  const target = scopePrefix(path);
  const prefixes = Object.keys(stack)
    .filter((prefix) => under(target, prefix))
    .sort((a, b) => b.length - a.length);
  const prefix = prefixes[0];
  return prefix === undefined ? undefined : { prefix, records: stack[prefix] ?? [] };
}

export function isSpecPath(path: string, specSuffix: string[]): boolean {
  return specSuffix.some((suffix) => path.endsWith(suffix));
}

export type SliceStack = {
  // In-scope paths that fall under no mapped prefix.
  uncovered: string[];
  // The records that cover the in-scope paths, in the order first met.
  records: string[];
  // Problems with those records (missing, empty, or not filled).
  problems: string[];
};

// The per-slice check: every in-scope path (spec files aside) falls under a stack record.
export function sliceStack(paths: string[], config: { guardrails: Guardrails; paths: { specSuffix: string[] } }, repo: string, configDir: string): SliceStack {
  const uncovered: string[] = [];
  const records: string[] = [];
  for (const path of paths) {
    if (isSpecPath(path, config.paths.specSuffix)) continue;
    const found = recordsFor(path, config.guardrails.stack);
    if (!found) {
      uncovered.push(path);
      continue;
    }
    for (const record of found.records) {
      if (!records.includes(record)) records.push(record);
    }
  }
  return { uncovered, records, problems: pointerProblems(records, repo, configDir) };
}
