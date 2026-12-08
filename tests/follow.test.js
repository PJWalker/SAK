import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFlow, parseCond, matchAnswer, suggestAnswer, isFollowable } from '../src/follow.js';
import { Calc, setRefResolver } from '../src/calc.js';

const NOTE = `---
tags: [workflow]
---
## Start
- [ ] Confirm identity

Fortnightly income: {{$income = ?}}

> [!question] Relationship status {{$status = ?}}
> - Single → [[#Single test]]
> - Partnered → [[#Partnered test]]

## Single test
> [!question] Over the income limit? {{= $income > {{Rates#Limit}}}}
> - Yes → [[#Over the limit]]
> - No → [[Other note#Start]]

## Over the limit
> [!failure] Not payable
> Explain the income test.
`;

test('parseFlow splits steps, questions, answers and outcomes', () => {
  const f = parseFlow(NOTE);
  assert.deepEqual(f.map((s) => s.title), ['Start', 'Single test', 'Over the limit']);
  const q = f[0].parts.find((p) => p.type === 'question');
  assert.equal(q.ask, '$status');
  assert.equal(q.text, 'Relationship status');
  assert.deepEqual(q.answers.map((a) => [a.label, a.target]), [['Single', { note: '', heading: 'Single test' }], ['Partnered', { note: '', heading: 'Partnered test' }]]);
  const q2 = f[1].parts[0];
  assert.equal(q2.auto, '= $income > {{Rates#Limit}}');
  assert.deepEqual(q2.answers[1].target, { note: 'Other note', heading: 'Start' });
  assert.deepEqual(f[2].outcome, { kind: 'failure', title: 'Not payable' });
  assert.ok(isFollowable(NOTE));
  assert.ok(!isFollowable('# Plain\n\nNothing here.\n'));
});

test('number questions match the first bullet that holds', () => {
  assert.deepEqual(parseCond('>= 3'), { op: '>=', rhs: '3' });
  assert.deepEqual(parseCond('1–2'), { lo: '1', hi: '2' });
  assert.deepEqual(parseCond('0'), { op: '==', rhs: '0' });
  assert.equal(parseCond('Single'), null);
  const [s] = parseFlow('> [!question] How many children? {{$kids = ?}}\n> - 0 → [[#None]]\n> - 1–2 → [[#Standard]]\n> - >= 3 → [[#Large]]\n');
  const q = s.parts[0];
  assert.ok(q.numeric);
  const c = new Calc();
  assert.equal(matchAnswer(q, '0', c), 0);
  assert.equal(matchAnswer(q, '2', c), 1);
  assert.equal(matchAnswer(q, '5', c), 2);
  assert.equal(matchAnswer(q, '', c), -1);
  setRefResolver((r) => (r === 'Rates#Limit' ? '$1,000.00' : null));
  const [t] = parseFlow('> [!question] Income? {{$inc = ?}}\n> - <= {{Rates#Limit}} → [[#Under]]\n> - > {{Rates#Limit}} → [[#Over]]\n');
  assert.equal(matchAnswer(t.parts[0], '850', new Calc()), 0);
  assert.equal(matchAnswer(t.parts[0], '$1,200', new Calc()), 1);
  setRefResolver(null);
});

test('a computed value suggests Yes or No', () => {
  const f = parseFlow(NOTE);
  const q = f[1].parts[0];
  const c = new Calc();
  assert.equal(suggestAnswer(q, { text: 'true' }, c), 0);
  assert.equal(suggestAnswer(q, { text: 'false' }, c), 1);
  assert.equal(suggestAnswer(f[0].parts.find((p) => p.type === 'question'), { text: 'Partnered' }, c), 1);
});
