// API evidence: one file per call, `evidence/<slice id>-<criterion>-<what>.api.json`, with secrets
// removed. The calls come from a client adapter (app.api.client, such as Bruno) or from `http`.
import { mkdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ClientConfig } from './api-config.ts';
import type { Stamp } from './evidence-commits.ts';
import { isFile, writeText } from './files.ts';
import type { JsonObject } from './json.ts';
import { PLUGIN_ROOT } from './paths.ts';
import { redactHeaders, redactValue } from './redact.ts';

export type Headers = Record<string, string | string[]>;

export type ApiCheck = { name: string; passed: boolean; error?: string };

export type ApiCall = {
  name: string;
  method: string;
  url: string;
  request: { headers: Headers; body?: unknown };
  response?: { status: number; statusText?: string; headers: Headers; body?: unknown; ms?: number };
  error?: string;
  checks: ApiCheck[];
};

export type ClientContext = {
  worktree: string;
  apiUrl: string;
  // The adapter's variables, filled. They may hold a token: never print them.
  vars: Record<string, string>;
  options: JsonObject;
  // What to run, such as a request file of the collection.
  target: string;
  // A folder the adapter may write into; deleted after the call.
  scratch: string;
};

export interface ApiClient {
  name: string;
  run(context: ClientContext): Promise<ApiCall[]>;
}

const BUILT_IN: Record<string, string> = {
  bruno: join(PLUGIN_ROOT, 'clients', 'bruno.ts'),
};

const MAX_BODY = 64 * 1024;

function isClient(value: unknown): value is ApiClient {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as { name?: unknown; run?: unknown };
  return typeof candidate.name === 'string' && typeof candidate.run === 'function';
}

export async function loadClient(client: ClientConfig, configDir: string): Promise<ApiClient> {
  const path = BUILT_IN[client.adapter] ?? (isAbsolute(client.adapter) ? client.adapter : join(configDir, client.adapter));
  if (!isFile(path)) throw new Error(`no API client adapter at ${path}`);
  const module = (await import(pathToFileURL(path).href)) as { default?: unknown };
  if (!isClient(module.default)) throw new Error(`${path} must export a default object with a name and a run function`);
  return module.default;
}

// A body as JSON when it parses, else as text, cut at 64 KB.
export function bodyValue(body: unknown): unknown {
  if (typeof body !== 'string') return body;
  if (body === '') return undefined;
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n[cut at 64 KB]` : body;
  }
}

export function redactCall(call: ApiCall, secrets: string[]): ApiCall {
  return {
    ...call,
    url: String(redactValue(call.url, secrets)),
    request: { headers: redactHeaders(call.request.headers, secrets), body: redactValue(call.request.body, secrets) },
    response: call.response && {
      ...call.response,
      headers: redactHeaders(call.response.headers, secrets),
      body: redactValue(call.response.body, secrets),
    },
    error: call.error === undefined ? undefined : String(redactValue(call.error, secrets)),
    checks: call.checks.map((check) => ({ ...check, error: check.error === undefined ? undefined : String(redactValue(check.error, secrets)) })),
  };
}

// The evidence name: "<criterion>-<what>", such as "2-stale-heartbeat".
export function checkEvidenceName(name: string): string | undefined {
  return /^\d+-[a-z0-9][a-z0-9-]*$/.test(name) ? undefined : `--as must be <criterion number>-<what it shows>, in lowercase letters, digits and dashes, such as 2-stale-heartbeat`;
}

// Writes one file per call and returns their names relative to the slice folder.
export function writeCallEvidence(sliceDir: string, sliceId: string, name: string, calls: ApiCall[], secrets: string[], stamp: Stamp): string[] {
  const folder = join(sliceDir, 'evidence');
  mkdirSync(folder, { recursive: true });
  return calls.map((call, index) => {
    const file = `${sliceId}-${name}${calls.length > 1 ? `-${index + 1}` : ''}.api.json`;
    writeText(join(folder, file), `${JSON.stringify({ ...stamp, ...redactCall(call, secrets) }, null, 2)}\n`);
    return `evidence/${file}`;
  });
}

export function callSummary(call: ApiCall): string {
  const status = call.response ? `${call.response.status}${call.response.statusText ? ` ${call.response.statusText}` : ''}` : `no response: ${call.error ?? 'unknown error'}`;
  const failed = call.checks.filter((check) => !check.passed);
  const checks = call.checks.length === 0 ? '' : `, checks ${call.checks.length - failed.length}/${call.checks.length} passed`;
  return `${call.method} ${call.url} -> ${status}${checks}`;
}
