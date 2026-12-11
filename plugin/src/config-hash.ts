// The hash of the files that decide how a slice is judged and that no slice diff shows: the config
// file, the gate and test runner modules, and each guardrail file outside the repo. `doctor`
// records it, `new` and `start` compare with that record, and the gate refuses when it changed
// after the slice started. Guardrail files inside the repo are not in it: a change to them is in
// the slice diff, and a base that moves must not force a new `doctor` run.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

import type { LoadedConfig } from './config.ts';
import { readText, writeText } from './files.ts';
import { GENERIC, type RulePointer } from './guardrails.ts';
import { NAME } from './name.ts';

export type ConfigHash = {
  hash: string;
  // One `label<TAB>sha256` line per file, sorted. "missing" stands for a file that is not there.
  files: string[];
};

type HashedFile = { label: string; path: string };

const MISSING = 'missing';

function fromConfigDir(path: string, configDir: string): string {
  return isAbsolute(path) ? path : join(configDir, path);
}

// A pointer the slice diff cannot show: one in the config folder, or an absolute path.
function outsidePointer(path: string, configDir: string): HashedFile | undefined {
  if (path.startsWith('@config/')) {
    return { label: path, path: join(configDir, path.slice('@config/'.length)) };
  }
  return isAbsolute(path) ? { label: path, path } : undefined;
}

function pointerFiles(pointer: RulePointer | undefined, configDir: string): HashedFile[] {
  if (pointer === undefined || pointer === GENERIC) {
    return [];
  }
  return pointer.map((path) => outsidePointer(path, configDir)).filter((found): found is HashedFile => found !== undefined);
}

export function hashedFiles(loaded: LoadedConfig): HashedFile[] {
  const { config, dir, file } = loaded;
  const files: HashedFile[] = [{ label: 'config', path: file }];
  for (const [name, spec] of Object.entries(config.gates)) {
    if (typeof spec === 'string') {
      files.push({ label: `gate ${name}: ${spec}`, path: fromConfigDir(spec, dir) });
    }
  }
  for (const spec of [config.testRunner, ...config.testRunners.map((entry) => entry.runner)]) {
    if (typeof spec === 'object') {
      files.push({ label: `test runner: ${spec.module}`, path: fromConfigDir(spec.module, dir) });
    }
  }
  const { guardrails } = config;
  const pointers: (RulePointer | undefined)[] = [
    guardrails.testing,
    guardrails.testFacts,
    guardrails.priorArt,
    guardrails.decisionRecords,
    guardrails.enforcement,
    ...Object.values(guardrails.stack),
  ];
  for (const pointer of pointers) {
    files.push(...pointerFiles(pointer, dir));
  }
  const unique = new Map<string, HashedFile>();
  for (const entry of files) {
    if (!unique.has(entry.label)) {
      unique.set(entry.label, entry);
    }
  }
  return [...unique.values()];
}

function fileHash(path: string): string {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return MISSING;
  }
}

export function configHash(loaded: LoadedConfig): ConfigHash {
  const files = hashedFiles(loaded)
    .map((entry) => `${entry.label}\t${fileHash(entry.path)}`)
    .sort();
  return { hash: createHash('sha256').update(files.join('\n'), 'utf8').digest('hex'), files };
}

// The labels of the files that differ between two hashes: changed, added or removed.
export function changedFiles(before: string[], after: string[]): string[] {
  const parse = (lines: string[]): Map<string, string> =>
    new Map(lines.map((line) => [line.split('\t')[0] ?? '', line.split('\t')[1] ?? '']));
  const old = parse(before);
  const now = parse(after);
  const labels = [...new Set([...old.keys(), ...now.keys()])].sort();
  return labels.filter((label) => old.get(label) !== now.get(label));
}

export function parseConfigHash(text: string): ConfigHash | undefined {
  try {
    const value = JSON.parse(text) as Partial<ConfigHash>;
    if (typeof value.hash === 'string' && Array.isArray(value.files) && value.files.every((line) => typeof line === 'string')) {
      return { hash: value.hash, files: value.files };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

// The slice's own copy: the hash the gate compares with. `new` writes it, and only the person's
// `allow --config` changes it.
export const FREEZE_FILE = 'config-freeze.json';

export function readFreeze(sliceDir: string): ConfigHash | undefined {
  return parseConfigHash(readText(join(sliceDir, FREEZE_FILE)));
}

export function writeFreeze(sliceDir: string, hash: ConfigHash): void {
  writeText(join(sliceDir, FREEZE_FILE), `${JSON.stringify(hash, null, 2)}\n`);
}

// Why the gate must not run on this config, one line each, or none when the slice recorded it.
export function freezeProblem(sliceDir: string, current: ConfigHash): string[] {
  const frozen = readFreeze(sliceDir);
  if (!frozen) {
    return [`The slice has no record of its config. The person runs '${NAME} allow --config' in the worktree to record it.`];
  }
  if (frozen.hash === current.hash) {
    return [];
  }
  return [
    'These files changed after the slice started:',
    ...changedFiles(frozen.files, current.files).map((label) => `  ${label}`),
    'A slice must not change the config, the gate or the guardrails that judge it.',
    `If the person changed them, the person runs '${NAME} allow --config' in the worktree.`,
    `If this session changed them, undo the change, or run '${NAME} block' and ask the person.`,
  ];
}
