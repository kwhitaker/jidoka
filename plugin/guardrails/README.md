# Guardrails

The gate checks a slice by machine. These files say what "right" means in a codebase. Both halves travel together: a slice does not start until `doctor` finds the guardrails present, or waived in the config with a reason.

## The generic rules

| File | Rule |
|---|---|
| `enforcement.md` | How to turn a convention into a check: the cheapest mechanism first, no warnings, and a suppression baseline that only shrinks |
| `decision-records.md` | How decision records work, and what a stack decision record and a pattern record hold |
| `prior-art.md` | Look for existing code before writing a general-purpose mechanism. Includes the package proposal, the red flags and the prior-art note |
| `testing.md` | What earns a test, what to fake, what to assert, and "break it before you keep it" |

The skill and the agent briefs load these rules in every slice. Where a repo has its own version of a rule, the config points at it under `guardrails`, and the repo's version wins. A repo can also adopt a rule as shipped by setting its key to `"generic"`. Doctor requires an explicit choice for the testing and prior-art rules, because adopting them is the team's decision. The decision-record rules and the enforcement ladder apply as shipped unless the config points elsewhere.

## The templates

The files in `templates/` hold questions and no answers. Each answer goes where a `{{? key: question }}` marker stands. Doctor refuses a file that still holds a marker.

| Template | What the repo answers |
|---|---|
| `stack-decision.md` | The libraries for one source area: one per job, the import boundary, a verdict per package, and what to do with code not yet migrated |
| `pattern.md` | One sanctioned pattern for a choice that recurs, with an example file |
| `test-facts.md` | How this repo runs one spec, its helpers, how it fakes the boundary, and its known traps with their first fix |
| `prior-art.md` | The repo's half of the prior-art rule: which SDK to search first, where shared code lives, the registry command, and who approves a new package |

`guardrails init` drafts the missing ones from what the repo already does. It answers only what it can read from the code, and it lists every other choice for the team.
