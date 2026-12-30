// The gate process. `check` starts it in the slice worktree, under the test lock, and writes its
// output to gate.log. Each step prints "== <name>", its own lines, then "ok   <name> (Ns)" or
// "FAIL <name> (Ns)". The status line and the history read those lines.
// usage: node run.ts <slice dir> [--report-only]
import { spawn } from 'node:child_process';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { configHash, freezeProblem } from '../config-hash.ts';
import { DEFAULT_GATE, loadConfig, type DataStep, type GateSpec } from '../config.ts';
import { isoNow, readLine } from '../files.ts';
import { git, gitLines } from '../git.ts';
import { spawnSpec } from '../procs.ts';
import { databaseCommandEnv } from '../slice-api.ts';
import { kindOf } from '../slice-kind.ts';
import { sliceId } from '../slice.ts';
import type { Check, CheckResult, GateApi, GateFunction, GateLibrary, GateSlice, RunOptions } from './api.ts';
import { createLibrary } from './library.ts';
import { EVIDENCE_STEP, REPORT_STEP, reportSteps } from './report-steps.ts';

type Step = { name: string; check: Check };

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

function run(worktree: string, command: string, args: string[] = [], options: RunOptions = {}): Promise<CheckResult> {
  const spec = spawnSpec([command, ...args]);
  return new Promise((done) => {
    const child = spawn(spec.file, spec.args, {
      cwd: options.cwd ? (isAbsolute(options.cwd) ? options.cwd : join(worktree, options.cwd)) : worktree,
      env: options.env ?? process.env,
      stdio: ['ignore', 'inherit', 'inherit'],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
    });
    child.on('error', (error) => done({ passed: false, lines: [`cannot run ${command}: ${error.message}`] }));
    child.on('close', (code) => done({ passed: code === 0, lines: [] }));
  });
}

function libraryCheck(lib: GateLibrary, name: string): Check {
  const checks: Record<string, Check> = {
    cleanTree: () => lib.cleanTree(),
    noDisabledChecks: () => lib.noDisabledChecks(),
    testCountNotLower: () => lib.testCountNotLower(),
    suppressionsNotGrown: () => lib.suppressionsNotGrown(),
    commitMessages: () => lib.commitMessages(),
    noConfigChanges: () => lib.noConfigChanges(),
    prettierChanged: () => lib.prettierChanged(),
    commentsAdded: () => lib.commentsAdded(),
    reportWritten: () => lib.reportWritten(),
    noDuplicatedStyles: () => lib.noDuplicatedStyles(),
    styleLint: () => lib.styleLint(),
    criteriaSpecs: () => lib.criteriaSpecs({ reds: true }),
    criteriaEvidence: () => lib.criteriaEvidence(),
  };
  const check = checks[name];
  if (!check) {
    throw new Error(`the gate names an unknown check "${name}". Known checks: ${Object.keys(checks).join(', ')}`);
  }
  return check;
}

// The plain-words name of a data step that only names a library check.
function checkTitle(name: string): string {
  return name.replace(/([A-Z])/g, ' $1').toLowerCase();
}

function dataSteps(steps: DataStep[], api: GateApi): void {
  for (const step of steps) {
    if (step.kinds && !step.kinds.includes(api.slice.kind)) continue;
    if (step.check) {
      api.step(step.name ?? checkTitle(step.check), libraryCheck(api.lib, step.check));
    } else if (step.run) {
      const [command = '', ...args] = step.run;
      const { slice } = api;
      // The env is read when the step runs, so a slice without a database fails this step only.
      const env = (): NodeJS.ProcessEnv | undefined =>
        step.database ? databaseCommandEnv(slice.dir, slice.worktree, { config: slice.config, dir: slice.configDir, file: '' }) : undefined;
      api.step(step.name ?? command, () => api.run(command, args, { cwd: step.cwd, env: env() }));
    }
  }
}

async function moduleSteps(path: string, api: GateApi): Promise<void> {
  const module = (await import(pathToFileURL(path).href)) as { default?: unknown };
  if (typeof module.default !== 'function') {
    throw new Error(`${path} must export a default function that registers the gate's steps`);
  }
  await (module.default as GateFunction)(api);
}

