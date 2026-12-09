# Decision records

A decision record states a decision and the reasons for it. Read the records that cover an area before you plan changes in it.

If the repo has its own version of these rules, the repo's config points at it and the repo's version wins. This file is the fallback.

## What a record holds

A record holds the decision and its reasons. It does not hold implementation detail. Leave out message shapes, configuration values and file paths, except what the decision itself needs. That detail belongs in the issues and the code.

## Changing a record

A merged record is fixed. Do not edit it. There is one exception. When a newer record supersedes a ruling, strike through that ruling and add a link to the newer record. Make no other change.

## Numbering and precedence

- A new record takes the next free number.
- Read records from the highest number to the lowest.
- Where two records disagree, the higher number wins.

## When code contradicts a record

The code is probably older than the record. Raise an issue to bring the code in line. Do not change the record, and do not quietly follow the code.

## Before you change code

1. Find the records the config maps to the area you will change.
2. Read them before you plan.
3. If the area has no recorded stack decision, stop at the plan. Say that the area has no recorded stack decision, and ask.

## Stack decision record

A stack decision record fixes the libraries for one area. Without one, each change picks its own library. It holds:

- **The problem.** What goes wrong without a record.
- **One library per job.** Never two libraries for the same job.
- **An import boundary.** Which code may import the low-level primitives directly. Usually this is only the shared components. All other code uses the shared components.
- **A verdict per package.** One of: use, use with limits, replace, do not add.
- **A table of general-purpose jobs.** Each row has a "how we do it here" answer.
- **A rule for code not yet migrated.** State what to do with code that predates the decision, such as leave it, or move it when you touch it.

Do not add a package the record does not cover. Propose it in the plan and wait for a decision.

## Pattern record

A pattern record sanctions one pattern for a choice that recurs. Keep it short. It names one example file in the repo that shows the pattern. Copy the example when you face the same choice.

## Templates

Templates for both kinds are in this folder: `templates/stack-decision.md` and `templates/pattern.md`.
