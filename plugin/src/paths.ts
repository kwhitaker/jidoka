import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { NAME, envValue } from './name.ts';

export const PLUGIN_ROOT = resolve(import.meta.dirname, '..');
export const SRC = join(PLUGIN_ROOT, 'src');
export const TEMPLATES = join(PLUGIN_ROOT, 'templates');

export function stateHome(): string {
  const override = envValue('HOME');
  if (override) {
    return resolve(override);
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return join(local, NAME);
  }
  const xdg = process.env.XDG_STATE_HOME;
  return join(xdg ? xdg : join(homedir(), '.local', 'state'), NAME);
}

export function activeDir(): string {
  return join(stateHome(), 'active');
}

export function archiveDir(): string {
  return join(stateHome(), 'archive');
}

export function testLockPath(): string {
  return join(stateHome(), 'test.lock');
}

export function configHome(): string {
  const xdg = process.env.XDG_CONFIG_HOME;
  return join(xdg ? xdg : join(homedir(), '.config'), NAME);
}
