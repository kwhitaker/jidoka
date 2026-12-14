# 0005 The generic guardrails ship with the plugin, and a repo's own rules win

Decided 2026-12-05.

## Decision

`plugin/guardrails/` holds four generic rules: the enforcement ladder, decision records, prior art and testing. The skill and the agent briefs load them in every slice. Where a repo has its own version of a rule, the config points at it, and the repo's version replaces the generic one. For testing and prior art, the config must say `"generic"` or point at a file: `doctor` refuses when it says neither.

## Why

A slice needs rules even in a repo that has none written down, so the generic ones ship. A team's own rules know its code better, so they win. Testing and prior art are where the generic rule is most likely to clash with how a team works, so adopting them is the team's choice, written in the config, and never a default.

## What breaks if it is undone

If a repo's rules are merged with the generic ones instead of replacing them, the agent gets two rules that disagree and picks one. If the testing rule applies by default, a team finds out about it when a slice rejects tests written the way the team always writes them.
