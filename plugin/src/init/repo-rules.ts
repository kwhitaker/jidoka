// The guardrails a repo already has in its own words: testing and prior-art rules, decision
// records, and a suppression baseline.
import { join } from 'node:path';

import { readText } from '../files.ts';
import type { Survey } from './survey.ts';

export type RepoRules = {
  testing: string[];
  priorArt: string[];
  decisionDir: string | undefined;
  decisionReadme: string | undefined;
  records: { path: string; title: string; text: string }[];
  enforcement: string | undefined;
  suppressionBaseline: string | undefined;
};

const MAX_CANDIDATES = 4;
const DECISION_DIRS = ['adr', 'adrs', 'docs/adr', 'docs/adrs', 'docs/decisions', 'doc/adr', 'doc/decisions', 'decisions', 'architecture/decisions'];
const INSTRUCTION_FILES = ['CLAUDE.md', 'AGENTS.md', '.github/copilot-instructions.md', 'GEMINI.md'];
const RULE_FOLDERS = /^(\.claude\/skills\/|\.cursor\/rules\/|\.agents\/|docs\/|doc\/|\.github\/instructions\/)/;

function headings(text: string): string[] {
  return text
    .split('\n')
    .map((line) => /^#{1,3}\s+(.+)$/.exec(line)?.[1]?.trim() ?? '')
    .filter(Boolean);
}

// Plans, specs and notes describe one piece of work, not a standing rule, even when their names say
// "test".
const NOT_RULES = /(^|\/)(plans?|specs?|meetings?|notes|archive)\/|plan\.mdc?$/i;

function ruleFiles(files: string[], name: RegExp): string[] {
  return files
    .filter((path) => RULE_FOLDERS.test(path) && /\.(md|mdc)$/.test(path) && name.test(path) && !NOT_RULES.test(path))
    .sort();
}

function withHeading(repo: string, files: string[], heading: RegExp): string[] {
  return files.filter((file) => headings(readText(join(repo, file))).some((title) => heading.test(title)));
}

export function repoRules(repo: string, survey: Survey): RepoRules {
  const { files } = survey;
  const instructionFiles = INSTRUCTION_FILES.filter((file) => files.includes(file));
  const decisionDir = DECISION_DIRS.find((dir) => files.some((path) => path.startsWith(`${dir}/`) && path.endsWith('.md')));
  const inDecisionDir = decisionDir
    ? files.filter((path) => path.startsWith(`${decisionDir}/`) && path.endsWith('.md') && !path.slice(decisionDir.length + 1).includes('/'))
    : [];
  const decisionReadme = inDecisionDir.find((path) => /\/(README|index)\.md$/i.test(path));
  const records = inDecisionDir
    .filter((path) => path !== decisionReadme)
    .sort()
    .map((path) => {
      const text = readText(join(repo, path));
      return { path, title: headings(text)[0] ?? path, text };
    });
  return {
    testing: ruleFiles(files, /test/i),
    priorArt: [...withHeading(repo, instructionFiles, /prior[ -]art/i), ...ruleFiles(files, /prior[-_ ]?art/i)],
    decisionDir,
    decisionReadme,
    records,
    enforcement: records.find((record) => /enforc/i.test(record.title))?.path,
    suppressionBaseline: files.find((path) => /(^|\/)eslint(-[\w-]+)?-suppressions\.json$/.test(path)),
  };
}

// The records that may cover an area, best first: a record that names the folder, then those
// that name more of the packages it imports, as whole words.
export function candidateRecords(rules: RepoRules, area: string, imports: string[]): string[] {
  const folder = area.split('/').at(-1) ?? area;
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const folderPattern = new RegExp(`(^|[\\s\`'"(])${escape(folder)}/`, 'i');
  const scored = rules.records.map((record) => {
    const named = folderPattern.test(record.text) ? 1 : 0;
    const hits = imports.filter((name) => new RegExp(`(^|[^\\w@/-])${escape(name)}([^\\w/-]|$)`, 'i').test(record.text)).length;
    return { path: record.path, named, hits };
  });
  return scored
    .filter((entry) => entry.named + entry.hits > 0)
    .sort((a, b) => b.named - a.named || b.hits - a.hits || a.path.localeCompare(b.path))
    .slice(0, MAX_CANDIDATES)
    .map((entry) => entry.path);
}
