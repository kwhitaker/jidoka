// A multipart/form-data body for `http --form`. "name=value" is a text part; "name=@path" is a
// file part. The evidence keeps each file's name, size and type, never its bytes.
import { readFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';

const TYPES: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.xml': 'application/xml',
};

export class FormError extends Error {}

export type FormBody = { data: FormData; record: Record<string, string> };

export function formBody(parts: string[], cwd: string): FormBody {
  const data = new FormData();
  const record: Record<string, string> = {};
  for (const part of parts) {
    const at = part.indexOf('=');
    if (at <= 0) throw new FormError(`--form needs "name=value" or "name=@file", got "${part}"`);
    const name = part.slice(0, at);
    const value = part.slice(at + 1);
    if (!value.startsWith('@')) {
      data.append(name, value);
      record[name] = value;
      continue;
    }
    const path = resolve(cwd, value.slice(1));
    let bytes: Buffer;
    try {
      bytes = readFileSync(path);
    } catch {
      throw new FormError(`--form ${name}: no file at ${path}`);
    }
    const type = TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
    data.append(name, new Blob([new Uint8Array(bytes)], { type }), basename(path));
    record[name] = `@${basename(path)} (${bytes.length} bytes, ${type})`;
  }
  return { data, record };
}
