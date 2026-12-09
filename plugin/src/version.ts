import { join } from 'node:path';

import { readText } from './files.ts';
import { PLUGIN_ROOT } from './paths.ts';

function readVersion(): string {
  try {
    const manifest = JSON.parse(readText(join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'))) as { version?: unknown };
    return typeof manifest.version === 'string' ? manifest.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

export const VERSION = readVersion();
