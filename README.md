# jidoka

*Jidoka* is the Toyota term for automation that stops itself when something is wrong, so a person handles the exception instead of watching the machine.

This tool does that for coding agents. It runs one issue as a gated slice: the agent works in its own worktree, cannot end its turn until the gate passes or it blocks with a question, and hands back a report with evidence from the running app.

Pre-release. It runs slices in daily use, but the commands, the config format and the slice files can change without notice.

## Development

Needs Node 22.18 or later.

```sh
npm install     # sets core.hooksPath to .githooks
npm test
npm run scrub
```

`npm run scrub` refuses when a word from your scrub list appears anywhere in the repo or its history. The list lives outside the repo, at `~/.config/jidoka/scrub-words` or the path in `JIDOKA_SCRUB_WORDS`, because it holds the names it guards. The `pre-push` hook runs the same check. CI reads the list from the `SCRUB_WORDS` secret.
