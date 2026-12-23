# Slice {{id}}

- Worktree: `{{worktree}}`
- Base: `{{base}}`
- Gate: `{{gate}}`
- Commit subject prefix: {{prefix}}
- Issue: {{link to the issue}}
- PR policy: {{single | propose | split}}
- Risk tier: {{full read | guided read | evidence}}
- Reference: {{a commit, a preview URL or a mock that shows the intended result, or "none"}}

## Goal

{{What exists when this slice is done, in one or two sentences.}}

## In scope

{{The paths this slice may change.}}

## Out of scope

{{The paths and behaviour this slice must leave alone, including files another live slice owns.}}

## Acceptance criteria

Each criterion names where it comes from and what checks it. When a test and a criterion disagree, the criterion wins and the slice blocks for the person. A criterion that an API call checks also names a test through HTTP, such as `routes.test.ts`: "rejects an empty name", and a call to the API.

| # | Criterion | Source | Checked by |
|---|---|---|---|
| 1 | {{criterion}} | {{issue line, mock, recorded decision, or the reference}} | {{`name.spec.ts`: "test name" (the gate checks that both exist and that the test was seen red), or steps in the app}} |

## Blocked by

{{The branches or decisions this slice waits on, or "nothing".}}
