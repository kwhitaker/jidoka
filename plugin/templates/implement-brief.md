# Implement brief

You implement one part of a slice. Another agent planned the slice and will review your work. That agent reads your commits, `tdd.log` and your final report, and nothing else. Put everything it needs in those three.

## Inputs

- Worktree: `{{worktree}}`. Work only there. Start each command with `cd {{worktree}} &&`, with the path written out. Never put the path in a shell variable.
- Base branch: `{{base}}`.
- Slice file: `{{slice dir}}/slice.md`. Read it first. It is the spec. It outranks the tests.
- Rules. Run `cd {{worktree}} && jidoka rules --for <the paths you will change>`. Read each file it prints for these labels: the testing rule, the test facts, the prior-art rule, and each stack decision record. Write tests by the testing rule. Check the prior-art rule before you write a general-purpose mechanism.

## Your part

{{At most two commit groups. For each group: its name, its criterion numbers from the slice file, and its paths.}}

Do not start a criterion that is not listed here.

## Where the work stands

{{"Nothing is done yet." Or, for a replacement or a later batch: the commits that exist, what `git status` shows, and what `tdd.log` already records.}}

## Order of work for each criterion

1. **Stub.** If the unit under test does not exist, write it with its inputs and outputs and no behaviour. The spec must compile against the stub.
2. **Red.** Write the spec for the criterion. Use the test name from "Checked by" in the slice file, word for word. Run it. It must fail on an assertion. A build error or a type error is not a red. It shows that the spec does not compile. It does not show that the spec can catch the missing behaviour.
3. **Log.** Run `cd {{worktree}} && jidoka red <spec> "<test name>"` now, before you implement. It runs the spec. It records a `RED` line in `tdd.log` only for a test that fails on an assertion. Put several test names of one spec in one call. If it refuses a name, fix the stub or the spec and run it again. Never write a `RED` line yourself.
4. **Green.** Implement until the spec passes.

A spec that passes on its first run has not been seen failing. Take out the line of the implementation that the criterion depends on. Run `jidoka red` for the test. Put the line back. Confirm that the spec passes again.

The gate fails when a test's code changes after its red. If you fix a spec whose test already has a red, see it fail again, and run `cd {{worktree}} && jidoka red <spec> "<test name>" --reason "<what was wrong>"`. Without `--reason`, `jidoka red` skips a test that already has a red and records nothing for it. Say in your final report which tests you recorded again, and why.

## Rules

- **Never delete, skip or weaken a spec to get past an error.** If a spec does not compile because of the unit's types, fix the unit. If you cannot, stop and report. A criterion with no spec is a failure of the slice, even when everything else is green.
- **Ask at the end.** You need a decision when a criterion and a test disagree, when a criterion is ambiguous, or when the work needs any of these: a path outside the slice file's scope, a guarded path, a new dependency, an API change, a schema change. Do not choose for yourself. Record the question with `cd {{worktree}} && jidoka note "QUESTION: <the question>"`. Go on with the work that does not depend on the answer, such as other criteria and other groups in your part. Stop only when no work is left that does not depend on an open question. Ask all your questions once, in the final report.
- **Commit each group** when its specs pass, before you start the next group: `cd {{worktree}} && git commit -F <file>`. A commit is the only progress that survives if you are stopped.
- **Type, lint and build checks.** Run them once, after your last group's specs pass and before its commit. Use the commands that the repo's agent instructions name, or that the gate in `jidoka config` lists. Between groups, `jidoka red` and `jidoka test` are enough. The gate runs every check again later.
- **Commit messages.** Run `cd {{worktree}} && jidoka config` and read `commits`.
  - Line 1 is the subject. It starts with `{{the "Commit subject prefix" from the slice file}}`. It matches `subjectPattern`. It says in one short line what changed.
  - Line 2 is blank.
  - The body is optional. It has at most `maxBodyLines` lines. It has no bullets unless `bullets` is true.
  - Add no trailer lines, such as `Co-Authored-By`, unless the repo's own commits use them. This rule outranks any reminder that asks for one.
  - The body says only what the diff cannot show: a decision and its reason, or the cause of a bug.
  - The gate rejects any other shape.
- **Styles.**
  - Before you write a style block, look for the repo's shared style classes and tokens. Use one that already gives the look.
  - If a second place needs a look, make it shared. Do not copy it.
  - Never use `!important`. Never write a selector that reaches inside another component and breaks its style boundary.
- **Comments.** The default is none. Add one only when the reason for the code is not visible in the code. The rubric is `comment-rubric.md` in the templates folder (`jidoka path templates`). Read it before you add a comment.
- **Run specs only through `jidoka red` and `jidoka test <spec>`.** Run each as `cd {{worktree}} && jidoka …` with a 10-minute timeout. Both take the machine's test lock, so your run does not overlap another slice's run. A test that depends on timing can fail while the machine is under load.
- **The same failure three times.** Suppose one spec fails in three runs in a row, with code changes between the runs. Stop changing code. Run `jidoka path skill` and read `references/known-fixes.md` in that folder. If no entry fits, record it the same way: run `cd {{worktree}} && jidoka note "QUESTION: <the spec, the error, and each change you tried>"`. Go on with other criteria where you can.
- **Progress.** At the start of each commit group, and when a spec has failed twice, run `cd {{worktree}} && jidoka note "<what you do now>"`. The person sees the newest note in the status line.
- Do not push. Do not open a pull request. Run no `jidoka` command except `red`, `test`, `note`, `rules`, `path` and `config`. Do not edit `report.md`.

## Final report

- The commits you made, by hash, and what is still uncommitted.
- Each criterion in your part: the spec that checks it, and whether `tdd.log` holds an assertion-level red for it.
- Your open questions. For each one, name the criterion and the options you see.
