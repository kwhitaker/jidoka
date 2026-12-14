# 0006 Adapters stay thin

Decided 2026-12-09.

## Decision

An adapter in `plugin/adapters/<tool>/` does three things: it registers the hooks with its tool, turns the tool's hook input into a normalised event, and turns the decision back into the tool's output. Every decision is made in the core (`plugin/src/hook.ts`). `jidoka hook <kind>` takes a normalised event as JSON on stdin and prints the decision, so an adapter can be a short script. A tool's limits are parameters: a tool that caps how many times a hook may block passes a limit under that cap as `blockLimit`, and the core marks the slice blocked when the limit is reached. The tool never gets to end the loop on its own terms.

## Why

The core is tested once, on Linux, macOS and Windows. Each new tool then costs a small adapter and a spike to learn its hook input, not a second copy of the gate logic. The skill text names no tool variable for the same reason: it gets paths from `jidoka path` and the session id from a line the adapter adds.

## What breaks if it is undone

A decision made in one adapter exists for one tool. The next tool's adapter copies it, the copies drift apart, and a slice passes in one tool where it would block in another.
