# Check it in the app

Read this at step 5, to find the criteria that need data or a role the login does not give. Read it again at step 9, to do the check.

Run `jidoka config` and read `app`. The check does what `app` says. It does not guess.

What the check does also depends on the slice kind: `ui`, `api` or `full-stack`. `jidoka status` shows it, and so does the line `jidoka start` printed. A `ui` slice gets captures. An `api` slice gets API calls. A `full-stack` slice gets both.

## Reach the app

An `api` or `full-stack` slice reaches its API first. See "A slice with its own API" below. A `ui` slice, and any slice when `app.api.slice` is not set, uses `app.server`.

**`developer`.** The person runs the dev server.

- Never start a dev server. Never stop the person's server.
- Open `app.url`.
- If nothing answers, run `jidoka block "Start the dev server (<url>) so I can check the slice in the app."`
- A dev server serves the code of the checkout where the person started it. If that checkout is not the slice's worktree, the browser shows the wrong code. Say this in the block message. Ask the person to start the server from the worktree, or to tell you which URL serves it.

**`gate-build`.** The gate leaves a build.

1. Run `cd <worktree> && jidoka check`.
2. Run `cd <worktree> && jidoka serve <port> [api origin]`.
3. Use a free port. If `app` gives a port rule, that rule wins.
4. Leave the server running when you stop. The person reviews against it. `jidoka done` stops it, and so does `jidoka serve --stop` when the person asks for that only.
5. After a fix, run `jidoka check` for a new build before you retake a capture. The server reads the build from disk, so a reload shows it.

**`dev-server`.** Jidoka starts one dev server for each slice, in the slice's worktree.

1. Run `cd <worktree> && jidoka api status`. If nothing answers, run `cd <worktree> && jidoka api start`. This can take minutes. Use a 10-minute timeout, or run it in the background.
2. Run `cd <worktree> && jidoka serve`. It prints `dev server on http://localhost:<port>`. Open that URL. Use the same URL for `jidoka login --url`.
3. If `jidoka serve` refuses, run `jidoka block` with its message.
4. Leave the server running when you stop. The person reviews against it. `jidoka done` stops it, and so does `jidoka serve --stop` when the person asks for that only.
5. After a fix, run `cd <worktree> && jidoka serve --restart` before you retake a capture, unless the page already shows the fix. A dev server that watches the files shows it after a reload.

**A slice with its own API.** When the config has `app.api.slice`, `jidoka serve` starts an API for an `api` or `full-stack` slice, from the slice's worktree, on a port from `app.api.slice.ports`.

1. Run `cd <worktree> && jidoka serve`. It prints `slice API on http://localhost:<port>`.
2. An `api` slice gets only that API and no dev server.
3. A `full-stack` slice also gets the dev server, pointed at its own API. It prints `dev server on http://localhost:<port> (API: http://localhost:<api port>)`. Open that URL.
4. With `app.api.database`, the first `serve` makes a database of the slice's own and runs the migrations on it.
5. If `jidoka serve` refuses, run `jidoka block` with its message. It refuses when no slot is free on the machine, and it names the slices that hold the slots. It also refuses when it cannot make the database. A missing template needs `jidoka db refresh`, which only the person runs. It also refuses when a variable in `app.api.slice.requireEnv` is missing or has a value the config does not allow. Never set that variable yourself to get past it.
6. Leave both running when you stop. `jidoka serve --stop` stops both and keeps the database. `jidoka done` and `jidoka abandon` drop it.
7. After a fix, run `jidoka serve --restart`. It restarts the API and the dev server on the same ports and keeps the database.

## Commit before you save evidence

Each capture and each API call records the commit it was saved at. Commit the work, then take the evidence. The gate fails evidence when an in-scope file, specs aside, changed after that commit, or was not committed at the time. Then do one of these:

- Take it again, under the same name.
- Keep it, when the change cannot affect what it shows. Add the line `evidence/<file name>: <why>` under "Evidence kept" in the report.

`jidoka evidence collect` refuses a capture that is older than the last commit. Take that capture again.

## Log in

When `app.login` is set, log in with `jidoka login`. It works with every value of `app.server`.

1. Run `cd <worktree> && jidoka login <role>`. Use the lowest role that reaches the screen. With `gate-build` or `dev-server`, add `--url http://localhost:<port>` for the port that `jidoka serve` uses.
2. Close the browser with the `browser_close` tool. The browser reads the login only when it opens a new context.
3. Open the page.

To change the role, do the three steps again. To check a screen as a person who is not logged in, run `jidoka login --clear`, then close the browser.

