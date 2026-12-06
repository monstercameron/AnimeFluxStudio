import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BASE, IS_DEMO, findAnswer, mediaUrl, stableKey, stripBase, withBase } from '../../src/core/demo.ts';

test('outside the demo build nothing is rewritten', () => {
  assert.equal(IS_DEMO, false);
  assert.equal(BASE, '/');
  assert.equal(mediaUrl('/assets/characters/kuro.png'), '/assets/characters/kuro.png');
  assert.equal(mediaUrl('/gallery-thumb/exports/a.mp4?v=1'), '/gallery-thumb/exports/a.mp4?v=1');
  assert.equal(stripBase('/cast'), '/cast');
  assert.equal(withBase('/scenes/abc?series=demo'), '/scenes/abc?series=demo');
});

test('stableKey ignores key order and treats undefined, null and a missing input as one', () => {
  assert.equal(stableKey({ b: 1, a: 'x' }), stableKey({ a: 'x', b: 1 }));
  assert.equal(stableKey(undefined), stableKey(null));
  assert.equal(stableKey({ shotId: 'a', limit: undefined }), stableKey({ shotId: 'a' }));
  assert.notEqual(stableKey({ shotId: 'a' }), stableKey({ shotId: 'b' }));
  assert.equal(stableKey([1, { z: 1, y: [2] }]), '[1,{"y":[2],"z":1}]');
  assert.equal(stableKey('job-1'), '"job-1"');
});

test('findAnswer takes an exact match first', () => {
  const entries: Array<[unknown, unknown]> = [
    [null, 'default'],
    [{ shotId: 'a' }, 'shot a'],
    [{ shotId: 'b' }, 'shot b'],
  ];
  assert.deepEqual(findAnswer(entries, { shotId: 'b' }), { found: true, result: 'shot b' });
  assert.deepEqual(findAnswer(entries, undefined), { found: true, result: 'default' });
  assert.deepEqual(findAnswer(entries, 'x'), { found: true, result: 'default' });
});

test('findAnswer falls back to the capture that agrees on the most fields', () => {
  const entries: Array<[unknown, unknown]> = [
    [null, 'default'],
    [{ shotId: 'a' }, 'shot a'],
    [{ shotId: 'a', part: 2 }, 'shot a part 2'],
  ];
  // The page asks for more than was captured: the capture for that shot answers
  assert.equal(findAnswer(entries, { shotId: 'a', limit: 25 }).result, 'shot a');
  assert.equal(findAnswer(entries, { shotId: 'a', part: 2, limit: 25 }).result, 'shot a part 2');
  // A shot that was never captured gets the capture made with no input, not another shot's
  assert.equal(findAnswer(entries, { shotId: 'zzz' }).result, 'default');
});

test('findAnswer says so when nothing fits', () => {
  assert.deepEqual(findAnswer(undefined, { a: 1 }), { found: false });
  assert.deepEqual(findAnswer([], null), { found: false });
  assert.deepEqual(findAnswer([[{ shotId: 'a' }, 1]], { shotId: 'b' }), { found: false });
  assert.deepEqual(findAnswer([['job-1', 1]], 'job-2'), { found: false });
});

test('a captured answer of null is still an answer', () => {
  assert.deepEqual(findAnswer([[{ shotId: 'a' }, null]], { shotId: 'a' }), { found: true, result: null });
});
