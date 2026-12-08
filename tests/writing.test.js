import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText, markdownBlocks, cachedChecker, WRITING_DEFAULTS } from '../src/writing.js';

const words = (t, opts = WRITING_DEFAULTS) => checkText(t, opts).map((h) => t.slice(h.from, h.to));

test('flags assuming, wordy, passive and hedging words', () => {
  const w = words('You just need to utilise the form in order to claim. The claim was paid. It is very simple.');
  for (const x of ['just', 'utilise', 'in order to', 'paid', 'very']) assert.ok(w.includes(x), x + ' in ' + w);
});

test('suggestions come with plain alternatives, one hint per range', () => {
  const hits = checkText('Please utilise the form.', WRITING_DEFAULTS);
  const u = hits.find((h) => h.message.includes('utilise'));
  assert.deepEqual(u.expected, ['use']);
  const t = 'It is just a form.';
  const r = checkText(t, WRITING_DEFAULTS);
  assert.equal(new Set(r.map((h) => h.from + ':' + h.to)).size, r.length);
});

test('URLs, must/may/should and ignored words are not flagged', () => {
  const w = words('You must see https://example.com/just/simply/very now.');
  assert.deepEqual(w.filter((x) => /just|simply|very|must/.test(x)), []);
  assert.ok(!words('You just do it.', { ...WRITING_DEFAULTS, ignore: ['just'] }).includes('just'));
});

test('rules can be turned off', () => {
  const opts = { ...WRITING_DEFAULTS, passive: false };
  assert.ok(!words('The claim was paid.', opts).includes('paid'));
  assert.deepEqual(checkText('You just do it.', { ...WRITING_DEFAULTS, enabled: false }), []);
});

test('markdownBlocks skips front matter, code and tables, and masks links and tags', () => {
  const md = '---\ntitle: just\n---\n# Just a heading\n\nA [very link](http://x.com/simply) and `just code` #simply.\n\n```\njust\n```\n\n| just |\n';
  const blocks = markdownBlocks(md);
  assert.equal(blocks.length, 2);
  for (const b of blocks) assert.equal(md.slice(b.start, b.start + b.text.length).length, b.text.length);
  assert.ok(!/very|simply|just code/.test(blocks[1].text));
  const hit = checkText(blocks[0].text, WRITING_DEFAULTS).find((h) => /just/i.test(blocks[0].text.slice(h.from, h.to)));
  assert.equal(md.slice(blocks[0].start + hit.from, blocks[0].start + hit.to), 'Just');
});

test('cachedChecker reuses results until options change', () => {
  let opts = { ...WRITING_DEFAULTS };
  const check = cachedChecker(() => opts);
  const a = check('You just do it.');
  assert.equal(check('You just do it.'), a);
  opts = { ...opts, ignore: ['just'] };
  assert.notEqual(check('You just do it.'), a);
});
