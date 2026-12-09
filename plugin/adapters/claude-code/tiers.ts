// The model tiers for Claude Code in one repo: the repo config over the user settings. A broken
// config or settings file leaves both tiers on the session's model; doctor reports the breakage.
import { ConfigError, findConfig, loadConfig, type Tiers } from '../../src/config.ts';
import { topLevel } from '../../src/git.ts';
import { loadSettings, resolvedTiers } from '../../src/settings.ts';

export function tiersFor(cwd: string, tool = 'claude-code'): Tiers {
  try {
    const settings = loadSettings();
    const repo = topLevel(cwd);
    const config = repo && findConfig(repo) ? loadConfig(repo).config : { models: {} };
    return resolvedTiers(tool, config, settings);
  } catch (error) {
    if (error instanceof ConfigError) return {};
    throw error;
  }
}
