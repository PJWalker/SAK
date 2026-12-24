import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNote, NoteIndex, linkMentions, plainText, splitFrontmatter, joinFrontmatter } from '../src/notes.js';

test('parses title, aliases, tags and links', () => {
  const n = parseNote('Dir/My Note.md', '---\ntitle: Custom\naliases: [Alt Name]\ntags: [a, "#b"]\n---\n# Heading\nText #inline-tag and [[Other|label]] and [x](Sub/Thing.md)\n```\n#notatag [[notalink]]\n```\n');
  assert.equal(n.title, 'Custom');
  assert.deepEqual(n.aliases, ['Alt Name']);
  assert.deepEqual(n.tags.sort(), ['a', 'b', 'inline-tag']);
  assert.deepEqual(n.links.map((l) => l.target), ['Other', 'Dir/Sub/Thing.md']);
  assert.equal(n.headings[0].text, 'Heading');
});

test('pure-number hashtags are not tags', () => {
  assert.deepEqual(parseNote('a.md', 'Issue #123 and #v2').tags, ['v2']);
});

test('resolves links by title, alias, stem and path', () => {
  const idx = new NoteIndex();
  idx.set('A/Alpha.md', '---\naliases: [First]\n---\nhello');
  idx.set('Beta.md', '---\ntitle: The Beta\n---\n');
  assert.equal(idx.resolve('alpha'), 'A/Alpha.md');
  assert.equal(idx.resolve('First'), 'A/Alpha.md');
  assert.equal(idx.resolve('The Beta'), 'Beta.md');
  assert.equal(idx.resolve('A/Alpha'), 'A/Alpha.md');
  assert.equal(idx.resolve('Missing'), null);
});

test('backlinks and unlinked mentions', () => {
  const idx = new NoteIndex();
  idx.set('Service Desk.md', 'about');
  idx.set('Linked.md', 'See [[Service Desk]].');
  idx.set('Mention.md', '---\ntags: [x]\n---\nThe service desk handles it. `Service Desk` in code is ignored. [[Service Desk]] counted once.');
  assert.deepEqual(idx.backlinks('Service Desk.md').map((b) => b.path).sort(), ['Linked.md', 'Mention.md']);
  const um = idx.unlinkedMentions('Service Desk.md');
  assert.equal(um.length, 1);
  assert.equal(um[0].hits.length, 1);
  const out = linkMentions(idx.text.get('Mention.md'), um[0].hits, 'Service Desk');
  assert.match(out, /The \[\[service desk\]\] handles it/);
  assert.match(out, /`Service Desk` in code/);
});

test('mentions prefer longest names and respect word boundaries', () => {
  const idx = new NoteIndex();
  idx.set('VPN.md', '');
  idx.set('VPN Runbook.md', '');
  idx.set('Off.md', '---\nautolink: false\n---\n');
  const hits = idx.mentions('Read the vpn runbook, not VPNs. Off topic. VPN_x, xVPN, (VPN).');
  assert.deepEqual(hits.map((m) => [m.index, m.text, m.path]), [[9, 'vpn runbook', 'VPN Runbook.md'], [57, 'VPN', 'VPN.md']]);
});

test('mentions: a shorter name still matches where the longer one stops short', () => {
  const idx = new NoteIndex();
  idx.set('Age Pension.md', '');
  idx.set('Age Pension rates.md', '');
  assert.deepEqual(idx.mentions('Age Pension rate and Age Pension rates').map((m) => m.text), ['Age Pension', 'Age Pension rates']);
});

test('backlink index stays right as notes change', () => {
  const idx = new NoteIndex();
  idx.set('A.md', 'x');
  idx.set('B.md', 'see [[A]]');
  assert.deepEqual(idx.backlinkPaths('A.md'), ['B.md']);
  idx.set('B.md', 'nothing now');
  assert.deepEqual(idx.backlinkPaths('A.md'), []);
  idx.set('C.md', 'see [[A]] and [[Later]]');
  assert.deepEqual(idx.backlinkPaths('A.md'), ['C.md']);
  idx.set('Later.md', '');
  assert.deepEqual(idx.backlinkPaths('Later.md'), ['C.md']);
  idx.set('A.md', '---\naliases: [Alpha]\n---\n');
  idx.set('B.md', '[[Alpha]]');
  assert.deepEqual(idx.backlinkPaths('A.md').sort(), ['B.md', 'C.md']);
  idx.delete('C.md');
  assert.deepEqual(idx.backlinkPaths('A.md'), ['B.md']);
});

test('unlinked mentions: async form matches the plain one', async () => {
  const idx = new NoteIndex();
  idx.set('Rent Assistance.md', '');
  idx.set('X.md', 'Ask about rent assistance. [[Rent Assistance]] already linked here.');
  idx.set('Y.md', 'No mention.');
  const a = idx.unlinkedMentions('Rent Assistance.md');
  const b = await idx.unlinkedMentionsAsync('Rent Assistance.md', async () => false);
  assert.deepEqual(a, b);
  assert.equal(a.length, 1);
  assert.equal(a[0].hits.length, 1);
});

test('front matter round-trip', () => {
  const { data, body } = splitFrontmatter('---\ntags: [a]\n---\nBody');
  data.aliases = ['B'];
  assert.equal(joinFrontmatter(data, body), '---\ntags: [a]\naliases:\n  - B\n---\nBody');
});

test('plainText strips markdown', () => {
  assert.equal(plainText('# Title\n- [ ] **Do** the [[Thing|thing]] and [link](http://x) `code`'), 'Title Do the thing and link code');
});

test('front matter: untouched entries stay exactly as written', () => {
  const t = '---\n# from the Guide\nguide_ref: 1.10\ndate: 2026-07-01\ntags:\n  - a\n\n  - b\nempty:\n---\nBody';
  const { data, body } = splitFrontmatter(t);
  assert.equal(joinFrontmatter(data, body), t);
  data.aliases = ['X'];
  assert.equal(joinFrontmatter(data, body), t.replace('empty:\n', 'empty:\naliases:\n  - X\n'));
  delete data.guide_ref; delete data.tags;
  assert.equal(joinFrontmatter(data, body), '---\n# from the Guide\ndate: 2026-07-01\nempty:\naliases:\n  - X\n---\nBody');
});
test('front matter that is not valid YAML is read as far as possible, never dropped', () => {
  const { data, body } = splitFrontmatter('---\ntitle: Rates: 2026\ntags: [x]\n---\nBody');
  assert.deepEqual(data, { title: 'Rates: 2026', tags: ['x'] });
  data.tags = ['x', 'y'];
  assert.equal(joinFrontmatter(data, body), "---\ntitle: 'Rates: 2026'\ntags:\n  - x\n  - 'y'\n---\nBody");
});
test('a rule at the top of a note is not front matter', () => {
  const t = '---\nJust some text\n---\nMore';
  assert.equal(splitFrontmatter(t).body, t);
});
test('aliases as one string split on commas only; odd links do not break parsing', () => {
  const n = parseNote('a.md', '---\naliases: Job Seeker Payment, JSP\ntags: a b\n---\n[x](50%.md) [y](<my note.md>) [[T\\|l]]');
  assert.deepEqual(n.aliases, ['Job Seeker Payment', 'JSP']);
  assert.deepEqual(n.tags, ['a', 'b']);
  assert.deepEqual(n.links.map((l) => l.target), ['T', '50%.md', 'my note.md']);
});
test('links to names a file cannot have find the saved note', () => {
  const ix = new NoteIndex(); ix.set('Who is eligible.md', '');
  assert.equal(ix.resolve('Who is eligible?'), 'Who is eligible.md');
});
