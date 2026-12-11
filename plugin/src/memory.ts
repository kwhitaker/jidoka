// Memory on this machine: how much is available, and how much a process tree holds. Node has no API
// for either beyond totals, so this reads /proc/meminfo on Linux, vm_stat on macOS, and asks `ps`
// or PowerShell for the processes.
import { spawnSync } from 'node:child_process';
import { freemem, totalmem } from 'node:os';

import { readText } from './files.ts';

export type ProcessRow = { pid: number; ppid: number; pgid: number; bytes: number };

const GB = 1024 ** 3;

export function formatBytes(bytes: number): string {
  return `${(bytes / GB).toFixed(1)} GB`;
}

// `MemAvailable` from /proc/meminfo, in bytes.
export function parseMeminfo(text: string): number | undefined {
  const match = /^MemAvailable:\s+(\d+)\s+kB/m.exec(text);
  return match?.[1] ? Number(match[1]) * 1024 : undefined;
}

// Free, inactive, speculative and purgeable pages from vm_stat: the memory macOS gives to a new
// process without swapping.
export function parseVmStat(text: string): number | undefined {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!pageSize) return undefined;
  const pages = (name: string): number => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
  return (pages('free') + pages('inactive') + pages('speculative') + pages('purgeable')) * pageSize;
}

function output(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? (result.stdout ?? '') : '';
}

export function availableMemory(): number {
  if (process.platform === 'linux') return parseMeminfo(readText('/proc/meminfo')) ?? freemem();
  if (process.platform === 'darwin') return parseVmStat(output('vm_stat', [])) ?? freemem();
  return freemem();
}

export function totalMemory(): number {
  return totalmem();
}

// `ps -A -o pid=,ppid=,pgid=,rss=`: rss is in KiB.
export function parsePs(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length === 4 && parts.every((part) => Number.isInteger(part))) {
      const [pid = 0, ppid = 0, pgid = 0, rss = 0] = parts;
      rows.push({ pid, ppid, pgid, bytes: rss * 1024 });
    }
  }
  return rows;
}

// "<pid> <parent pid> <working set bytes>" lines from PowerShell. Windows has no process groups.
export function parseWindows(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/).map(Number);
    if (parts.length === 3 && parts.every((part) => Number.isInteger(part))) {
      const [pid = 0, ppid = 0, bytes = 0] = parts;
      rows.push({ pid, ppid, pgid: 0, bytes });
    }
  }
  return rows;
}

// The bytes the trees under the roots hold: each root's process group (a detached start leads its
// own group) and every descendant by parent pid, each process counted once.
export function treeBytes(rows: ProcessRow[], roots: number[]): number {
  const members = new Set<number>();
  for (const row of rows) {
    if (roots.includes(row.pid) || (row.pgid > 0 && roots.includes(row.pgid))) members.add(row.pid);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      if (!members.has(row.pid) && members.has(row.ppid)) {
        members.add(row.pid);
        grew = true;
      }
    }
  }
  return rows.filter((row) => members.has(row.pid)).reduce((sum, row) => sum + row.bytes, 0);
}

const WINDOWS_QUERY =
  'Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }';

export function processRows(): ProcessRow[] {
  if (process.platform === 'win32') {
    return parseWindows(output('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_QUERY]));
  }
  return parsePs(output('ps', ['-A', '-o', 'pid=,ppid=,pgid=,rss=']));
}

export function measureTrees(roots: number[]): number {
  if (roots.length === 0) return 0;
  return treeBytes(processRows(), roots);
}
