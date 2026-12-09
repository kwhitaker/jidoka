import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { NAME } from './name.ts';
import { spawnSpec } from './procs.ts';

// The first start downloads the server, so the default limit is long.
const DEFAULT_TIMEOUT_MS = 120_000;

const HANDSHAKE = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: `${NAME}-doctor`, version: '1' },
  },
};

export async function mcpCheck(
  command: string[],
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<{ ok: boolean; output: string }> {
  const spec = spawnSpec(command);
  const child = spawn(spec.file, spec.args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: spec.windowsVerbatimArguments,
  });

  return new Promise((resolvePromise) => {
    const lines: string[] = [];
    let pending = '';
    let finished = false;

    const finish = (ok: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill();
      const tail = pending ? [...lines, pending] : lines;
      resolvePromise({ ok, output: ok ? '' : tail.slice(-10).join('\n') });
    };

    const onData = (chunk: Buffer) => {
      pending += chunk.toString('utf8');
      const parts = pending.split(/\r?\n/);
      pending = parts.pop() ?? '';
      for (const line of parts) {
        if (line.includes('"serverInfo"')) {
          finish(true);
          return;
        }
        lines.push(line);
      }
    };

    const timer = setTimeout(() => finish(false), timeoutMs);
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.stdin.on('error', () => {});
    child.on('error', (error) => {
      lines.push(error.message);
      finish(false);
    });
    child.on('close', () => {
      if (pending.includes('"serverInfo"')) finish(true);
      else finish(false);
    });
    child.stdin.write(`${JSON.stringify(HANDSHAKE)}\n`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await mcpCheck(process.argv.slice(2));
  if (!result.ok && result.output) process.stdout.write(`${result.output}\n`);
  process.exit(result.ok ? 0 : 1);
}
