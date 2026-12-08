import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calc, calcMarkdown, parseInline } from '../src/calc.js';

test('inline results, equations and dollar variables', () => {
  const c = new Calc();
  assert.equal(c.run('3ft * 4ft').text, '12 ft^2');
  assert.equal(c.run('2 * (3ft + 4ft)', 'equation').text, '2 * (3 ft + 4 ft) = 14 ft');
  assert.equal(c.run('$rate = $150/hr').text, '$150.00/hr');
  assert.equal(c.run('$rate * 40hr').text, '$6,000.00');
  assert.equal(c.run('$1,250.50 + $10').text, '$1,260.50');
  assert.equal(c.run('5 km to mi').text, '3.106855961 mi');
  assert.ok(c.run('2 +* 3').error);
  assert.ok(c.run('import({})').error);
});

test('parseInline recognises the triggers', () => {
  assert.deepEqual(parseInline('#: 1+1'), { mode: 'result', expr: '1+1' });
  assert.deepEqual(parseInline('#=: 1+1'), { mode: 'equation', expr: '1+1' });
  assert.equal(parseInline('$rate = $150/hr').mode, 'define');
  assert.equal(parseInline('npm install'), null);
  assert.equal(parseInline('$a == 1'), null);
});

test('calcMarkdown runs a note in order, sharing variables with math blocks', () => {
  const md = 'Rate: `$rate = $150/hr`\n\n```math\nhours = 40 hr\n# a comment\n$rate * hours\n```\n\nTotal `#: $rate * hours * 2`, and `code`.\n';
  const r = calcMarkdown(md);
  assert.deepEqual(r.map((x) => x.text), ['$150.00/hr', '40 hr', '$6,000.00', '$12,000.00']);
  assert.equal(md.slice(r[3].from, r[3].to), '`#: $rate * hours * 2`');
  assert.equal(r[0].mode, 'define');
});

test('data table values can be used in calculations', async () => {
  const { setRefResolver, cellToExpr } = await import('../src/calc.js');
  const cells = { 'Rates#Single': '$100.00', 'Rates#Single > Hours': '38 hours', 'Rates#Couple': '$90.00 a fortnight', 'Rates#Taper': '50%' };
  setRefResolver((r) => cells[r] ?? null);
  const c = new Calc();
  assert.equal(c.run('{{Rates#Single}} * 2').text, '$200.00');
  assert.equal(c.run('{{Rates#Couple}} + {{Rates#Single}}').text, '$190.00');
  assert.equal(c.run('{{Rates#Single}} / {{Rates#Single > Hours}}').text, '$2.63/hours');
  assert.equal(c.run('{{Rates#Taper}} * $40').text, '$20.00');
  assert.equal(c.run('{{Rates#Single}} * 2', 'equation').text, '{{Rates#Single}} * 2 = $200.00');
  assert.match(c.run('{{Nope#X}} + 1').error, /Can't find/);
  assert.equal(cellToExpr('1,234.5'), '(1234.5)'.replace('1234.5', '1,234.5'));
  setRefResolver(null);
});
