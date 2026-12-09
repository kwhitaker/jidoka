// Refuses when a word from the scrub list appears anywhere in the repo: every blob and path in
// history, every commit message and author, and the working tree. The list holds the very names it
// guards, so it must never be committed. It comes from JIDOKA_SCRUB_LIST (the list's text, for CI)
// or from a file: JIDOKA_SCRUB_WORDS, else $XDG_CONFIG_HOME/jidoka/scrub-words.
//
// List format: one rule per line. A plain line matches as a case-insensitive substring. A line in
// slashes, as /\bfoo-\d+/, is a case-insensitive regular expression. Lines starting with # are
// comments. Hits print the rule's line number, never its text, because CI logs can be public.
//
// Exit codes: 0 clean, 1 hits, 2 the list is missing, empty, invalid or inside the repo.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';

type Rule = { line: number; pattern: RegExp };
type Hit = { where: string; rule: number };

const CONFIG_ERROR = 2;

function fail(message: string): never {
  console.error(`scrub: ${message}`);
  process.exit(CONFIG_ERROR);
}

function git(args: string[], input?: string): Buffer {
  return execFileSync('git', args, { input, maxBuffer: 1024 * 1024 * 1024 });
}

function listFilePath(): string {
  const fromEnv = process.env.JIDOKA_SCRUB_WORDS;
  if (fromEnv) {
    return resolve(fromEnv);
  }
  const configHome = process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config');
  return join(configHome, 'jidoka', 'scrub-words');
}

// Both paths must exist. Real paths, because git prints the repo root with links resolved
// (/private/var on macOS) and Windows can spell one folder in a short and a long form.
function isInside(root: string, path: string): boolean {
  const rel = relative(realpathSync.native(root), realpathSync.native(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function readListText(root: string): string {
  const inline = process.env.JIDOKA_SCRUB_LIST;
  if (inline !== undefined) {
    if (inline.trim() === '') {
      fail('JIDOKA_SCRUB_LIST is set but empty. In CI, set the SCRUB_WORDS secret.');
    }
    return inline;
  }
  const path = listFilePath();
  if (!existsSync(path)) {
    fail(`no scrub list at ${path}. Create it, or set JIDOKA_SCRUB_WORDS to its path.`);
  }
  if (isInside(root, path)) {
    fail(`the list at ${path} is inside the repo. Keep it outside, so it is never committed.`);
  }
  return readFileSync(path, 'utf8');
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseRules(text: string): Rule[] {
  const rules: Rule[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const entry = raw.trim();
    if (entry === '' || entry.startsWith('#')) {
      return;
    }
    const isRegExp = entry.length > 2 && entry.startsWith('/') && entry.endsWith('/');
    const source = isRegExp ? entry.slice(1, -1) : escapeRegExp(entry);
    try {
      rules.push({ line: index + 1, pattern: new RegExp(source, 'i') });
    } catch {
      fail(`rule on line ${index + 1} is not a valid regular expression.`);
    }
  });
  if (rules.length === 0) {
    fail('the scrub list has no rules.');
  }
  return rules;
}

function scanText(text: string, where: string, rules: Rule[], hits: Hit[]): void {
  const lines = text.split('\n');
  for (const rule of rules) {
    if (!rule.pattern.test(text)) {
      continue;
    }
    const lineIndex = lines.findIndex((line) => rule.pattern.test(line));
    const location = lineIndex >= 0 ? `${where}:${lineIndex + 1}` : where;
    hits.push({ where: location, rule: rule.line });
  }
}

function historyBlobs(): Map<string, string> {
  const blobPaths = new Map<string, string>();
  const listing = git(['rev-list', '--objects', '--all']).toString('utf8');
  const candidates = new Map<string, string>();
  for (const line of listing.split('\n')) {
    const space = line.indexOf(' ');
    if (space > 0) {
      candidates.set(line.slice(0, space), line.slice(space + 1));
    }
  }
  if (candidates.size === 0) {
    return blobPaths;
  }
  const types = git(['cat-file', '--batch-check'], [...candidates.keys()].join('\n') + '\n');
  for (const line of types.toString('utf8').split('\n')) {
    const [sha, type] = line.split(' ');
    const path = candidates.get(sha);
    if (type === 'blob' && path !== undefined) {
      blobPaths.set(sha, path);
    }
  }
  return blobPaths;
}

function scanHistory(rules: Rule[], hits: Hit[]): void {
  const blobs = historyBlobs();
  for (const path of new Set(blobs.values())) {
    scanText(path, `path in history "${path}"`, rules, hits);
  }
  if (blobs.size > 0) {
    const output = git(['cat-file', '--batch'], [...blobs.keys()].join('\n') + '\n');
    let offset = 0;
    while (offset < output.length) {
      const headerEnd = output.indexOf(0x0a, offset);
      const [sha, , size] = output.subarray(offset, headerEnd).toString('utf8').split(' ');
      const start = headerEnd + 1;
      const end = start + Number(size);
      const content = output.subarray(start, end).toString('latin1');
      scanText(content, `history ${blobs.get(sha)} (blob ${sha.slice(0, 10)})`, rules, hits);
      offset = end + 1;
    }
  }
  const hasCommits = git(['rev-list', '--all', '-n', '1']).toString('utf8').trim() !== '';
  if (!hasCommits) {
    return;
  }
  const log = git(['log', '--all', '--format=%H%x00%an%x00%ae%x00%cn%x00%ce%x00%B%x1e']);
  for (const record of log.toString('utf8').split('\x1e')) {
    const fields = record.replace(/^\n/, '').split('\x00');
    if (fields.length < 6) {
      continue;
    }
    scanText(fields.slice(1).join('\n'), `commit ${fields[0].slice(0, 10)}`, rules, hits);
  }
}

function scanWorkingTree(root: string, rules: Rule[], hits: Hit[]): void {
  const listing = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  for (const path of listing.toString('utf8').split('\0')) {
    if (path === '') {
      continue;
    }
    scanText(path, `path "${path}"`, rules, hits);
    const full = join(root, path);
    if (!existsSync(full) || !statSync(full).isFile()) {
      continue;
    }
    scanText(readFileSync(full).toString('latin1'), path, rules, hits);
  }
}

function main(): void {
  const root = git(['rev-parse', '--show-toplevel']).toString('utf8').trim();
  process.chdir(root);
  const rules = parseRules(readListText(root));
  const hits: Hit[] = [];
  scanWorkingTree(root, rules, hits);
  scanHistory(rules, hits);

  const unique = new Map(hits.map((hit) => [`${hit.where}#${hit.rule}`, hit]));
  if (unique.size === 0) {
    console.log(`scrub: clean (${rules.length} rules)`);
    return;
  }
  for (const hit of unique.values()) {
    console.error(`scrub: ${hit.where} matches rule on line ${hit.rule}`);
  }
  console.error(
    `scrub: ${unique.size} hit(s). Remove them. A hit in history needs the commit rewritten before a push.`,
  );
  process.exit(1);
}

main();
