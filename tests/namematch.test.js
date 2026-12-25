import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNote } from '../src/notes.js';
import { matchNames, markTyped } from '../src/namematch.js';

const notes = Object.entries({
  'Untitled.md': '',
  'JobSeeker Payment.md': '---\naliases: [JSP]\nphrasings: [lost my job]\n---\n',
  'Rates/JobSeeker Payment rates.md': '',
  'Income test.md': '',
  'Guide/Assets and income test.md': '',
  "Carer's leave.md": '',
}).map(([p, t]) => parseNote(p, t));
const find = (q) => matchNames(notes, q, { exclude: 'Untitled.md' }).map((x) => x.path);

test('matches the start of every typed word, in any order, closest name first', () => {
  assert.deepEqual(find('jobs'), ['JobSeeker Payment.md', 'Rates/JobSeeker Payment rates.md']);
  assert.deepEqual(find('rates job'), ['Rates/JobSeeker Payment rates.md']);
  assert.deepEqual(find('income test'), ['Income test.md', 'Guide/Assets and income test.md']);
  assert.deepEqual(find('seeker'), []);
  assert.deepEqual(find('carers'), ["Carer's leave.md"]);
  assert.deepEqual(find('  '), []);
  assert.deepEqual(find('unt'), []);
});
test('finds notes by alias and phrasing; only a title or alias is an exact match', () => {
  const one = (q) => { const [{ path, name, kind, exact }] = matchNames(notes, q); return [path, name, kind, exact]; };
  assert.deepEqual(one('jsp'), ['JobSeeker Payment.md', 'JSP', 'alias', true]);
  assert.deepEqual(one('lost my job'), ['JobSeeker Payment.md', 'lost my job', 'phrasing', false]);
  assert.deepEqual(one('INCOME TEST'), ['Income test.md', 'Income test', 'title', true]);
});
test('marks the typed part of each word', () => {
  const m = (n, q) => markTyped(n, q).map((x) => (x.hit ? `<${x.text}>` : x.text)).join('');
  assert.equal(m('JobSeeker Payment rates', 'pay job'), '<Job>Seeker <Pay>ment rates');
  assert.equal(m("Carer's leave", 'carers'), "<Carer's> leave");
});
