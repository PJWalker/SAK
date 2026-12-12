import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge3, compareBlocks, mergeBlocks } from '../src/merge.js';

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

test('compareBlocks splits shared and differing lines', () => {
  const bl = compareBlocks('a\nb\nc\n', 'a\nB\nc\nd\n');
  assert.deepEqual(bl.filter((x) => !x.same), [{ a: ['b'], b: ['B'] }, { a: [], b: ['d'] }].map((x) => x));
});
test('mergeBlocks keeps both sides by default, chosen side first', () => {
  const bl = compareBlocks('a\nb\nc', 'a\nB\nc');
  assert.equal(mergeBlocks(bl), 'a\nb\nB\nc');
  assert.equal(mergeBlocks(bl, [], 'b'), 'a\nB\nb\nc');
  const i = bl.findIndex((x) => !x.same);
  assert.equal(mergeBlocks(bl, { [i]: { a: false, b: true } }), 'a\nB\nc');
  assert.equal(mergeBlocks(bl, { [i]: { a: false, b: false } }), 'a\nc');
});
