import { basename, dirname, join } from 'node:path';

import { exists } from '../files.ts';
import { git, gitOk, gitOut, mainCheckout } from '../git.ts';
import { NAME } from '../name.ts';
import { fail, say } from './common.ts';

// A read-only copy of a reference commit beside the main checkout. Prints its path.
export function reference(args: string[]): void {
  const [commit, branch] = args;
  if (!commit || args.length > 2) {
    fail(`usage: ${NAME} ref <commit> [branch to fetch]`);
  }
  const main = mainCheckout(process.cwd());
  if (!main) {
    fail('run this inside a git checkout');
  }
  const has = (): boolean => gitOk(main, ['cat-file', '-e', `${commit}^{commit}`]);
  if (!has()) {
    if (!branch) {
      fail(`${commit} is not here; give the branch that holds it`);
    }
    git(main, ['fetch', '-q', 'origin', branch]);
    if (!has()) {
      fail(`${commit} is not on origin/${branch}`);
    }
  }
  const short = gitOut(main, ['rev-parse', '--short=10', commit]);
  const path = join(dirname(main), `${basename(main)}-ref-${short}`);
  if (!exists(path)) {
    const added = git(main, ['worktree', 'add', '-q', '--detach', path, commit]);
    if (added.status !== 0) {
      fail(`could not make the reference worktree: ${added.stderr.trim()}`);
    }
  }
  say(path);
}
