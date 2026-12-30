---
name: implement
description: Run one tracker issue as a gated slice in its own worktree, and hand back a report with evidence.
argument-hint: <issue> [single|propose|split] [base <branch>] [strong]
disable-model-invocation: true
---

# Implement a gated slice

A slice is one issue, on one named branch, in its own workspace. A turn-end hook watches the slice. It refuses to let you end a turn unless the gate has a recorded pass on the current tree, or the slice is blocked. The person reviews the report and the evidence, not your transcript. Anything they need must be in the report.

## What this needs

- **A checkout of the repo.** Start in the main checkout or in any worktree of it.
- **A passing `jidoka doctor`.** Run it first. If it prints a `MISS`, show its output to the person and stop. The person fixes the machine. You do not. `jidoka new` and `jidoka start` refuse until `doctor` has a ready record for the config as it is now.
- **Access to the tracker.** Run `jidoka config` and read `tracker.kind`. For `github`, read with `gh issue view <n> --json title,body,comments`. The plain `--comments` form can print nothing. For `linear`, use the person's Linear connector if the session has one. Otherwise, and for `none`, ask the person to paste the issue and its comments.
- **The adapter line.** When the skill starts, the tool adapter adds one line that begins `jidoka:`. It gives the session id, the support level, and how to set a model tier for a subagent. Without that line, pass `--session hook` to `jidoka new` and `jidoka start`, report support level 0, and run every subagent on the session's own model.

`jidoka help` lists every command.

## Running commands

- **Start every `jidoka` and `git` command, and every package-manager command, with `cd <worktree> &&`.** A `cd` in one shell call does not carry to the next call. `jidoka` finds the slice from the folder of that one call. Write the worktree path out in full. Never put it in a shell variable: a hook that reads the command cannot expand the variable, and it may refuse the command.
- **Long commands.** `jidoka check`, `jidoka red`, `jidoka test`, `jidoka setup`, `jidoka api start` and installs can take minutes. So can `jidoka serve` for an api or full-stack slice, which makes a database, runs migrations and starts an API. The test commands also wait while another slice holds the machine's test lock. Give each a 10-minute timeout, or run it in the background and wait for it to finish.

## Invocation

`implement <issue> [single|propose|split] [base <branch>] [strong]`

- `<issue>` is the tracker's reference for the issue. The slice id is that reference in lowercase. GitHub issue 123 in the repo `shop` gives `shop-123`. The key `ABC-12` gives `abc-12`.
- **PR policy.** `single` is the default: one PR, with the commits in an order that lets the branch be split later. `propose` plans one PR and shows a split beside the plan when the plan passes about 400 changed lines. `split` plans several PRs.
- `strong` runs every subagent on the strong tier. Without it, the tier rules under Subagents apply.
- **One slice per fresh session.** If this session already holds other work, tell the person to start the slice in a new session, and stop.
- Derive everything else. Ask the person only for what this skill gives you no way to find.

## What this skill outranks inside a slice

- In-app check rules in the repo's or the person's agent instruction files: which port, which login, which browser server.
- Any test-first skill, on the question of when a test is frozen.

Everything else in those files still applies.

## Say what you do

The person may watch the session. Print one plain line:

- at the start of each step;
- when you start a subagent, and when it returns, with its result in one sentence;
- each time you retry something that failed, with the count and the new approach.

Run `jidoka note "<the same line>"` too, so the status line shows it. Before `jidoka new` there is no slice, and a note records nothing.

**The repeat-failure rule.** The third time one failure comes back after code changes, stop changing code for it. Print the failure, its error, and each change you tried. Read `references/known-fixes.md` in the skill folder (`jidoka path skill` prints the folder). If no entry fits:

1. If a fast-tier subagent made those changes, take the step over on the strong tier, and say so in the report.
2. If the strong tier already had three gate runs on this failure, run `jidoka block` with the summary.

## Steps

**A restarted session.** If `jidoka status` already lists a slice for this issue, do not start again. Read its slice file, `tdd.log` and report, and go on from the step it shows. From step 6 on, first run `cd <worktree> && jidoka start --session <id>`, so the gate applies to this session. On a blocked slice, do this only after the person answered the block. If the slice waited on another issue and that issue's branch now exists, run `cd <worktree> && git fetch && jidoka base <that branch>`.

