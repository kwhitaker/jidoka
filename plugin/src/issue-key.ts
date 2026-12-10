// The issue key that commit subjects carry, found from the slice id.
import type { Config } from './config.ts';

// Without tracker.key, a slice id such as abc-12 gives the key ABC-12.
const SLICE_KEY = /^[a-z][a-z0-9]*-[0-9]+$/;

export function issueKey(config: Config, sliceId: string): string | undefined {
  const template = config.tracker.key;
  if (template) {
    const number = /-([0-9]+)$/.exec(sliceId)?.[1];
    return number ? template.replaceAll('{number}', number) : undefined;
  }
  return SLICE_KEY.test(sliceId) ? sliceId.toUpperCase() : undefined;
}

export function subjectPrefix(config: Config, sliceId: string): string | undefined {
  const template = config.commits.subject;
  if (template === undefined) {
    return undefined;
  }
  const key = template.includes('{KEY}') ? issueKey(config, sliceId) : '';
  if (key === undefined) {
    return undefined;
  }
  return template.replaceAll('{KEY}', key).replaceAll('{id}', sliceId);
}

// Why commits.subject cannot get a correct key from this slice id, or undefined when it can.
export function keyProblem(config: Config, sliceId: string): string | undefined {
  if (!config.commits.subject?.includes('{KEY}')) {
    return undefined;
  }
  const key = issueKey(config, sliceId);
  const template = config.tracker.key;
  if (key === undefined) {
    return template
      ? `slice id '${sliceId}' does not end in -<number>, so tracker.key "${template}" gives no issue key`
      : `slice id '${sliceId}' is not <letters>-<number>, so it gives no issue key for commits.subject. Set tracker.key in the config, for example "ABC-{number}"`;
  }
  const pattern = config.tracker.keyPattern;
  if (pattern && !new RegExp(pattern).test(key)) {
    const fix = template ? 'Correct tracker.key' : 'Set tracker.key in the config, for example "ABC-{number}"';
    return `slice id '${sliceId}' gives the issue key ${key}, which does not match tracker.keyPattern ${pattern}. ${fix}`;
  }
  return undefined;
}
