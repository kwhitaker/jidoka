import { spawn } from 'node:child_process';
import { accessSync, constants, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { browserStateFile, ensureBrowserState } from './login.ts';
import { envValue } from './name.ts';
import { browserOutputDir, stateHome } from './paths.ts';
import { spawnSpec } from './procs.ts';

const PLAYWRIGHT_MCP_VERSION = '0.0.86';
const IS_WINDOWS = process.platform === 'win32';

function isProgram(path: string): boolean {
  try {
    accessSync(path, IS_WINDOWS ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function listDir(path: string): string[] {
  try {
    return readdirSync(path);
  } catch {
    return [];
  }
}

function playwrightCaches(): string[] {
  const caches = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
  ];
  if (process.env.LOCALAPPDATA) {
    caches.push(join(process.env.LOCALAPPDATA, 'ms-playwright'));
  }
  return caches.filter((cache): cache is string => Boolean(cache));
}

function chromiumIn(build: string): string | undefined {
  const candidates: string[] = [];
  for (const entry of listDir(build)) {
    const folder = join(build, entry);
    if (entry.startsWith('chrome-linux')) {
      candidates.push(join(folder, 'chrome'));
    } else if (entry.startsWith('chrome-win')) {
      candidates.push(join(folder, 'chrome.exe'));
    } else if (entry.startsWith('chrome-mac')) {
      for (const app of listDir(folder).filter((name) => name.endsWith('.app'))) {
        const binary = app.slice(0, -'.app'.length);
        candidates.push(join(folder, app, 'Contents', 'MacOS', binary));
      }
    }
  }
  return candidates.find(isProgram);
}

function revision(name: string): number {
  return Number(name.split('-')[1]);
}

export function findBrowser(): string | undefined {
  const override = envValue('CHROMIUM');
  if (override) return override;
  for (const cache of playwrightCaches()) {
    const builds = listDir(cache)
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort((a, b) => revision(b) - revision(a));
    for (const build of builds) {
      const executable = chromiumIn(join(cache, build));
      if (executable) return executable;
    }
  }
  return undefined;
}

function startServer(): void {
  const home = stateHome();
  mkdirSync(home, { recursive: true });
  const browser = findBrowser();
  const loginState = browserStateFile(home);
  ensureBrowserState(loginState);
  const args = [
    '--isolated',
    '--headless',
    '--storage-state',
    loginState,
    '--ignore-https-errors',
    // Headless Chromium refuses clipboard reads without a grant, so an in-app check could not see
    // what a copy button copied.
    '--grant-permissions',
    'clipboard-read,clipboard-write',
    '--output-dir',
    browserOutputDir(),
    ...(browser ? ['--executable-path', browser] : ['--browser', 'chrome']),
  ];
  // npx reads the package.json of its working folder, and a repo's devEngines can make it refuse
  // to run, so it starts in the state folder.
  const spec = spawnSpec(['npx', '-y', `@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}`, ...args]);
  const child = spawn(spec.file, spec.args, {
    cwd: home,
    stdio: 'inherit',
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  child.on('error', (error) => {
    console.error(`browser: ${error.message}`);
    process.exit(1);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === '--find-browser') {
    const browser = findBrowser();
    process.stdout.write(browser ? `${browser}\n` : '');
  } else {
    startServer();
  }
}