Run `jidoka step <n>` at the start of each step from 5 on, and again when you go back to an earlier step (for example to 7, to fix a review finding). Each time the kind of work changes to the work of an earlier step, run `jidoka step` for that step first. The status line shows only the step you last recorded. `jidoka new` records step 4.

**1. Read the issue.** Read the issue, its comments, and the issues that block it, as `tracker.kind` says. Judge the fit with `references/fit.md`. It gives the verdict lines. The verdict also names the slice kind the issue will most likely have: `ui`, `api` or `full-stack`. Judge it from the paths the change will touch and `app.api.paths` in `jidoka config`. On a poor fit, or an issue that is not ready, print the verdict line and stop. On weak requirements: if `skills.requirements` names a skill, suggest that the person run it on the issue. Otherwise offer the built-in pass. Ask the person the questions that would make each criterion checkable, one at a time. Draft criteria from the answers. Stop until the person answers. When a criterion needs a screen behind a login and `app.login` is not set in `jidoka config`, look for what the repo already has to log in a test account: seed users, fixture routes, a dev login route, or test accounts its docs name. Do not write anything yet. Done when you read the issue, its comments and its blockers, and printed the fit verdict.

**2. Choose the base.** Use the base the person named. Otherwise find the PR of each blocking issue.
- All merged, or no blockers: the base is the default branch (`origin/HEAD`).
- Exactly one unmerged, or one unmerged branch that contains the others: the base is that branch.
- Several unmerged branches that do not contain each other: run `jidoka block` with "Waiting for <issues>: …", and ask the person for a base.

Done when you can state the base and why.

**3. Workspace.** Read `workspace` in the config. For `worktree`, run `git worktree add --no-track ../<folder> -b <branch> <base>`. Without `--no-track`, a remote base becomes the branch's upstream. When the slice id already starts with `<main checkout folder>-`, the folder is the slice id. Otherwise the folder is `<main checkout folder>-<slice id>`. For example, `shop` and `shop-123` give `../shop-123`. `shop` and `abc-12` give `../shop-abc-12`. The branch name follows the repo's branch convention from its agent instructions. Without one, use `<slice id>-<short slug>`. For `checkout`, work in the main checkout on a new branch, and only when no other slice is active there. Run `cd <worktree> && jidoka setup`. Then, when the slice will be a `ui` slice or the config has no `app.api.slice`, and `app.api` in `jidoka config` has a `start` command, run `cd <worktree> && jidoka api start` in the background, so the API starts while you plan. Change the issue's status in the tracker only if `tracker.mayChangeStatus` is true. Done when the workspace is on its branch and setup passed. When you started the shared API, also wait until it is running or done. An api or full-stack slice with `app.api.slice` does not need the shared API.

**4. Slice file.** Run `cd <worktree> && jidoka new <slice id> --base <base> --session <id from the adapter line, or hook>`. If it refuses because of the issue key, show the person its message and stop. The person corrects `tracker.key` in the config and runs `jidoka doctor` again. No slice exists yet, so do not run `jidoka block`. Then fill `$(jidoka dir)/slice.md`.
- `jidoka start` derives the slice kind from the In scope paths and `app.api.paths`. Only when the paths mislead, set the kind by hand with a line `- Kind: <kind>` in the header list.
- Every criterion needs a source (an issue line, a mock, a recorded decision, or the reference) and a named check.
- A spec check has this form: `<spec file>`: "<test name>". The gate checks that the file holds a test with that name, so the name you write is the name the test must get.
- In an `api` or `full-stack` slice, a criterion that an API call checks names two things: a test that goes through HTTP and stays in the repo, and the call. For example: `routes.test.ts`: "rejects an empty name", and a call to the API. `app.api.httpTests` in `jidoka config` says which files count. `jidoka start` and the gate refuse a criterion that names only one. A waiver for `httpTests` lifts the rule. If the repo cannot run such a test and has no waiver, run `jidoka block` and ask.
- Where the issue gives no criteria, draft them and mark each "drafted, needs the person".
- Run `jidoka rules --for <path>` for each In scope path, and read every file it prints. Each In scope path must fall under a stack decision record. If one does not, `jidoka start` refuses with "no recorded stack decision". Then run `jidoka block` and say which area has none.
- If the issue names a reference, follow `references/reference.md`.

Done when `slice.md` has no `{{` placeholder and each criterion has a source and a check.

