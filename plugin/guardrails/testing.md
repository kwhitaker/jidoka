# Testing

A repo that has its own testing rules points to them in the config, and those win. This file is the fallback.

A test earns its place when it goes red because behaviour broke that a user, a caller or the wire can see. It stays green when only internals change. A test that fails on a harmless refactor is a **change detector**. Rewrite it or delete it. Fewer, sharper tests beat more tests.

## Steps for each change

1. **List the criteria.** Give each one a source: an issue acceptance criterion, a decision record, or a recorded decision. Drop a criterion whose only source is the code you just wrote.
2. **Place each criterion at the lowest level that can see it.** The levels, lowest first: pure function, unit, component, end-to-end. Write the tests.
3. **Break it before you keep it.** For each new or changed test, break the code it protects. Watch the test go red. Then restore the code.

A test that stays green against broken code is a smoke test. Fix its assertion or delete it. The gate's red-first check exists to catch this, but run the check by hand before you rely on the gate.

You are done when every criterion has a test and every test has gone red once.

## What to test

- Test each rule once, at the lowest level. Add one wiring check higher up to show the rule is connected.
- Do not test the framework or a library. Test what this repo adds or changes.
- Skip trivial code: "renders", getters, constants, props passed straight through.

## What to fake

Fake the boundary and run everything else for real. The boundary is:

- the clock
- the network outside the app
- the file system outside a temporary folder
- third-party services

Use a real temporary folder, and delete it after each test.

- Pass a dependency in (a clock, a storage object) in place of module mocking.
- A test that needs more than two fakes shows that the code wants splitting.
- A test that replaces a global puts the original back afterward.

## What to assert

- Assert outcomes: rendered output, returned values, stored rows, what another client sees.
- Assert a call only when the call is the outcome, such as the request that saves a file.
- Assert exact copy only when the issue fixes the wording.
- Test one behaviour per test. Name the test for what it asserts. The slice file's criteria table quotes that name word for word.
- Use a table-driven test when one behaviour runs over several inputs. Give each row a readable name.

## Querying UI

Query like a user. Use the role and accessible name first, then the label, then the text. Use a test id only where nothing user-facing is stable.

## Async

- Wait on the real signal, such as a found element or an auto-waiting assertion. Never use a fixed sleep.
- Use fake timers for code that runs on timers, and advance the clock.
- To prove that nothing happened, act, then wait for a later event that must arrive. Assert that the first change is still absent.

## Repo specifics

How to run one spec, the helpers, and the known traps with their first fix live in the repo's test facts page. They do not live here.
