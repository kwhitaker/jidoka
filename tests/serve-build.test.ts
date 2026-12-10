import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { createServer } from '../plugin/src/serve-build.ts';
import { removeDir, tempDir, write } from './helpers.ts';

const SECRET = 'tok-secret-value';

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
  });
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });
}

// fetch normalizes "..", so traversal needs a raw request line.
function rawGet(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('serve-build', () => {
  let dir: string;
  let servers: http.Server[];

  beforeEach(() => {
    dir = tempDir();
    servers = [];
    write(join(dir, 'build', 'index.html'), '<html>index page</html>');
    write(join(dir, 'build', 'app.js'), 'console.log(1);');
    write(join(dir, 'secret.txt'), 'outside the build');
  });

  afterEach(async () => {
    await Promise.all(servers.map(close));
    removeDir(dir);
  });

  async function start(options: Partial<Parameters<typeof createServer>[0]> = {}) {
    const server = createServer({ dir: join(dir, 'build'), ...options });
    servers.push(server);
    return listen(server);
  }

  it('serves a file with its content type', async () => {
    const port = await start();
    const res = await fetch(`http://127.0.0.1:${port}/app.js`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.equal(await res.text(), 'console.log(1);');
  });

  it('falls back to index.html for an unknown route', async () => {
    const port = await start();
    const res = await fetch(`http://127.0.0.1:${port}/some/route`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /index page/);
    const missing = await fetch(`http://127.0.0.1:${port}/missing.js`);
    assert.equal(missing.status, 404);
  });

  it('refuses path traversal', async () => {
    const port = await start();
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt']) {
      const res = await rawGet(port, path);
      assert.ok(!res.body.includes('outside the build'), path);
    }
    const res = await rawGet(port, '/../secret.txt');
    assert.equal(res.status, 404);
  });

  it('forwards api requests', async () => {
    const upstream = http.createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end(`upstream saw ${req.url}`);
    });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);
    const port = await start({ apiOrigin: `http://127.0.0.1:${upstreamPort}` });
    const res = await fetch(`http://127.0.0.1:${port}/api/x?y=1`);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), 'upstream saw /api/x?y=1');
  });

  it('answers 404 on the login route without a login command', async () => {
    const port = await start();
    const res = await fetch(`http://127.0.0.1:${port}/__slice/login?as=admin`);
    assert.equal(res.status, 404);
  });

  it('logs in through the login command', async () => {
    write(
      join(dir, 'login.mjs'),
      `if (process.argv.at(-1) !== 'admin') process.exit(3);\n` +
        `console.log(JSON.stringify({ authToken: '${SECRET}', n: 5 }));\n`,
    );
    const command = [process.execPath, join(dir, 'login.mjs')];
    const port = await start({ login: command });
    const res = await fetch(`http://127.0.0.1:${port}/__slice/login?as=admin&next=/dash`);
    assert.equal(res.status, 200);
    const page = await res.text();
    assert.ok(page.includes(`localStorage.setItem("authToken", "${SECRET}")`));
    assert.ok(page.includes('location.replace("/dash")'));
    assert.ok(!page.includes('login.mjs'));

    const failed = await fetch(`http://127.0.0.1:${port}/__slice/login?as=other`);
    assert.equal(failed.status, 502);
    const text = await failed.text();
    assert.ok(!text.includes('login.mjs'));
    assert.ok(!text.includes(SECRET));

    const offsite = await fetch(`http://127.0.0.1:${port}/__slice/login?as=admin&next=//evil.test`);
    assert.equal(offsite.status, 400);
  });

  it('sets the cookies the login command prints for its own host, and gives it the origin', async () => {
    write(
      join(dir, 'login.mjs'),
      `console.log(JSON.stringify({ cookies: [\`session=\${process.env.JIDOKA_ORIGIN}; Domain=evil.test; Path=/; HttpOnly\`] }));\n`,
    );
    const port = await start({ login: [process.execPath, join(dir, 'login.mjs')] });
    const res = await fetch(`http://127.0.0.1:${port}/__slice/login?as=admin`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.headers.getSetCookie(), [`session=http://127.0.0.1:${port}; Path=/; HttpOnly`]);
  });
});
