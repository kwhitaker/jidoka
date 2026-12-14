# 0001 Node is the only runtime

Decided 2026-12-09.

## Decision

The CLI, the hooks, the gate, the recipes and every helper are TypeScript that Node runs directly. The only shell code is the two launchers in `plugin/bin/`, and they do nothing but start Node.

## Why

The version jidoka grew out of needed PowerShell 7, Python 3 and Node. Each runtime was one more thing to install, one more `doctor` row, and one more way for a Windows machine to fail. Node is already there: the browser server starts through `npx`. Node 22.18 runs `.ts` files without a build step, and jidoka has no runtime dependencies, so a `git clone` is the whole install.

## What breaks if it is undone

A Python helper or a bash script works on the machine that wrote it. Then it fails on Windows, or on a machine without that runtime, and `doctor` doesn't know to check for it. Write the helper in TypeScript under `plugin/src/`.
