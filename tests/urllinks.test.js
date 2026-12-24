import { test } from 'node:test';
import assert from 'node:assert/strict';
import { urlKey, buildUrlMap, webLinksToNotes } from '../src/urllinks.js';

const notes = new Map([
  ['Guide/Benefit restriction notices.md', { data: { url: 'https://guides.dss.gov.au/social-security-guide/3/1/17' } }],
  ['Guide/Australia (definition).md', { data: { url: 'https://guides.dss.gov.au/social-security-guide/1/1/a/320/' } }],
  ['Clip.md', { data: { source: 'http://www.example.com/page' } }],
]);
const map = buildUrlMap(notes);
const opts = { map, self: 'Me.md', linkName: (p) => p.split('/').pop().replace(/\.md$/, ''), headings: (p) => (p.startsWith('Guide/Benefit') ? ['Issuing of a benefit restriction notice on security grounds'] : []) };
const run = (t, o = {}) => webLinksToNotes(t, { ...opts, ...o });

test('urlKey ignores scheme, www, trailing slash and #part', () => {
  assert.equal(urlKey('https://www.Example.com/a/b/#x'), urlKey('http://example.com/a/b'));
  assert.notEqual(urlKey('https://example.com/a?id=1'), urlKey('https://example.com/a?id=2'));
  assert.equal(urlKey('mailto:x@y'), null);
});

test('markdown links become note links, keeping different link text', () => {
  const r = run('See [3.1.17](https://guides.dss.gov.au/social-security-guide/3/1/17) and [the notices](https://guides.dss.gov.au/social-security-guide/3/1/17/).');
  assert.equal(r.text, 'See [[Benefit restriction notices|3.1.17]] and [[Benefit restriction notices|the notices]].');
  assert.equal(r.count, 2);
});

test('bare and <> addresses become note links; trailing full stop stays', () => {
  const r = run('Read https://guides.dss.gov.au/social-security-guide/1/1/a/320. Also <http://example.com/page>');
  assert.equal(r.text, 'Read [[Australia (definition)]]. Also [[Clip]]');
});

test('#part pointing at a heading keeps the heading', () => {
  const r = run('[here](https://guides.dss.gov.au/social-security-guide/3/1/17#issuing-of-a-benefit-restriction-notice-on-security-grounds)');
  assert.equal(r.text, '[[Benefit restriction notices#Issuing of a benefit restriction notice on security grounds|here]]');
});

test('leaves images, code, front matter, unknown pages and self links alone', () => {
  const t = '---\nurl: "https://guides.dss.gov.au/social-security-guide/3/1/17"\n---\n![x](http://example.com/page)\n`http://example.com/page`\n```\nhttp://example.com/page\n```\n[o](https://other.org/)\n';
  assert.equal(run(t).text, t);
  assert.equal(run('[c](http://example.com/page)', { self: 'Clip.md' }).count, 0);
});

test('in a table the alias bar is escaped', () => {
  assert.equal(run('| [Notices](https://guides.dss.gov.au/social-security-guide/3/1/17) | x |').text, '| [[Benefit restriction notices\\|Notices]] | x |');
});
