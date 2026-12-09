// The checks before a slice starts: a matching `doctor` record, the file rows of `doctor` again,
// and the config freeze that keeps a slice from changing the gate that judges it.
import { changedFiles, configHash, readFreeze, writeFreeze, type ConfigHash } from '../config-hash.ts';
import { ConfigError, loadConfig, repoName, type LoadedConfig } from '../config.ts';
import { recordProblem } from '../doctor/record.ts';
import { startRows } from '../doctor/readiness.ts';
import { formatRow, type Row } from '../doctor/rows.ts';
import { appendLine, isoNow, readLine } from '../files.ts';
import { file } from '../slice.ts';
import { fail, neededSlice, say } from './common.ts';

export function configFor(worktree: string): LoadedConfig {
  try {
    return loadConfig(worktree);
  } catch (error) {
    if (error instanceof ConfigError) {
      fail(error.message);
    }
    throw error;
  }
}

// Refuses when a guardrail file the config points at is missing, empty, or still has questions.
export function requireFileRows(worktree: string, loaded: LoadedConfig): void {
  const misses: Row[] = [];
  startRows({
    repo: worktree,
    config: loaded.config,
    configDir: loaded.dir,
    base: undefined,
    emit: (row) => {
      if (row.status === 'miss') misses.push(row);
    },
  });
  if (misses.length > 0) {
    fail(`the guardrails are not ready:\n${misses.map((row) => formatRow(row)).join('\n')}`);
  }
}

// Refuses without a ready `doctor` record for this config. With `hash: false`, it checks only that
// a ready record exists for this version, because the slice's own freeze decides the hash.
export function requireDoctorRecord(worktree: string, current: ConfigHash, options = { hash: true }): void {
  const name = repoName(worktree);
  const problem = recordProblem(name, options.hash ? current : undefined);
  if (problem) {
    fail(problem);
  }
}

// `allow --config`: the person accepts the config as it is now. Only the person runs this.
export function allowConfig(): void {
  const dir = neededSlice();
  const worktree = readLine(file(dir, 'worktree'));
  const loaded = configFor(worktree);
  requireFileRows(worktree, loaded);
  const current = configHash(loaded);
  const previous = readFreeze(dir);
  const changed = previous ? changedFiles(previous.files, current.files) : current.files.map((line) => line.split('\t')[0] ?? '');
  writeFreeze(dir, current);
  appendLine(file(dir, 'config-allowed.log'), `${isoNow()}\t${changed.join(', ') || 'no change'}`);
  say(
    changed.length > 0
      ? `the gate now accepts the config as it is: ${changed.join(', ')}`
      : 'the config is the same as the slice recorded; nothing changed',
  );
}
