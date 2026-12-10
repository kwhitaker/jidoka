import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { NAME } from './name.ts';
import { stateHomeFor } from './state-home.ts';

export const PLUGIN_ROOT = resolve(import.meta.dirname, '..');
export const SRC = join(PLUGIN_ROOT, 'src');
export const TEMPLATES = join(PLUGIN_ROOT, 'templates');

export function stateHome(): string {
  const get = (key: string): string | undefined => process.env[key] || undefined;
  return resolve(stateHomeFor(get, process.platform === 'win32', homedir()));
}

export function activeDir(): string {
  return join(stateHome(), 'active');
}

export function archiveDir(): string {
  return join(stateHome(), 'archive');
}

// Where the browser server saves a capture that has a bare file name. It may save only there and in
// the main checkout, so captures reach the slice folder through 'evidence collect'.
export function browserOutputDir(): string {
  return join(stateHome(), 'browser-output');
}

export function testLockPath(): string {
  return join(stateHome(), 'test.lock');
}

export function configHome(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg ? xdg : join(homedir(), '.config'), NAME);
}
