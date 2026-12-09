// The machine checks: what this computer needs to run a slice at all. None can be waived.
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';

import { findBrowser } from '../browser.ts';
import { isFile, readText } from '../files.ts';
import { claudeCommand } from '../install/claude-code.ts';
import { mcpCheck } from '../mcp-check.ts';
import { NAME, envName, envValue } from '../name.ts';
import { spawnSpec } from '../procs.ts';
import { SRC } from '../paths.ts';
import { opensEvidenceNow, settingsFile } from '../settings.ts';
import { miss, note, ok, type Emit } from './rows.ts';

const MINIMUM_NODE = [22, 18] as const;
// The status line is a hooks module, which this version first loads. An older one may also reject
// the hooks file that holds it, and with it the turn-end hook.
export const MINIMUM_CLAUDE_CODE = [2, 1, 287] as const;
const IS_WINDOWS = process.platform === 'win32';

export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
  const folders = (env[pathKey] ?? '').split(delimiter).filter(Boolean);
  const extensions = IS_WINDOWS ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
  for (const folder of folders) {
    for (const extension of extensions) {
      const candidate = join(folder, name + extension);
      if (!isFile(candidate)) continue;
      try {
        accessSync(candidate, IS_WINDOWS ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Not a program; keep looking.
      }
    }
  }
  return undefined;
}

function operatingSystem(): string {
  if (IS_WINDOWS) return 'Windows';
  if (process.platform === 'darwin') return 'macOS';
  return /microsoft/i.test(readText('/proc/version')) ? 'WSL' : 'Linux';
}

export function nodeIsRecent(version: string): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map(Number);
  return major > MINIMUM_NODE[0] || (major === MINIMUM_NODE[0] && minor >= MINIMUM_NODE[1]);
}

const LOCKFILES: [string, string][] = [
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['package-lock.json', 'npm'],
];

// The package manager a repo uses: its packageManager field, else its lockfile.
export function packageManager(repo: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')) as { packageManager?: unknown };
    if (typeof manifest.packageManager === 'string') {
      return manifest.packageManager.split('@')[0];
    }
  } catch {
    // No manifest, or not JSON: fall back to the lockfiles.
  }
  return LOCKFILES.find(([lockfile]) => isFile(join(repo, lockfile)))?.[1];
}

function tool(emit: Emit, name: string, fix: string): void {
  emit(onPath(name) ? ok(name) : miss(name, fix));
}

function desktopNotes(emit: Emit): void {
  if (IS_WINDOWS || process.platform === 'darwin') return;
  const opener = ['xdg-open', 'wslview'].find((name) => onPath(name));
  emit(
    opener
      ? ok(`page opener: ${opener}`)
      : note('page opener', `No xdg-open or wslview, so '${NAME} evidence --open' cannot open the page. Install xdg-utils (wslu on WSL), or open the link it prints`),
  );
  emit(
    onPath('notify-send')
      ? ok('notifier: notify-send')
      : note('notifier', 'No notify-send, so a blocked slice sends no desktop notification. Install libnotify, or watch the status line'),
  );
}

async function browserChecks(emit: Emit): Promise<void> {
  const override = envValue('CHROMIUM');
  const browser = findBrowser();
  if (override && !isFile(override)) {
    emit(miss('browser', `${envName('CHROMIUM')} is set to ${override}, which is not a program`));
  } else if (browser) {
    emit(ok(`browser: ${browser}`));
  } else {
    emit(note('browser', `No Playwright Chromium found, so the browser server uses Google Chrome. To use Chromium: npx playwright install chromium, or set ${envName('CHROMIUM')}`));
  }
  const handshake = await mcpCheck([process.execPath, join(SRC, 'browser.ts')]);
  emit(
    handshake.ok
      ? ok('browser server starts')
      : miss('browser server starts', 'It did not answer the MCP handshake. Its last output:', ...handshake.output.split('\n').slice(-5)),
  );
}

export function versionAtLeast(version: string, minimum: readonly number[]): boolean {
  const parts = version.split('.').map(Number);
  for (let i = 0; i < minimum.length; i += 1) {
    const have = parts[i] ?? 0;
    const want = minimum[i] ?? 0;
    if (have !== want) return have > want;
  }
  return true;
}

export function claudeCodeCheck(emit: Emit): void {
  const command = claudeCommand();
  const found = command.includes('/') || command.includes('\\') ? (isFile(command) ? command : undefined) : onPath(command);
  if (!found) {
    emit({ status: 'n/a', what: 'Claude Code', detail: ['No claude command on the PATH; the Claude Code adapter is not in use here'] });
    return;
  }
  const spec = spawnSpec([found, '--version']);
  const result = spawnSync(spec.file, spec.args, { encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: spec.windowsVerbatimArguments });
  const version = /\d+\.\d+\.\d+/.exec(result.stdout ?? '')?.[0];
  const minimum = MINIMUM_CLAUDE_CODE.join('.');
  if (!version) {
    emit(miss('Claude Code', `'claude --version' printed no version. Its output: ${(result.stdout || result.stderr || '').trim()}`));
  } else if (versionAtLeast(version, MINIMUM_CLAUDE_CODE)) {
    emit(ok(`Claude Code ${version}`));
  } else {
    emit(miss(`Claude Code ${version}`, `Update Claude Code to ${minimum} or later (claude update). The plugin's hooks file needs it`));
  }
}

export async function machineChecks(emit: Emit, repo: string | undefined): Promise<void> {
  emit(ok(`operating system: ${operatingSystem()}`));
  emit(
    nodeIsRecent(process.version)
      ? ok(`Node ${process.version}`)
      : miss(`Node ${process.version}`, `Install Node ${MINIMUM_NODE.join('.')} or later`),
  );
  tool(emit, 'git', 'Install git');
  tool(emit, 'npx', 'Install Node with npm; the browser server starts through npx');
  const manager = repo ? packageManager(repo) : undefined;
  if (manager) {
    tool(emit, manager, `Install ${manager}; this repo's package.json or lockfile names it`);
  }
  emit(onPath('gh') ? ok('gh') : note('gh', `Optional. '${NAME} prune' needs it to see which slice PRs are merged`));
  desktopNotes(emit);
  emit(
    opensEvidenceNow().open
      ? ok('evidence page: opens when a slice finishes')
      : note(
          'evidence page',
          `Not opened when a slice finishes. To open it, set "openEvidence": true in ${settingsFile()}.`,
          `${envName('OPEN_EVIDENCE')}=1 or 0 decides for one session.`,
        ),
  );
  await browserChecks(emit);
  claudeCodeCheck(emit);
}