**5. Plan.** If step 3 started the shared API, run `cd <worktree> && jidoka api status` first. If nothing answers, show the end of the `jidoka api start` output with the plan, and ask the person to fix the API. Show the person the slice file and the plan, then wait. This is the only planned stop before the end. The plan holds:
- the criteria in commit groups, in commit order, with each criterion in exactly one group;
- a PR split beside it when the plan passes about 400 changed lines, whatever the PR policy;
- for each mechanism the change needs, its source under the prior-art rule;
- for an api or full-stack slice, three things. The slice kind. Each guarded path the slice must change (such as the schema and a migration folder), with a request that the person run `jidoka allow '<path or glob>'` in their own terminal after the yes. For each criterion checked in the running app, the request file (with any `--var`) that checks it, or the `jidoka http` call and why no request fits;
- each criterion that needs data or a role the in-app login does not have (`references/fit.md` says how to choose);
- when step 1 found that a login is needed and `app.login` is not set, one login proposal. The proposal says:
  - what the script does, step by step (for example: it calls the dev login route and prints the token as JSON, or it posts the test password and prints the session cookie);
  - which account it uses: a seed or test account, never the person's own;
  - where the credentials live: a file beside the script, never in the repo, never in the transcript;
  - that the script lives in `userConfigDir` from `jidoka config`, never in the repo.

Done when the person said yes to the plan, or changed it and said yes to the change. An answer to a question in the plan is not a yes. If the person answered only questions, show the plan with the answers in it and ask again.

The login script prints one JSON object. Each string value becomes a localStorage key for the app's origin. For an app that keeps its login in a cookie, put the `Set-Cookie` lines in a `cookies` list. The script finds the app's origin in the `JIDOKA_ORIGIN` environment variable and the API URL in `JIDOKA_API_URL`. When a slice API runs, that is the slice's own API.

After the person says yes to the login proposal, write the script and set `app.login` in the config file (`configFile` in `jidoka config`) before step 6. Never use the person's own credentials. The config changed after `jidoka new`, so ask the person to run `cd <worktree> && jidoka allow --config` in their own terminal. A hook refuses it when this session runs it. Then run `cd <worktree> && jidoka login` once to check the script. Do not print its output. If the person says no, the plan marks those criteria "by hand: <role>".

**6. Start.** Run `cd <worktree> && jidoka start --session <id>`. It prints the slice kind. With a slice API, there is nothing to add. If it prints the API-code note instead, say in the report that the in-app check does not cover that part, and check it with tests. Done when it says the gate is on.

**7. Tests and code.** Implement subagents on the fast tier do this step (see Subagents). They write the tests and the code together, one commit group at a time. Run `jidoka step 7` once before the first batch. These rules hold for each criterion with a spec check:
- Write tests by the testing rule and the test facts that `jidoka rules` lists.
- The test must fail on an assertion before its implementation exists. A build error is not a red test. A unit that does not exist yet starts as a stub: its inputs and no behaviour.
- Record each red with `jidoka red <spec> "<test name>"…`. Never write a `RED` or `AGAIN` line into `tdd.log` by hand. Notes on other lines are fine.
- After its red, the test is frozen, and the gate fails when its code changes. Do not weaken, skip or delete it. Formatting and whole-line comments may change. If a review finding shows that the test itself is wrong, change it, see it fail again, and record it with `jidoka red <spec> "<test name>" --reason "<why it changed>"`. Without `--reason`, `jidoka red` skips a test that already has a red and records nothing for it. The report must name each test recorded again.
- To run a spec without recording, use `jidoka test <spec>`. Never call the test runner directly. Both commands take the test lock.
- If a criterion and a test conflict, run `jidoka block` and say which.

Stay inside the In scope paths. Apply the prior-art rule before any general-purpose mechanism. Commit on the slice branch with `git commit -F <file>`. Never push and never open a PR. Run a command that changes a database, such as a migration tool, as `jidoka db run -- <command>`, after `jidoka serve` made the slice's database. This changes the slice's database and not the main checkout's. Then run `jidoka serve --restart` so the slice API uses the change.

