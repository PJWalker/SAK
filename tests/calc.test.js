import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Calc, calcMarkdown, parseValue, scanValues } from '../src/calc.js';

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

test('parseValue tells the kinds of {{ }} apart', () => {
  assert.deepEqual(parseValue('= 1+1'), { kind: 'calc', expr: '1+1', working: false });
  assert.deepEqual(parseValue('= 2 * 3 ='), { kind: 'calc', expr: '2 * 3', working: true });
  assert.deepEqual(parseValue('= a >= 3'), { kind: 'calc', expr: 'a >= 3', working: false });
  assert.deepEqual(parseValue('= a == 3'), { kind: 'calc', expr: 'a == 3', working: false });
  assert.deepEqual(parseValue('$rate = $150/hr'), { kind: 'define', name: '$rate', expr: '$150/hr', working: false });
  assert.deepEqual(parseValue('$rate'), { kind: 'show', name: '$rate' });
  assert.deepEqual(parseValue('$income = ?'), { kind: 'ask', name: '$income', choices: [] });
  assert.deepEqual(parseValue('$s = ? single | partnered'), { kind: 'ask', name: '$s', choices: ['single', 'partnered'] });
  assert.deepEqual(parseValue('Rates#Single > Rate'), { kind: 'ref', ref: 'Rates#Single > Rate' });
});

test('scanValues balances nested braces and stays on one line', () => {
  assert.deepEqual(scanValues('a {{= 1 + {{R#x}}}} b {{c}} {{open\n}}'), [{ from: 2, to: 19, inner: '= 1 + {{R#x}}' }, { from: 22, to: 27, inner: 'c' }]);
});

test('calcMarkdown runs a note in order, sharing variables with calc blocks', () => {
  const md = 'Rate: {{$rate = $150/hr}}\n\n```calc\nhours = 40 hr\n// a comment\n$rate * hours\n$rate * 2hr =\n```\n\nTotal {{= $rate * hours * 2}}, `{{= 1}}` and {{Rates#Single}}.\n';
  const r = calcMarkdown(md);
  assert.deepEqual(r.map((x) => x.text), ['$150.00/hr', '40 hr', '$6,000.00', '$rate * 2 hr = $300.00', '$12,000.00']);
  assert.equal(md.slice(r[4].from, r[4].to), '{{= $rate * hours * 2}}');
  assert.equal(r[0].vkind, 'define');
});

test('answers given during a call feed later values, and plain numbers meet amounts', async () => {
  const { setRefResolver } = await import('../src/calc.js');
  setRefResolver((r) => (r === 'Rates#Limit' ? '$1,000.00' : null));
  const c = new Calc();
  assert.equal(c.value('$income = ?').pending, true);
  assert.equal(c.value('$income = ?', { $income: '850' }).text, '850');
  assert.equal(c.value('= $income > {{Rates#Limit}}').text, 'false');
  assert.equal(c.value('= {{Rates#Limit}} - $income').text, '$150.00');
  assert.equal(c.value('$s = ? single | partnered', { $s: 'single' }).text, 'single');
  setRefResolver(null);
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
