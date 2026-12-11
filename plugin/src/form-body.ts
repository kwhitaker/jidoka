// A multipart/form-data body for `http --form`. "name=value" is a text part; "name=@path" is a
// file part. The evidence keeps each file's path in the repo (or only its name, for a file outside
// the repo), its size and its type, never its bytes.
import { readFileSync } from 'node:fs';
import { basename, extname, isAbsolute, relative, resolve, sep } from 'node:path';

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

function shownPath(path: string, repo: string): string {
  const inRepo = relative(repo, path);
  if (inRepo === '' || inRepo.startsWith('..') || isAbsolute(inRepo)) return basename(path);
  return inRepo.split(sep).join('/');
}

export function formBody(parts: string[], cwd: string, repo: string): FormBody {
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
    record[name] = `@${shownPath(path, repo)} (${bytes.length} bytes, ${type})`;
  }
  return { data, record };
}
