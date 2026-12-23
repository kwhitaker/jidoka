// `api call` and `http`: call the slice's API and keep each call as evidence. `api call` runs a
// request through the client adapter in app.api.client; `http` makes one call itself. Both log in
// with app.login when a value needs `{login.<key>}`, and never print a token.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { bodyValue, callSummary, checkEvidenceName, loadClient, redactCall, writeCallEvidence, type ApiCall, type Headers } from '../api-call.ts';
import { fillPlaceholders } from '../app-config.ts';
import { stampNow, type Stamp } from '../evidence-commits.ts';
import { FormError, formBody } from '../form-body.ts';
import { loadConfig, type LoadedConfig } from '../config.ts';
import { readLine, readText } from '../files.ts';
import { runLogin } from '../login.ts';
import { NAME } from '../name.ts';
import { answers } from '../net.ts';
import { isSecretName } from '../redact.ts';
import { sliceApiUrl } from '../slice-api.ts';
import { file, sliceId } from '../slice.ts';
import { fail, neededSlice, parseOptions, say } from './common.ts';

const CALL_TIMEOUT_MS = 60_000;

type CallSetup = { dir: string; worktree: string; loaded: LoadedConfig; apiUrl: string; values: Record<string, string>; secrets: string[]; stamp: Stamp };

async function apiUrlFor(dir: string, loaded: LoadedConfig): Promise<string> {
  const url = sliceApiUrl(dir) ?? loaded.config.app.api?.url;
  if (!url) fail(`no slice API runs and the config has no app.api.url. Run '${NAME} serve' first`);
  if (!(await answers(`${url}/`))) fail(`nothing answers at ${url}. Run '${NAME} serve' (or '${NAME} api start' for the shared API) first`);
  return url;
}