async function collectSteps(spec: GateSpec, api: GateApi, configDir: string, steps: Step[]): Promise<void> {
  if (typeof spec === 'string') {
    await moduleSteps(isAbsolute(spec) ? spec : join(configDir, spec), api);
  } else {
    dataSteps(spec, api);
  }
  if (steps.length === 0) {
    throw new Error('the gate has no steps');
  }
}

function asResult(value: CheckResult | boolean): CheckResult {
  return typeof value === 'boolean' ? { passed: value, lines: [] } : value;
}

async function runStep(step: Step): Promise<boolean> {
  say(`== ${step.name}`);
  const started = Date.now();
  let result: CheckResult;
  try {
    result = asResult(await step.check());
  } catch (error) {
    result = { passed: false, lines: [(error as Error).message] };
  }
  for (const line of result.lines) {
    say(line);
  }
  const seconds = Math.floor((Date.now() - started) / 1000);
  say(`${result.passed ? 'ok  ' : 'FAIL'} ${step.name} (${seconds}s)`);
  return result.passed;
}

function failSetup(name: string, ...message: string[]): number {
  say(`== ${name}`);
  for (const line of message) {
    say(line);
  }
  say(`FAIL ${name} (0s)`);
  return 1;
}

async function main(argv: string[]): Promise<number> {
  const [dir, ...flags] = argv;
  if (!dir) {
    process.stderr.write('usage: run.ts <slice dir> [--report-only]\n');
    return 2;
  }
  const worktree = readLine(join(dir, 'worktree'));
  const base = readLine(join(dir, 'base'));
  say(`gate started ${isoNow()}`);
  const mergeBase = git(worktree, ['merge-base', base, 'HEAD']);
  if (mergeBase.status !== 0 || !mergeBase.stdout.trim()) {
    return failSetup('find the merge base', `${base} and HEAD have no common commit. Check the base in ${join(dir, 'base')}.`);
  }
  let loaded;
  try {
    loaded = loadConfig(worktree);
  } catch (error) {
    return failSetup('load the config', (error as Error).message);
  }
  // The gate runs only on the config the slice started with, or the one the person allowed since.
  const frozen = freezeProblem(dir, configHash(loaded));
  if (frozen.length > 0) {
    return failSetup('config unchanged since start', ...frozen);
  }
  const slice: GateSlice = {
    id: sliceId(dir),
    dir,
    worktree,
    base,
    mergeBase: mergeBase.stdout.trim(),
    changed: gitLines(worktree, ['diff', '--name-only', '--diff-filter=ACMR', mergeBase.stdout.trim(), 'HEAD']),
    config: loaded.config,
    configDir: loaded.dir,
    kind: kindOf(dir),
  };
  const steps: Step[] = [];
  const lib = createLibrary(slice);
  const api: GateApi = {
    step: (name, check) => {
      steps.push({ name, check });
    },
    lib,
    run: (command, args, options) => run(worktree, command, args, options),
    slice,
  };
  if (flags.includes('--report-only')) {
    say('Only the report or the evidence changed since the last pass, so only "report written" runs.');
    api.step(REPORT_STEP, () => lib.reportWritten());
    if (reportSteps(loaded.config.gates[readLine(join(dir, 'gate')) || DEFAULT_GATE]).includes(EVIDENCE_STEP)) {
      api.step(EVIDENCE_STEP, () => lib.criteriaEvidence());
    }
  } else {
    const gateName = readLine(join(dir, 'gate')) || DEFAULT_GATE;
    const spec = loaded.config.gates[gateName];
    if (!spec) {
      return failSetup('load the gate', `the config has no gate named "${gateName}"`);
    }
    try {
      await collectSteps(spec, api, loaded.dir, steps);
    } catch (error) {
      return failSetup('load the gate', (error as Error).message);
    }
  }
  say(`gate steps: ${steps.length}`);
  let failed = false;
  for (const step of steps) {
    if (!(await runStep(step))) {
      failed = true;
    }
  }
  return failed ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));
