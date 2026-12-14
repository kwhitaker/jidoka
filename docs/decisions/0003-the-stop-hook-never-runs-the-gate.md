# 0003 The Stop hook never runs the gate

Decided 2026-12-09.

## Decision

The Stop hook lets a turn end only when the gate has a recorded pass for the current tree, or when the slice is blocked. It never runs the gate itself. The agent runs `jidoka check`, which records the result with a fingerprint of the code, the report and the evidence.

## Why

- **Time:** a gate run takes minutes, and tools give hooks a time limit. Some tools let the turn end when a hook times out, so a slow gate in the hook would fail open.
- **The test lock:** one gate or test run is active at a time across all slices. A hook that runs the gate could wait in that queue for another slice.
- **It never helped:** in the private version jidoka came from, all 219 of 219 Stop hook runs found a recorded pass already there.

## What breaks if it is undone

A hook that runs the gate passes its tests on a small repo and then times out on a real one. On a tool that fails open, the agent ends its turn with no pass at all.
