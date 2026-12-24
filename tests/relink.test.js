import test from 'node:test';
import assert from 'node:assert/strict';
import { NoteIndex } from '../src/notes.js';
import { planMove, mapLinks, relPath, linkName } from '../src/relink.js';

const vault = (files) => { const ix = new NoteIndex(); for (const [p, t] of Object.entries(files)) ix.set(p, t); return ix; };
const moved = (files, from, to, assets = []) => {
  const plan = planMove(vault(files), from, to, (p) => assets.includes(p));
  return Object.fromEntries(plan.affected.map((p) => [plan.move(p), plan.relink(p, files[p])]));
};

test('renaming a note updates every kind of link to it, not lookalikes', () => {
  assert.deepEqual(moved({
    'Rates.md': 'x',
    'a.md': '[[Rates]] [[rates#Single|now]] {{Rates#Single > Max}} [t](Rates.md#Single) `[[Rates]]` [[Rates 2]]\n\n| a |\n|--|\n| [[Rates\\|r]] |',
  }, 'Rates.md', 'New rates.md'), {
    'a.md': '[[New rates]] [[New rates#Single|now]] {{New rates#Single > Max}} [t](New%20rates.md#Single) `[[Rates]]` [[Rates 2]]\n\n| a |\n|--|\n| [[New rates\\|r]] |',
  });
});
test('two notes with the same name keep their own links', () => {
  const files = { 'A/Rates.md': '', 'B/Rates.md': '', 'A/x.md': '[[Rates]]', 'B/y.md': '[[Rates]] [[A/Rates]]' };
  assert.deepEqual(moved(files, 'A/Rates.md', 'A/Old rates.md'), { 'A/x.md': '[[Old rates]]', 'B/y.md': '[[Rates]] [[A/Old rates]]' });
});
test('renaming a folder fixes path links and links to files in it', () => {
  assert.deepEqual(moved({ 'P/n.md': '![i](attachments/i.png)', 'x.md': '[[P/n]] [f](P/attachments/i.png) [[n]]' }, 'P', 'Q r', ['P/attachments/i.png']),
    { 'x.md': '[[Q r/n]] [f](Q%20r/attachments/i.png) [[n]]' });
});
test('moving a note keeps its own pictures and file links working', () => {
  assert.deepEqual(moved({ 'n.md': '![i](attachments/i%20b.png) [m](m.md) ![[doc.pdf]] [w](https://x.y/a.md)', 'm.md': '' }, 'n.md', 'S/T/n.md', ['attachments/i b.png', 'doc.pdf']),
    { 'S/T/n.md': '![i](../../attachments/i%20b.png) [m](../../m.md) ![[../../doc.pdf]] [w](https://x.y/a.md)' });
});
test('a link by title or alias is left alone when it still works', () => {
  assert.deepEqual(moved({ 'jsp.md': '---\ntitle: JobSeeker Payment\naliases: Dole\n---\n', 'a.md': '[[JobSeeker Payment]] [[dole]]' }, 'jsp.md', 'job.md'), {});
});
test('helpers', () => {
  assert.equal(relPath('a/b', 'a/c/d.md'), '../c/d.md');
  assert.equal(mapLinks('[[a]] [b](<c d.md>)', (l) => ({ target: l.target + 'x' })), '[[ax]] [b](<c d.mdx>)');
  assert.equal(linkName(vault({ 'A/n.md': '', 'n.md': '' }), 'A/n.md', 'z.md'), 'A/n');
});
