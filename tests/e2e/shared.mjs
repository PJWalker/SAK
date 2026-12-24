// Two tabs editing the same vault (simulates two people on a shared folder).
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';

const srv = http.createServer((q, r) => { const js = q.url.endsWith('/sak-models.js'); r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' }); fs.createReadStream(js ? 'dist/sak-models.js' : 'dist/sak.html').pipe(r); }).listen(0);
const url = `http://localhost:${srv.address().port}/`;
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const errors = [];
const mk = async () => { const p = await ctx.newPage(); p.on('pageerror', (e) => errors.push(e.stack)); p.on('console', (m) => m.type() === 'error' && errors.push(m.text())); return p; };
const A = await mk();
await A.goto(url);
await A.click('#btn-browser');
await A.waitForFunction(() => window.__sak?.index.notes.size >= 3);
const B = await mk();
await B.goto(url);
await B.waitForFunction(() => window.__sak?.index.notes.size >= 3);
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n').slice(0, 6).join('\n')); errors.push(name); } };
const NOTE = 'Tags and search.md';
const open = (p, path) => p.evaluate((path) => __sakTest.openNote(path), path);
const replaceText = (p, fn) => p.evaluate((src) => { const f = new Function('t', 'return (' + src + ')(t)'); const cur = __sak.current; const next = f(__sakTest.docText()); __sakTest.replaceDoc(next); return next; }, fn.toString());
const save = (p) => p.evaluate(() => __sakTest.saveNow());
const disk = (p, path) => p.evaluate((path) => __sak.vault.readText(path), path);
const files = (p) => p.evaluate(async () => (await __sak.vault.list()).filter((e) => e.kind === 'file').map((e) => e.path));

for (const p of [A, B]) { await p.evaluate(() => __sakTest.setMode('code')); await open(p, NOTE); }

await step('non-overlapping edits are merged', async () => {
  await replaceText(A, (t) => t.replace('Add tags with', 'EDIT-A Add tags with'));
  await save(A);
  await replaceText(B, (t) => t.replace("you're reading.", "you're reading. EDIT-B"));
  await save(B);
  const d = await disk(B, NOTE);
  if (!d.includes('EDIT-A') || !d.includes('EDIT-B')) throw new Error('not merged:\n' + d);
  const shown = await B.evaluate(() => __sakTest.docText());
  if (!shown.includes('EDIT-A')) throw new Error('B editor not refreshed');
  if (!(await B.evaluate(() => !document.querySelector('#doc-banner').hidden))) throw new Error('no banner');
  await B.screenshot({ path: '/tmp/shared-merge.png' });
});
await step('overlapping edits keep both versions', async () => {
  await A.evaluate(() => __sakTest.scan()); // A picks up B's save
  await replaceText(A, (t) => t.replace('Search has three modes:', 'Search has THREE (A) modes:'));
  await replaceText(B, (t) => t.replace('Search has three modes:', 'Search has 3 (B) modes:'));
  await save(A);
  await save(B);
  const d = await disk(B, NOTE);
  const list = await files(B);
  const copy = list.find((f) => f.startsWith('Tags and search (their version'));
  if (!d.includes('3 (B)')) throw new Error('B version not in note:\n' + d);
  if (!copy) throw new Error('no conflict copy: ' + list);
  if (!(await disk(B, copy)).includes('THREE (A)')) throw new Error('copy lacks A version');
  await B.screenshot({ path: '/tmp/shared-conflict.png' });
});
await step('note deleted by someone else keeps unsaved text', async () => {
  await open(A, 'Linking and mentions.md');
  await open(B, 'Linking and mentions.md');
  await replaceText(B, (t) => t + '\nUNSAVED-B\n');
  await B.evaluate(() => { /* keep it dirty: cancel autosave by not waiting */ });
  await A.evaluate(() => __sak.vault.trash('Linking and mentions.md'));
  await save(B);
  const list = await files(B);
  const rec = list.find((f) => f.startsWith('Linking and mentions (recovered)'));
  if (!rec || !(await disk(B, rec)).includes('UNSAVED-B')) throw new Error('not recovered: ' + list);
});
await step('rename link updates edit the latest text', async () => {
  await A.evaluate(() => __sakTest.scan());
  await B.evaluate(() => __sakTest.scan());
  // B adds a line to Welcome on disk that A hasn't seen yet
  await B.evaluate(async () => { const t = await __sak.vault.readText('Welcome.md'); await __sak.vault.write('Welcome.md', t + '\nLATE-B-LINE\n'); });
  // A renames "Tags and search" → Welcome contains no link to it, so link a note first
  await A.evaluate(async () => { await __sak.vault.write('Index.md', 'See [[Tags and search]].\n'); await __sakTest.scan(); });
  await B.evaluate(async () => { const t = await __sak.vault.readText('Index.md'); await __sak.vault.write('Index.md', t + 'B-WAS-HERE\n'); });
  await open(A, 'Tags and search.md');
  await A.evaluate(() => __sakTest.renameCurrent('Search and tags'));
  await A.waitForFunction(() => __sak.current?.path === 'Search and tags.md');
  const idx = await disk(A, 'Index.md');
  if (!idx.includes('[[Search and tags]]') || !idx.includes('B-WAS-HERE')) throw new Error('lost edit or link:\n' + idx);
});
await step('per-user semantic cache file', async () => {
  // the window doing the indexing writes it a couple of seconds after the last change
  const read = () => A.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('.sak'); const n = []; for await (const [k] of d.entries()) n.push(k); return [n, __sak.vault.userId]; });
  let meta = await read();
  for (let i = 0; i < 40 && !meta[0].includes(`semantic.${meta[1]}.json`); i++) { await A.waitForTimeout(250); meta = await read(); }
  if (!meta[0].includes(`semantic.${meta[1]}.json`)) throw new Error(JSON.stringify(meta));
});
console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close(); srv.close();
process.exit(errors.length ? 1 : 0);
