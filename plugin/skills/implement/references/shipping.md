# Shipping

Read this file when the person names an action for a finished slice: push it, or open its PR.

1. Run `jidoka status`. Confirm that the slice shows a gate pass on the current tree. If it does not, tell the person and stop.
2. Do only the action the person named. Follow the person's own git rules and the repo's agent instructions, such as draft state, labels, and who approves text. Where those rules ask for approval of the commit list, the PR title, or the PR body, show them to the person first and wait.
3. If the base branch is not the default branch (stacked work), tell the person the name of the base branch.
4. After the PR is open, ask the person: "Keep the captures in the archive, or delete them?"
5. Run `jidoka done <slice id>`. Add `--delete-evidence` when the person chose to delete the captures. This command stops the slice's server. It also stops the API that jidoka started once no other slice of the repo is active, and it says so. An API the person started keeps running. It archives the report, the logs, and the evidence. The worktree and the branch stay. Add `--worktree` only when the person also wants the worktree removed.
6. A push without a PR does not end the slice. Leave the slice registered.

## PR text

Write short, plain sentences. Give each sentence one idea. Use the active voice.

The title says what changed. It has no issue number. The tracker links the PR from the branch name or the body.

The body has only these parts, in this order:

1. The problem, in one to three sentences. When the work is stacked, add one sentence that names the base.
2. `## Changes`: at most four bullets, one line each. Each bullet names what was added or changed. Do not restate the diff.
3. `## To validate`: numbered steps that a coworker can follow. Take them from "Check by hand" in the report.
4. One line that links the issue. When the tracker is GitHub, use the closing form: `Closes #<n>`. Otherwise use the reference form that the repo uses.

Do not add a section that lists what the author tested or verified. Do not add a per-file walkthrough.

If the person's own PR rules differ from this section, the person's rules win.
