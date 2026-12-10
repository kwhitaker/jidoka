# Check it in the app

Read this at step 5, to find the criteria that need data or a role the login does not give. Read it again at step 9, to do the check.

Run `jidoka config` and read `app`. The check does what `app` says. It does not guess.

## Reach the app

Use `app.server`.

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

## Log in

When `app.login` is set, log in with `jidoka login`. It works with every value of `app.server`.

1. Run `cd <worktree> && jidoka login <role>`. Use the lowest role that reaches the screen. With `gate-build` or `dev-server`, add `--url http://localhost:<port>` for the port that `jidoka serve` uses.
2. Close the browser with the `browser_close` tool. The browser reads the login only when it opens a new context.
3. Open the page.

To change the role, do the three steps again. To check a screen as a person who is not logged in, run `jidoka login --clear`, then close the browser.

If `jidoka login` fails because the app or its API does not answer, block as you would for a dev server that does not answer.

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

## Captures

Make captures for each criterion that `screen` decides.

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

## A gap in the config

Sometimes the config cannot do what a criterion needs. Examples: there is no login, no switch for a variant, or no way to reach a state.

Write each gap in the report under "For review, not blocking", as a config gap. Say what is missing. The person can then fill `app` in the config.
