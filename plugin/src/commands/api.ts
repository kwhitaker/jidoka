// `api start|status|stop`: the shared API of the repo this command runs in.
import { ConfigError, loadConfig, repoName, type LoadedConfig } from '../config.ts';
import { topLevel } from '../git.ts';
import { NAME } from '../name.ts';
import { StackError, apiStatus, startApi, stopApi } from '../stack.ts';
import { apiCall } from './api-call.ts';
import { fail, say } from './common.ts';

function here(): { repo: string; loaded: LoadedConfig } {
  const repo = topLevel(process.cwd());
  if (!repo) fail(`${process.cwd()} is not inside a git checkout`);
  try {
    return { repo, loaded: loadConfig(repo) };
  } catch (error) {
    if (error instanceof ConfigError) fail(error.message);
    throw error;
  }
}

export async function api(args: string[]): Promise<number | void> {
  if (args[0] === 'call') return apiCall(args.slice(1));
  const action = args[0];
  if (args.length !== 1 || (action !== 'start' && action !== 'status' && action !== 'stop')) {
    fail(`usage: ${NAME} api <start|status|stop> | ${NAME} api call <request> --as <criterion>-<what> [--role <role>]`);
  }
  const { repo, loaded } = here();
  try {
    if (action === 'start') {
      await startApi(repo, loaded, (line) => say(line));
    } else if (action === 'status') {
      for (const line of await apiStatus(repo, loaded)) say(line);
    } else {
      say(await stopApi(repoName(repo)));
    }
  } catch (error) {
    if (error instanceof StackError) fail(error.message);
    throw error;
  }
}