Commit rules:
- The subject starts with the prefix that `jidoka new` printed (also in the slice file, as "Commit subject prefix"), and matches `commits.subjectPattern` from `jidoka config`. If the config sets neither, follow the repo's documented convention. The subject is one short line that says what changed.
- The body is optional. It has at most `commits.maxBodyLines` lines. Use bullets only if `commits.bullets` is true.
- The body says only what the diff cannot show: why the change was needed, a decision and its reason, or the cause of a bug.
- Write short, plain sentences with one idea each.
- Add no trailer lines, such as `Co-Authored-By`, unless the repo's own commits use them.

A good body: "Parse the date once, in the loader. The view had three copies that disagreed on time zones."

A body that is too long: a list of every field, state and input the new component handles.

Done when each criterion with a spec check has a `RED` line in `tdd.log`, and each commit group is committed and its specs pass.

**8. Reuse pass.** Follow `references/reuse.md` on the slice's own diff, in a fast-tier subagent. Commit the result as its own commit. Done when the commit exists, or you recorded that the pass changed nothing.

**9. Check in the app.** Follow `references/app-check.md`. Commit first: each capture and call records the commit it was saved at, and an in-scope file that is not committed counts as changed. A `ui` slice takes captures. Save each capture by bare file name, then move it into `$(jidoka dir)/evidence/` with `jidoka evidence collect <file name>`. An `api` slice takes no captures. It follows the API part of `references/app-check.md`. A `full-stack` slice may use both. Done when, for a `ui` slice, each criterion decided by `screen` has every capture variant that `app.captures` asks for, or the report says which capture is missing and why. For an `api` slice, done when each criterion checked in the running app has an API call file that the report names. For a `full-stack` slice, each such criterion has either.

**10. Fresh review.** Run `cd <worktree> && jidoka check` first. It writes `comments-added.txt`, which the reviewer reads, and it shows the failures to fix before the review. Find `review-brief.md` in the templates folder (`jidoka path templates`). Fill it, and send it to a fresh subagent on the strong tier that has not seen your reasoning. If `skills.extraReview` names a skill, run it beside the brief, never instead of it. Fix each real finding on correctness, spec, coverage, comments and prior art. For a prior-art **propose** finding, write the package proposal that the prior-art rule describes, then run `jidoka block`. Reject the other findings, and give the reason in the report. Record each return to an earlier step. Run `cd <worktree> && jidoka step 7` before you fix a finding. Run `cd <worktree> && jidoka step 9` before you retake a capture. Run `cd <worktree> && jidoka step 10` when you go back to the review. After the fixes, list the files that each fix commit changed (`git show --stat` or `git diff --name-only` on the fix commits). Retake only the captures of the criteria whose screens those files change. Do the same for API calls: repeat only the calls of the criteria whose behaviour the fix commits change. Keep every other capture and call. The gate fails each one that was saved before an in-scope file changed, until the report names it under "Evidence kept" with the reason the change does not affect it. In the report, name the captures and calls you retook, and say why you retook each one. Done when each finding is fixed or rejected with a reason.

**11. Report.** Replace every `TODO` in `$(jidoka dir)/report.md`.
- Paste real command output, and the output of `jidoka elapsed --steps`. For the gate output, run `cd <worktree> && jidoka check` now. Until the report is complete, it fails "report written". That failure is expected here.
- Never describe a capture you did not take.
- Write "Check by hand" for a coworker who has not read the report.
- Give the support level from the adapter line (0 without one), and every waiver that `jidoka config` lists.

Then run `jidoka evidence`. Done when no `TODO` is left and the evidence page exists.

**12. Stop.** Run `jidoka check`. It must print `gate: pass`. Then run `jidoka evidence --auto-open`. Leave any server the slice started running: the person reviews against it. End with a review message and nothing else, in this form:

```
Review <slice id>
Evidence page: <file URL that jidoka evidence printed>
App URL: <URL of the running app>
Slice API: <URL of the slice API>
Gate: pass on <short commit>

Check by hand:
1. <each step from the report's "Check by hand" section, word for word>

Open questions:
1. <each question from the report's "Open questions" section, word for word>
```

Write the `Slice API:` line only when the slice has a slice API. An `api` slice has no app of its own, and the root of its slice API shows an empty page. For an `api` slice, write `App URL: none (API only)`, and put the URL of the slice API on the `Slice API:` line. The person reviews the API calls on the evidence page.

Copy the steps and the questions whole. Do not shorten them. Do not replace them with a count. The person works from this message. With no open questions, write `Open questions: none` on one line. Then stop. Done when `jidoka check` printed a pass on the current tree, and the message holds every step and every question.

