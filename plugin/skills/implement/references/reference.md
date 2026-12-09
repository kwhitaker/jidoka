# Working from a reference

Read this when the issue names a reference, or the slice file has a `Reference` line. A reference is something that already shows the result: an earlier commit or PR, a preview URL, or a mock. If the issue names one and the slice file does not, add it at step 4.

## Get the reference into view

- **A commit:** run `jidoka ref <commit> [branch]`. It makes a read-only worktree of that commit and prints its path. Read the reference's source there. Write the commit in the `Reference` line, not the path, because the path differs on each machine.
- **A branch with no commit named:** ask the person for the commit at step 5. A branch moves, and a slice compares against one fixed state.
- **A preview URL or a mock:** open or read it as it is. Capture the screens that the criteria name.

## What the reference is for

The reference shows what the result looks like and how it behaves. It does not set how to build it.

- Build with the repo's current components, tokens and rules. Do not copy code from the reference, because it may be obsolete.
- Match the reference's behaviour and structure.
- A **big visible difference** blocks the slice. It is a layout change, a missing or added element, or a changed flow. Remove it, or stop and ask.
- Report small differences, such as a few pixels of spacing, in the report's Deviations section.
