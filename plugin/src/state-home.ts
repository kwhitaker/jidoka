// Where the slice state lives, from environment values alone. The CLI and a tool's status module
// (which may not load Node's modules) both call it, so they always agree.
import { NAME, envName } from './name.ts';

export function stateHomeFor(get: (key: string) => string | undefined, windows: boolean, home: string): string {
  const join = (...parts: string[]): string => parts.join(windows ? '\\' : '/');
  const override = get(envName('HOME'));
  if (override) {
    return override;
  }
  if (windows) {
    return join(get('LOCALAPPDATA') || join(home, 'AppData', 'Local'), NAME);
  }
  return join(get('XDG_STATE_HOME') || join(home, '.local', 'state'), NAME);
}
