import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanText, parseJsonLoose, tidyPhrasings, mergePhrasings, tidyRewrites, passages, answerPrompt } from '../src/ai.js';

test('cleanText strips invisible watermark characters', () => {
  assert.equal(cleanText('my​ pay⁠ment\u{E0041} stopped﻿'), 'my payment stopped');
});

test('parseJsonLoose reads fenced or wrapped JSON', () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":[1]}\n```'), { a: [1] });
  assert.deepEqual(parseJsonLoose('Sure! {"passage": 3}'), { passage: 3 });
  assert.equal(parseJsonLoose('nope'), null);
});

test('tidyPhrasings filters known, rejected, too short, personal details and duplicates', () => {
  const out = tidyPhrasings(['"My payment stopped."', 'my payment stopped', 'x', 'Payment suspension', 'cut off', 'call me on 0412345678', 'why no money'], { known: new Set(['payment suspension']), rejected: new Set(['cut off']) });
  assert.deepEqual(out, ['my payment stopped', 'why no money']);
});

test('mergePhrasings keeps the person’s phrasings and replaces the model’s', () => {
  const r = mergePhrasings(['mine', 'old ai'], ['old ai'], ['new ai', 'mine']);
  assert.deepEqual(r, { phrasings: ['mine', 'new ai'], added: ['new ai'] });
});

test('tidyRewrites drops the original query and duplicates', () => {
  assert.deepEqual(tidyRewrites(['Payment suspension', 'payment suspension', 'stopped pay', ''], 'stopped pay'), ['Payment suspension']);
});

test('passages split paragraphs, list items and table rows with offsets', () => {
  const body = '# Title\n\nFirst para\nwraps here.\n\n- item one\n- item two\n\n| Rate | Amount |\n|---|---|\n| Single | 50 |\n\n```\ncode\n```\n\nLast.';
  const p = passages(body);
  assert.deepEqual(p.map((x) => x.text), ['First para\nwraps here.', '- item one', '- item two', '| Rate | Amount |', '| Single | 50 |', 'Last.']);
  for (const x of p) assert.equal(body.slice(x.start, x.start + x.text.length), x.text);
  assert.match(answerPrompt('q', p), /\[6\] Last\./);
});
