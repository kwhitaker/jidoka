import { readdirSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

import { isFile, readText } from '../files.ts';
import { git } from '../git.ts';

const MIN_DECLARATIONS = 3;
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', '.angular']);
const LAYOUT =
  /^(display|flex(-[a-z]+)?|grid(-[a-z]+)?|align-[a-z]+|justify-[a-z]+|place-[a-z]+|gap|row-gap|column-gap)$/;
const DECLARATION = /([a-z-]+)\s*:\s*([^;{}]+);/g;

export type DuplicateStyleOptions = {
  root: string;
  base: string;
  files: string[];
  cwd: string;
  extensions?: string[];
};

type Rule = { selector: string; body: string[] };

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

// git refuses a backslash in `<ref>:<path>`, so every path goes through here.
function gitPath(path: string): string {
  return normalize(path).split(sep).join('/');
}

function textAtBase(cwd: string, base: string, path: string): string {
  const shown = git(cwd, ['show', `${base}:${path}`]);
  return shown.status === 0 ? shown.stdout : '';
}

function rulesIn(text: string): Rule[] {
  const rules: Rule[] = [];
  for (const match of stripComments(text).matchAll(/([^{};]*)\{([^{}]*)\}/g)) {
    const selector = (match[1] ?? '').split(/\s+/).filter(Boolean).join(' ');
    const body = [...(match[2] ?? '').matchAll(DECLARATION)]
      .map(([, name = '', value = '']) => `${name}: ${value.split(/\s+/).filter(Boolean).join(' ')};`)
      .sort();
    if (body.length < MIN_DECLARATIONS) {
      continue;
    }
    if (body.every((declaration) => LAYOUT.test(declaration.split(':')[0] ?? ''))) {
      continue;
    }
    rules.push({ selector, body });
  }
  return rules;
}

function styleFiles(cwd: string, folder: string, extensions: string[]): string[] {
  const found: string[] = [];
  let entries;
  try {
    entries = readdirSync(join(cwd, folder), { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = folder === '.' ? entry.name : `${folder}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_FOLDERS.has(entry.name)) {
        found.push(...styleFiles(cwd, path, extensions));
      }
    } else if (extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push(path);
    }
  }
  return found;
}

export function duplicatedStyles(options: DuplicateStyleOptions): string[] {
  const { base, cwd } = options;
  const extensions = options.extensions ?? ['.scss', '.css', '.less'];
  const root = gitPath(options.root);

  const index = new Map<string, { path: string; selector: string }[]>();
  for (const path of styleFiles(cwd, root, extensions)) {
    for (const rule of rulesIn(readText(join(cwd, path)))) {
      const key = rule.body.join('\n');
      const owners = index.get(key) ?? [];
      owners.push({ path, selector: rule.selector });
      index.set(key, owners);
    }
  }

  const repeated = new Set<string>();
  for (const file of options.files.map(gitPath)) {
    if (!extensions.some((extension) => file.endsWith(extension)) || !isFile(join(cwd, file))) {
      continue;
    }
    const before = new Set(rulesIn(textAtBase(cwd, base, file)).map((rule) => rule.body.join('\n')));
    for (const rule of rulesIn(readText(join(cwd, file)))) {
      const key = rule.body.join('\n');
      const paths = new Set((index.get(key) ?? []).map((owner) => owner.path));
      if (!before.has(key) && paths.size > 1) {
        repeated.add(key);
      }
    }
  }

  return [...repeated].sort().map((key) => {
    const lines = ['Same rule body in:'];
    for (const owner of index.get(key) ?? []) {
      lines.push(`  ${owner.path}: ${owner.selector}`);
    }
    lines.push(`  ${key.split('\n').join(' ')}`);
    return lines.join('\n');
  });
}
