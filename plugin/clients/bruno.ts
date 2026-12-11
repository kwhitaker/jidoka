// The Bruno adapter: runs one request file or folder of a Bruno collection with `bru run` and reads
// its JSON report. Options in app.api.client:
//   collection  the collection folder in the repo (default "bruno")
//   env         a named environment of the collection, whose vars the call starts from
//   command     the command that runs the Bruno CLI (default ["bru"])
// The vars, the environment's merged with the config's, reach bru through an environment file
// (`--env-file`), never the command line: they may hold a token. bru ignores --env-file when --env
// is given too, so the merge happens here.
import { spawnSync } from 'node:child_process';
import { chmodSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';

import { bodyValue, redactCall, type ApiCall, type ApiCheck, type ApiClient, type ClientContext, type Headers } from '../src/api-call.ts';
import { isSecretName } from '../src/redact.ts';
import { readText, writeText } from '../src/files.ts';
import { spawnSpec } from '../src/procs.ts';

type BruResult = {
  name?: string;
  path?: string;
  error?: string | null;
  request?: { method?: string; url?: string; headers?: Headers; data?: unknown };
  response?: { status?: number | string; statusText?: string | null; headers?: Headers | null; data?: unknown; responseTime?: number };
  assertionResults?: { lhsExpr?: string; rhsExpr?: string; status?: string; error?: string }[];
  testResults?: { description?: string; status?: string; error?: string }[];
};

type BruIteration = { results?: BruResult[] };

function stringOption(context: ClientContext, key: string): string | undefined {
  const value = context.options[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function commandOption(context: ClientContext): string[] {
  const value = context.options.command;
  if (Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === 'string')) return value as string[];
  return ['bru'];
}

// The vars of a named environment: the `key: value` lines of its `vars { }` block.
export function environmentVars(text: string): Record<string, string> {
  const block = /^vars\s*\{([\s\S]*?)^\}/m.exec(text)?.[1] ?? '';
  const vars: Record<string, string> = {};
  for (const line of block.split(/\r?\n/)) {
    const match = /^\s*(~?)([A-Za-z0-9_.-]+)\s*:\s?(.*)$/.exec(line);
    if (match && match[1] !== '~' && match[2]) vars[match[2]] = (match[3] ?? '').trim();
  }
  return vars;
}

function environmentFile(vars: Record<string, string>): string {
  const variables = Object.entries(vars).map(([name, value]) => ({ name, value, enabled: true, secret: isSecretName(name), type: 'text' }));
  return `${JSON.stringify({ name: 'jidoka', variables })}\n`;
}

function checks(result: BruResult): ApiCheck[] {
  const asserts = (result.assertionResults ?? []).map((item) => ({
    name: `${item.lhsExpr ?? ''} ${item.rhsExpr ?? ''}`.trim(),
    passed: item.status === 'pass',
    error: item.error ?? undefined,
  }));
  const tests = (result.testResults ?? []).map((item) => ({ name: item.description ?? 'test', passed: item.status === 'pass', error: item.error ?? undefined }));
  return [...asserts, ...tests];
}

export function callsFromReport(report: unknown): ApiCall[] {
  const iterations: BruIteration[] = Array.isArray(report) ? (report as BruIteration[]) : [report as BruIteration];
  return iterations.flatMap((iteration) =>
    (iteration.results ?? []).map((result): ApiCall => {
      const response = result.response;
      const status = typeof response?.status === 'number' ? response.status : undefined;
      return {
        name: result.name ?? result.path ?? 'request',
        method: result.request?.method ?? '?',
        url: result.request?.url ?? '?',
        request: { headers: result.request?.headers ?? {}, body: bodyValue(result.request?.data) },
        response:
          status === undefined
            ? undefined
            : { status, statusText: response?.statusText ?? undefined, headers: response?.headers ?? {}, body: bodyValue(response?.data), ms: response?.responseTime },
        error: result.error ?? undefined,
        checks: checks(result),
      };
    }),
  );
}

const client: ApiClient = {
  name: 'bruno',
  async run(context) {
    const collectionOption = stringOption(context, 'collection') ?? 'bruno';
    const collection = isAbsolute(collectionOption) ? collectionOption : join(context.worktree, collectionOption);
    const target = isAbsolute(context.target) ? relative(collection, context.target) : context.target.replace(new RegExp(`^${collectionOption.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/`), '');
    const envName = stringOption(context, 'env');
    const base = envName ? environmentVars(readText(join(collection, 'environments', `${envName}.bru`))) : {};
    const envFile = join(context.scratch, 'bruno-env.json');
    const reportFile = join(context.scratch, 'bruno-report.json');
    const vars = { ...base, ...context.vars };
    // A named environment may keep passwords and tokens as plain vars: none of them reaches the evidence.
    const secrets = Object.entries(vars).filter(([name]) => isSecretName(name)).map(([, value]) => value);
    writeText(envFile, environmentFile(vars));
    try {
      chmodSync(envFile, 0o600);
    } catch {
      // Windows keeps the scratch folder in the user's own profile.
    }
    try {
      const spec = spawnSpec([...commandOption(context), 'run', target, '--env-file', envFile, '--reporter-json', reportFile]);
      const result = spawnSync(spec.file, spec.args, {
        cwd: collection,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      });
      const report = readText(reportFile);
      if (!report) {
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? result.error.message : ''}`.trimEnd().split(/\r?\n/).slice(-15);
        throw new Error([`bru wrote no report (exit ${result.status ?? 'none'}). Its last output:`, ...output].join('\n'));
      }
      return callsFromReport(JSON.parse(report) as unknown).map((call) => redactCall(call, secrets));
    } finally {
      rmSync(envFile, { force: true });
      rmSync(reportFile, { force: true });
    }
  },
};

export default client;
