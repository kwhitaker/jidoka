<!-- Replace each question marker below with its answer, then delete this comment. The readiness check refuses the file while a marker is left. -->
# Test facts

The repo-specific half of the testing rules. The agent reads this page before it writes a spec.

## Running tests

- **Runner:** {{? runner: Which test runner does this repo use, and at what version? }}
- **Whole suite:** {{? run-all: Which command runs the whole suite? }}
- **One spec:** {{? run-one: Which command runs one spec file, and which runs one named test in that file? }}
- **End to end:** {{? e2e: Which end-to-end runner does this repo use and how do you run one spec, or does the repo have none? }}

## Where specs go

- **File names:** {{? spec-suffix: Which file name suffixes mark a spec for each kind of test? }}
- **Location:** {{? spec-location: Where does a spec sit for each kind of code: beside the code, in a tests folder, or in an end-to-end folder? }}

## The boundary here

- **Clock:** {{? fake-clock: How does a test fake the clock in this repo? }}
- **Network:** {{? fake-network: How does a test fake the network in this repo? }}
- **Temporary files:** {{? temp-files: How does a test get a temporary folder or database in this repo? }}
- **Stays real:** {{? real: What stays real in tests here, and must a test never fake it? }}

## Helpers

Add one row for each helper a spec can reuse.

| Helper | Path | Use it for |
|---|---|---|
| {{? helpers: Which test helpers exist in this repo, with the path of each and what to use it for? }} | | |

## Known traps and their first fix

Each trap that cost a slice time gets a row, so the next slice reads it before it starts.

| Symptom | Cause | First fix |
|---|---|---|
| {{? traps: Which traps have cost a slice time, with the symptom, the cause and the first fix for each? }} | | |
