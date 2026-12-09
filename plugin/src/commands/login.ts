import { loadConfig } from '../config.ts';
import { browserStateFile, runLogin, setOriginStorage } from '../login.ts';
import { NAME } from '../name.ts';
import { fail, parseOptions, say } from './common.ts';

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    fail(`'${url}' is not a URL such as http://localhost:5173`);
  }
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
  const url = values.get('--url') ?? config.app.url;
  if (!url) {
    fail('the config has no app.url. Give the origin of the running app with --url <origin>');
  }
  const origin = originOf(url);
  const state = browserStateFile();
  if (set.has('--clear')) {
    setOriginStorage(state, origin, {});
    say(`login cleared for ${origin}. Close the browser, then open the page again.`);
    return 0;
  }
  const command = config.app.login;
  if (!command) {
    fail('the config has no app.login, so there is no login command to run');
  }
  const role = positional[0];
  try {
    const loginValues = await runLogin(command, role, cwd);
    setOriginStorage(state, origin, loginValues);
    const keys = Object.keys(loginValues).length;
    say(`logged in${role ? ` as ${role}` : ''} for ${origin} (${keys} localStorage keys). Close the browser, then open the page.`);
    return 0;
  } catch (error) {
    fail(`login failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}
