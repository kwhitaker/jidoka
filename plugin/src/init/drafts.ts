// Drafts from the guardrail templates. A fact init is sure of replaces its marker; a fact it only
// found as a hint goes beside the marker, which stays open for the team.
import { join } from 'node:path';

import { readText } from '../files.ts';
import { GUARDRAIL_TEMPLATES } from '../guardrails.ts';
import { execPrefix } from './commands.ts';
import { hasDep, type Survey } from './survey.ts';

const FRAMEWORKS = ['react', '@angular/core', 'vue', 'svelte', 'solid-js', 'preact', 'lit', 'next', 'nuxt', '@nestjs/core', 'fastify', 'express', 'hono', 'koa'];
const REGISTRY: Record<string, string> = {
  npm: 'npm view <name> <field>',
  pnpm: 'pnpm view <name> <field>',
  bun: 'bun info <name> <field>',
};
const LOCKFILE: Record<string, string> = { npm: 'package-lock.json', pnpm: 'pnpm-lock.yaml', yarn: 'yarn.lock', bun: 'bun.lock' };

function markerPattern(key: string): RegExp {
  return new RegExp(`\\{\\{\\? ${key.replace(/[-]/g, '\\-')}:[^}]*\\}\\}`);
}

export function answer(text: string, key: string, value: string): string {
  return text.replace(markerPattern(key), () => value);
}

export function hint(text: string, key: string, found: string): string {
  return text.replace(markerPattern(key), (marker) => `${marker} (found by init: ${found})`);
}

function template(name: string): string {
  return readText(join(GUARDRAIL_TEMPLATES, name));
}

export function framework(survey: Survey): { name: string; range: string } | undefined {
  const name = FRAMEWORKS.find((candidate) => hasDep(survey, candidate));
  return name ? { name, range: survey.manifest?.deps[name] ?? '' } : undefined;
}

function code(parts: string[]): string {
  return `\`${parts.join(' ')}\``;
}

export function testFactsDraft(survey: Survey, testCommand: string[] | undefined): string {
  let text = template('test-facts.md');
  const exec = execPrefix(survey);
  const runner = ['vitest', 'jest'].find((name) => hasDep(survey, name));
  if (runner) {
    text = answer(text, 'runner', `${runner} ${survey.manifest?.deps[runner] ?? ''}`.trim());
    text = answer(text, 'run-one', `${code([...exec, runner, ...(runner === 'vitest' ? ['run'] : []), '<file>'])}; one test: add ${code(['-t', '"<test name>"'])}`);
  }
  if (testCommand) {
    text = answer(text, 'run-all', code(testCommand));
  }
  if (hasDep(survey, '@playwright/test')) {
    text = answer(text, 'e2e', `Playwright: ${code([...exec, 'playwright', 'test', '<file>'])}`);
  } else if (hasDep(survey, 'cypress')) {
    text = answer(text, 'e2e', `Cypress: ${code([...exec, 'cypress', 'run', '--spec', '<file>'])}`);
  } else {
    text = hint(text, 'e2e', 'no Playwright or Cypress dependency');
  }
  if (survey.specSuffixes.length > 0) {
    text = answer(text, 'spec-suffix', survey.specSuffixes.map((suffix) => `\`${suffix}\``).join(', '));
  }
  return text;
}

export function priorArtDraft(survey: Survey, sharedFolders: string[]): string {
  let text = template('prior-art.md');
  const found = framework(survey);
  if (found) {
    text = answer(text, 'framework', `${found.name} ${found.range}`);
    const lockfile = LOCKFILE[survey.manager ?? 'npm'] ?? 'the lockfile';
    text = answer(text, 'framework-version', `The ${found.name} range is in package.json; the installed version is in ${lockfile}.`);
  }
  const registry = REGISTRY[survey.manager ?? 'npm'];
  if (registry) {
    text = answer(text, 'registry', `\`${registry}\``);
  }
  if (sharedFolders.length > 0) {
    text = hint(text, 'shared', sharedFolders.join(', '));
  }
  return text;
}

export function stackDraft(area: string, imports: string[]): string {
  let text = template('stack-decision.md');
  text = answer(text, 'area', `\`${area}/\``);
  const list = imports.length > 0 ? imports.map((name) => `- \`${name}\``).join('\n') : '- none found';
  return text.replace(markerPattern('imports'), (marker) => `${list}\n\n${marker}`);
}

// Folders that look like the home of shared components or helpers.
export function sharedFolders(survey: Survey): string[] {
  const folders = new Set<string>();
  for (const path of survey.files) {
    const match = /^(.*?(?:^|\/)(?:ui|components|shared|common|lib|utils))\//.exec(path);
    if (match?.[1] && !match[1].includes('node_modules') && !match[1].startsWith('.')) folders.add(`${match[1]}/`);
  }
  return [...folders].sort().slice(0, 8);
}