## Subagents

Use subagents for four roles: implement, reuse, review and fix.

- **Implement brief.** Find `implement-brief.md` in the templates folder (`jidoka path templates`). Fill it, and send it as the subagent's prompt. Add facts below it. Never shorten its rules.
- **Batches.** One implement subagent takes at most two commit groups. For more groups, run one subagent after another, each with a fresh brief. Between batches, read `tdd.log`, `git log` and the batch's final report. Confirm that each criterion in the batch has its spec. Fix what the batch got wrong, or carry the fix into the next brief, before the next batch starts.
- **Checks.** A subagent runs the type, lint and build checks once, before its last commit. Write the same rule into each fix and reuse brief. Add no per-commit checks below a brief. The gate runs them all.
- **A subagent that fails or is stopped.** Never start the role again from nothing. Never run `jidoka block` for it. Read `git status`, `git log` and `tdd.log`. Start a replacement with the same brief and "Where the work stands" filled from what you read. Say in the report that it happened.
- **Tiers.** Run the implement, reuse and fix subagents on the `fast` tier. Run the plan, the slice file, the review and the report on the `strong` tier. The session itself writes the plan, the slice file and the report. The adapter line says how to set a tier. With the `strong` argument, run everything on the strong tier.
- **Open questions.** When a subagent returns open questions, collect them. Ask the person once, with all of them together, not one at a time. A question that changes the plan follows the step 5 rule. A question that needs the person's decision and blocks the slice follows "When to block".
- **Waiting.** While a subagent runs, end your turn. The hook lets the turn end. The subagent's result starts a new turn. Never run `jidoka block` to wait: a block is for a decision the person must make, and it turns the gate off.

## When to block

Run `jidoka block "<what you need>"` and stop when:

- a criterion is ambiguous, conflicts with a test, or would force a big visible difference from the reference;
- the work needs an out-of-scope path, a guarded path that the plan did not name, a schema, migration or API contract change that the plan did not name and the person did not allow, or a new dependency;
- the gate fails for a reason outside the slice, or a failure survives the repeat-failure rule;
- passing would need a skipped test, a silenced lint rule, or a bigger suppression baseline;
- the in-app check cannot reach a screen it needs: there is no login, or the server is not running and `app.server` is `developer`;
- `jidoka api start` fails, or `jidoka serve` refuses because the API does not accept the dev server's origin. Put the command's message in the block;
- `jidoka serve` refuses because no slot is free on the machine, or because the slice's database cannot be made. A missing or old template needs `jidoka db refresh`, which only the person runs. Put the command's message in the block;
- the slice needs the work of another issue first. Start the reason with "Waiting for <issue>:".

A blocked slice with a clear question is a good outcome. A pass reached by weakening a check is not.

**After the person answers a block.** Run `cd <worktree> && jidoka start --session <id>` to turn the gate on again. Run `jidoka step` for the step you go back to, and go on from there. If the answer changed the config, the person runs `jidoka allow --config` first; `jidoka start` refuses until then.

## The gate

`jidoka config` prints the gate's steps under `gates` (a list of steps, or the path of a gate module to read). Each failure message says what to do. Know these common checks before you write code:

- the tree is committed;
- the diff adds no skipped or focused test, no lint disable, and no type-check ignore;
- the test count does not drop;
- each spec and test named in "Checked by" exists and has a recorded red;
- no test changed after its last recorded red;
- a criterion that names an API call also names an HTTP-level test, and the reverse, unless the config waives `httpTests`;
- commit messages have the shape from step 7;
- the suppression baseline does not grow;
- no added comment names an issue, a PR or a review, holds dead code, or draws a divider;
- no guarded path changed;
- the config, the gate module and the guardrail files outside the repo are the same as when the slice started. Never change them. `jidoka allow` is the person's command, in both its forms;
- each criterion checked in the running app has evidence that the report names: a `ui` slice needs a capture, an `api` slice needs an API call and no capture, a `full-stack` slice needs either. A criterion checked by hand needs none;
- no in-scope file, specs aside, changed after the commit a capture or call was saved at, unless the report keeps it under "Evidence kept" with a reason;
- the report is complete.

One gate or test run is active at a time across all slices, so a gate may wait in a queue.

## Shipping

After the pass, do nothing until the person names an action for this slice: push, or open a PR. Then read `references/shipping.md` and follow it.
