// What `guardrails init` learns from a repo before it drafts anything: the manifest, the
// compiler, lint and formatter config, CI, the source areas and what each imports.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readText } from '../files.ts';
import { gitLines } from '../git.ts';
import { matchesAny } from '../glob.ts';
import { packageManager } from '../doctor/machine.ts';

export type Manifest = {
  scripts: Record<string, string>;
  // Dependencies and dev dependencies, name to version range.
  deps: Record<string, string>;
};

export type Survey = {
  repo: string;
  files: string[];
  manager: string | undefined;
  manifest: Manifest | undefined;
  read: string[];
  tsconfigs: string[];
  lintConfigs: string[];
  formatter: 'prettier' | 'biome' | undefined;
  ci: { file: string; runs: string[] }[];
  specSuffixes: string[];
  areas: string[];
  imports: Record<string, string[]>;
};

export const CODE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
const SPEC_SUFFIXES = ['.spec.ts', '.spec.tsx', '.test.ts', '.test.tsx', '.spec.js', '.spec.jsx', '.test.js', '.test.jsx', '.spec.mts', '.test.mts'];
const NOT_AREAS = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'e2e', 'test', 'tests', '__tests__', 'docs', 'doc', 'adr', 'scripts', 'tools', 'public', 'static', 'vendor']);
const WORKSPACE_FOLDERS = new Set(['packages', 'apps', 'libs', 'services', 'modules']);
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"./][^'"]*)['"]/gm;
const MAX_FILES_PER_AREA = 2000;

function readManifest(repo: string): Manifest | undefined {
  try {
    const raw = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { scripts: raw.scripts ?? {}, deps: { ...raw.devDependencies, ...raw.dependencies } };
  } catch {
    return undefined;
  }
}

function isCode(path: string): boolean {
  return CODE_EXTENSIONS.some((extension) => path.endsWith(extension));
}

function areaOf(path: string): string | undefined {
  const parts = path.split('/');
  if (parts.length < 2) return undefined;
  const [first = '', second = ''] = parts;
  if (first.startsWith('.') || NOT_AREAS.has(first)) return undefined;
  if (WORKSPACE_FOLDERS.has(first) && parts.length > 2) return `${first}/${second}`;
  return first;
}

// The package a bare import specifier names: "@scope/name" or "name".
export function packageOf(specifier: string): string {
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : (parts[0] ?? specifier);
}

function importsOf(repo: string, files: string[], deps: Record<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const file of files.slice(0, MAX_FILES_PER_AREA)) {
    for (const match of readText(join(repo, file)).matchAll(IMPORT)) {
      const name = packageOf(match[1] ?? '');
      if (Object.hasOwn(deps, name)) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

// The lines in CI files that run a command, so the report can show what CI already checks.
function ciRuns(repo: string, files: string[]): { file: string; runs: string[] }[] {
  const ciFiles = files.filter((path) => matchesAny(path, ['.github/workflows/*.yml', '.github/workflows/*.yaml', '.gitlab-ci.yml', '.circleci/config.yml', 'azure-pipelines.yml']));
  return ciFiles.map((file) => {
    const runs = readText(join(repo, file))
      .split('\n')
      .map((line) => /^\s*(?:-\s*)?run:\s*(.+)$/.exec(line)?.[1]?.trim() ?? '')
      .filter((run) => run !== '' && run !== '|' && run !== '>');
    return { file, runs };
  });
}

function formatterOf(files: string[], deps: Record<string, string>): Survey['formatter'] {
  if (Object.hasOwn(deps, 'prettier') || files.some((path) => /^\.prettierrc/.test(path) || /^prettier\.config\./.test(path))) {
    return 'prettier';
  }
  if (Object.hasOwn(deps, '@biomejs/biome') || files.includes('biome.json') || files.includes('biome.jsonc')) {
    return 'biome';
  }
  return undefined;
}

export function survey(repo: string): Survey {
  const files = gitLines(repo, ['ls-files']);
  const manifest = readManifest(repo);
  const deps = manifest?.deps ?? {};
  const rootFiles = files.filter((path) => !path.includes('/'));
  const tsconfigs = rootFiles.filter((path) => /^tsconfig.*\.json$/.test(path));
  const lintConfigs = rootFiles.filter((path) => /^(eslint\.config\.|\.eslintrc|biome\.jsonc?$|\.oxlintrc|oxlint\.json)/.test(path));
  const byArea = new Map<string, string[]>();
  for (const path of files.filter(isCode)) {
    const area = areaOf(path);
    if (area) byArea.set(area, [...(byArea.get(area) ?? []), path]);
  }
  const areas = [...byArea.keys()].sort();
  const imports: Record<string, string[]> = {};
  for (const area of areas) {
    imports[area] = importsOf(repo, byArea.get(area) ?? [], deps);
  }
  const ci = ciRuns(repo, files);
  return {
    repo,
    files,
    manager: packageManager(repo),
    manifest,
    read: [
      ...(manifest ? ['package.json'] : []),
      ...tsconfigs,
      ...lintConfigs,
      ...rootFiles.filter((path) => /^(\.prettierrc|prettier\.config\.)/.test(path)),
      ...(ci.length > 0 ? ci.map((entry) => `${entry.file} (runs: ${entry.runs.join('; ') || 'nothing'})`) : ['CI: no workflow files found']),
    ],
    tsconfigs,
    lintConfigs,
    formatter: formatterOf(rootFiles, deps),
    ci,
    specSuffixes: SPEC_SUFFIXES.filter((suffix) => files.some((path) => path.endsWith(suffix))),
    areas,
    imports,
  };
}

export function hasDep(survey: Survey, name: string): boolean {
  return survey.manifest !== undefined && Object.hasOwn(survey.manifest.deps, name);
}
