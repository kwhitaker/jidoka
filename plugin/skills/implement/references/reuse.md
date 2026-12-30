# Reuse pass

Read this at step 8. You review the slice's own diff for reuse. This is not a review of taste.

Get the diff with `cd <worktree> && git diff <base>...HEAD`. Work only on code that this diff adds.

## What to do

1. **Replace code that already exists elsewhere.** If the platform, the framework, the repo's shared code or an installed package does what the diff adds, use that and remove the new code. Search by the prior-art rule. `jidoka rules` lists it.
2. **Remove duplication inside the diff.** This includes style rules. When the diff repeats one look, move it to the one shared place the repo already uses for shared styles.
3. **Delete dead code and unused imports** that the diff added.

## What not to do

- Do not touch code outside the diff.
- Do not restructure working code for taste.
- Do not change behaviour.
- Do not change, skip or delete a test that has a `RED` line in `tdd.log`. The gate fails when its code changes.

## Checks and commit

- Run the specs that the diff touches with `jidoka test <spec>`.
- Run one type, lint and build check before the commit.
- Make one commit. Follow the repo's commit rules in `commits` from `jidoka config`.

If nothing changes, make no commit and say so. The orchestrating agent records it.

## Report

Write one line for each change: what changed, and why.
