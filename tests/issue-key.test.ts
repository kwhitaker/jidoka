import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseConfig } from '../plugin/src/config.ts';
import { issueKey, keyProblem, subjectPrefix } from '../plugin/src/issue-key.ts';

function config(extra: Record<string, unknown>) {
  return parseConfig(JSON.stringify({ gate: [{ check: 'cleanTree' }], ...extra }));
}

describe('issue key', () => {
  it('upper-cases a letters-number slice id when the config sets no tracker.key', () => {
    assert.equal(issueKey(config({}), 'abc-12'), 'ABC-12');
    assert.equal(issueKey(config({}), 'shop-web-12'), undefined);
  });

  it('fills tracker.key with the number at the end of the slice id', () => {
    const withKey = config({ tracker: { key: 'CF-{number}' } });
    assert.equal(issueKey(withKey, 'casefile-5'), 'CF-5');
    assert.equal(issueKey(withKey, 'shop-web-12'), 'CF-12');
    assert.equal(issueKey(withKey, 'casefile'), undefined);
  });

  it('refuses a tracker.key without {number}', () => {
    assert.throws(() => config({ tracker: { key: 'CF-5' } }), /tracker\.key must contain \{number\}/);
  });

  it('builds the subject prefix from the key and the slice id', () => {
    const withKey = config({ tracker: { key: 'CF-{number}' }, commits: { subject: '{KEY}: ' } });
    assert.equal(subjectPrefix(withKey, 'casefile-5'), 'CF-5: ');
    assert.equal(subjectPrefix(config({ commits: { subject: '[{id}] ' } }), 'shop-web-12'), '[shop-web-12] ');
    assert.equal(subjectPrefix(config({}), 'abc-12'), undefined);
  });

  it('finds no problem when the subject has no {KEY}', () => {
    assert.equal(keyProblem(config({ tracker: { keyPattern: '^CF-[0-9]+$' } }), 'casefile-5'), undefined);
  });

  it('names a key that does not match tracker.keyPattern, and the fix', () => {
    const problem = keyProblem(
      config({ tracker: { keyPattern: '^CF-[0-9]+$' }, commits: { subject: '{KEY}: ' } }),
      'casefile-5',
    );
    assert.match(problem ?? '', /gives the issue key CASEFILE-5, which does not match tracker\.keyPattern/);
    assert.match(problem ?? '', /Set tracker\.key/);
  });

  it('accepts the key that tracker.key gives when it matches tracker.keyPattern', () => {
    const withKey = config({
      tracker: { key: 'CF-{number}', keyPattern: '^CF-[0-9]+$' },
      commits: { subject: '{KEY}: ' },
    });
    assert.equal(keyProblem(withKey, 'casefile-5'), undefined);
  });

  it('names a slice id that gives no key', () => {
    assert.match(keyProblem(config({ commits: { subject: '{KEY}: ' } }), 'shop-web-12') ?? '', /gives no issue key/);
    const withKey = config({ tracker: { key: 'CF-{number}' }, commits: { subject: '{KEY}: ' } });
    assert.match(keyProblem(withKey, 'casefile') ?? '', /does not end in -<number>/);
  });
});
