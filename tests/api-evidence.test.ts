import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { callsFromReport, environmentVars } from '../plugin/clients/bruno.ts';
import { REMOVED, redactHeaders, redactValue } from '../plugin/src/redact.ts';
import { writeEvidencePage } from '../plugin/src/evidence-page.ts';
import { formBody } from '../plugin/src/form-body.ts';
import { read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

const TOKEN = 'tok-secret-123456';

// What `bru run --reporter-json` wrote for one request in bru 4.4.0 (trimmed).
const BRU_REPORT = [
  {
    iterationIndex: 0,
    results: [
      {
        test: { filename: 'items/create-item.bru' },
        request: { method: 'POST', url: 'http://localhost:4391/items?x=1', headers: { Authorization: 'Bearer ********', 'content-type': 'application/json' }, data: '{\n  "name": "Widget",\n  "password": "hunter2"\n}' },
        response: { status: 201, statusText: 'Created', headers: { 'content-type': 'application/json', 'set-cookie': ['sid=cookie-secret'] }, data: { id: 'it-1', token: 'resp-token', echo: `Bearer ${TOKEN}` }, responseTime: 27 },
        error: null,
        status: 'pass',
        assertionResults: [
          { lhsExpr: 'res.status', rhsExpr: 'eq 200', status: 'fail', error: 'expected 201 to equal 200' },
          { lhsExpr: 'res.body.name', rhsExpr: 'eq Widget', status: 'pass' },
        ],
        testResults: [{ description: 'has an id', status: 'pass' }],
        name: 'Create item',
        path: 'items/create-item',
      },
    ],
    summary: { totalRequests: 1 },
  },
];

// Listens on its first argument. Echoes the Authorization header and sets a cookie.
const FAKE_API = `import http from 'node:http';
http.createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    res.writeHead(req.url === '/missing' ? 404 : 200, { 'content-type': 'application/json', 'set-cookie': 'sid=cookie-secret-value' });
    const type = req.headers['content-type'] ?? '';
    const sent = type.startsWith('multipart/form-data') ? { multipart: true, file: /filename="doc\\.pdf"/.test(body), pdf: body.includes('%PDF-1.4 fake'), title: /name="title"\\r\\n\\r\\nIntake/.test(body) } : body ? JSON.parse(body) : null;
    res.end(JSON.stringify({ ok: true, path: req.url, sent, echo: req.headers.authorization ?? '', accessToken: 'response-secret' }));
  });
}).listen(Number(process.argv[2]));
`;

// Writes a report like bru's from the env file it got, and logs which var names it saw.
const FAKE_BRU = `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const args = process.argv.slice(2);
const env = JSON.parse(readFileSync(args[args.indexOf('--env-file') + 1], 'utf8'));
const vars = Object.fromEntries(env.variables.map((v) => [v.name, v.value]));
appendFileSync(process.env.BRU_LOG, JSON.stringify({ target: args[1], names: Object.keys(vars).sort(), envFlag: args.includes('--env'), cwd: process.cwd() }) + '\\n');
const result = {
  name: 'Get item', path: args[1],
  request: { method: 'GET', url: vars.baseUrl + '/items/' + vars.itemId, headers: { Authorization: 'Bearer ********' } },
  response: { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, data: { echo: 'Bearer ' + vars.authToken, name: 'Widget', note: 'admin uses ' + vars.adminPassword }, responseTime: 3 },
  error: null, status: 'pass',
  assertionResults: [{ lhsExpr: 'res.status', rhsExpr: 'eq 200', status: 'pass' }],
  testResults: [],
};
writeFileSync(args[args.indexOf('--reporter-json') + 1], JSON.stringify([{ results: [result] }]));
`;

function freePort(): Promise<number> {
  return new Promise((done) => {
    const server = createServer();
    server.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

describe('secret removal', () => {
  it('removes secret headers, secret keys at any depth, JWTs and the values it was given', () => {
    assert.deepEqual(redactHeaders({ Authorization: 'Bearer x', 'X-Api-Key': 'k', Accept: `json ${TOKEN}` }, [TOKEN]), {
      Authorization: REMOVED,
      'X-Api-Key': REMOVED,
      Accept: `json ${REMOVED}`,
    });
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abcdefghij';
    assert.deepEqual(redactValue({ user: { password: 'p', name: 'n', refresh_token: 'r' }, note: `got ${jwt}`, list: [TOKEN] }, [TOKEN]), {
      user: { password: REMOVED, name: 'n', refresh_token: REMOVED },
      note: `got ${REMOVED}`,
      list: [REMOVED],
    });
  });

  it('keeps a short value, which would match ordinary text', () => {
    assert.equal(redactValue('an id of 42', ['42']), 'an id of 42');
  });
});

describe('the Bruno adapter', () => {
  it('reads the calls, the assertions and the tests from a bru report', () => {
    const [call] = callsFromReport(BRU_REPORT);
    assert.equal(call?.method, 'POST');
    assert.equal(call?.response?.status, 201);
    assert.deepEqual(call?.request.body, { name: 'Widget', password: 'hunter2' });
    assert.deepEqual(
      call?.checks.map((check) => [check.name, check.passed]),
      [['res.status eq 200', false], ['res.body.name eq Widget', true], ['has an id', true]],
    );
  });

  it('reads a call that got no response', () => {
    const [call] = callsFromReport([{ results: [{ name: 'x', request: { method: 'GET', url: 'u', headers: {} }, response: { status: 'error', data: null }, error: 'connect ECONNREFUSED' }] }]);
    assert.equal(call?.response, undefined);
    assert.equal(call?.error, 'connect ECONNREFUSED');
  });

  it('reads the vars of a named environment, without disabled ones', () => {
    assert.deepEqual(environmentVars('vars {\n  baseUrl: http://localhost:3000\n  ~old: x\n  empty: \n}\nvars:secret [\n  authToken\n]\n'), { baseUrl: 'http://localhost:3000', empty: '' });
  });
});

describe('form evidence', () => {
  it('names a file by its path in the repo when the repo path is spelled another way', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'jidoka-form-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    write(join(root, 'repo', 'fixtures', 'doc.pdf'), '%PDF-1.4 fake');
    try {
      symlinkSync(join(root, 'repo'), join(root, 'link'), 'dir');
    } catch {
      t.skip('this system cannot make a folder symlink');
      return;
    }
    const { record } = formBody(['file=@fixtures/doc.pdf'], join(root, 'repo'), join(root, 'link'));
    assert.equal(record.file, '@fixtures/doc.pdf (13 bytes, application/pdf)');
    assert.equal(formBody(['file=@doc.pdf'], join(root, 'repo', 'fixtures'), join(root, 'other')).record.file, '@doc.pdf (13 bytes, application/pdf)');
  });
});

describe('API evidence through the CLI', () => {
  let box: Sandbox;
  let api: ChildProcess;
  let port: number;
  let bruLog: string;

  beforeEach(async () => {
    box = new Sandbox();
    port = await freePort();
    bruLog = join(box.root, 'bru.log');
    write(join(box.root, 'api.mjs'), FAKE_API);
    write(join(box.root, 'bru.mjs'), FAKE_BRU);
    write(join(box.worktree, 'api-requests', 'environments', 'local.bru'), 'vars {\n  baseUrl: http://localhost:1\n  itemId: 7\n  authToken: placeholder\n  adminPassword: env-password-77\n}\n');
    write(join(box.worktree, 'api-requests', 'items', 'get-item.bru'), 'meta {\n  name: Get item\n}\n');
    write(join(box.root, 'body.json'), '{"name":"Widget","password":"hunter2"}');
    const path = join(box.configDir, 'config.json');
    const config = JSON.parse(read(path)) as Record<string, unknown>;
    const app = {
      api: {
        url: `http://localhost:${port}`,
        auth: { header: 'Authorization', value: 'Bearer {login.auth_token}' },
        client: {
          adapter: 'bruno',
          collection: 'api-requests',
          env: 'local',
          command: [process.execPath, join(box.root, 'bru.mjs')],
          vars: { baseUrl: '{api}', authToken: '{login.auth_token}' },
        },
      },
      login: [process.execPath, '-e', `console.log(JSON.stringify({ auth_token: '${TOKEN}' }))`],
    };
    write(path, JSON.stringify({ ...config, app }));
    box.acceptConfig();
    box.env = { ...box.env, BRU_LOG: bruLog };
    box.newSlice();
    api = spawn(process.execPath, [join(box.root, 'api.mjs'), String(port)], { stdio: 'ignore' });
    await new Promise((done) => setTimeout(done, 400));
  });

  afterEach(() => {
    api.kill();
    box.cleanup();
  });

  function evidence(name: string): string {
    return read(join(box.sliceDir(), 'evidence', name));
  }

  it('http keeps a call with the token and every secret removed', () => {
    const run = box.jidoka(['http', 'post', '/items', '--as', '1-create-item', '--body', join(box.root, 'body.json'), '--expect', '200']);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /POST http:\/\/localhost:\d+\/items -> 200 OK, checks 1\/1 passed {2}evidence\/ab-1-1-create-item\.api\.json/);
    const text = evidence('ab-1-1-create-item.api.json');
    for (const secret of [TOKEN, 'hunter2', 'cookie-secret-value', 'response-secret']) {
      assert.equal(text.includes(secret), false, secret);
    }
    const call = JSON.parse(text) as { commit: string; uncommitted: string[]; request: { headers: Record<string, string>; body: Record<string, string> }; response: { body: Record<string, unknown> } };
    assert.equal(call.commit, box.base);
    assert.ok(Array.isArray(call.uncommitted));
    assert.equal(call.request.headers.Authorization, REMOVED);
    assert.equal(call.request.body.name, 'Widget');
    assert.equal(call.response.body.echo, `Bearer ${REMOVED}`);
    assert.equal(run.stdout.includes(TOKEN), false);
  });

  it('http fails when the status is not the expected one, and still keeps the call', () => {
    const run = box.jidoka(['http', 'GET', '/missing', '--as', '2-missing', '--expect', '200', '--no-auth']);
    assert.equal(run.status, 1);
    assert.match(run.stdout, /FAIL status is 200: got 404/);
    assert.ok(existsSync(join(box.sliceDir(), 'evidence', 'ab-1-2-missing.api.json')));
  });

  it('http sends a form with a file part, and the evidence names the file instead of holding it', () => {
    write(join(box.worktree, 'fixtures', 'doc.pdf'), '%PDF-1.4 fake');
    const run = box.jidoka(['http', 'POST', '/uploads', '--as', '4-upload', '--form', 'file=@fixtures/doc.pdf', '--form', 'title=Intake']);
    assert.equal(run.status, 0, run.stderr);
    const call = JSON.parse(evidence('ab-1-4-upload.api.json')) as { request: { body: Record<string, string> }; response: { body: { sent: Record<string, boolean> } } };
    assert.deepEqual(call.response.body.sent, { multipart: true, file: true, pdf: true, title: true });
    assert.deepEqual(call.request.body, { file: '@fixtures/doc.pdf (13 bytes, application/pdf)', title: 'Intake' });
    write(join(box.root, 'outside.pdf'), '%PDF-1.4 fake');
    assert.equal(box.jidoka(['http', 'POST', '/uploads', '--as', '5-outside', '--form', `file=@${join(box.root, 'outside.pdf')}`]).status, 0);
    assert.match(evidence('ab-1-5-outside.api.json'), /"file": "@outside\.pdf \(13 bytes/);
    assert.match(box.jidoka(['http', 'POST', '/uploads', '--as', '4-upload', '--form', 'file=@missing.pdf']).stderr, /no file at/);
  });

  it('refuses an evidence name without a criterion number', () => {
    const run = box.jidoka(['http', 'GET', '/items', '--as', 'items']);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /criterion number/);
  });

  it('api call runs the request through bru with the environment merged into a file it deletes', () => {
    const run = box.jidoka(['api', 'call', 'api-requests/items/get-item.bru', '--as', '3-get-item']);
    assert.equal(run.status, 0, run.stderr);
    const [logged] = read(bruLog).trim().split('\n').map((line) => JSON.parse(line) as { target: string; names: string[]; envFlag: boolean });
    assert.equal(logged?.target, 'items/get-item.bru');
    assert.deepEqual(logged?.names, ['adminPassword', 'authToken', 'baseUrl', 'itemId']);
    assert.equal(logged?.envFlag, false);
    const call = JSON.parse(evidence('ab-1-3-get-item.api.json')) as { url: string; response: { body: { echo: string } } };
    assert.equal(call.url, `http://localhost:${port}/items/7`);
    assert.equal(call.response.body.echo, `Bearer ${REMOVED}`);
    assert.equal(evidence('ab-1-3-get-item.api.json').includes('env-password-77'), false);
    assert.equal(readdirSync(join(box.sliceDir(), 'evidence')).some((name) => name.includes('env')), false);
  });

  it('api call sets a request var for one call with --var, over the environment', () => {
    const run = box.jidoka(['api', 'call', 'api-requests/items/get-item.bru', '--as', '4-get-other', '--var', 'itemId=42', '--var', 'extra={api}']);
    assert.equal(run.status, 0, run.stderr);
    const call = JSON.parse(evidence('ab-1-4-get-other.api.json')) as { url: string };
    assert.equal(call.url, `http://localhost:${port}/items/42`);
    const logged = read(bruLog).trim().split('\n').map((line) => JSON.parse(line) as { names: string[] }).at(-1);
    assert.ok(logged?.names.includes('extra'));
    const bad = box.jidoka(['api', 'call', 'api-requests/items/get-item.bru', '--as', '5-bad', '--var', 'no-equals']);
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--var needs "name=value"/);
  });

  it('shows the calls on the evidence page beside the report', () => {
    assert.equal(box.jidoka(['http', 'GET', '/items', '--as', '1-list-items']).status, 0);
    write(join(box.sliceDir(), 'report.md'), '# Report\n\nSee evidence/ab-1-1-list-items.api.json\n');
    const page = read(writeEvidencePage(box.sliceDir()));
    assert.match(page, /0 screenshots, 1 API calls/);
    assert.match(page, /href="#shot-ab-1-1-list-items-api-json"/);
    assert.match(page, /GET http:\/\/localhost:\d+\/items -&gt; 200 OK/);
    assert.equal(page.includes(TOKEN), false);
  });
});
