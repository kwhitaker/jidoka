import { loadConfig } from '../config.ts';
import { readLine } from '../files.ts';
import { NO_LOGIN, browserStateFile, runLogin, setOriginLogin } from '../login.ts';
import { NAME } from '../name.ts';
import { runningFromFile } from '../procs.ts';
import { sliceApiUrl } from '../slice-api.ts';
import { file, findSlice } from '../slice.ts';
import { fail, parseOptions, say } from './common.ts';

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    fail(`'${url}' is not a URL such as http://localhost:5173`);
  }
}

// The origin of the server this slice runs, when it runs one.
function servedOrigin(cwd: string): string | undefined {
  const dir = findSlice(cwd);
  if (!dir || !runningFromFile(file(dir, 'serve.pid'))) return undefined;
  const port = readLine(file(dir, 'serve.port'));
  return port ? `http://localhost:${port}` : undefined;
}

// Logs the browser in as a role. The next browser context the browser server opens reads the result,
// so the agent closes the browser after this and then opens the page.
export async function login(args: string[]): Promise<number> {
  const { positional, values, set } = parseOptions(args, ['--url'], ['--clear']);
  if (positional.length > 1) {
    fail(`usage: ${NAME} login [role] [--url <origin>] [--clear]`);
  }
  const cwd = process.cwd();
  const { config } = loadConfig(cwd);
  const url = values.get('--url') ?? servedOrigin(cwd) ?? config.app.url;
  if (!url) {
    fail(`no server runs for this slice and the config has no app.url. Run '${NAME} serve', or give the origin with --url <origin>`);
  }
  const origin = originOf(url);
  const state = browserStateFile();
  if (set.has('--clear')) {
    setOriginLogin(state, origin, NO_LOGIN);
    say(`login cleared for ${origin}. Close the browser, then open the page again.`);
    return 0;
  }
  const command = config.app.login;
  if (!command) {
    fail('the config has no app.login, so there is no login command to run');
  }
  const role = positional[0];
  try {
    const dir = findSlice(cwd);
    const api = (dir ? sliceApiUrl(dir) : undefined) ?? config.app.api?.url;
    const result = await runLogin(command, role, cwd, origin, api);
    setOriginLogin(state, origin, result);
    const keys = Object.keys(result.localStorage).length;
    const cookies = result.cookies.length;
    say(
      `logged in${role ? ` as ${role}` : ''} for ${origin} (${keys} localStorage keys, ${cookies} cookies). ` +
        'Close the browser, then open the page.',
    );
    return 0;
  } catch (error) {
    fail(`login failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}
