import { join } from 'node:path';

import { readLines, readText } from '../files.ts';
import { NAME } from '../name.ts';
import { testFingerprint } from '../test-block.ts';

// Each test whose source is not what its last recorded red ran. A line without a fingerprint comes
// from an older version, or from a test whose source could not be found.
export function changedSinceRed(tddLog: string, cwd: string): string[] {
  const last = new Map<string, { spec: string; title: string; hash: string | undefined }>();
  for (const line of readLines(tddLog)) {
    const [tag, , spec, title, , hash] = line.split('\t');
    if (tag === 'RED' && spec && title) {
      last.set(`${spec}\t${title}`, { spec, title, hash });
    }
  }
  const misses: string[] = [];
  for (const { spec, title, hash } of last.values()) {
    if (!hash) continue;
    const now = testFingerprint(readText(join(cwd, spec)), title);
    if (now === hash) continue;
    const what = now === undefined ? 'was removed, renamed or moved' : 'changed';
    misses.push(
      `the test "${title}" in ${spec} ${what} after its red. Put it back. If the test itself was wrong, ` +
        `see it fail again and run '${NAME} red ${spec} "<test name>" --reason "<why it changed>"'.`,
    );
  }
  return misses;
}
