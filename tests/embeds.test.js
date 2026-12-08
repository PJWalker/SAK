import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseValueRef, lookupValue, embedMarkdown, embedCatalog, parseTables } from '../src/embeds.js';
import { parseNote } from '../src/notes.js';

const RATES = `---
values:
  indexation day: 20 March
---
# Rates

| Situation | Fortnightly | Notes |
| --- | --- | --- |
| Single | $100.00 | example only |
| **Couple, each** | $90.00 | |

^example-rates

## Other

Something else ^para-one
next line
`;

test('parses value references', () => {
  assert.deepEqual(parseValueRef('Rates#Single'), { note: 'Rates', table: null, segs: ['Single'] });
  assert.deepEqual(parseValueRef('Rates#^example-rates > Single > Notes'), { note: 'Rates', table: 'example-rates', segs: ['Single', 'Notes'] });
  assert.equal(parseValueRef('no hash'), null);
});

test('finds tables and their block ids', () => {
  const t = parseTables(RATES);
  assert.equal(t.length, 1);
  assert.equal(t[0].id, 'example-rates');
  assert.deepEqual(t[0].headers, ['Situation', 'Fortnightly', 'Notes']);
});

test('looks up values from tables and front matter', () => {
  assert.equal(lookupValue(RATES, parseValueRef('x#Single')).value, '$100.00');
  assert.equal(lookupValue(RATES, parseValueRef('x#couple, each > Notes')).value, '');
  assert.equal(lookupValue(RATES, parseValueRef('x#^example-rates > Couple, each > Fortnightly')).value, '$90.00');
  assert.equal(lookupValue(RATES, parseValueRef('x#Indexation day')).value, '20 March');
  assert.equal(lookupValue(RATES, parseValueRef('x#^nope > Single')), null);
});

test('extracts sections and blocks for ![[embeds]]', () => {
  assert.match(embedMarkdown(RATES, '^example-rates'), /^\| Situation[\s\S]*\$90\.00 \| \|$/);
  assert.equal(embedMarkdown(RATES, 'Other'), 'Something else ^para-one\nnext line');
  assert.equal(embedMarkdown(RATES, '^para-one'), 'Something else\nnext line');
  assert.equal(embedMarkdown(RATES, 'Missing'), null);
});

test('catalog lists sections, blocks and values', () => {
  const c = embedCatalog('Rates', RATES);
  assert.ok(c.some((x) => x.insert === '![[Rates#^example-rates]]'));
  assert.ok(c.some((x) => x.insert === '{{Rates#^example-rates > Single > Fortnightly}}' && x.detail === '$100.00'));
  assert.ok(c.some((x) => x.insert === '{{Rates#indexation day}}'));
});

test('value references count as links', () => {
  const n = parseNote('a.md', 'Rate is {{Rates#Single}} today');
  assert.deepEqual(n.links.map((l) => [l.target, l.value]), [['Rates', true]]);
});
