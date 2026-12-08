import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tablesFromText, normalizeTable, buildRatesNote, diffRates, findAsAt, pageTitle, isRateTable } from '../src/rates.js';
import { lookupValue, parseValueRef } from '../src/embeds.js';

// Made-up figures: not real rates.
const page = (single, couple) => ({
  title: 'Example payment rates', url: 'https://example.test/rates', asAt: '2026-03-20', today: '2026-03-21',
  tables: [
    { heading: 'Maximum basic rates', grid: [['Family situation', 'Per fortnight'], ['Single', single], ['Couple (each)', couple]] },
    { heading: 'Maximum basic rates', grid: [['', 'Per fortnight'], ['Single, 60 or over', '$700.00']] },
  ],
});

test('page title and as-at date', () => {
  assert.equal(pageTitle('5.1.8.20 Common benefit rates | Social Security Guide'), '5.1.8.20 Common benefit rates');
  assert.equal(findAsAt('Rates as at 20 September 2026 are shown'), '2026-09-20');
  assert.equal(findAsAt('nothing here'), null);
});

test('tab-separated paste becomes tables', () => {
  const t = tablesFromText('Maximum basic rates\nStatus\tRate pf\nSingle\t$100.00\nCouple\t$90.00\n\nOther text\n');
  assert.equal(t.length, 1);
  assert.equal(t[0].heading, 'Maximum basic rates');
  assert.ok(isRateTable(t[0].grid));
  const n = normalizeTable([['', 'A', 'A'], ['Single', '$1.00', '$2.00'], ['Single', '$3.00', '$4.00']]);
  assert.deepEqual(n.headers, ['Item', 'A', 'A (2)']);
  assert.equal(n.rows[1][0], 'Single (2)');
});

test('new note answers {{refs}}; update keeps own text and reports changes', () => {
  const v1 = buildRatesNote(page('$100.00', '$90.00'));
  assert.match(v1, /\^maximum-basic-rates\n/);
  assert.match(v1, /\^maximum-basic-rates-2\n/);
  assert.equal(lookupValue(v1, parseValueRef('#Single > Per fortnight')).value, '$100.00');
  assert.doesNotMatch(v1, /Imported from|Your own notes go here|Use a figure/);
  const edited = v1 + '\nRemember to check the date\n\nMy tip.\n';
  const v2 = buildRatesNote({ ...page('$105.50', '$90.00'), asAt: '2026-09-20', today: '2026-09-21' }, edited);
  assert.match(v2, /Remember to check the date/);
  assert.match(v2, /My tip\./);
  assert.match(v2, /rates-as-at: "2026-09-20"/);
  assert.equal((v2.match(/sak:rates start/g) || []).length, 1);
  assert.equal(lookupValue(v2, parseValueRef('#Single > Per fortnight')).value, '$105.50');
  const d = diffRates(edited, v2);
  assert.deepEqual(d.changes, [{ table: 'maximum-basic-rates', row: 'Single', col: 'Per fortnight', from: '$100.00', to: '$105.50' }]);
  assert.equal(d.added.length + d.removed.length, 0);
  // the explanation older imports wrote around the tables is removed on update
  const old = v1.replace('<!-- sak:rates start', 'Imported from [“A guide”](https://x). Use a figure elsewhere with `{{T#Row > Column}}`, or in a calculation: `#: {{T#Row > Column}} * 2`.\n\n<!-- sak:rates start') + '\nYour own notes go here, outside the imported part, and are kept when the rates are updated.\n\nMine.\n';
  const v3 = buildRatesNote(page('$100.00', '$90.00'), old);
  assert.doesNotMatch(v3, /Imported from|Your own notes go here/);
  assert.match(v3, /Mine\./);
});
