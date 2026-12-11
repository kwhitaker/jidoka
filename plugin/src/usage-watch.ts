// Measures one slice's servers while they run: the process trees of serve.pid and api.pid. It writes
// the peak and the current size to usage.json in the slice folder, and ends when neither runs.
// usage: node usage-watch.ts <slice dir>
import { readLine, writeText } from './files.ts';
import { measureTrees } from './memory.ts';
import { envValue } from './name.ts';
import { isRunning } from './procs.ts';
import { file } from './slice.ts';
import { readSliceUsage } from './slots.ts';

function roots(dir: string): number[] {
  return ['serve.pid', 'api.pid']
    .map((name) => Number(readLine(file(dir, name))))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && isRunning(pid));
}

function sleep(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

async function watch(dir: string): Promise<void> {
  const seconds = Number(envValue('USAGE_INTERVAL')) || (process.platform === 'win32' ? 15 : 5);
  let peak = readSliceUsage(dir)?.peak ?? 0;
  for (;;) {
    const pids = roots(dir);
    if (pids.length === 0) return;
    const current = measureTrees(pids);
    peak = Math.max(peak, current);
    writeText(file(dir, 'usage.json'), `${JSON.stringify({ peak, current, time: new Date().toISOString() })}\n`);
    await sleep(seconds * 1000);
  }
}

const dir = process.argv[2];
if (dir) {
  await watch(dir);
}