If `jidoka login` fails because the app or its API does not answer, block as you would for a dev server that does not answer.

`jidoka login` gives the login command the API URL in `JIDOKA_API_URL`, beside `JIDOKA_ORIGIN`. It is the slice's own API when one runs.

Never print, return or store a token or a password. This covers the transcript, the report and the evidence. `jidoka login` writes the values only where the browser reads them. Never read that file, and never set a token in the page with a browser tool.

When `app.login` is not set:

- The plan at step 5 should already have proposed a login script (see `SKILL.md`, step 5). If it did not, and a screen needs a login, run `jidoka block` and ask.
- Check only the screens that need no login.
- For a criterion behind a login, write "by hand: <role>" if the plan chose that.
- Otherwise run `jidoka block` and ask how to log in.
- Never type the person's own credentials.

## Browser

Use only jidoka's `browser` MCP server. It is headless and keeps its profile in memory, so several slices can each run one. Never use another browser server. Those belong to the person.

Close the browser when the captures are done.

## Check the API

Do this for an `api` or `full-stack` slice, for each criterion that the API decides. The call is not the only check: the criterion also names an HTTP-level test, unless the config waives `httpTests`.

1. Run the calls after `jidoka serve` printed the slice API. The commands call the slice's own API when it runs. Otherwise they call the shared API.
2. With `app.api.client` set, use `api call` when the collection has a request for the endpoint. Run `cd <worktree> && jidoka api call <request> --as <criterion number>-<what> [--var <name>=<value>]... [--role <role>]`. The request is a file of the client. For the Bruno adapter it is a `.bru` file of the repo's collection, as a path from the worktree root. Assertions in the file become the call's checks. Pass a value that changes per call, such as an id from an earlier call, with `--var <name>=<value>`.
3. Use `http` without `app.api.client`, or when no request fits. No request fits when the collection has no request for the endpoint, or when the request has a fixed body or file that the criterion cannot use, for example an upload of a different file. Run `cd <worktree> && jidoka http <method> <path> --as <n>-<what> [--role <role>] [--body <file>] [--form "name=value" | --form "name=@file"]... [--header "Name: value"]... [--expect <status>] [--no-auth]`. With a client set, the report says for each `http` call why no request fitted, in one short clause.
4. A slice that adds an endpoint adds its request file to the repo, inside its In scope paths.
5. Use one evidence name for each criterion. The name says what the call shows, for example `3-create-rejects-empty-name`. Make one call for each state the criterion names.
6. Each command prints one line for each call: method, URL, status and checks. It exits 1 when a check fails or the call gets no response. Fix the cause. Do not hide the failure.
7. Each command writes `evidence/<slice id>-<n>-<what>.api.json` with secrets removed. In the report, name each one as `evidence/<file name>`.

The commands log in through `app.login` themselves, when the config needs it. Never print or store a token, and never add one to a request.

To show behaviour after an API restart, run `jidoka serve --restart`, then make the call again under a new evidence name. The database stays, so the data from the first call is still there.

## Captures

Make captures for each criterion that `screen` decides. An `api` slice takes none.

- Make one capture for each entry in `app.captures`. An entry is a set of variant values, for example a theme and a locale.
- With `app.captures` empty, make one capture for each criterion.
- Name each file `<slice id>-<criterion number>-<what it shows>-<variant values joined by dashes>.png`. The slice id keeps two slices from writing the same name in the shared output folder. Give the browser tool that bare file name, never a path: the browser may save only in its own output folder. Then run `cd <worktree> && jidoka evidence collect <file name>...` to move the captures into `$(jidoka dir)/evidence/`. In the report, name each one as `evidence/<file name>`.
- To switch a variant, follow `app.howTo` when it has text. Otherwise find the app's own switch: a settings control, a URL parameter, or a stored preference. Write in the report how you used it.
- Do not change the operating system colour scheme, unless the app follows it.

A capture is evidence only when a person who follows the report's steps reaches the same screen.

## Test data

- Create data only through the app, or through the repo's documented seed or fixture route.
- Create it only under the test login. Never create it in a shared or production system.
- List each record you create under Deviations in the report.
- Delete each record before you stop, unless the person said to keep it.
- Data you create on the slice's own database goes away with it at `jidoka done`. It needs no clean-up. Still list it under Deviations. Data in any other system keeps the rules above. This covers the shared database and any outside service.

## A gap in the config

Sometimes the config cannot do what a criterion needs. Examples: there is no login, no switch for a variant, or no way to reach a state.

Write each gap in the report under "For review, not blocking", as a config gap. Say what is missing. The person can then fill `app` in the config.
