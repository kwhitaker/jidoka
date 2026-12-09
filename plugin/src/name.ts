// The tool's name may still change, so every user-visible name, state folder and environment
// variable derives from this one constant.
export const NAME = 'jidoka';

const ENV_PREFIX = `${NAME.toUpperCase()}_`;

export function envName(key: string): string {
  return `${ENV_PREFIX}${key}`;
}

export function envValue(key: string): string | undefined {
  const value = process.env[envName(key)];
  return value === undefined || value === '' ? undefined : value;
}
