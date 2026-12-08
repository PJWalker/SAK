import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addVersion, expand, makeDiff, applyDiff, thin, historyName, MAX_BYTES } from '../src/history.js';

const H = 3600e3, D = 24 * H;

test('diffs round-trip', () => {
  const a = 'one\ntwo\nthree\nfour', b = 'one\n2\nthree\nfour\nfive';
  assert.equal(applyDiff(a, makeDiff(a, b)), b);
  assert.equal(applyDiff(b, makeDiff(b, a)), a);
});

test('versions are stored newest-full, older as diffs, and the opened text first', () => {
  let j = addVersion(null, { path: 'A.md', text: 'v1 edited', user: 'u', t: 1000, before: 'v1', beforeT: 500 });
  j = addVersion(j, { path: 'A.md', text: 'v2', user: 'u', t: 2000 });
  assert.equal(addVersion(j, { path: 'A.md', text: 'v2', user: 'u', t: 3000 }), null, 'unchanged text adds nothing');
  const h = JSON.parse(j);
  assert.equal(h.text, 'v2');
  assert.ok(h.versions[1].diff && !h.versions[0].diff);
  assert.deepEqual(expand(h).map((v) => v.text), ['v2', 'v1 edited', 'v1']);
});

test('an outside change since the last version is kept too', () => {
  let j = addVersion(null, { path: 'A.md', text: 'mine', user: 'u', t: 1000 });
  j = addVersion(j, { path: 'A.md', text: 'mine again', user: 'u', t: 5000, before: 'theirs', beforeT: 3000 });
  assert.deepEqual(expand(JSON.parse(j)).map((v) => v.text), ['mine again', 'theirs', 'mine']);
});

test('thinning: all in the last hour, hourly for a day, daily for a month, then weekly', () => {
  const now = 100 * D;
  const full = [];
  for (let t = now; t > now - 90 * D; t -= 20 * 60e3) full.push({ t, text: String(t) });
  const kept = thin(full, now);
  const within = (a, b) => kept.filter((v) => now - v.t >= a && now - v.t < b).length;
  assert.equal(within(0, H), 3);
  assert.ok(within(H, D) <= 24 && within(H, D) >= 22);
  assert.ok(within(D, 30 * D) <= 30 && within(D, 30 * D) >= 28);
  assert.ok(within(30 * D, 90 * D) <= 10);
});

test('history files stay under the size cap', () => {
  let j = null;
  const big = 'x'.repeat(200_000);
  for (let i = 0; i < 12; i++) j = addVersion(j, { path: 'Big.md', text: big + i + '\n' + 'y'.repeat(i * 1000), user: 'u', t: i * 40 * D });
  assert.ok(j.length <= MAX_BYTES, String(j.length));
});

test('history file names are stable and safe', () => {
  assert.equal(historyName('Payments/JobSeeker.md').toLowerCase(), historyName('payments/jobseeker.md'));
  assert.notEqual(historyName('A/Note.md'), historyName('B/Note.md'));
  assert.match(historyName('A/Ünïcode: name?.md'), /^[\p{L}\p{N}_-]+\.[a-z0-9]+\.json$/u);
});
