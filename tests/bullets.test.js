import test from 'node:test';
import assert from 'node:assert/strict';
import { bulletsToMarkdown as b } from '../src/bullets.js';

test('• lines become a list, with a blank line around it', () => {
  assert.equal(b('You need:\n• proof of identity\n•\tbank details\nThen call us.'), 'You need:\n\n- proof of identity\n- bank details\n\nThen call us.');
  assert.equal(b('•one\r\n• two\r\n'), '- one\n- two\n');
});
test('deeper indents and different bullets nest', () => {
  assert.equal(b('• a\n    • b\n• c'), '- a\n  - b\n- c');
  assert.equal(b('• a\n◦ b\n▪ c\n◦ d\n• e'), '- a\n  - b\n    - c\n  - d\n- e');
  assert.equal(b('• a\no\tb\n• c'), '- a\n  - b\n- c');
});
test('blank lines between bullets, wrapped lines, and bullets on their own line (PDFs)', () => {
  assert.equal(b('• a\n\n• b'), '- a\n- b');
  assert.equal(b('• a long line\nthat wraps\n• b'), '- a long line\n  that wraps\n- b');
  assert.equal(b('•\nfirst\n•\nsecond'), '- first\n- second');
});
test('leaves front matter, code, existing lists and other text alone', () => {
  const t = '---\ntitle: "• x"\n---\n```\n• code\n```\n';
  assert.equal(b(t), t);
  assert.equal(b('- • a\n- • b'), '- a\n- b');
  assert.equal(b('a • b\nPhone · email'), 'a • b\nPhone · email');
});
test('plain text: other lines stay separate paragraphs', () => {
  assert.equal(b('One\nTwo\n• a', { plain: (s) => s.toUpperCase() }), 'ONE\n\nTWO\n\n- A');
});