// Fills `{api}` and, when a template needs one, the `{login.<key>}` values from app.login.
async function setup(templates: string[], role: string | undefined): Promise<CallSetup> {
  const dir = neededSlice();
  const worktree = readLine(file(dir, 'worktree'));
  const loaded = loadConfig(worktree);
  const apiUrl = await apiUrlFor(dir, loaded);
  const values: Record<string, string> = { api: apiUrl };
  const secrets: string[] = [];
  if (role !== undefined || templates.some((text) => text.includes('{login.'))) {
    const command = loaded.config.app.login;
    if (!command) fail('a value needs {login.<key>}, but the config has no app.login');
    try {
      const login = await runLogin(command, role, worktree, loaded.config.app.url ?? apiUrl, apiUrl);
      for (const [key, value] of Object.entries(login.localStorage)) {
        values[`login.${key}`] = value;
        secrets.push(value);
      }
    } catch (error) {
      fail(`login failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
  return { dir, worktree, loaded, apiUrl, values, secrets, stamp: stampNow(worktree, dir, loaded.config.paths.specSuffix) };
}

function report(prepared: CallSetup, name: string, calls: ApiCall[]): number {
  const files = writeCallEvidence(prepared.dir, sliceId(prepared.dir), name, calls, prepared.secrets, prepared.stamp);
  let failed = false;
  calls.forEach((call, index) => {
    const shown = redactCall(call, prepared.secrets);
    say(`${callSummary(shown)}  ${files[index] ?? ''}`);
    for (const check of shown.checks.filter((item) => !item.passed)) say(`  FAIL ${check.name}${check.error ? `: ${check.error}` : ''}`);
    if (!call.response || call.checks.some((check) => !check.passed)) failed = true;
  });
  if (calls.length === 0) say('the client made no call');
  return failed || calls.length === 0 ? 1 : 0;
}

// Each `--var name=value` sets one request var for this call, over the config's and the environment's.
function varList(args: string[]): { rest: string[]; vars: Record<string, string> } {
  const rest: string[] = [];
  const vars: Record<string, string> = {};
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] !== '--var') {
      rest.push(args[i] ?? '');
      continue;
    }
    const value = args[i + 1] ?? '';
    const at = value.indexOf('=');
    const key = value.slice(0, at);
    if (at <= 0 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) fail(`--var needs "name=value", got "${value}"`);
    vars[key] = value.slice(at + 1);
    i += 1;
  }
  return { rest, vars };
}

export async function apiCall(args: string[]): Promise<number> {
  const given = varList(args);
  const { positional, values } = parseOptions(given.rest, ['--as', '--role']);
  const name = values.get('--as');
  if (positional.length !== 1 || !name) fail(`usage: ${NAME} api call <request> --as <criterion>-<what> [--var <name>=<value>]... [--role <role>]`);
  const problem = checkEvidenceName(name);
  if (problem) fail(problem);
  const dir = neededSlice();
  const client = loadConfig(readLine(file(dir, 'worktree'))).config.app.api?.client;
  if (!client) fail(`the config has no app.api.client. Use '${NAME} http' instead`);
  const templates = { ...client.vars, ...given.vars };
  const prepared = await setup(Object.values(templates), values.get('--role'));
  const vars: Record<string, string> = {};
  for (const [key, template] of Object.entries(templates)) {
    vars[key] = fillPlaceholders(template, prepared.values);
    if (isSecretName(key)) prepared.secrets.push(vars[key]);
  }
  const scratch = mkdtempSync(join(tmpdir(), `${NAME}-call-`));
  try {
    const adapter = await loadClient(client, prepared.loaded.dir);
    const calls = await adapter.run({ worktree: prepared.worktree, apiUrl: prepared.apiUrl, vars, options: client.options, target: positional[0] ?? '', scratch });
    return report(prepared, name, calls);
  } catch (error) {
    fail(String(redactCall({ name: '', method: '', url: '', request: { headers: {} }, error: (error as Error).message, checks: [] }, prepared.secrets).error));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function headerList(args: string[]): { rest: string[]; headers: Record<string, string>; forms: string[] } {
  const rest: string[] = [];
  const headers: Record<string, string> = {};
  const forms: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--form') {
      forms.push(args[i + 1] ?? '');
      i += 1;
    } else if (args[i] === '--header') {
      const value = args[i + 1] ?? '';
      const at = value.indexOf(':');
      if (at <= 0) fail(`--header needs "Name: value", got "${value}"`);
      headers[value.slice(0, at).trim()] = value.slice(at + 1).trim();
      i += 1;
    } else {
      rest.push(args[i] ?? '');
    }
  }
  return { rest, headers, forms };
}

// `recorded` is what the evidence shows of the body: the text, or the parts of a form.
async function send(method: string, url: string, headers: Record<string, string>, body: string | FormData | undefined, recorded: unknown): Promise<ApiCall> {
  const call: ApiCall = { name: `${method} ${new URL(url).pathname}`, method, url, request: { headers, body: recorded }, checks: [] };
  const started = Date.now();
  try {
    const response = await fetch(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
    const responseHeaders: Headers = {};
    response.headers.forEach((value, key) => {
      if (key !== 'set-cookie') responseHeaders[key] = value;
    });
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) responseHeaders['set-cookie'] = cookies;
    call.response = { status: response.status, statusText: response.statusText, headers: responseHeaders, body: bodyValue(await response.text()), ms: Date.now() - started };
  } catch (error) {
    call.error = (error as Error).message;
  }
  return call;
}

// The body to send and what the evidence shows of it. A form sets its own content type.
function requestBody(bodyFile: string | undefined, forms: string[], headers: Record<string, string>, worktree: string): [string | FormData | undefined, unknown] {
  if (forms.length > 0) {
    if (bodyFile !== undefined) fail('give --body or --form, not both');
    try {
      const form = formBody(forms, process.cwd(), worktree);
      return [form.data, form.record];
    } catch (error) {
      if (error instanceof FormError) fail(error.message);
      throw error;
    }
  }
  if (bodyFile === undefined) return [undefined, undefined];
  const body = readText(bodyFile);
  if (body === '') fail(`${bodyFile} is empty or missing`);
  if (!Object.keys(headers).some((key) => key.toLowerCase() === 'content-type') && bodyValue(body) !== body) {
    headers['content-type'] = 'application/json';
  }
  return [body, bodyValue(body)];
}

export async function http(args: string[]): Promise<number> {
  const { rest, headers, forms } = headerList(args);
  const { positional, values, set } = parseOptions(rest, ['--as', '--role', '--body', '--expect'], ['--no-auth']);
  const [methodArg, path] = positional;
  const name = values.get('--as');
  if (positional.length !== 2 || !methodArg || !path || !name) {
    fail(`usage: ${NAME} http <method> <path> --as <criterion>-<what> [--role <role>] [--body <file> | --form "name=value" | --form "name=@file"...] [--header "Name: value"]... [--expect <status>] [--no-auth]`);
  }
  const problem = checkEvidenceName(name);
  if (problem) fail(problem);
  if (!path.startsWith('/')) fail(`the path must start with /, such as /items/1`);
  const expect = values.get('--expect');
  if (expect !== undefined && !/^\d{3}$/.test(expect)) fail('--expect needs a status code, such as 200');
  const dir = neededSlice();
  const auth = set.has('--no-auth') ? undefined : loadConfig(readLine(file(dir, 'worktree'))).config.app.api?.auth;
  const prepared = await setup(auth ? [auth.value] : [], values.get('--role'));
  if (auth) {
    headers[auth.header] = fillPlaceholders(auth.value, prepared.values);
    prepared.secrets.push(headers[auth.header] ?? '');
  }
  const call = await send(methodArg.toUpperCase(), `${prepared.apiUrl}${path}`, headers, ...requestBody(values.get('--body'), forms, headers, readLine(file(dir, 'worktree'))));
  if (expect !== undefined) {
    call.checks.push({ name: `status is ${expect}`, passed: call.response?.status === Number(expect), error: call.response ? `got ${call.response.status}` : call.error });
  }
  return report(prepared, name, [call]);
}
