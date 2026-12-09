// Text helpers with no Node imports, so a tool's status module can load them.

export function formatDuration(seconds: number): string {
  if (seconds >= 3600) {
    const minutes = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
    return `${Math.floor(seconds / 3600)}h${minutes}m`;
  }
  if (seconds >= 60) {
    return `${Math.floor(seconds / 60)}m`;
  }
  return `${seconds}s`;
}

export function shorten(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

// Failed gate runs in a row, newest first, from the gate history (column 3 is the result).
export function failsInARow(historyText: string): number {
  const lines = historyText.split('\n').filter((line) => line !== '');
  let count = 0;
  for (const line of lines.slice(1).reverse()) {
    if (line.split('\t')[2] !== 'fail') {
      break;
    }
    count += 1;
  }
  return count;
}
