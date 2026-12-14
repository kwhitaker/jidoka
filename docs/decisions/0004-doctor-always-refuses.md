# 0004 `doctor` always refuses, and a waiver is the only way past

Decided 2026-12-05.

## Decision

`jidoka doctor` prints `MISS` for each missing guardrail or machine requirement, and refuses while any is left. It has no `--force` and no warning level. A repo item that doesn't apply is waived in the config under `guardrails.waivers`, with a reason, and every report prints the waivers. Machine items can't be waived. `jidoka new` and `jidoka start` refuse until `doctor` has a ready record for the config as it is now.

## Why

The gate is only as good as what it knows about the repo. A slice with no type check in the gate, or no testing rules, passes work that a person would reject. A warning gets read once and then scrolls past. A waiver is a decision someone wrote down, and the reviewer sees it in each report.

## What breaks if it is undone

A `--force` flag, or a missing item that only warns, turns the gate into a suggestion. Slices start passing on repos where the gate checks almost nothing, and the reports look the same as on a repo where it checks everything.
