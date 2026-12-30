import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { NAME } from '../name.ts';
import { isDir, isFile, readLines, readText, writeText } from '../files.ts';
import { git, gitLines } from '../git.ts';
import { isAllowed, matchesAny } from '../glob.ts';
import { subjectPrefix } from '../issue-key.ts';
import { againLines } from '../red.ts';
import { spawnSpec } from '../procs.ts';
import { packageExec } from '../runners.ts';
import type { CheckResult, GateLibrary, GateSlice } from './api.ts';
import { listAddedComments } from './comments.ts';
import { evidenceMisses } from './criteria-evidence.ts';
import { criteriaMisses } from './criteria-specs.ts';
import { duplicatedStyles } from './duplicate-styles.ts';
import { changedSinceRed } from './frozen-tests.ts';
import { httpTestMisses, httpTestsRequired } from './http-tests.ts';
import { sameJson } from './json-same.ts';

const DISABLING =
  /\.skip\(|(^|[^A-Za-z0-9_.])(xit|xdescribe|fit|fdescribe)\(|\.only\(|eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck/;
const TEST_LINE = /^\s*(it|test)(\.each)?[(`]/;
const STYLE_EXTENSIONS = ['.scss', '.css', '.less'];

function pass(...lines: string[]): CheckResult {
  return { passed: true, lines };
}

function fail(...lines: string[]): CheckResult {
  return { passed: false, lines };
}

function underRoot(path: string, root: string): boolean {
  const folder = root.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return folder === '' || folder === '.' || path.startsWith(`${folder}/`);
}

function hasExtension(path: string, extensions: string[]): boolean {
  return extensions.some((extension) => path.endsWith(extension));
}

function toLines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .filter((line) => line !== '');
}

function runTool(cwd: string, command: string[]): CheckResult {
  const spec = spawnSpec(command);
  const result = spawnSync(spec.file, spec.args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error) {
    return fail(`cannot run ${command[0] ?? ''}: ${result.error.message}`);
  }
  const lines = [...toLines(result.stdout ?? ''), ...toLines(result.stderr ?? '')];
  return { passed: result.status === 0, lines };
}

function sumCounts(value: unknown): number {
  if (Array.isArray(value)) {
    return value.reduce<number>((sum, item) => sum + sumCounts(item), 0);
  }
  if (typeof value === 'object' && value !== null) {
    let sum = 0;
    for (const [key, item] of Object.entries(value)) {
      sum += key === 'count' && typeof item === 'number' ? item : sumCounts(item);
    }
    return sum;
  }
  return 0;
}

function suppressionCount(json: string): number {
  try {
    return sumCounts(JSON.parse(json));
  } catch {
    return 0;
  }
}

export function createLibrary(slice: GateSlice): GateLibrary {
  const { worktree, mergeBase, config } = slice;

  const changedFiles = (): string[] =>
    slice.changed.filter((path) => isFile(join(worktree, path)));

  const changedStyles = (root: string): string[] =>
    changedFiles().filter((path) => underRoot(path, root) && hasExtension(path, STYLE_EXTENSIONS));

  const countTests = (commit: string, matches: (path: string) => boolean): number => {
    let count = 0;
    for (const path of gitLines(worktree, ['ls-tree', '-r', '--name-only', commit])) {
      if (!matches(path)) {
        continue;
      }
      const shown = git(worktree, ['show', `${commit}:${path}`]);
      count += shown.stdout.split('\n').filter((line) => TEST_LINE.test(line)).length;
    }
    return count;
  };

  const commitProblems = (sha: string, prefix: string | undefined): string[] => {
    const short = sha.slice(0, 10);
    const problems: string[] = [];
    const subject = git(worktree, ['log', '-1', '--format=%s', sha]).stdout.trim();
    const message = git(worktree, ['log', '-1', '--format=%B', sha]).stdout.split('\n');
    const body = git(worktree, ['log', '-1', '--format=%b', sha]).stdout.split('\n');
    const bodyLines = body.filter((line) => /\S/.test(line));
    if (prefix !== undefined && !subject.startsWith(prefix)) {
      problems.push(`${short}: the subject must start with '${prefix}' (it is: ${subject})`);
    }
    const pattern = config.commits.subjectPattern;
    if (pattern !== undefined && !new RegExp(pattern).test(subject)) {
      problems.push(`${short}: the subject must match /${pattern}/ (it is: ${subject})`);
    }
    if (message.length >= 2 && /\S/.test(message[1] ?? '')) {
      problems.push(`${short}: line 2 must be blank; the body runs into the subject`);
    }
    if (bodyLines.length > config.commits.maxBodyLines) {
      problems.push(
        `${short}: the body has ${bodyLines.length} lines; the limit is ${config.commits.maxBodyLines}`,
      );
    }
    if (!config.commits.bullets && body.some((line) => /^\s*[-*] /.test(line))) {
      problems.push(`${short}: the body has a bullet list`);
    }
    return problems;
  };

  const hasStylelintConfig = (): boolean => {
    try {
      return readdirSync(worktree).some(
        (name) => /^stylelint\.config\./.test(name) || name.startsWith('.stylelintrc'),
      );
    } catch {
      return false;
    }
  };

  return {
    cleanTree() {
      const dirty = gitLines(worktree, ['status', '--porcelain']);
      if (dirty.length === 0) {
        return pass();
      }
      return fail('Commit the work on the slice branch before stopping. Uncommitted:', ...dirty);
    },

    noDisabledChecks(paths = [config.paths.source]) {
      const diff = git(worktree, ['diff', mergeBase, 'HEAD', '--', ...paths]).stdout;
      const hits = toLines(diff).filter((line) => /^\+[^+]/.test(line) && DISABLING.test(line));
      if (hits.length === 0) {
        return pass();
      }
      return fail('The diff adds lines that skip a test, focus a test, or silence a check:', ...hits);
    },

    testCountNotLower(globs) {
      const matches = (path: string): boolean =>
        globs
          ? matchesAny(path, globs)
          : underRoot(path, config.paths.source) && hasExtension(path, config.paths.specSuffix);
      const before = countTests(mergeBase, matches);
      const after = countTests('HEAD', matches);
      const summary = `test cases at base: ${before}, now: ${after}`;
      return after >= before
        ? pass(summary)
        : fail(summary, 'Tests were removed. Put them back, or replace them with tests that check the same behaviour.');
    },

    suppressionsNotGrown() {
      const lines: string[] = [];
      let grown = false;
      const named = config.guardrails.suppressions;
      const found = gitLines(worktree, ['ls-files', '*eslint-suppressions.json', '*eslint-*-suppressions.json']);
      for (const file of [...new Set([...(named ? [named] : []), ...found])]) {
        const before = suppressionCount(git(worktree, ['show', `${mergeBase}:${file}`]).stdout);
        const after = suppressionCount(readText(join(worktree, file)));
        lines.push(`${file}: suppressions at base ${before}, now ${after}`);
        grown ||= after > before;
      }
      if (grown) {
        lines.push('Fix the lint violations. Do not add them to the suppression baseline.');
      }
      return { passed: !grown, lines };
    },

    commitMessages() {
      const prefix = subjectPrefix(config, slice.id);
      const shas = gitLines(worktree, ['rev-list', '--first-parent', '--no-merges', `${mergeBase}..HEAD`]);
      const problems = shas.flatMap((sha) => commitProblems(sha, prefix));
      if (problems.length === 0) {
        return pass();
      }
      return fail(...problems, 'Reword these commits, then run the gate again.');
    },

    noConfigChanges(globs = config.paths.guarded) {
      const allowed = new Set(readLines(join(slice.dir, 'allowed-config')));
      const deleted = gitLines(worktree, ['diff', '--name-only', '--diff-filter=D', mergeBase, 'HEAD']);
      const guarded = [...new Set([...slice.changed, ...deleted])].filter(
        (path) => !isAllowed(path, allowed) && matchesAny(path, globs),
      );
      const reordered = guarded.filter((path) => sameJson(worktree, mergeBase, path));
      const hits = guarded.filter((path) => !reordered.includes(path));
      const notes = reordered.map((path) => `${path}: only the order of its JSON keys changed, so it counts as unchanged`);
      if (hits.length === 0) {
        return pass(...notes);
      }
      return fail(
        'The diff changes files that decide how the checks run:',
        ...hits.map((path) => `  ${path}`),
        `If the issue needs this change, run '${NAME} block' and ask the person. Only the person runs '${NAME} allow <file>'.`,
        ...notes,
      );
    },

    async prettierChanged(command = [...packageExec(worktree), 'prettier']) {
      const files = changedFiles();
      if (files.length === 0) {
        return pass();
      }
      return runTool(worktree, [...command, '--check', '--ignore-unknown', ...files]);
    },

    async commentsAdded(options = {}) {
      const installed = join(worktree, 'node_modules', 'typescript');
      const typescript = options.typescript ?? (isDir(installed) ? installed : undefined);
      const out = join(slice.dir, 'comments-added.txt');
      let listed: string[];
      try {
        listed = await listAddedComments({
          base: mergeBase,
          cwd: worktree,
          typescript,
          keyPattern: config.tracker.keyPattern,
        });
      } catch (error) {
        return fail(`comment listing failed: ${(error as Error).message}`);
      }
      writeText(out, listed.length > 0 ? `${listed.join('\n')}\n` : '');
      const summary = `comments added by this slice: ${listed.length} (list: ${out})`;
      const bad = listed.filter((line) => line.startsWith('BAD'));
      if (bad.length === 0) {
        return pass(summary);
      }
      return fail(
        summary,
        'Delete or rewrite these. A comment must not name an issue, a PR or a review, hold dead code, or draw a divider:',
        ...bad,
      );
    },

    reportWritten() {
      const report = join(slice.dir, 'report.md');
      const text = readText(report);
      if (!text) {
        return fail(`${report} is missing`);
      }
      const todos = text
        .split('\n')
        .map((line, index) => ({ line: line.replace(/\r$/, ''), number: index + 1 }))
        .filter(({ line }) => line.includes('TODO'))
        .map(({ line, number }) => `${number}:${line}`);
      if (todos.length > 0) {
        return fail(...todos, 'report.md still has TODO placeholders');
      }
      const count = readLines(join(slice.dir, 'comments-added.txt')).length;
      const stated = /^Comments added: ([0-9]+)/m.exec(text)?.[1];
      if (stated !== String(count)) {
        return fail(
          `report.md must have the line 'Comments added: ${count}' (it says: ${stated ?? 'nothing'}). The list is in comments-added.txt.`,
        );
      }
      const refs = [...new Set(text.match(/evidence\/[A-Za-z0-9._/-]+/g) ?? [])].sort();
      const lines: string[] = [];
      const againSection = /^## Tests recorded red again\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? '';
      for (const again of againLines(join(slice.dir, 'tdd.log'))) {
        if (!againSection.includes(again.name)) {
          lines.push(
            `report.md does not name "${again.name}" (${again.spec}) under "## Tests recorded red again". It was recorded red again: say why it changed and why the change does not weaken it.`,
          );
        }
      }
      for (const ref of refs) {
        const path = join(slice.dir, ...ref.split('/'));
        if (!isFile(path) || readText(path).length === 0) {
          lines.push(`report.md names ${ref}, which does not exist in the slice folder`);
        }
      }
      return { passed: lines.length === 0, lines };
    },

    noDuplicatedStyles(root = config.paths.source) {
      const files = changedStyles(root);
      if (files.length === 0) {
        return pass();
      }
      const found = duplicatedStyles({ root, base: mergeBase, files, cwd: worktree });
      if (found.length === 0) {
        return pass();
      }
      return fail(
        ...found,
        'Move the look to a shared style, or use the class that already exists.',
      );
    },

    async styleLint(options = {}) {
      const files = changedStyles(options.root ?? config.paths.source);
      if (files.length === 0) {
        return pass();
      }
      if (!hasStylelintConfig()) {
        return pass('No stylelint config was found in the repo, so styles are not linted.');
      }
      const command = options.command ?? [...packageExec(worktree), 'stylelint'];
      return runTool(worktree, [...command, ...files]);
    },

    criteriaSpecs(options = {}) {
      const misses = criteriaMisses({
        sliceMd: join(slice.dir, 'slice.md'),
        root: config.paths.source,
        suffixes: config.paths.specSuffix,
        tddLog: options.reds ? join(slice.dir, 'tdd.log') : undefined,
        cwd: worktree,
      });
      const changed = options.reds ? changedSinceRed(join(slice.dir, 'tdd.log'), worktree) : [];
      if (misses.length === 0) {
        return changed.length === 0 ? pass() : fail(...changed);
      }
      const lines = [
        ...changed,
        ...misses,
        'Write the missing specs, or give each spec the test name the slice file names, word for word.',
      ];
      if (options.reds) {
        lines.push(
          `For a missing red: take out the behaviour the test checks, run '${NAME} red <spec> "<test name>"', and put the behaviour back.`,
        );
      }
      return { passed: false, lines };
    },

    criteriaEvidence() {
      const { dir: sliceDir, kind } = slice;
      const misses = [
        ...evidenceMisses({ worktree, sliceDir, sliceId: slice.id, kind, suffixes: config.paths.specSuffix, httpTests: httpTestsRequired(kind, config) }),
        ...httpTestMisses({ sliceDir, worktree, kind, config, planned: false }),
      ];
      if (misses.length === 0) {
        return pass(`slice kind: ${slice.kind}`);
      }
      return fail(`slice kind: ${slice.kind}`, ...misses);
    },
  };
}
