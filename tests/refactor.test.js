import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractSection, mergeLinked, sectionAt, shiftHeadings } from '../src/refactor.js';
import { buildRegex, findAll, applyReplacements, noteMatches } from '../src/findreplace.js';

const doc = `---\ntags: [a]\n---\n# Top\n\nIntro.\n\n## Rates\n\nSingle rate.\n\n### Couples\n\nCouple rate.\n\n## Other\n\nMore.\n`;

test('sectionAt finds the section under a heading', () => {
  const pos = doc.indexOf('## Rates');
  const s = sectionAt(doc, pos + 3);
  assert.equal(s.title, 'Rates');
  assert.equal(s.level, 2);
  assert.match(s.content, /Couple rate/);
  assert.doesNotMatch(s.content, /More\./);
});

test('extractSection moves the section to a new note and links it', () => {
  const r = extractSection(doc, doc.indexOf('Single rate'));
  assert.equal(r.title, 'Rates');
  assert.equal(r.newNote, 'Single rate.\n\n## Couples\n\nCouple rate.\n');
  assert.match(r.text, /## Rates\n\n\[\[Rates\]\]\n\n## Other/);
  assert.doesNotMatch(r.text, /Couple rate/);
});

test('shiftHeadings ignores code fences', () => {
  assert.equal(shiftHeadings('## A\n```\n# not\n```\n### B', -1), '# A\n```\n# not\n```\n## B');
});

test('mergeLinked replaces a link that stands alone on its line', () => {
  const t = '# Main\n\nSee below.\n\n- [[Child]]\n\nEnd.\n';
  const from = t.indexOf('[[Child]]');
  const out = mergeLinked(t, from, from + 9, '---\ntags: [x]\n---\n# Heading\n\nChild text.\n', 'Child');
  assert.match(out, /## Child\n\n## Heading\n\nChild text\.|## Child\n\n### Heading\n\nChild text\./);
  assert.doesNotMatch(out, /\[\[Child\]\]/);
  assert.match(out, /aliases:\n\s+- Child/);
  assert.match(out, /tags:\n\s+- x/);
  assert.match(out, /End\./);
});

test('mergeLinked keeps an inline link pointing at the new heading', () => {
  const t = 'Pay via [[Child]] today.\n\nNext para.\n';
  const from = t.indexOf('[[Child]]');
  const out = mergeLinked(t, from, from + 9, 'Child text.', 'Child');
  assert.match(out, /Pay via \[\[#Child\|Child\]\] today\.\n\n## Child\n\nChild text\.\n\nNext para\./);
});

test('find and replace: literal, case, whole word, regex groups', () => {
  const text = 'Cat cat concat CAT';
  assert.equal(findAll(text, buildRegex('cat')).length, 4);
  assert.equal(findAll(text, buildRegex('cat', { caseSensitive: true })).length, 2);
  assert.equal(findAll(text, buildRegex('cat', { wholeWord: true })).length, 3);
  const re = buildRegex('(c)at', { regex: true, caseSensitive: true });
  assert.equal(applyReplacements(text, findAll(text, re), '$1ow', true), 'Cat cow concow CAT');
  assert.equal(applyReplacements('a$b', findAll('a$b', buildRegex('$')), '$1', false), 'a$1b');
  assert.ok(buildRegex('(', { regex: true }).error);
});

test('noteMatches skips front matter by default', () => {
  const raw = '---\ntags: [cat]\n---\ncat\n';
  assert.equal(noteMatches(raw, buildRegex('cat')).length, 1);
  assert.equal(noteMatches(raw, buildRegex('cat'), { includeFrontmatter: true }).length, 2);
});
