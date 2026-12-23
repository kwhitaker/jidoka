# Report

## Status

TODO: "Done", or "Blocked: <the decision the person must make>".

## Elapsed

TODO: the output of `jidoka elapsed --steps` at the time you write this.

## Open questions

TODO: a numbered list, or "None".

## Base and risk tier

TODO: the base and why it was chosen; the risk tier and the paths in the diff that set it.

## Support level and waivers

TODO: the support level the adapter line gave (0 when there was none), and each waiver that `jidoka config` lists under `waivers`, as `<item>: <reason>`, or "None".

## Acceptance criteria

TODO: one row per criterion in the slice file. "Decided by" is `script` (name the test or command), `screen` (a capture of the running app), `judgement`, or `code read`. Name each capture as `evidence/<file>`: the gate checks that every file named here exists.

| # | Criterion | Decided by | Result | Steps to reach it | Evidence |
|---|---|---|---|---|---|

## Evidence kept

TODO: one line for each capture or API call that you kept although an in-scope file changed after its commit, as `evidence/<file>: <why the change does not affect it>`. The gate names each one. "None" if there are none.

## Check by hand

TODO: numbered steps for a coworker who has not read this report. One action and one expected result per step, with the URL and the login. Cover every `judgement` row, each behaviour a capture cannot show, and each hunk that needs a careful read.

## Commands run

TODO: each check you ran, with the end of its real output. Do not retype the gate log; it is in `gate.log`.

## Comments added

Comments added: TODO

TODO: put the count the gate reports on the line above, then the list from `comments-added.txt` with one reason for each comment that stays, or "None."

## Deviations

TODO: each place the work differs from the slice file, with the reason, and any test data you created. "None" if there are none.

## Tests recorded red again

TODO: each test that has an `AGAIN` line in `tdd.log`, by name, with why it changed and why the change does not weaken it. "None" if there are none.

## Reading order for the diff

TODO: the commits in reading order, and the hunks that need a careful read.

## Reuse pass and review

TODO: what the reuse pass changed, and what the fresh review found: accepted and fixed, or rejected with the reason.

## For review, not blocking

TODO: what you noticed outside the slice's criteria, or "None".
