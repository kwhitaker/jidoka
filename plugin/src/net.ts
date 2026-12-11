import { createServer, request } from 'node:http';
import { request as secureRequest } from 'node:https';

type Reply = { status: number; headers: Record<string, string | string[] | undefined> };

function send(url: string, method: string, headers: Record<string, string>, timeoutMs: number): Promise<Reply | undefined> {
  return new Promise((done) => {
    const open = url.startsWith('https:') ? secureRequest : request;
    const req = open(url, { method, headers, timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      res.resume();
      done({ status: res.statusCode ?? 0, headers: res.headers });
    });
    req.on('timeout', () => {
      req.destroy();
      done(undefined);
    });
    req.on('error', () => done(undefined));
    req.end();
  });
}

// Any HTTP reply counts: an API may answer its root with 404.
export async function answers(url: string, timeoutMs = 2000): Promise<boolean> {
  return (await send(url, 'GET', {}, timeoutMs)) !== undefined;
}

// Asks the API, as a browser would before a call from another origin, whether it accepts that
// origin. Undefined when the API does not answer.
export async function corsAllows(apiUrl: string, origin: string): Promise<boolean | undefined> {
  const reply = await send(
    `${apiUrl}/`,
    'OPTIONS',
    { Origin: origin, 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,content-type' },
    3000,
  );
  if (!reply) return undefined;
  const allowed = reply.headers['access-control-allow-origin'];
  return allowed === origin || allowed === '*';
}

// True when nothing listens on the port, on any local address.
export function portIsFree(port: number): Promise<boolean> {
  return new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, () => {
      server.close(() => done(true));
    });
  });
}

// True when something answers on the port or holds it.
export async function portInUse(port: number): Promise<boolean> {
  return (await answers(`http://localhost:${port}/`)) || !(await portIsFree(port));
}
