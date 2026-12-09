import { spawn, spawnSync } from 'node:child_process';
import { NAME, envValue } from './name.ts';

type Urgency = 'normal' | 'critical';

function hasCommand(command: string): boolean {
  const finder = process.platform === 'win32' ? 'where.exe' : 'which';
  return spawnSync(finder, [command], { stdio: 'ignore' }).status === 0;
}

function startDetached(command: string, args: string[]): void {
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => {});
  child.unref();
}

function appleScriptString(text: string): string {
  return `"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

function powerShellString(text: string): string {
  return `'${text.replaceAll("'", "''")}'`;
}

// A tray balloon is the one notification Windows PowerShell can show without an extra module.
function windowsScript(title: string, body: string): string {
  return [
    'Add-Type -AssemblyName System.Windows.Forms',
    '$n = New-Object System.Windows.Forms.NotifyIcon',
    '$n.Icon = [System.Drawing.SystemIcons]::Information',
    '$n.Visible = $true',
    `$n.ShowBalloonTip(10000, ${powerShellString(title)}, ${powerShellString(body)}, 'None')`,
    'Start-Sleep -Seconds 10',
    '$n.Dispose()',
  ].join('; ');
}

// A machine without a notifier is not an error. JIDOKA_NOTIFY=0 turns notifications off.
export function notify(urgency: Urgency, title: string, body: string): void {
  if (envValue('NOTIFY') === '0') return;
  try {
    if (process.platform === 'win32') {
      startDetached('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        windowsScript(title, body),
      ]);
    } else if (process.platform === 'darwin') {
      const script = `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`;
      startDetached('osascript', ['-e', script]);
    } else if (hasCommand('notify-send')) {
      startDetached('notify-send', ['-a', NAME, '-u', urgency, title, body]);
    }
  } catch {
    // Without a notifier the status line still shows the state.
  }
}
