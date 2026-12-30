import { nameMatches } from './gate/criteria-specs.ts';
import { sha256 } from './files.ts';

// The first string argument of an it() or test() call, or of the `])(` that ends a table of cases.
const TITLE =
  /(?:\b(?:it|test)(?:\.\w+)*[ \t]*(?:\([^\n]*?\)[ \t]*)?\(|^[ \t]*[\])}`]+[ \t]*\()\s*(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/gm;
const TEST_CALL = /^\s*(?:it|test)\b/;
const CLOSER = /^\s*[})\]]/;

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

function backticks(line: string): number {
  return line.replace(/\\./g, '').split('`').length - 1;
}

// The lines of one test, found by indentation: the plugin cannot count on a parser in the repo.
// Lines inside a template string can have any indent, so they never end the block.
function blockAt(lines: string[], titleLine: number): string[] {
  let start = titleLine;
  const titleIndent = indentOf(lines[titleLine] ?? '');
  for (let i = titleLine; i >= 0; i -= 1) {
    const line = lines[i] ?? '';
    if (TEST_CALL.test(line) && indentOf(line) <= titleIndent) {
      start = i;
      break;
    }
  }
  const indent = indentOf(lines[start] ?? '');
  let ticks = 0;
  for (let i = start; i <= titleLine; i += 1) ticks += backticks(lines[i] ?? '');
  let end = titleLine + 1;
  for (; end < lines.length; end += 1) {
    const line = lines[end] ?? '';
    if (ticks % 2 === 0 && line.trim() !== '' && indentOf(line) <= indent) {
      if (indentOf(line) === indent && CLOSER.test(line)) end += 1;
      break;
    }
    ticks += backticks(line);
  }
  return lines.slice(start, end);
}

// A formatter may wrap a line, change quotes, or add a comma or a semicolon. The comment review may
// delete a comment line. Neither changes what the test checks.
function normalise(block: string[]): string {
  return block
    .filter((line) => !/^\s*(\/\/|\/\*.*\*\/\s*$)/.test(line))
    .join('')
    .replace(/[\s;]/g, '')
    .replace(/["`]/g, "'")
    .replace(/,(?=[)\]}])/g, '');
}

// The fingerprint of the test that ran as `title`, or undefined when its source cannot be found,
// for example when the title is a variable.
export function testFingerprint(text: string, title: string): string | undefined {
  const source = text.replace(/\r\n/g, '\n');
  const found = [...source.matchAll(TITLE)].map((match) => ({
    name: (match[2] ?? '').replace(/\\(['"`\\])/g, '$1'),
    line: source.slice(0, match.index + match[0].length).split('\n').length - 1,
  }));
  const exact = found.filter(({ name }) => name === title);
  const matches = exact.length > 0 ? exact : found.filter(({ name }) => nameMatches(title, name));
  const [only] = matches;
  if (!only || matches.length > 1) {
    return undefined;
  }
  return sha256(normalise(blockAt(source.split('\n'), only.line))).slice(0, 16);
}
