import { spawn } from 'node:child_process';
import { createReadStream, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSpec } from './procs.ts';

export type ServeOptions = {
  dir: string;
  apiOrigin?: string;
  login?: string[];
};

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

const LOGIN_PATH = '/__slice/login';
const LOGIN_TIMEOUT_MS = 60_000;

function sendText(res: ServerResponse, status: number, message: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(message);
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

// A build can be deleted and rewritten while the server runs, so a file may vanish after the check.
function serveFile(res: ServerResponse, file: string): void {
  const stream = createReadStream(file);
  stream.on('open', () => {
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    stream.pipe(res);
  });
  stream.on('error', () => {
    if (res.headersSent) {
      res.destroy();
    } else {
      sendText(res, 503, 'The build is being replaced. Reload in a moment.');
    }
  });
}

function runLogin(command: string[], role: string): Promise<Record<string, string>> {
  return new Promise((resolvePromise, reject) => {
    const spec = spawnSpec([...command, role]);
    const child = spawn(spec.file, spec.args, {
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
      windowsVerbatimArguments: spec.windowsVerbatimArguments,
      timeout: LOGIN_TIMEOUT_MS,
    });
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
    });
    child.on('error', () => reject(new Error('the login command could not start')));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`the login command exited with code ${code}`));
        return;
      }
      try {
        const parsed: unknown = JSON.parse(output);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
          throw new Error('not an object');
        }
        const values: Record<string, string> = {};
        for (const [key, value] of Object.entries(parsed)) {
          if (typeof value === 'string') values[key] = value;
        }
        resolvePromise(values);
      } catch {
        reject(new Error('the login command did not print a JSON object'));
      }
    });
  });
}

// Escaping "<" keeps a value from closing the script tag.
function literal(value: string): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c');
}

function loginPage(values: Record<string, string>, next: string): string {
  const sets = Object.entries(values)
    .map(([key, value]) => `localStorage.setItem(${literal(key)}, ${literal(value)});`)
    .join('');
  return (
    '<!doctype html><meta charset="utf-8"><title>Logging in</title><script>' +
    `${sets}location.replace(${literal(next)});</script>`
  );
}

async function handleLogin(
  command: string[] | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  query: URLSearchParams,
): Promise<void> {
  if (!command || command.length === 0) {
    sendText(res, 404, 'Not found');
    return;
  }
  const role = query.get('as') ?? '';
  const next = query.get('next') ?? '/';
  const host = req.headers.host ?? '';
  if (!/^[\w.-]+$/.test(role)) {
    sendText(res, 400, 'Give ?as= a role name made of letters, digits, dot, dash or underscore');
    return;
  }
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) {
    sendText(res, 400, 'next must be a path on this origin, such as /app');
    return;
  }
  if (!/^(localhost|127\.0\.0\.1):\d+$/.test(host)) {
    sendText(res, 400, `unexpected host ${host}`);
    return;
  }
  try {
    const values = await runLogin(command, role);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(loginPage(values, next));
  } catch (error) {
    sendText(res, 502, `login failed: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
}

export function createServer(options: ServeOptions): http.Server {
  const root = resolve(options.dir);
  const api = options.apiOrigin ? new URL(options.apiOrigin) : undefined;
  const client = api?.protocol === 'https:' ? https : http;

  function upstreamOptions(req: IncomingMessage, target: URL): https.RequestOptions {
    return {
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: target.host },
      // The local API usually runs with a self-signed development certificate.
      rejectUnauthorized: false,
    };
  }

  function proxy(req: IncomingMessage, res: ServerResponse, target: URL): void {
    const upstream = client.request(upstreamOptions(req, target), (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    upstream.on('error', (error) => {
      sendText(res, 502, `API at ${target.origin} is not reachable: ${error.message}`);
    });
    req.pipe(upstream);
  }

  function proxyUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, target: URL): void {
    const upstream = client.request(upstreamOptions(req, target));
    upstream.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}`];
      for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
        lines.push(`${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}`);
      }
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (upstreamHead.length > 0) socket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
    });
    upstream.on('response', (upstreamRes) => {
      socket.end(`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\n\r\n`);
    });
    upstream.on('error', () => socket.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'));
    upstream.end();
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      sendText(res, 400, 'malformed path');
      return;
    }
    if (pathname === LOGIN_PATH) {
      void handleLogin(options.login, req, res, url.searchParams);
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (api) {
        proxy(req, res, api);
      } else {
        sendText(res, 404, 'No API origin is configured');
      }
      return;
    }
    const file = join(root, pathname);
    if (isInside(root, file) && isFile(file)) {
      serveFile(res, file);
      return;
    }
    if (extname(pathname) || !isInside(root, file)) {
      sendText(res, 404, 'Not found');
      return;
    }
    serveFile(res, join(root, 'index.html'));
  });

  server.on('upgrade', (req, socket, head) => {
    if (api && req.url?.startsWith('/api/')) {
      proxyUpgrade(req, socket, head, api);
    } else {
      socket.destroy();
    }
  });
  return server;
}

function parseArguments(argv: string[]): { options: ServeOptions; port: number } | undefined {
  const positional: string[] = [];
  let login: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--login') {
      try {
        const parsed: unknown = JSON.parse(argv[++i] ?? '');
        if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every((x) => typeof x === 'string')) {
          return undefined;
        }
        login = parsed as string[];
      } catch {
        return undefined;
      }
    } else {
      positional.push(argv[i] as string);
    }
  }
  const [dir, portText, apiOrigin] = positional;
  const port = Number(portText);
  if (!dir || !Number.isInteger(port) || port < 0) return undefined;
  return { options: { dir, apiOrigin, login }, port };
}

function main(): void {
  const parsed = parseArguments(process.argv.slice(2));
  if (!parsed) {
    console.error('usage: serve-build <dir> <port> [api-origin] [--login <json array>]');
    process.exit(1);
  }
  const { options, port } = parsed;
  createServer(options).listen(port, '127.0.0.1', () => {
    const target = options.apiOrigin ? `, /api -> ${options.apiOrigin}` : '';
    console.log(`serving ${resolve(options.dir)} on http://localhost:${port}${target}`);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
