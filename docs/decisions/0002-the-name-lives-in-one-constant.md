# 0002 The name lives in one constant

Decided 2026-12-09.

## Decision

`NAME` in `plugin/src/name.ts` is the only place code spells the name. The command, the state folder, the config folder, the `.jidoka/` repo folder and the environment variable prefix all come from it.

## Why

"jidoka" is a working name and may change. With one constant, a rename is one line of code plus the files that can't import it: the plugin and marketplace manifests, the launchers in `plugin/bin/`, the skill text and the docs.

## What breaks if it is undone

A name typed out in code keeps working until the rename. Then the CLI looks for a config folder that no longer exists, or the hook reads the wrong environment variable, and nothing says why. Import `NAME`, or `envName()` for a variable.
