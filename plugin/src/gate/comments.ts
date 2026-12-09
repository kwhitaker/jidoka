import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { isFile, readText } from '../files.ts';
import { gitLines, gitOut } from '../git.ts';

export type CommentOptions = {
  base: string;
  cwd: string;
  typescript?: string;
  keyPattern?: string;
};

type Range = { pos: number; end: number };
type TsNode = {
  getFullStart(): number;
  getEnd(): number;
  forEachChild(visit: (node: TsNode) => unknown): unknown;
};
type TsSource = TsNode & { endOfFileToken: TsNode };
type TsModule = {
  ScriptTarget: { Latest: number };
  createSourceFile(file: string, text: string, target: number, setParents: boolean): TsSource;
  getLeadingCommentRanges(text: string, pos: number): Range[] | undefined;
  getTrailingCommentRanges(text: string, pos: number): Range[] | undefined;
};

type Comment = { start: number; end: number; raw: string };

const EXCLUDED =
  /(^|\/)(node_modules|dist|build|generated)\/|(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$|\.lock$|\.min\./;
const DIRECTIVE =
  /eslint-(disable|enable)|@ts-(expect-error|ignore|nocheck|check)|prettier-ignore|istanbul ignore|c8 ignore|stylelint-(disable|enable)|sourceMappingURL|@vitest-environment|@jest-environment|@__PURE__|#__PURE__|@vite-ignore|\/\/\/\s*<reference/;
const GENERIC_REFERENCE =
  /\b(PR|pull request|issue|ticket) ?#?\d+|\b(per|after|from|in) (the )?(code |PR )?review\b|\bas requested\b/i;
const DIVIDER = /^[\s/*<!#-]*[-=*#~_]{8,}/;
const CODE =
  /^\s*(const |let |var |if\s*\(|for\s*\(|while\s*\(|return\b|import |export |await |this\.\w|console\.|@if\b|@for\b|<\/?[a-zA-Z][\w-]*[\s>])/;
const CODE_END = /[;{}),>]\s*$/;
const SCRIPT_EXTENSIONS = ['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'];
const STYLE_EXTENSIONS = ['scss', 'css', 'less'];

function loadTypescript(cwd: string, path: string | undefined): TsModule | undefined {
  if (!path) {
    return undefined;
  }
  try {
    return createRequire(import.meta.url)(resolve(cwd, path)) as TsModule;
  } catch {
    return undefined;
  }
}

function addedLines(cwd: string, base: string, file: string): Set<number> {
  const lines = new Set<number>();
  const diff = gitOut(cwd, ['diff', '-U0', base, 'HEAD', '--', file]);
  for (const match of diff.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(match[1]);
    const count = match[2] === undefined ? 1 : Number(match[2]);
    for (let i = 0; i < count; i += 1) {
      lines.add(start + i);
    }
  }
  return lines;
}

function lineOf(text: string, pos: number): number {
  return text.slice(0, pos).split('\n').length;
}

function exactComments(ts: TsModule, file: string, text: string): Comment[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const seen = new Map<number, Range>();
  const add = (ranges: Range[] | undefined): void => {
    for (const range of ranges ?? []) {
      seen.set(range.pos, range);
    }
  };
  const visit = (node: TsNode): void => {
    add(ts.getLeadingCommentRanges(text, node.getFullStart()));
    add(ts.getTrailingCommentRanges(text, node.getEnd()));
    node.forEachChild(visit);
  };
  visit(source);
  add(ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()));
  return [...seen.values()].map((range) => ({
    start: lineOf(text, range.pos),
    end: lineOf(text, range.end),
    raw: text.slice(range.pos, range.end),
  }));
}

function scannedComments(text: string, patterns: RegExp[]): Comment[] {
  const found: Comment[] = [];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const raw = match[1] ?? match[0];
      const pos = (match.index ?? 0) + (match[1] ? match[0].indexOf(match[1]) : 0);
      found.push({ start: lineOf(text, pos), end: lineOf(text, pos + raw.length), raw });
    }
  }
  return found;
}

function commentsIn(ts: TsModule | undefined, file: string, text: string): Comment[] {
  const extension = file.split('.').pop() ?? '';
  const scanners = [/\/\*[\s\S]*?\*\//g, /^\s*(\/\/.*)$/gm];
  if (SCRIPT_EXTENSIONS.includes(extension)) {
    return ts ? exactComments(ts, file, text) : scannedComments(text, scanners);
  }
  if (extension === 'html') {
    return scannedComments(text, [/<!--[\s\S]*?-->/g]);
  }
  if (STYLE_EXTENSIONS.includes(extension)) {
    return scannedComments(text, scanners);
  }
  return [];
}

function verdict(raw: string, keyPattern: RegExp | undefined): string | undefined {
  const body = raw.replace(/^\s*(\/\/+|\/\*+|<!--)/, '').replace(/(\*\/|-->)\s*$/, '');
  if (GENERIC_REFERENCE.test(body) || keyPattern?.test(body)) {
    return 'names an issue, a PR, or a review';
  }
  if (DIVIDER.test(raw)) {
    return 'divider or banner';
  }
  const lines = body.split('\n').map((line) => line.replace(/^\s*\*?\s?/, ''));
  const codeLines = lines.filter((line) => CODE.test(line) && CODE_END.test(line));
  const filled = lines.filter((line) => line.trim()).length;
  if (codeLines.length > 0 && codeLines.length >= filled / 2) {
    return 'commented-out code';
  }
  return undefined;
}

function compileKey(pattern: string | undefined): RegExp | undefined {
  if (!pattern) {
    return undefined;
  }
  try {
    return new RegExp(pattern);
  } catch {
    return undefined;
  }
}

export async function listAddedComments(options: CommentOptions): Promise<string[]> {
  const { base, cwd } = options;
  const ts = loadTypescript(cwd, options.typescript);
  const keyPattern = compileKey(options.keyPattern);
  const files = gitLines(cwd, ['diff', '--name-only', '--diff-filter=AM', base, 'HEAD']);
  const output: string[] = [];

  for (const file of files) {
    const path = resolve(cwd, file);
    if (EXCLUDED.test(file) || !isFile(path)) {
      continue;
    }
    const added = addedLines(cwd, base, file);
    if (added.size === 0) {
      continue;
    }
    for (const comment of commentsIn(ts, file, readText(path))) {
      let touched = false;
      for (let line = comment.start; line <= comment.end; line += 1) {
        touched ||= added.has(line);
      }
      if (!touched || DIRECTIVE.test(comment.raw)) {
        continue;
      }
      const shown = comment.raw.replace(/\s+/g, ' ').slice(0, 180);
      const reason = verdict(comment.raw, keyPattern);
      output.push(
        reason
          ? `BAD  ${reason} | ${file}:${comment.start}: ${shown}`
          : `OK   ${file}:${comment.start}: ${shown}`,
      );
    }
  }
  return output;
}
