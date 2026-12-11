// Removes secrets from API evidence before it reaches a file: the headers and JSON keys that carry
// them, anything shaped like a JWT, and every literal value this tool put into the call.
export const REMOVED = '[removed]';

const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|set-cookie)$|token|secret|api[-_]?key|session|password|credential/i;
const SECRET_KEY = /pass(word|wd)?$|passphrase|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|session[-_]?id/i;
const JWT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
// Shorter values match too much ordinary text to replace safely.
const MIN_SECRET_LENGTH = 6;

export function isSecretName(name: string): boolean {
  return SECRET_KEY.test(name);
}

function redactText(text: string, secrets: string[]): string {
  let result = text.replace(JWT, REMOVED);
  for (const secret of secrets) {
    if (secret.length >= MIN_SECRET_LENGTH) result = result.replaceAll(secret, REMOVED);
  }
  return result;
}

export function redactValue(value: unknown, secrets: string[]): unknown {
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [key, part] of Object.entries(value)) {
      result[key] = SECRET_KEY.test(key) && part !== null && part !== '' ? REMOVED : redactValue(part, secrets);
    }
    return result;
  }
  return value;
}

export function redactHeaders(headers: Record<string, string | string[]>, secrets: string[]): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (SECRET_HEADER.test(name)) {
      result[name] = REMOVED;
    } else {
      result[name] = Array.isArray(value) ? value.map((item) => redactText(item, secrets)) : redactText(value, secrets);
    }
  }
  return result;
}
