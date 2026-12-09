// The four gate commands as the repo already runs them, and how this repo runs a package binary.
import type { CommandName } from '../guardrails.ts';
import { hasDep, type Survey } from './survey.ts';

export type Drafted = { command: string[]; from: string };

const SCRIPT_NAMES: Record<CommandName, string[]> = {
  typecheck: ['typecheck', 'type-check', 'check-types', 'check:types', 'types', 'tsc', 'lint:types'],
  lint: ['lint', 'lint:all', 'eslint', 'lint:check'],
  test: ['test', 'test:unit', 'unit', 'test:all'],
  format: ['format:check', 'check:format', 'format-check', 'prettier:check', 'fmt:check', 'check-format'],
};

export function runScript(survey: Survey, script: string): string[] {
  const manager = survey.manager ?? 'npm';
  return [manager, 'run', script];
}

// How the repo's package manager runs a binary from its dependencies.
export function execPrefix(survey: Survey): string[] {
  switch (survey.manager) {
    case 'pnpm':
      return ['pnpm', 'exec'];
    case 'yarn':
      return ['yarn'];
    case 'bun':
      return ['bunx'];
    default:
      return ['npx'];
  }
}

function isPlaceholderTest(script: string): boolean {
  return /no test specified/.test(script);
}

function fromScripts(survey: Survey, name: CommandName): Drafted | undefined {
  const scripts = survey.manifest?.scripts ?? {};
  const script = SCRIPT_NAMES[name].find((key) => scripts[key] !== undefined && !isPlaceholderTest(scripts[key] ?? ''));
  if (script) {
    return { command: runScript(survey, script), from: `the "${script}" script` };
  }
  if (name === 'format') {
    // A script that only checks, such as "prettier --check", is a format check whatever its name.
    const checking = Object.entries(scripts).find(([, body]) => /prettier\s.*(--check|-c\b|--list-different)|biome\s+(format|check)(?!.*--write)/.test(body));
    if (checking) return { command: runScript(survey, checking[0]), from: `the "${checking[0]}" script` };
  }
  return undefined;
}

function fromTools(survey: Survey, name: CommandName): Drafted | undefined {
  const exec = execPrefix(survey);
  if (name === 'typecheck' && survey.tsconfigs.includes('tsconfig.json') && hasDep(survey, 'typescript')) {
    return { command: [...exec, 'tsc', '--noEmit'], from: 'tsconfig.json and the typescript dependency' };
  }
  if (name === 'format' && survey.formatter === 'prettier') {
    return { command: [...exec, 'prettier', '--check', '.'], from: 'the prettier config or dependency' };
  }
  if (name === 'format' && survey.formatter === 'biome') {
    return { command: [...exec, 'biome', 'format', '.'], from: 'the biome config or dependency' };
  }
  if (name === 'lint' && survey.lintConfigs.some((file) => file.startsWith('biome'))) {
    return { command: [...exec, 'biome', 'lint', '.'], from: 'biome.json' };
  }
  return undefined;
}

export function draftCommand(survey: Survey, name: CommandName): Drafted | undefined {
  return fromScripts(survey, name) ?? fromTools(survey, name);
}
