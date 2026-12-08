import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flowchartOf } from '../src/flowchart.js';

const NOTE = `## Start
> [!question] Relationship status {{$status = ?}}
> - Single → [[#Single test]]
> - Partnered → [[Other note#Start]]

## Single test
> [!question] Over the limit? {{= $income > 1000}}
> - Yes → [[#Over]]
> - No

## Over
> [!failure] Not payable

## Under
> [!success] Payable
`;

test('flowchartOf draws steps, questions, answers, outcomes and other notes', () => {
  const { code, nodes } = flowchartOf(NOTE, 'Income change');
  assert.match(code, /^flowchart TD/);
  assert.match(code, /s0\("Start"\)/);
  assert.match(code, /s0q0\{"Relationship status"\}/);
  assert.match(code, /s0q0 -->\|"Single"\| s1/);
  assert.match(code, /x0\[\["Other note › Start"\]\]/);
  assert.match(code, /s1q0 -->\|"No"\| s2/); // no link: the next heading
  assert.match(code, /s2\(\["✕ Over: Not payable"\]\)/);
  assert.match(code, /class s2 bad/);
  assert.equal(nodes.get('s1q0'), 'single test');
  assert.doesNotMatch(code, /linkStyle/);
});

test('the path taken is highlighted', () => {
  const { code } = flowchartOf(NOTE, 'Income change', { steps: [{ key: 'start' }, { key: 'single test' }], answers: { '0:0': 0 } });
  assert.match(code, /class s1 seen,now/);
  assert.match(code, /linkStyle 0,1,3 stroke/);
});
