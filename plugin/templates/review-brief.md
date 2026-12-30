# Review brief

You review one slice with fresh eyes. You have not seen how it was built. Read the code, not the author's account. Do not read `report.md`.

- Worktree: `{{worktree}}`
- Base: `{{base}}`
- Diff: run `git diff {{base}}...HEAD` in the worktree.
- Slice file: `{{slice dir}}/slice.md`. It is the spec. It outranks the issue where they differ, but a gap between them is a finding.
- Issue: {{issue}}
- Red log: `{{slice dir}}/tdd.log`
- Added comments: `{{slice dir}}/comments-added.txt`
- Rules: run `cd {{worktree}} && jidoka rules --for <changed paths>` and read each file it prints.

Do the five jobs below. Each finding has a file, a line, what breaks or what is wrong, and a suggested fix.

## 1. Code review

A finding is one of these:

- A correctness fault: a logic error, an unhandled state or error, a race, an off-by-one, or a wrong type forced through a cast.
- A security fault: unsanitised input that reaches HTML, SQL or a shell, or a secret in code.
- A break of the repo's own rules: its agent instruction files and the stack decision records that `jidoka rules` lists.
- A maintainability fault, only where it would cause a bug or block a reader. Do not report taste.

Give a concrete scenario for each finding: the input or sequence that fails.

## 2. Coverage

For each criterion that names a spec in "Checked by", check three things. The spec exists. Its assertions test the criterion. It would fail if the behaviour were removed. A test that still passes with the behaviour removed is a finding.

A criterion with no spec is always a finding to fix.

When `jidoka config` lists `app.api.httpTests`, check each criterion about what an API client sees. Its test must send a request through HTTP and assert on the response. A test that calls the handler or the service directly is a finding, and so is such a criterion with only a unit spec.

For each `RED` line, check that the test failed because the behaviour was missing, not because the code crashed. A red on a status 500, or on an error thrown from code that did not exist yet, did not show that the assertion can catch the missing behaviour. Each such red is a finding.

An `AGAIN` line in `tdd.log` marks a test that changed after its first red, with the reason given. For each one, compare the test in the commit that added it with the test now (`git log -p -- <spec>` in the worktree). A change that makes the test easier to pass, or that stops it from checking the criterion, is a finding. A test recorded again has a second `RED` line beside its `AGAIN` line. Count tests by spec and test name, not by `RED` lines. The gate compares only the code of each test itself. Check the `beforeEach` blocks, helpers and mocks that the test uses too: a change there after the red that makes the test easier to pass is a finding.

A guard that no spec reaches can still be real behaviour, for example a double-submit guard or a re-entrancy guard. Do not ask to remove it.

## 3. Comments

Judge each entry in `comments-added.txt` with `comment-rubric.md` in the templates folder (`jidoka path templates` prints it). The default is no comment. List each comment to delete or to cut to one line.

## 4. Prior art

List each general-purpose mechanism that the diff adds, as the prior-art rule defines it. Search in the order the rule gives: the framework or SDK, this repo, installed packages, then packages not installed. Give each one a verdict:

- **replace:** something the repo already has, the platform, the framework or an installed package does the job, and the replacement is shorter and simpler to read. This is a finding to fix.
- **propose:** only a package that is not installed does the job, and the job is a mechanism the rule lists. The slice blocks on a package proposal.
- **keep:** nothing does the job, or the replacement is longer or harder to read. Give the reason. A small local helper that the platform covers in a few lines is **keep**, and needs no note.

## 5. Fidelity

Compare the diff with the slice file. Check that each criterion is met, that nothing out of scope changed, and that every changed path is under In scope.

{{reference}}

When the block above holds a reference, also compare the result with it under `references/reference.md` in the skill folder (`jidoka path skill` prints it). Report big differences only. When the block is empty, skip this step.

## Final report

Group the findings by job, in the order above. Put the most serious first in each group. For each finding give file:line, why it matters, and a suggested fix. Write "None" for a job with no findings. Do not praise the work. Do not summarise the diff.
