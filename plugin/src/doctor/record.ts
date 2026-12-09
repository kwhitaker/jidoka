// The ready record: what `doctor` found the last time it ran for a repo. `new` and `start` refuse
// without a ready record whose version and config hash match what they find now. The base is not
// in it, so a base that moves does not force a new `doctor` run.
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { changedFiles, type ConfigHash } from '../config-hash.ts';
import { readText, writeText } from '../files.ts';
import { WAIVABLE, type Waiver } from '../guardrails.ts';
import { NAME } from '../name.ts';
import { stateHome } from '../paths.ts';
import { VERSION } from '../version.ts';

export type DoctorRecord = ConfigHash & {
  version: string;
  ready: boolean;
  // False when doctor ran with --skip-machine.
  machine: boolean;
  checkout: string;
  time: string;
  waivers: Waiver[];
};

export function recordFile(repoName: string): string {
  return join(stateHome(), 'doctor', `${repoName}.json`);
}

export function writeRecord(repoName: string, record: DoctorRecord): void {
  const path = recordFile(repoName);
  mkdirSync(join(stateHome(), 'doctor'), { recursive: true });
  writeText(path, `${JSON.stringify(record, null, 2)}\n`);
}

function isWaiver(value: unknown): value is Waiver {
  if (typeof value !== 'object' || value === null) return false;
  const { item, reason } = value as { item?: unknown; reason?: unknown };
  return WAIVABLE.some((known) => known === item) && typeof reason === 'string';
}

export function readRecord(repoName: string): DoctorRecord | undefined {
  const text = readText(recordFile(repoName));
  if (!text) return undefined;
  try {
    const value = JSON.parse(text) as Partial<DoctorRecord>;
    const files = Array.isArray(value.files) && value.files.every((line) => typeof line === 'string') ? value.files : undefined;
    const waivers = Array.isArray(value.waivers) && value.waivers.every(isWaiver) ? value.waivers : undefined;
    if (typeof value.hash !== 'string' || !files || !waivers || typeof value.ready !== 'boolean') {
      return undefined;
    }
    return {
      hash: value.hash,
      files,
      version: typeof value.version === 'string' ? value.version : '',
      ready: value.ready,
      machine: value.machine === true,
      checkout: typeof value.checkout === 'string' ? value.checkout : '',
      time: typeof value.time === 'string' ? value.time : '',
      waivers,
    };
  } catch {
    return undefined;
  }
}

// Why the record does not let a slice start, or undefined when it does. Without `current`, the
// config hash is not compared.
export function recordProblem(repoName: string, current?: ConfigHash): string | undefined {
  const record = readRecord(repoName);
  const rerun = `Run '${NAME} doctor' in the main checkout, at the base, and fix what it reports.`;
  if (!record) {
    return `${NAME} doctor has no record for ${repoName} (${recordFile(repoName)}). ${rerun}`;
  }
  const where = record.checkout ? ` in ${record.checkout}` : '';
  if (!record.ready) {
    return `the last ${NAME} doctor run${where} (${record.time}) was not ready. ${rerun}`;
  }
  if (record.version !== VERSION) {
    return `${NAME} doctor last ran with version ${record.version || 'unknown'}, and this is ${VERSION}. ${rerun}`;
  }
  if (current && record.hash !== current.hash) {
    const changed = changedFiles(record.files, current.files);
    return `these files changed after the last ${NAME} doctor run${where}: ${changed.join(', ')}. ${rerun}`;
  }
  return undefined;
}
