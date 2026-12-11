# Known fixes

Read this file when one failure has come back three times after code changes. If an entry below fits the failure, apply its fix once. Then say in the report that you did. If no entry fits, follow `SKILL.md` for that case.

A known fix is a failure that has cost a slice more than one round, and whose first fix is known. Each entry has a symptom, the cause, the fix, and the date it was added.

To add an entry, the person or the agent can write it after a slice. The agent adds an entry only with the person's consent.

Use this format:

```markdown
### <Short name of the failure>

**Symptom:** what the agent sees, such as the message or the failing check.

**Cause:** why it happens.

**Fix:** what to change, and what not to change.

**Added:** YYYY-MM-DD
```

## Entries

### A timing test outside the slice fails under load

**Symptom:** a gate step that runs tests fails on a test that measures time, such as a duration, an event-loop delay or a timeout. The test is in a file the slice did not change. Run alone with `jidoka test <spec>`, it passes.

**Cause:** the gate runs the whole suite while the slice's servers (dev server, slice API) and other slices' servers also use the CPU. The test lock stops two test runs from running at once, but it does not cover servers. A tight time limit then fails by a few percent.

**Fix:** run `jidoka check` once more. If the same test fails again, and nothing else fails, run `jidoka block` with both failure lines (the measured value and the limit) and the `jidoka test` pass beside them. In the report, name the first failure under Open questions, even if the second run passes. Do not change the test, its limit or its timeout. Do not skip it, and do not retry it some other way. Do not stop the slice's servers to free CPU, because the person reviews against them.

**Added:** 2026-12-11
