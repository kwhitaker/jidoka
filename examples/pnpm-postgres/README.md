# Example: a pnpm monorepo with a web app and a Postgres API

A full config for a repo shaped like this:

```
apps/web/       Vite app, Vitest
apps/api/       Node API, Prisma, Postgres, Vitest, a Bruno collection in apps/api/bruno/
docs/           test facts and decision records
```

Copy `config.json` and `login.mjs` into `.jidoka/` in the repo, or into `~/.config/jidoka/projects/<repo>/`. Then run `jidoka doctor` and fix what it names.

## What each part does

- **`app.dev`** starts a Vite dev server per slice, on the first free port in the list, pointed at the slice's API through `{api}`.
- **`app.api`** is the shared API, started from the main checkout. A `ui` slice uses it.
- **`app.api.httpTests`** says which tests call the API through HTTP. A criterion that an API call checks must also name one of them, because the saved call goes away with the slice and the test stays. A repo that can't run such a test waives `httpTests` under `guardrails.waivers`, with a reason.
- **`app.api.slice`** starts an API of the slice's own, from its worktree, for an `api` or `full-stack` slice. A slice is `api` when every In scope path in its slice file is under `app.api.paths`.
- **`app.api.slice.requireEnv`** names the variables that must be set, or match a pattern, before the slice API starts, so it can't fall back to a production default. `doctor` and `serve` check them. `envFiles` lists the env files the API loads itself. An earlier file wins, and the shell wins over both. Start each pattern with `^`, or a remote URL that only mentions `localhost` passes. `fromDatabase` marks a variable that `app.api.database.create` prints: `doctor --database` checks it.
- **`app.api.database`** gives that API its own Postgres database, cloned from a template. Run `jidoka db refresh` once to build the template from your dev database. `guard` makes the hook refuse a Prisma command that would reach your dev database instead of the slice's copy. Run it through `jidoka db run -- <command>`.
- **`app.api.client`** runs Bruno requests as evidence. `jidoka http` covers the calls the collection has no request for.
- **`app.login`** logs a test account in. The token goes into the browser and into `{login.auth_token}`, and never through the agent.
- **`gate`** steps with `kinds` run only for those slice kinds. Steps with `"database": true` run against the slice's database.
- **`guardrails`** points at the repo's own test facts and stack decision records. `jidoka guardrails init` drafts them if they don't exist yet.

The schema checks are Prisma's. For other migration tools, swap the two `database` gate steps for that tool's own check.
