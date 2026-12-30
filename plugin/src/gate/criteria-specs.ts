import { join } from 'node:path';

import { NAME } from '../name.ts';
import { readLines, readText } from '../files.ts';
import { gitLines } from '../git.ts';

export type CriteriaOptions = {
  sliceMd: string;
  root: string;
  suffixes: string[];
  tddLog?: string;
  cwd: string;
};

type Row = { number: string; cell: string };
type Red = { path: string; title: string };

const PLACEHOLDER = /%[sdifjo#%]|\$\{[^}]*\}|\$[A-Za-z_][\w.]*/;
const QUOTED = /"([^"]+)"|“([^”]+)”/g;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function criteriaRows(path: string): Row[] {
  const rows: Row[] = [];
  let checkedCol: number | undefined;
  for (const raw of readText(path).split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('|')) {
      checkedCol = undefined;
      continue;
    }
    const cells = line
      .replace(/^\|+|\|+$/g, '')
      .split('|')
      .map((cell) => cell.trim());
    if (cells.includes('Checked by')) {
      checkedCol = cells.indexOf('Checked by');
      continue;
    }
    if (checkedCol === undefined || /^[-: ]*$/.test(cells.join(''))) {
      continue;
    }
    if (cells.length > checkedCol && /^\d+$/.test(cells[0] ?? '')) {
      rows.push({ number: cells[0] as string, cell: cells[checkedCol] as string });
    }
  }
  return rows;
}

function specFiles(options: CriteriaOptions): Map<string, string> {
  const files = new Map<string, string>();
  for (const path of gitLines(options.cwd, ['ls-files', '--', options.root])) {
    if (options.suffixes.some((suffix) => path.endsWith(suffix))) {
      files.set(path, readText(join(options.cwd, path)));
    }
  }
  return files;
}

function nameIn(text: string, name: string): boolean {
  const fragments = name
    .split(PLACEHOLDER)
    .map((fragment) => fragment.trim())
    .filter((fragment) => fragment.length >= 3);
  let position = 0;
  for (const fragment of fragments) {
    const found = text.indexOf(fragment, position);
    if (found < 0) {
      return false;
    }
    position = found + fragment.length;
  }
  return true;
}

function reds(path: string): Red[] {
  const found: Red[] = [];
  for (const line of readLines(path)) {
    const fields = line.split('\t');
    if (fields.length >= 4 && fields[0] === 'RED') {
      found.push({ path: fields[2] as string, title: fields[3] as string });
    }
  }
  return found;
}

export function nameMatches(title: string, name: string): boolean {
  const pattern = name.split(PLACEHOLDER).map(escapeRegExp).join('.*');
  return new RegExp(`^(?:${pattern})$`).test(title);
}

export function criteriaMisses(options: CriteriaOptions): string[] {
  const { root, suffixes } = options;
  const suffixText = suffixes.join(' or ');
  const redLines = options.tddLog === undefined ? undefined : reds(options.tddLog);
  const specs = specFiles(options);
  const longestFirst = [...suffixes].sort((a, b) => b.length - a.length);
  const namedFile = new RegExp(`[\\w.-]+(?:${longestFirst.map(escapeRegExp).join('|')})\\b`, 'g');
  const misses: string[] = [];

  for (const { number, cell } of criteriaRows(options.sliceMd)) {
    const named = cell.match(namedFile) ?? [];
    if (!cell.toLowerCase().includes('spec') && named.length === 0) {
      continue;
    }
    const targets: string[] = [];
    for (const name of named) {
      const matches = [...specs.keys()].filter((p) => p === name || p.endsWith(`/${name}`));
      if (matches.length === 0) {
        misses.push(`criterion ${number}: no spec file named ${name} under ${root}`);
      }
      targets.push(...matches);
    }
    const single = new Set(named).size === 1;
    const useTargets = single && targets.length > 0;
    const search = useTargets ? targets : [...specs.keys()];

    for (const match of cell.matchAll(QUOTED)) {
      const test = (match[1] ?? match[2] ?? '').replace(/`/g, '');
      if (!search.some((path) => nameIn(specs.get(path) ?? '', test))) {
        const where = useTargets ? targets[0] : `any ${suffixText} file`;
        misses.push(`criterion ${number}: no test "${test}" in ${where}`);
      } else if (redLines !== undefined) {
        const file = single ? named[0] : undefined;
        const recorded = redLines.some(
          (red) =>
            nameMatches(red.title, test) &&
            (file === undefined || red.path === file || red.path.endsWith(`/${file}`)),
        );
        if (!recorded) {
          const where = file ? ` in ${file}` : '';
          misses.push(`criterion ${number}: no \`${NAME} red\` line for "${test}"${where}`);
        }
      }
    }
  }
  return misses;
}
