// The rows for the stack start: the files a new worktree copies, the shared API, the dev server, the
// slice API with its database, and how many slices may serve at once.
import { join } from 'node:path';

import { isolatesSlices, type ApiConfig } from '../api-config.ts';
import { resolveCommand } from '../app-config.ts';
import { repoName } from '../config.ts';
import { isFile } from '../files.ts';
import { git } from '../git.ts';
import { availableMemory, totalMemory } from '../memory.ts';
import { NAME } from '../name.ts';
import { loadSettings, settingsMaxSlices } from '../settings.ts';
import { databaseName } from '../database.ts';
import { requiredEnvProblems } from '../required-env.ts';
import { composeEnv } from '../slice-api.ts';
import { ourApi } from '../stack.ts';
import { holders } from '../slots.ts';
import { readUsage, slotLimit } from '../usage.ts';
import { run, tail, type Readiness } from './readiness.ts';
import { miss, note, ok, type Emit } from './rows.ts';

// The stack start: the files a new worktree copies, the API check, and the dev server ports. Each
// row shows only when the config uses it. The API check is cheap and changes nothing, so it runs.
export function stackRows(context: Readiness): void {
  const { config, repo, configDir, emit } = context;
  if (config.copy.length > 0) {
    const problems = config.copy.flatMap((path) => {
      if (git(repo, ['check-ignore', '--quiet', '--', path]).status !== 0) return [`${path} is not ignored by git, so a slice could commit it`];
      return isFile(join(repo, path)) ? [] : [`${path} does not exist in this checkout, so ${NAME} setup cannot copy it`];
    });
    emit(problems.length === 0 ? ok(`copy: ${config.copy.join(', ')}`) : miss('copy', ...problems));
  }
  const api = config.app.api;
  if (api?.start) {
    const what = `api: ${api.url}, started with ${api.start.join(' ')}`;
    if (!api.check) {
      emit(note(what, 'app.api has no check, so nothing confirms that the API uses this machine\'s services before a start'));
    } else {
      const result = run(resolveCommand(api.check, configDir), repo);
      emit(result.status === 0 ? ok(what, ['check passes']) : miss(what, `app.api.check exited ${result.status}. Its last output:`, ...tail(result.output)));
    }
  } else if (api) {
    emit(note(`api: ${api.url}`, `app.api has no start command, so the person starts the API before the in-app check`));
  }
  if (config.app.server === 'dev-server' && config.app.dev) {
    emit(ok(`dev server: one per slice, on ports ${config.app.dev.ports.join(', ')}`));
  }
  if (api) sliceApiRows(api, emit);
  if (api) requiredEnvRow(api, context);
  if (api) clientRow(api, context);
  slotRow(context);
}

// A slice API shares the machine's queues and caches with the main API unless its env keeps them
// apart, so a missing {slice} is a note, not a MISS: some APIs have no queue or cache.
// Bruno's CLI must start; another adapter must be a module that exists.
function clientRow(api: ApiConfig, context: Readiness): void {
  const client = api.client;
  if (!client) {
    if (api.slice) context.emit(note('API client: none', `app.api.client is not set, so API evidence comes from '${NAME} http'`));
    return;
  }
  if (client.adapter !== 'bruno') {
    const path = join(context.configDir, client.adapter);
    context.emit(isFile(client.adapter) || isFile(path) ? ok(`API client: ${client.adapter}`) : miss(`API client: ${client.adapter}`, 'no module at that path'));
    return;
  }
  const command = Array.isArray(client.options.command) ? (client.options.command as string[]) : ['bru'];
  const result = run([...command, '--version'], context.repo);
  // npx and npm may print warnings around the version line.
  const version = result.output.split(/\r?\n/).find((line) => /^v?\d+\.\d+\.\d+\b/.test(line.trim()))?.trim() ?? '';
  context.emit(
    result.status === 0
      ? ok(`API client: bruno ${version}`)
      : miss(`API client: bruno (${command.join(' ')})`, `'${command.join(' ')} --version' exited ${result.status}. Install the Bruno CLI, or set app.api.client.command`, ...tail(result.output)),
  );
}

function sliceApiRows(api: ApiConfig, emit: Emit): void {
  if (!api.slice) return;
  const paths = api.paths.join(', ');
  emit(ok(`slice API: for slices that change ${paths}, on ports ${api.slice.ports.join(', ')}`));
  if (api.database) {
    const refresh = api.database.refresh ? ` The person runs '${NAME} db refresh' when the template must change.` : '';
    emit(ok(`slice database: ${api.database.create.join(' ')}`, [`Dropped at done and abandon.${refresh}`]));
  } else {
    emit(note('slice database: none', 'app.api.database is not set, so each slice API uses the database its env names, which may be the shared one'));
  }
  if (!isolatesSlices(api)) {
    emit(
      note(
        'slice isolation: no env value of the slice API holds {slice}',
        'If the API uses a queue or a cache, give each slice its own: a Redis key prefix or database number, or a',
        'RabbitMQ vhost, with {slice} in app.api.slice.env. Otherwise a slice API may take the main API\'s jobs.',
      ),
    );
  }
}

// The variables the database's create command prints are checked with --database, in gate-rows.
function requiredEnvRow(api: ApiConfig, context: Readiness): void {
  const names = api.slice?.requireEnv.filter((entry) => !entry.fromDatabase).map((entry) => entry.name) ?? [];
  if (!api.slice || names.length === 0) return;
  const repo = repoName(context.repo);
  const web = `http://localhost:${context.config.app.dev?.ports[0] ?? 1}`;
  const values = { repo, slice: 'doctor', db: databaseName(repo, 'doctor'), port: String(api.slice.ports[0] ?? ''), web };
  const problems = requiredEnvProblems({ slice: api.slice, env: composeEnv(api, {}, values), root: context.repo, database: false });
  context.emit(
    problems.length === 0
      ? ok(`slice API environment: ${[...new Set(names)].join(', ')}`)
      : miss('slice API environment', ...problems, 'Set each one in app.api.slice.env, in this shell, or in a file that app.api.slice.envFiles names.'),
  );
}

// A note, never a MISS: the number changes with what else runs on the machine.
function slotRow(context: Readiness): void {
  const { config, repo, emit } = context;
  const serves = config.app.server === 'dev-server' || config.app.api?.slice !== undefined;
  if (!serves) return;
  let settings;
  try {
    settings = loadSettings();
  } catch (error) {
    emit(note('slices at once: unknown', (error as Error).message));
    return;
  }
  const name = repoName(repo);
  const kind = config.app.api?.slice ? 'full-stack' : 'ui';
  const view = slotLimit({
    kind,
    record: readUsage(name),
    available: availableMemory(),
    total: totalMemory(),
    reserve: settings.memoryReserve,
    holders: holders(name),
    sharedRunning: ourApi(name) !== undefined,
    repoMax: config.app.api?.maxSlices,
    settingsMax: settingsMaxSlices(settings, name),
  });
  emit(note(`slices at once: up to ${view.limit} ${kind} slices on this machine now`, `${view.why}.`, `Set maxSlices or "memoryReserve": false in the user settings to change it.`));
}
