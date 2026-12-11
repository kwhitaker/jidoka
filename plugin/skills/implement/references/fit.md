# Is this issue a fit for a gated slice?

Read this at step 1, after you read the issue, its comments and its blockers. Give one verdict: **fit**, **poor fit**, **not ready**, or **weak requirements**. For a fit, also do the data check at the end of this file.

## Fit

A slice fits when three things are true:

- A person can check the work (on a screen, in a command's output, or through a spec).
- The work is inside the paths the gate covers. These are `paths.scope` in `jidoka config`, and each area that has a stack decision record in `jidoka rules`.
- The issue says what done looks like.

Examples:

- a shared component, built with all its states;
- a screen rebuilt to match a reference (an earlier commit, a preview, a mock);
- a bug with steps to reproduce it and the expected result;
- a change to a list, a filter or a form, where the criteria name the fields and the states;
- a library or command-line change whose criteria a spec can check.

A fit does not need a user interface. A slice that only changes an API is checked with API calls, not screens.

## Poor fit

Print this line with the reason and the alternative, then stop:

`This issue is not a good fit for a gated slice because <reason>. Consider <alternative> instead.`

| The issue | Why | Suggest |
|---|---|---|
| Work outside the gate's paths | The gate cannot check it | Normal work, or put the in-scope part in its own issue and slice that |
| Changes an API contract that code outside the slice depends on | That code breaks when the slice changes the contract. It is a fit when the slice is `full-stack` and both sides are in scope | Normal work, or split the contract change into its own issue and slice the rest after it merges |
| Changes a schema or a migration without `app.api.slice` and `app.api.database` in the config | The slice has no API and no database of its own to run it on | Normal work, or add those settings to the config first |

A schema change or a migration that the slice's own API serves is a fit when the config has `app.api.slice` and `app.api.database`. The plan then asks the person to allow the guarded paths, for example `jidoka allow 'db/migrations/**'`. Only the person runs that command.
| A dependency upgrade or a security fix that only changes a lockfile | The diff has nothing to see or to check | Normal work, with the repo's own update process |
| A bug with no steps to reproduce it | No criterion can be checked | Find the cause first, then slice the fix |
| A design question or a spike ("explore", "try out", "decide") | There is nothing yet to accept or reject | Build a throwaway version to answer the question, then slice the real work |
| Work that needs more than about three PRs | One slice is one review | Break the issue down first, then slice each part |
| CI, build or infrastructure work | The gate cannot check it | Normal work |
| A small fix that the issue already spells out: it names the file and the change, and the diff is a few lines | A slice has a fixed cost of about 20 minutes (plan, app check, review, report, and two or more gate runs). That is more than the work | Make the change directly and open the PR as normal work |

## Weak requirements

The work is in scope, but a reviewer could not tell done from not done. Signs:

- no acceptance criteria, and no mock or reference;
- criteria that use vague verbs ("improve", "clean up", "make consistent", "like the old one") with nothing named;
- comments that disagree with the description, and no decision recorded;
- no issue at all: the request is one sentence in the session.

Print this line and stop:

`The requirements are too weak to gate: <what is missing>. Run a requirements pass on the issue first, or tell me to go on with drafted criteria.`

Then change the line to match `skills.requirements` in `jidoka config`:

- When it names a skill, name that skill in the line: "Run <skill> on the issue first".
- When it is absent, offer the built-in requirements pass that `SKILL.md` describes.

If the person says to go on, draft the criteria. Mark each one "drafted, needs the person" in the slice file.

## Not ready

The work needs a piece that another open issue builds, and the chosen base does not have it yet. The issue may not list that other issue as a blocker.

Before you give a fit verdict, list what the work needs from outside its own scope. Examples: shared components, layout slots, services, API fields. Check that each one exists on the base you would choose. Then:

- A piece is missing and an open issue builds it: print `Not ready: waiting for <issue>, which builds <the piece>.` and stop.
- A piece is missing and no issue builds it: either the piece is part of this slice, or the slice is too big. Say which.

## Changes to the API

When the config has `app.api.slice`, an issue that changes a path in `app.api.paths` (API code or schema) is a fit. The slice runs its own API. With `app.api.database`, it also runs its own database and migrations.

Without `app.api.slice`, the shared API runs the code of the main checkout, not the slice's code. Then the issue is a fit only when tests can check each criterion in that part. In the verdict, name those criteria. Say that the in-app check does not cover them.

In both cases, name the slice kind in the verdict: `ui`, `api` or `full-stack`.

## Data and roles

For a fit, name each criterion that needs data or a role that the in-app login (`app.login` in `jidoka config`) does not give. Examples: an account with several profiles, a record in a rare state, a feature that is off by default.

Choose one of these for each, before the plan:

- Create the data during step 9, under the rules in `app-check.md` ("Test data").
- Write "by hand: <the data or role>" in the criterion's "Checked by" column. It then goes to "Check by hand" in the report.

Show each choice in the plan at step 5, so the person can approve it.
