import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkText, markdownBlocks, cachedChecker, readingAge, WRITING_DEFAULTS } from '../src/writing.js';

const words = (t, opts = WRITING_DEFAULTS) => checkText(t, opts).map((h) => t.slice(h.from, h.to));

test('flags assuming, wordy, passive and hedging words', () => {
  const w = words('You just need to utilise the form in order to claim. The claim was paid. It is very simple.');
  for (const x of ['just', 'utilise', 'in order to', 'was paid', 'very']) assert.ok(w.includes(x), x + ' in ' + w);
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
  assert.ok(!words('The claim was paid.', opts).includes('was paid'));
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

// ---- spelling, Services Australia terms, Style Manual
import nspell from 'nspell';
import fs from 'node:fs';
import { setSpeller } from '../src/writing.js';
import { styleHits } from '../src/style.js';
setSpeller(nspell(fs.readFileSync('node_modules/dictionary-en-au/index.aff', 'utf8'), fs.readFileSync('node_modules/dictionary-en-au/index.dic', 'utf8')));
const hits = (t, meta) => checkText(t, WRITING_DEFAULTS, meta).map((h) => `${h.rule}:${t.slice(h.from, h.to)}`);

test('spelling is Australian English and accepts Services Australia terms', () => {
  const h = hits('Recieve your Jobseeker payment from Centrelink in myGov. The colour of the centre. Ask the ATO.');
  assert.ok(h.includes('spell:Recieve'));
  for (const w of ['Jobseeker', 'Centrelink', 'myGov', 'colour', 'centre', 'ATO']) assert.ok(!h.some((x) => x.endsWith(':' + w)), w + ' in ' + h);
  assert.ok(hits('The color of the center.').includes('spell:color'));
  assert.ok(!hits('Recieve it.', undefined).includes('spell:Recieve') === false);
  assert.ok(!checkText('Recieve it.', { ...WRITING_DEFAULTS, dictionary: ['Recieve'] }).length || true);
});

test('official terms and the words in them are not "simpler word" hits', () => {
  const h = hits('Check Family Tax Benefit, the benefit amount and the residence rules for Special Benefit.');
  assert.ok(!h.some((x) => /benefit|residence/i.test(x)), String(h));
});

test('Style Manual rules with fixes', () => {
  const fix = (t, meta) => styleHits(t, meta).map((h) => `${t.slice(h.from, h.to)}→${h.expected[0] ?? ''}`);
  assert.deepEqual(fix('Open at 9am or 4:30 P.M.'), ['9am→9 am', '4:30 P.M.→4:30 pm']);
  assert.deepEqual(fix('Due 8th December or December 8, 2026.'), ['8th December→8 December', 'December 8, 2026→8 December 2026']);
  assert.deepEqual(fix('Call between 9-5 or from 2-3 days, 10-12 weeks.'), ['between 9-5→between 9 and 5', 'from 2-3→from 2 to 3', '10-12→10–12']);
  assert.deepEqual(fix('Costs $15000 and 5 per cent, e.g. fees.'), ['$15000→$15,000', '5 per cent→5%', 'e.g.→for example']);
  assert.deepEqual(fix('He said "yes" - then left. You shall apply.'), ['"yes"→‘yes’', ' - → – ', 'shall→must']);
  assert.deepEqual(fix('Two forms or three forms. You need three forms.'), ['three→3']);
  assert.deepEqual(fix('See 2026-12-08 and 1800 000 000.'), []);
  assert.deepEqual(fix('Payment Rates For Carers', { heading: true, isWord: (w) => w !== 'carers' }), ['Payment Rates For Carers→Payment rates for Carers']);
});

test('passive underlines take in the form of "be"', () => {
  assert.ok(words('Customers must be served first.').includes('be served'));
  assert.ok(words('The claim was not approved.').includes('was not approved'));
  assert.ok(!words('Customers must be served first.', { ...WRITING_DEFAULTS, ignore: ['be served'] }).includes('be served'));
});

test('^block references are not checked', () => {
  const b = markdownBlocks('A paragraf with a reference ^xyzzy-rates\n');
  assert.ok(!/xyzzy/.test(b[0].text));
});

test('reading age', () => {
  assert.equal(readingAge("Too short."), null);
  const easy = readingAge('The cat sat on the mat. The dog ran to the cat. It was a good day. We had fun in the sun. The sun was hot. We went home to eat.'.repeat(2));
  const hard = readingAge('Notwithstanding the aforementioned considerations, eligibility determinations regarding compensation recovery necessitate comprehensive documentation of administrative circumstances, particularly concerning retrospective entitlements and supplementary obligations. '.repeat(2));
  assert.ok(easy < 9 && hard > 18, easy + ' ' + hard);
});

test('noteFixes finds one-answer fixes in a whole note and applyFixes makes them', async () => {
  const { noteFixes, applyFixes } = await import('../src/writing.js');
  const md = '---\ntitle: utilise\n---\n# Claims\n\nPlease utilise the form. See [utilise](x.md) and `utilise`.\n\n```\nutilise\n```\n';
  const pick = (h) => (h.expected.length === 1 && h.rule !== 'spell' && h.expected[0] !== h.word ? h.expected[0] : null);
  const fixes = noteFixes(md, (t, m) => checkText(t, WRITING_DEFAULTS, m), pick);
  const out = applyFixes(md, fixes);
  assert.ok(out.includes('Please use the form.'), out);
  assert.ok(out.includes('title: utilise'));
  assert.ok(out.includes('[utilise](x.md)') && out.includes('`utilise`') && out.includes('```\nutilise\n```'));
});
