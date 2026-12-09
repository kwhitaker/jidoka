import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { LAST_STEP, STEP_NAMES } from '../plugin/src/steps.ts';
import { PLUGIN, SRC, read, removeDir, tempDir } from './helpers.ts';

const SKILL_DIR = join(PLUGIN, 'skills', 'implement');
const SKILL = join(SKILL_DIR, 'SKILL.md');
const REFERENCES = join(SKILL_DIR, 'references');
const TEMPLATES = join(PLUGIN, 'templates');
const CLI = join(SRC, 'cli.ts');

function markdownIn(folder: string): string[] {
  return readdirSync(folder).filter((name) => name.endsWith('.md')).map((name) => join(folder, name));
}

const TEXT_FILES = [SKILL, ...markdownIn(REFERENCES), ...markdownIn(TEMPLATES)];

function cli(args: string[], cwd: string, home: string): { status: number; out: string } {
  const run = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, JIDOKA_HOME: join(home, 'state'), XDG_CONFIG_HOME: join(home, 'config'), HOME: home, USERPROFILE: home },
  });
  return { status: run.status ?? 1, out: `${run.stdout ?? ''}`.trim() };
}

describe('skill text: the steps', () => {
  const leads = [...read(SKILL).matchAll(/^\*\*(\d+)\. ([^*]+?)\.\*\*/gm)].map((match) => ({ n: Number(match[1]), name: match[2] ?? '' }));

  it('has one lead for each step, in order, with the name the CLI uses', () => {
    const expected = Array.from({ length: LAST_STEP }, (_, index) => ({ n: index + 1, name: STEP_NAMES[index + 1] }));
    assert.deepEqual(leads, expected);
  });
});

describe('skill text: the files it names', () => {
  it('has every reference file the skill names', () => {
    const names = new Set([...read(SKILL).matchAll(/references\/([\w-]+\.md)/g)].map((match) => match[1] ?? ''));
    assert.ok(names.size > 0);
    for (const name of names) {
      assert.ok(existsSync(join(REFERENCES, name)), `references/${name} does not exist`);
    }
  });

  it('has every template the skill and the references name', () => {
    const wanted = ['implement-brief.md', 'review-brief.md', 'comment-rubric.md', 'report.md', 'slice.md'];
    const text = TEXT_FILES.filter((file) => !file.startsWith(TEMPLATES)).map(read).join('\n');
    for (const name of wanted) {
      assert.ok(existsSync(join(TEMPLATES, name)), `templates/${name} does not exist`);
    }
    for (const name of new Set([...text.matchAll(/([\w-]+\.md)/g)].map((match) => match[1] ?? ''))) {
      if (wanted.includes(name)) {
        assert.ok(existsSync(join(TEMPLATES, name)), `${name} is named but missing`);
      }
    }
  });
});

describe('skill text: the commands it names', () => {
  it('names only commands that jidoka help lists', () => {
    const home = tempDir('jidoka-skilltext-');
    try {
      const help = cli(['help'], home, home).out;
      const listed = new Set([...help.matchAll(/^ {2}(\w+)/gm)].map((match) => match[1] ?? ''));
      listed.add('help');
      assert.ok(listed.has('check') && listed.has('doctor'), help);
      for (const file of TEXT_FILES) {
        const text = read(file);
        const used = [...text.matchAll(/`jidoka (\w+)/g), ...text.matchAll(/`cd [^`]*&& jidoka (\w+)/g)].map((match) => match[1] ?? '');
        for (const command of used) {
          assert.ok(listed.has(command), `${file} uses "jidoka ${command}", which jidoka help does not list`);
        }
      }
    } finally {
      removeDir(home);
    }
  });
});

describe('skill text: the frontmatter', () => {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read(SKILL))?.[1] ?? '';

  it('names the skill implement', () => {
    assert.match(frontmatter, /^name: implement$/m);
  });

  it('keeps the model from starting the skill by itself', () => {
    assert.match(frontmatter, /^disable-model-invocation: true$/m);
  });
});

describe('skill text: no tool variable and no model name', () => {
  for (const file of TEXT_FILES) {
    const label = file.slice(PLUGIN.length + 1).replaceAll('\\', '/');

    it(`${label} has none`, () => {
      const text = read(file);
      assert.doesNotMatch(text, /\$\{CLAUDE_/);
      for (const variable of ['CLAUDE_SKILL_DIR', 'CLAUDE_PLUGIN_ROOT', 'CLAUDE_SESSION_ID']) {
        assert.ok(!text.includes(variable), `${label} names ${variable}`);
      }
      assert.doesNotMatch(text, /sonnet|opus|haiku/i);
    });
  }
});

describe('skill text: the report template', () => {
  it('has a support level and waivers section with a TODO line', () => {
    const text = read(join(TEMPLATES, 'report.md'));
    const section = /^## Support level and waivers\r?\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1];
    assert.ok(section, 'no "## Support level and waivers" section');
    assert.match(section, /^TODO\b/m);
  });
});

describe('skill text: jidoka path', () => {
  const cases: [string, string][] = [
    ['skill', 'SKILL.md'],
    ['guardrails', 'testing.md'],
    ['templates', 'review-brief.md'],
  ];

  for (const [what, file] of cases) {
    it(`prints a folder that holds ${file} for "${what}"`, () => {
      const home = tempDir('jidoka-skilltext-');
      try {
        const run = cli(['path', what], home, home);
        assert.equal(run.status, 0, run.out);
        assert.ok(existsSync(join(run.out, file)), `${run.out} has no ${file}`);
      } finally {
        removeDir(home);
      }
    });
  }
});
