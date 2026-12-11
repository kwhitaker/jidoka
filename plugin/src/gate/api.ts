import type { Config } from '../config.ts';
import type { SliceKind } from '../slice-kind.ts';

export type CheckResult = { passed: boolean; lines: string[] };

export type Check = () => CheckResult | boolean | Promise<CheckResult | boolean>;

export type GateSlice = {
  id: string;
  dir: string;
  worktree: string;
  // The branch or commit the slice was cut from, as recorded.
  base: string;
  // The merge base of `base` and HEAD: the gate compares against this commit.
  mergeBase: string;
  // Files the slice added, copied, changed or renamed since the merge base (git paths).
  changed: string[];
  config: Config;
  configDir: string;
  // ui, api or full-stack, as `start` recorded it.
  kind: SliceKind;
};

export type RunOptions = { cwd?: string; env?: NodeJS.ProcessEnv };

export interface GateLibrary {
  cleanTree(): CheckResult;
  noDisabledChecks(paths?: string[]): CheckResult;
  testCountNotLower(globs?: string[]): CheckResult;
  suppressionsNotGrown(): CheckResult;
  commitMessages(): CheckResult;
  noConfigChanges(globs?: string[]): CheckResult;
  prettierChanged(command?: string[]): Promise<CheckResult>;
  commentsAdded(options?: { typescript?: string }): Promise<CheckResult>;
  reportWritten(): CheckResult;
  noDuplicatedStyles(root?: string): CheckResult;
  styleLint(options?: { root?: string; command?: string[] }): Promise<CheckResult>;
  criteriaSpecs(options?: { reds?: boolean }): CheckResult;
  criteriaEvidence(): CheckResult;
}

export type GateApi = {
  // Register a step. Steps run in the order they are registered, after the gate function returns.
  step(name: string, check: Check): void;
  lib: GateLibrary;
  // Run a command with its output going to the gate log. Passes when it exits 0.
  run(command: string, args?: string[], options?: RunOptions): Promise<CheckResult>;
  slice: GateSlice;
};

export type GateFunction = (api: GateApi) => void | Promise<void>;
