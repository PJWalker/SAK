import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3 } from '../src/merge.js';

const base = 'one\ntwo\nthree\nfour\n';
test('merges edits to different lines', () => {
  assert.deepEqual(merge3(base, 'ONE\ntwo\nthree\nfour\n', 'one\ntwo\nthree\nFOUR\n'), { text: 'ONE\ntwo\nthree\nFOUR\n' });
});
test('takes the only changed side', () => {
  assert.deepEqual(merge3(base, base, 'x\n'), { text: 'x\n' });
  assert.deepEqual(merge3(base, 'y\n', base), { text: 'y\n' });
});
test('identical edits are not a conflict', () => {
  assert.deepEqual(merge3(base, 'one\nTWO\nthree\nfour\n', 'one\nTWO\nthree\nfour\n'), { text: 'one\nTWO\nthree\nfour\n' });
});
test('overlapping edits conflict', () => {
  assert.deepEqual(merge3(base, 'one\nA\nthree\nfour\n', 'one\nB\nthree\nfour\n'), { conflict: true });
});
