# Decision records

Each record is a choice that is easy to undo by mistake. Read the one that covers a change before you make it. The rules for records are in [`plugin/guardrails/decision-records.md`](../../plugin/guardrails/decision-records.md): a merged record is fixed, and a newer record supersedes an older one.

| # | Decision |
|---|---|
| [0001](0001-node-is-the-only-runtime.md) | Node is the only runtime |
| [0002](0002-the-name-lives-in-one-constant.md) | The name lives in one constant |
| [0003](0003-the-stop-hook-never-runs-the-gate.md) | The Stop hook never runs the gate |
| [0004](0004-doctor-always-refuses.md) | `doctor` always refuses, and a waiver is the only way past |
| [0005](0005-generic-guardrails-ship-repo-rules-win.md) | The generic guardrails ship with the plugin, and a repo's own rules win |
| [0006](0006-adapters-stay-thin.md) | Adapters stay thin |
