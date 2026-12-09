import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { read, write } from './helpers.ts';
import { Sandbox } from './sandbox.ts';

type Guardrails = Record<string, unknown>;

describe('start checks the stack decision records', () => {
  let box: Sandbox;

  beforeEach(() => {
    box = new Sandbox();
    box.newSlice();
  });

  afterEach(() => {
    box.cleanup();
  });

  function configFile(): string {
    return join(box.configDir, 'config.json');
  }

  // The person changes the config and accepts it, so only the stack check decides.
  function configure(guardrails: Guardrails): void {
    const current = JSON.parse(read(configFile())) as { gate: unknown; paths: unknown };
    write(configFile(), JSON.stringify({ paths: current.paths, gate: current.gate, guardrails: { ...Sandbox.GUARDRAILS, ...guardrails } }));
    box.acceptConfig();
  }

  function scope(body: string): void {
    const text = `# Slice\n\n## In scope\n${body}\n\n## Out of scope\nnothing\n`;
    write(box.sliceFile('slice.md'), text);
  }

  function record(name: string, text = '# Stack decision\n'): void {
    write(join(box.configDir, name), text);
  }

  it('starts when a backticked path falls under a mapped prefix, and prints the record', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `client/ui/Button.tsx`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /stack decisions for this slice/);
    assert.match(result.stdout, /client\.md/);
    assert.equal(box.state(), 'running');
  });

  it('refuses a path under no mapped prefix and names the path and the config file', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `server/x.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /this area has no recorded stack decision/);
    assert.match(result.stderr, /server\/x\.ts/);
    assert.ok(result.stderr.includes(configFile()), result.stderr);
    assert.equal(box.state(), 'planning');
  });

  it('names only the unmapped path when one of two is mapped', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `client/a.ts`\n- `server/x.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /server\/x\.ts/);
    assert.doesNotMatch(result.stderr, /client\/a\.ts/);
    assert.equal(box.state(), 'planning');
  });

  it('uses the record of the longest matching prefix', () => {
    record('client.md');
    record('canvas.md');
    configure({
      stack: { 'client/': '@config/client.md', 'client/canvas/': '@config/canvas.md' },
    });
    scope('- `client/canvas/draw.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /canvas\.md/);
    assert.doesNotMatch(result.stdout, /client\.md/);
    assert.equal(box.state(), 'running');
  });

  it('exempts a spec file even when nothing is mapped for its folder', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `e2e/board.spec.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(box.state(), 'running');
  });

  it('takes the first word of each line when nothing is backticked', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- client/a.ts — the button\n- server/y.ts — the handler');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /server\/y\.ts/);
    assert.doesNotMatch(result.stderr, /client\/a\.ts/);

    scope('- client/a.ts — the button');
    const ok = box.jidoka(['start']);
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /client\.md/);
    assert.equal(box.state(), 'running');
  });

  it('refuses a mapped record that still holds a {{? marker', () => {
    record('client.md', '# Stack decision\n{{? which framework?}}\n');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `client/a.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not ready/);
    assert.match(result.stderr, /client\.md/);
    assert.equal(box.state(), 'planning');
  });

  it('refuses a mapped record that does not exist', () => {
    configure({ stack: { 'client/': '@config/missing.md' } });
    scope('- `client/a.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /not ready/);
    assert.match(result.stderr, /missing\.md does not exist/);
    assert.equal(box.state(), 'planning');
  });

  it('refuses an empty In scope section', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /In scope/);
    assert.equal(box.state(), 'planning');
  });

  it('starts under a stack waiver and prints the reason', () => {
    configure({
      stack: {},
      waivers: [{ item: 'stack', reason: 'throwaway spike, no stack decided' }],
    });
    scope('- `server/x.ts`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /throwaway spike, no stack decided/);
    assert.equal(box.state(), 'running');
  });

  it('covers a glob path by its literal part', () => {
    record('client.md');
    configure({ stack: { 'client/': '@config/client.md' } });
    scope('- `client/**`');
    const result = box.jidoka(['start']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /client\.md/);
    assert.equal(box.state(), 'running');
  });
});
