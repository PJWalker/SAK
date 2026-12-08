// End-to-end smoke test: serves dist/ over localhost (so browser storage works),
// creates notes, links, searches, imports OneNote/MHT/HTML/DOCX samples.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { zipSync } from 'fflate';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
const shots = process.env.SHOTS || '/tmp';

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(`http://localhost:${port}/`)) errors.push('NETWORK: ' + r.url()); });
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); errors.push(name); } };
const ev = (fn, ...a) => page.evaluate(fn, ...a);

await page.goto(`http://localhost:${port}/sak.html`);
await step('welcome', async () => { await page.waitForSelector('#btn-browser:visible'); await page.screenshot({ path: shots + '/01-welcome.png' }); });
await step('open browser vault + seed', async () => {
  await page.click('#btn-browser');
  await page.waitForFunction(() => __sak.index.notes.size >= 3);
  await page.waitForFunction(() => /ready/.test(document.querySelector('#st-index').textContent), null, { timeout: 20000 });
  await page.waitForTimeout(300);
  await page.screenshot({ path: shots + '/02-welcome-note.png' });
});
await step('WYSIWYG underlines mentions', async () => {
  await ev(() => document.querySelector('.tree-item[data-path="Linking and mentions.md"]').click());
  await page.waitForSelector('.rich .rich-mention');
  const t = await ev(() => [...document.querySelectorAll('.rich .rich-mention')].map((a) => a.textContent));
  if (!t.includes('Tags and search')) throw new Error('mention not underlined: ' + t);
  if (!(await ev(() => document.querySelector('.rich .wikilink')?.textContent === 'Welcome'))) throw new Error('wikilink node missing');
  await page.screenshot({ path: shots + '/03-wysiwyg.png' });
});
await step('create note via palette + edit in WYSIWYG', async () => {
  await page.keyboard.press('Control+p');
  await page.keyboard.type('Project Apollo');
  await page.keyboard.press('Shift+Enter');
  await page.waitForFunction(() => __sak.current?.path === 'Project Apollo.md');
  await page.click('.ProseMirror');
  await page.keyboard.type('Kickoff notes. See [[Welc');
  await page.waitForSelector('.suggest');
  await page.keyboard.press('Enter');
  await page.keyboard.type(' and the guide on Tags and search. #project #planning');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[ ] Draft the plan');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Book the room');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('## Agenda');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Some **bold** words');
  await page.waitForTimeout(1500);
  const txt = await ev(() => __sak.current.text);
  for (const want of ['[[Welcome]]', '- [ ] Draft the plan', '- [ ] Book the room', '## Agenda', '**bold**']) if (!txt.includes(want)) throw new Error(`missing ${want} in: ${JSON.stringify(txt)}`);
  await page.screenshot({ path: shots + '/04-wysiwyg-edit.png' });
});
await step('code mode edits sync back to WYSIWYG', async () => {
  await page.click('#mode-toggle [data-mode=code]');
  await page.waitForSelector('#editor:not([hidden]) .cm-content');
  const cm = await ev(() => document.querySelector('.cm-content').textContent);
  if (!cm.includes('[[Welcome]]')) throw new Error('code view missing text: ' + cm);
  await page.click('.cm-content');
  await page.keyboard.press('Control+End');
  await page.keyboard.type('\n\nAdded in *code* mode.');
  await page.screenshot({ path: shots + '/05-code.png' });
  await page.click('#mode-toggle [data-mode=rich]');
  await page.waitForTimeout(300);
  const pm = await ev(() => document.querySelector('.ProseMirror').innerHTML);
  if (!pm.includes('Added in <em>code</em> mode')) throw new Error('rich did not pick up code edit: ' + pm.slice(-300));
  await page.waitForTimeout(1200);
  const saved = await ev(() => __sak.current.text);
  if (!saved.includes('Added in *code* mode.')) throw new Error('not saved: ' + saved);
});
await step('backlinks + unlinked mentions', async () => {
  await ev(() => document.querySelector('.tree-item[data-path="Tags and search.md"]').click());
  await page.waitForTimeout(400);
  await page.screenshot({ path: shots + '/05b-links.png' });
  const um = await ev(() => document.querySelector('#insp-links').textContent);
  if (!um.includes('Project Apollo')) throw new Error('no unlinked mention: ' + um.slice(0, 300));
  await page.screenshot({ path: shots + '/05-links-panel.png' });
  await ev(() => [...document.querySelectorAll('#insp-links .link-card')].find((c) => c.textContent.includes('Project Apollo') && c.querySelector('.act')).querySelector('.act').click());
  await page.waitForTimeout(500);
  const t = await ev(() => __sak.index.text.get('Project Apollo.md'));
  if (!t.includes('[[Tags and search]]')) throw new Error('link-mention did not write: ' + JSON.stringify(t));
});
await step('semantic search', async () => {
  await page.fill('#search-input', 'how do I connect ideas together');
  await page.click('#search-modes [data-mode=semantic]');
  await page.waitForTimeout(400);
  const r = await ev(() => [...document.querySelectorAll('#search-results .result .t')].map((x) => x.textContent));
  console.log('      semantic results:', r.slice(0, 3));
  if (!r.length) throw new Error('no results');
  await page.screenshot({ path: shots + '/06-search.png' });
});
await step('related panel', async () => {
  await ev(() => document.querySelector('.tree-item[data-path="Welcome.md"]').click());
  await page.click('#insp-tabs [data-tab=related]');
  await page.waitForSelector('#insp-related .link-card');
  await page.click('#insp-tabs [data-tab=links]');
});
await step('rename updates links', async () => {
  await ev(() => document.querySelector('.tree-item[data-path="Welcome.md"]').click());
  await page.waitForFunction(() => __sak.current?.path === 'Welcome.md');
  await page.fill('#title-input', 'Start Page');
  await page.press('#title-input', 'Enter');
  await page.waitForFunction(() => __sak.current?.path === 'Start Page.md', null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const t = await ev(() => __sak.index.text.get('Project Apollo.md'));
  if (!t.includes('[[Start Page]]')) throw new Error('links not updated: ' + t);
});
await step('paste HTML converts to markdown (WYSIWYG)', async () => {
  await ev(() => document.querySelector('.tree-item[data-path="Project Apollo.md"]').click());
  await page.waitForFunction(() => __sak.current?.path === 'Project Apollo.md');
  await ev(() => __sakTest.rich().editor.commands.focus('end'));
  await ev(() => {
    const dt = new DataTransfer();
    dt.setData('text/html', '<h2>Pasted</h2><p>Some <b>strong</b> and a <a href="https://example.com">link</a>.</p><ul><li>one</li><li>two</li></ul><table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>');
    dt.setData('text/plain', 'Pasted');
    document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(1500);
  const t = await ev(() => __sak.current.text);
  if (!t.includes('## Pasted') || !t.includes('**strong**') || !/\| A +\| B +\|/.test(t)) throw new Error('paste: ' + t.slice(-400));
});
await step('import OneNote + MHT + HTML + DOCX', async () => {
  const td = 'third_party/onenote-converter/test-data';
  const files = [
    [`${td}/onenote-2016/OneWithFileData.one`, 'Notebook/OneWithFileData.one'],
    [`${td}/Printout.one`, 'Notebook/Printout.one'],
    [`${td}/ink.one`, 'Notebook/Sub group/ink.one'],
    ['tests/fixtures/article.html', 'article.html'],
    ['tests/fixtures/page.mht', 'page.mht'],
    ['tests/fixtures/doc.docx', 'doc.docx'],
  ].filter(([f]) => fs.existsSync(f)).map(([f, name]) => ({ name, b64: fs.readFileSync(f).toString('base64') }));
  // A OneDrive-style notebook download: a zip of section files
  const zip = zipSync({ 'Work Notebook/Meetings.one': fs.readFileSync(`${td}/Page versions.one`), 'Work Notebook/Open Notebook.onetoc2': fs.readFileSync(`${td}/single-page/Open Notebook.onetoc2`) });
  files.push({ name: 'Work Notebook.zip', b64: Buffer.from(zip).toString('base64') });
  await page.click('#btn-import');
  await ev((files) => {
    const entries = files.map((f) => ({ path: f.name, bytes: Uint8Array.from(atob(f.b64), (c) => c.charCodeAt(0)) }));
    window.__testImport = entries;
  }, files);
  await ev(() => document.querySelector('#import-dialog').close());
  await page.evaluate(() => window.__sakTest.openImport('Imported', window.__testImport));
  await page.click('#import-go');
  await page.waitForFunction(() => /Imported \d+ notes/.test(document.querySelector('#import-progress span').textContent), null, { timeout: 60000 });
  const label = await ev(() => document.querySelector('#import-progress span').textContent + ' | ' + document.querySelector('#import-queue').textContent);
  console.log('      ', label);
  await page.screenshot({ path: shots + '/07-import.png' });
  await page.waitForTimeout(1200);
  const notes = await ev(() => [...__sak.index.notes.keys()].filter((p) => p.startsWith('Imported/')));
  console.log('      imported:', notes);
  if (!notes.some((p) => p.includes('OneWithFileData'))) throw new Error('OneNote section missing');
  if (!notes.some((p) => p.startsWith('Imported/Work Notebook/Meetings/'))) throw new Error('zipped notebook missing');
  for (const want of ['Field Guide', 'VPN Runbook', 'doc.md']) {
    const p = notes.find((x) => x.includes(want));
    if (!p) throw new Error('missing import ' + want);
    const t = await ev((p) => __sak.index.text.get(p), p);
    if (process.env.VERBOSE) console.log('---', p, '\n' + t);
    if (want === 'Field Guide' && (/BUY NOW|Privacy|Shop/.test(t) || !/## Triage/.test(t))) throw new Error('distill failed:\n' + t);
    if (want === 'VPN Runbook' && !/!\[diagram\]\(attachments\//.test(t)) throw new Error('mht image not saved:\n' + t);
    if (want === 'doc.md' && !/\*\*laptop\*\*/.test(t)) throw new Error('docx:\n' + t);
  }
});
await step('open imported OneNote page', async () => {
  const p = await ev(() => [...__sak.index.notes.keys()].find((p) => p.includes('Printout')));
  await ev((p) => window.__sakTest.openNote(p), p);
  await page.waitForTimeout(600);
  console.log('      ', (await ev(() => __sak.current.text)).slice(0, 400).replace(/\n/g, '⏎'));
  await page.screenshot({ path: shots + '/08-onenote-page.png' });
});
await step('WYSIWYG round-trip of every note', async () => {
  const r = await ev(() => [...__sak.index.text].map(([p, t]) => { const fm = t.match(/^---\n[\s\S]*?\n---\n?/)?.[0] || ''; const body = t.slice(fm.length); const ed = __sakTest.rich(); ed.setMarkdown(body); const out = ed.getMarkdown(); const norm = (x) => x.replace(/[ \t]+/g, ' ').replace(/\| *-+ *(?=\|)/g, '|-').replace(/\s+$/g, '').trim(); return [p, norm(body) === norm(out), body, out]; }));
  const bad = r.filter((x) => !x[1]);
  console.log(`      ${r.length - bad.length}/${r.length} notes round-trip unchanged`);
  if (process.env.VERBOSE) for (const [p, , a, b] of bad) console.log('   ', p, '\n   IN :', JSON.stringify(a).slice(0, 400), '\n   OUT:', JSON.stringify(b).slice(0, 400));
  await ev(() => __sakTest.openNote('Project Apollo.md'));
});
await step('graph', async () => {
  await page.click('#btn-graph');
  await page.waitForTimeout(1200);
  await page.screenshot({ path: shots + '/09-graph.png' });
  await page.click('#graph-close');
});
await step('dark theme', async () => {
  await ev(() => window.__sakTest.setPref('theme', 'dark'));
  await ev(() => window.__sakTest.openNote('Project Apollo.md'));
  await page.waitForTimeout(400);
  await page.screenshot({ path: shots + '/10-dark.png' });
});
await step('reload keeps vault', async () => {
  await page.reload();
  await page.waitForFunction(() => window.__sak?.index.notes.size > 3, null, { timeout: 10000 });
});

console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close();
srv.close();
process.exit(errors.length ? 1 : 0);
