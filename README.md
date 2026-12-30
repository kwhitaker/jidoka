# jidoka

*Jidoka* (自働化) is the Toyota term for automation that stops itself when something is wrong, so a person handles the exception instead of watching the machine. Toyota explains it as "automation with a human touch" on its [Toyota Production System](https://global.toyota/en/company/vision-and-philosophy/production-system/) page.

This tool does that for coding agents. It runs one issue as a gated slice: the agent works in its own worktree, cannot end its turn until the gate passes or it blocks with a question, and hands back a report with evidence from the running app.

Pre-release. It runs slices in daily use, but the commands, the config format and the slice files can change without notice.

## How a slice runs

You start a slice with `/jidoka:implement <issue>` in a fresh Claude Code session. From there:

1. The agent reads the issue, its comments and the issues that block it, and judges the fit. A poor fit stops here, with the reason and what to do instead.
2. It makes a worktree on a new branch and runs the repo's setup.
3. It writes the slice file: the acceptance criteria, and for each one how it gets checked (a spec, a screen, an API call, or by hand).
4. **It shows you the plan and waits.** This is the only planned stop. You approve it, or change it.
5. It turns the gate on. From now on a Stop hook refuses to let the session end until the gate has a recorded pass on the current tree, or the agent blocks.
6. Subagents write the tests and the code together. Every spec the plan names must have a recorded red, a test that failed on missing behaviour before the code made it pass.
7. A reuse pass over its own diff looks for code that already exists.
8. It checks the work in the running app. A UI slice takes screenshots. An API slice records calls against an API of its own, on its own copy of the database.
9. A fresh subagent on a stronger model reviews the change without seeing the agent's reasoning. The agent fixes each real finding, or rejects it with a reason.
10. It writes the report, runs the gate one last time, and ends with a review message and a page of the evidence.

You review the report and the evidence, not the transcript. Nothing gets pushed until you say so.

When the agent can't go on — a question only you can answer, or the same failure three times — it runs `jidoka block`, which turns the gate off, records why, and sends a desktop notification.

## What the gate checks

The repo's own commands, such as type check, lint, unit tests and build. Then the built-in checks:

- the tree is committed;
- the diff adds no skipped or focused test, no lint disable and no type-check ignore;
- the test count does not drop;
- each spec the plan names exists and has a recorded red;
- no test changed after its red, unless it was seen failing again and recorded with a reason;
- commit messages have the repo's shape;
- the lint suppression baseline does not grow;
- no added comment names a ticket, holds dead code or draws a divider;
- no guarded path changed, unless you allowed it;
- the config, the gate and the guardrail files are the same as when the slice started;
- each criterion checked in the running app has evidence named in the report;
- the report is complete.

The agent can't loosen its own gate. `jidoka allow` is the only way past a guarded path or a changed config, and the hook refuses it from the agent.

## When not to use it

A slice is slow on purpose. The two trial runs took 29 and 57 minutes from start to finish, and most of that was the agent, not the person. For a one-line fix, a normal session is faster.

It is also the wrong tool for:

- work the gate can't check: CI, build or infrastructure changes, or a dependency upgrade that only changes a lockfile;
- a bug with no steps to reproduce it;
- a spike or a design question, where there is nothing yet to accept or reject;
- an issue that needs more than about three PRs (break it down first);
- a schema change in a repo with no per-slice API and database in its config;
- work you want to steer step by step.

The agent checks these at step 1 and stops with a suggestion when the issue doesn't fit.

## What it needs

- **Claude Code.** It is the only supported tool today. Cursor, Gemini CLI, OpenCode and Copilot are follow-ups.
- **Node 22.18 or later, git and npx,** on Linux, macOS or Windows.
- **Google Chrome or Playwright Chromium** for screenshots of a UI slice.
- **A tracker:** GitHub issues through `gh`, Linear through Claude's Linear connector, or none, in which case the agent asks you to paste the issue.

## Install

```sh
git clone https://github.com/kwhitaker/jidoka.git
cd jidoka
plugin/bin/jidoka install --tool claude-code
```

On Windows, run `plugin\bin\jidoka.cmd install --tool claude-code`.

`install` registers the checkout as a Claude Code plugin marketplace, installs the plugin, and puts a `jidoka` command on your PATH. Then start a new Claude Code session.

### Use your own skills

jidoka needs no other skills, but it can hand two steps to ones you already use:

- **`requirements`** runs when an issue's criteria are too weak to check. Without one, the agent asks its own short list of questions.
- **`extraReview`** runs beside the fresh review at step 10, never in place of it.

Set them with `install --requirements-skill <name>`, or under `"skills"` in `~/.config/jidoka/settings.json`. A repo's config can set them too, and the repo wins. Matt Pocock's skills, the `mattpocock-skills` plugin in the official Claude Code marketplace, fit both:

```json
"skills": {
  "requirements": "mattpocock-skills:grilling",
  "extraReview": "mattpocock-skills:code-review"
}
```

## Set up a repo

Each repo needs a config. It goes in `.jidoka/config.json` in the repo, or in `~/.config/jidoka/projects/<repo>/config.json` if the team hasn't agreed to it yet. `<repo>` is the repo name from `origin`.

A small start for a pnpm repo with Vitest:

```json
{
  "paths": {
    "source": "src",
    "specSuffix": [".spec.ts"],
    "guarded": ["package.json", "pnpm-lock.yaml", ".github/**"]
  },
  "testRunner": "vitest",
  "tracker": { "kind": "github" },
  "setup": [["pnpm", "install", "--frozen-lockfile"]],
  "gate": [
    { "check": "cleanTree" },
    { "name": "type check", "run": ["pnpm", "typecheck"] },
    { "name": "lint", "run": ["pnpm", "lint"] },
    { "name": "unit tests", "run": ["pnpm", "test"] },
    { "check": "noDisabledChecks" },
    { "check": "testCountNotLower" },
    { "check": "noConfigChanges" },
    { "check": "commitMessages" },
    { "check": "criteriaSpecs" },
    { "check": "criteriaEvidence" },
    { "check": "reportWritten" }
  ],
  "guardrails": {
    "testing": "generic",
    "priorArt": "generic",
    "commands": {
      "typecheck": ["pnpm", "typecheck"],
      "lint": ["pnpm", "lint"],
      "test": ["pnpm", "test"],
      "format": ["pnpm", "format:check"]
    }
  }
}
```

Then, in the repo:

```sh
jidoka guardrails init   # drafts the test facts and stack decision records the repo is missing
jidoka doctor            # checks the machine and the repo; refuses on any MISS
```

The gate is only as good as what it knows about the repo, so `doctor` always refuses until each item is present. Every `MISS` line names its fix. When an item really doesn't apply, waive it under `guardrails.waivers` with a reason, and the reason goes into every report. A slice won't start until `doctor` prints ready for the config as it is now.

With `app.api.paths` set, `doctor` also asks for `app.api.httpTests`: globs for the tests that call the API through HTTP. Each criterion checked by an API call must name one, or the config waives `httpTests`.

Screens, logins and a per-slice API with its own database live under `app` in the config. If the API falls back to production settings when a variable is missing, list the variable in `app.api.slice.requireEnv`: `doctor` misses and `serve` refuses until it is set to a value you allow. [`examples/pnpm-postgres/`](examples/pnpm-postgres/README.md) has a full config with all of them, and says what each part does. `jidoka config` prints the whole config with its defaults.

## Development

Needs Node 22.18 or later.

```sh
npm install     # sets core.hooksPath to .githooks
npm test
npm run scrub
```

`npm run scrub` refuses when a word from your scrub list appears anywhere in the repo or its history. The list lives outside the repo, at `~/.config/jidoka/scrub-words` or the path in `JIDOKA_SCRUB_WORDS`, because it holds the names it guards. The `pre-push` hook runs the same check. CI reads the list from the `SCRUB_WORDS` secret.

Some choices are easy to undo by mistake: Node as the only runtime, the Stop hook that never runs the gate, `doctor` that always refuses. Each has a short record in [`docs/decisions/`](docs/decisions/README.md). Read the one that covers a change before you make it.

## Licence

MIT
