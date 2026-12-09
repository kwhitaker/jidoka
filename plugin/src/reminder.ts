// The prior-art reminder: when an agent creates a large new source file, remind it of the
// prior-art rule. It never blocks the write.
import { isAbsolute, join, relative } from 'node:path';

import { ConfigError, findConfig, loadConfig, type Config } from './config.ts';
import { exists } from './files.ts';
import { matchesAny } from './glob.ts';
import { topLevel } from './git.ts';
import { GENERIC, GENERIC_RULES, GUARDRAILS_DIR } from './guardrails.ts';

export type NewFileEvent = { cwd: string; path: string; content: string };

function ruleNames(pointer: typeof GENERIC | string[] | undefined): string {
  if (!pointer || pointer === GENERIC) {
    return join(GUARDRAILS_DIR, GENERIC_RULES.priorArt);
  }
  return pointer.join(' and ');
}

export function priorArtReminder(event: NewFileEvent): string | undefined {
  const absolute = isAbsolute(event.path) ? event.path : join(event.cwd, event.path);
  if (exists(absolute)) {
    return undefined;
  }
  const repo = topLevel(event.cwd);
  if (!repo || !findConfig(repo)) {
    return undefined;
  }
  let config: Config;
  try {
    config = loadConfig(repo).config;
  } catch (error) {
    // A broken config is doctor's to report; the reminder never stands in the way of a write.
    if (error instanceof ConfigError) return undefined;
    throw error;
  }
  const { reminder, priorArt } = config.guardrails;
  const path = relative(repo, absolute).replaceAll('\\', '/');
  if (path.startsWith('../') || !matchesAny(path, reminder.paths) || matchesAny(path, reminder.exclude)) {
    return undefined;
  }
  const lines = event.content.split('\n').length;
  if (lines <= reminder.lines) {
    return undefined;
  }
  return (
    `This new file has ${lines} lines. If it holds a general-purpose mechanism or a UI component, ` +
    `follow the prior-art rule before you continue (${ruleNames(priorArt)}): name its source, and ` +
    'write a package proposal or a prior-art note.'
  );
}
