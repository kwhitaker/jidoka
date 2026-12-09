import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { join, relative } from 'node:path';

import { isFile, readText } from '../src/files.ts';
import { spawnSpec } from '../src/procs.ts';
import type { RunContext, SpecRun, TestRunner, TestResult } from '../src/runners.ts';

type Report = {
  testResults?: {
    status?: string;
    message?: string;
    assertionResults?: Partial<TestResult>[];
  }[];
};

function capture(command: string[], cwd: string): Promise<string> {
  const spec = spawnSpec(command);
  return new Promise((done) => {
    const child = spawn(spec.file, spec.args, {
      cwd,
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('error', (error) => done(`${output}${error.message}`));
    child.on('close', () => done(output));
  });
}

function parse(text: string): Report | undefined {
  try {
    return JSON.parse(text) as Report;
  } catch {
    return undefined;
  }
}

async function runSpec(context: RunContext): Promise<SpecRun> {
  const reportPath = join(mkdtempSync(join(context.scratch, 'run-')), 'report.json');
  const spec = relative(context.cwd, context.spec).split('\\').join('/');
  const output = await capture([...context.command, spec, '--runTestsByPath', '--json', `--outputFile=${reportPath}`], context.cwd);
  const report = isFile(reportPath) ? parse(readText(reportPath)) : undefined;
  if (!report) {
    return { ran: false, output };
  }
  const files = report.testResults ?? [];
  const broken = files.find((file) => file.status === 'failed' && !file.assertionResults?.length);
  if (broken) {
    return { ran: false, output: broken.message || output };
  }
  const tests = files.flatMap((file) => file.assertionResults ?? []);
  return {
    ran: true,
    tests: tests.map((test) => ({
      title: test.title ?? '',
      status: test.status ?? '',
      failureMessages: test.failureMessages ?? [],
    })),
  };
}

const runner: TestRunner = { name: 'jest', runSpec };

export default runner;
