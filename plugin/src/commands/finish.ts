import { spawnSync } from 'node:child_process';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { repoName, type LoadedConfig } from '../config.ts';
import { epoch, exists, isDir, readLine, writeText } from '../files.ts';
import { git, gitLines, gitOk, gitOut, mainCheckout, samePath } from '../git.ts';
import { NAME } from '../name.ts';
import { activeDir, archiveDir } from '../paths.ts';
import { spawnSpec } from '../procs.ts';
import { kindOf } from '../slice-kind.ts';
import { file, sliceDirs, worktreeOf } from '../slice.ts';
import { ourApi, stopApi } from '../stack.ts';
import { elapsed } from '../timeline.ts';
import { clearSlice, dropDatabaseOf, sliceConfig } from './cleanup.ts';
import { fail, parseOptions, say } from './common.ts';

const ARCHIVE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

function stamp(date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

function archiveName(id: string): string {
  return join(archiveDir(), `${id}-${stamp()}`);
}

// Removes the worktree only when nothing in it could be lost. Never deletes the branch.
function removeWorktree(worktree: string): void {
  if (!exists(worktree)) {
    say(`worktree ${worktree} is already gone`);
    return;
  }
  const main = mainCheckout(worktree);
  if (!main || samePath(worktree, main)) {
    say(`kept ${worktree}: it is the main checkout`);
    return;
  }
  if (gitLines(worktree, ['status', '--porcelain']).length > 0) {
    fail(`kept ${worktree}: it has uncommitted changes`);
  }
  if (!gitOk(worktree, ['rev-parse', '--abbrev-ref', '@{u}'])) {
    fail(`kept ${worktree}: its branch is not pushed`);
  }
  if (gitOut(worktree, ['rev-list', '--count', '@{u}..HEAD']) !== '0') {
    fail(`kept ${worktree}: it has commits that are not pushed`);
  }
  if (git(main, ['worktree', 'remove', worktree]).status === 0) {
    say(`removed worktree ${worktree} (branch kept)`);
  }
}

function archives(): string[] {
  const root = archiveDir();
  if (!isDir(root)) {
    return [];
  }
  return readdirSync(root)
    .map((name) => join(root, name))
    .filter((path) => isDir(path));
}

function newestArchive(id: string): string | undefined {
  const pattern = new RegExp(`^${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d`);
  return archives()
    .filter((path) => pattern.test(basename(path)))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
}

function archive(dir: string, name: string): string {
  writeText(file(dir, 'finished'), `${epoch()}\n`);
  mkdirSync(archiveDir(), { recursive: true });
  const destination = archiveName(name);
  renameSync(dir, destination);
  return destination;
}

function plural(count: number, one: string): string {
  return `${count} ${one}${count === 1 ? '' : 's'}`;
}

// The evidence folder also holds the evidence page, which is not counted.
function evidenceCounts(evidence: string): string {
  const names = readdirSync(evidence);
  const calls = names.filter((name) => name.endsWith('.api.json')).length;
  const captures = names.filter((name) => /\.(png|jpe?g|webp)$/i.test(name)).length;
  const parts = [plural(captures, 'capture'), plural(calls, 'API call')];
  return parts.join(', ');
}

export async function done(args: string[]): Promise<void> {
  const { positional, set } = parseOptions(args, [], ['--worktree', '--delete-evidence']);
  const id = positional[0];
  if (!id || positional.length > 1) {
    fail(`usage: ${NAME} done <id> [--worktree] [--delete-evidence]`);
  }
  const dir = join(activeDir(), id);
  if (!exists(dir)) {
    const archived = newestArchive(id);
    if (!(set.has('--worktree') && archived)) {
      fail(`no active slice ${id}`);
    }
    removeWorktree(readLine(file(archived, 'worktree')));
    return;
  }
  const worktree = readLine(file(dir, 'worktree'));
  const repo = exists(worktree) ? repoName(worktree) : undefined;
  const loaded = sliceConfig(dir);
  if (set.has('--worktree')) {
    removeWorktree(worktree);
  }
  await clearSlice(dir, loaded);
  const evidence = file(dir, 'evidence');
  if (set.has('--delete-evidence') && exists(evidence)) {
    const counts = evidenceCounts(evidence);
    rmSync(evidence, { recursive: true, force: true });
    say(`deleted the evidence (${counts})`);
  }
  writeText(file(dir, 'finished'), `${epoch()}\n`);
  say(`${id}: ${elapsed(dir)}`);
  const destination = archive(dir, id);
  say(`archived the report, logs and evidence in ${destination}`);
  if (!set.has('--worktree') && exists(worktree)) {
    say(`worktree kept: ${worktree} (remove it with --worktree once the branch is pushed)`);
  }
  if (repo) {
    await stopIdleApi(repo, loaded);
  }
}

// The shared API stays while another active slice of the repo may use it. A slice with an API of
// its own does not use it.
async function stopIdleApi(repo: string, loaded: LoadedConfig | undefined): Promise<void> {
  if (!ourApi(repo)) return;
  const sliceApis = loaded?.config.app.api?.slice !== undefined;
  const others = sliceDirs().filter((other) => {
    const worktree = worktreeOf(other);
    return exists(worktree) && repoName(worktree) === repo && !(sliceApis && kindOf(other) !== 'ui');
  });
  if (others.length > 0) {
    say(`the API that ${NAME} started keeps running: ${others.length} other active ${others.length === 1 ? 'slice uses' : 'slices use'} it`);
    return;
  }
  say(await stopApi(repo));
}

export async function abandon(args: string[]): Promise<void> {
  const id = args[0];
  const dir = id ? join(activeDir(), id) : '';
  if (!id || args.length > 1 || !exists(dir)) {
    fail(`usage: ${NAME} abandon <id>`);
  }
  const worktree = readLine(file(dir, 'worktree'));
  const repo = exists(worktree) ? repoName(worktree) : undefined;
  const loaded = sliceConfig(dir);
  await clearSlice(dir, loaded);
  archive(dir, `abandoned-${id}`);
  say(`abandoned ${id}: the gate no longer applies; the worktree and branch are untouched`);
  if (repo) {
    await stopIdleApi(repo, loaded);
  }
}

function pullRequestState(branch: string, repo: string): string {
  const spec = spawnSpec(['gh', 'pr', 'view', branch, '--repo', repo, '--json', 'state', '-q', '.state']);
  const result = spawnSync(spec.file, spec.args, {
    encoding: 'utf8',
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
    windowsHide: true,
  });
  return result.status === 0 ? (result.stdout ?? '').trim() : '';
}

// Archives that can go, with the reason: older than the limit, or the branch's PR is closed.
function prunable(days: number): [path: string, reason: string][] {
  const cutoff = Date.now() - days * DAY_MS;
  const found: [string, string][] = [];
  for (const path of archives()) {
    if (statSync(path).mtimeMs < cutoff) {
      found.push([path, `older than ${days} days`]);
      continue;
    }
    const branch = readLine(file(path, 'branch'));
    const repo = readLine(file(path, 'repo'));
    if (!branch || !repo) {
      continue;
    }
    const state = pullRequestState(branch, repo);
    if (state === 'MERGED' || state === 'CLOSED') {
      found.push([path, `PR is ${state.toLowerCase()}`]);
    }
  }
  return found;
}

// Archives whose database a drop left behind. They stay until the drop works.
function leftDatabases(yes: boolean): Set<string> {
  const kept = new Set<string>();
  for (const path of archives().filter((archived) => exists(file(archived, 'database-left')))) {
    const name = readLine(file(path, 'database-left'));
    if (!yes) {
      say(`${basename(path)}  its database ${name} is still there`);
      kept.add(path);
      continue;
    }
    dropDatabaseOf(path, sliceConfig(path));
    if (readLine(file(path, 'database'))) {
      kept.add(path);
    } else {
      rmSync(file(path, 'database-left'), { force: true });
    }
  }
  return kept;
}

export function prune(args: string[]): void {
  const { positional, values, set } = parseOptions(args, ['--older-than'], ['--yes']);
  const days = Number(values.get('--older-than') ?? ARCHIVE_DAYS);
  if (positional.length > 0 || !Number.isInteger(days) || days < 0) {
    fail(`usage: ${NAME} prune [--older-than <days>] [--yes]`);
  }
  const kept = leftDatabases(set.has('--yes'));
  const found = prunable(days).filter(([path]) => !kept.has(path));
  if (found.length === 0) {
    say(kept.size > 0 && !set.has('--yes') ? `run '${NAME} prune --yes' to drop these` : 'nothing to prune');
    return;
  }
  for (const [path, reason] of found) {
    if (set.has('--yes')) {
      rmSync(path, { recursive: true, force: true });
      say(`deleted ${basename(path)} (${reason})`);
    } else {
      say(`${basename(path)}  ${reason}`);
    }
  }
  if (!set.has('--yes')) {
    say(`run '${NAME} prune --yes' to delete these`);
  }
}

export function writePruneHint(): void {
  const cutoff = Date.now() - ARCHIVE_DAYS * DAY_MS;
  const old = archives().filter((path) => statSync(path).mtimeMs < cutoff).length;
  if (old > 0) {
    say(`note: ${old} slice archives are older than ${ARCHIVE_DAYS} days; '${NAME} prune' lists what can go`);
  }
}
