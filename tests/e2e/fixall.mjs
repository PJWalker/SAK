// End-to-end test for "Fix safe issues in all notes": preview, apply, history, later undo
// that keeps edits made since. All note content is made up.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
const shots = process.env.SHOTS || '/tmp';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n').slice(0, 8).join('\n     ')); errors.push(name); } };
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const write = (p, t) => ev(async ([p, t]) => { await __sak.vault.write(p, t); await __sakTest.scan(); }, [p, t]);
const read = (p) => ev((p) => __sak.vault.readTextOrNull(p), p);
const until = (fn, arg, ms = 10000) => page.waitForFunction(fn, arg, { timeout: ms }).catch(() => { throw new Error(`timed out: ${String(fn).slice(0, 160)}`); });

await page.goto(`http://localhost:${port}/sak.html`);
await step('open vault', async () => {
  await page.click('#btn-browser');
  await until(() => __sak.index.notes.size >= 3);
  await write('Fix A.md', '# Claims\n\nYou can utilise the form at 9am.\n\nOther line stays.\n');
  await write('Folder/Fix B.md', 'Please utilise the online form.\n');
  await write('Rates/Fix rates.md', 'Utilise this rate.\n');
  await write('Fix spelling.md', 'Recieve the letter.\n');
});
await step('preview lists changes, skips rates, then applies', async () => {
  await ev(() => __sakTest.openPalette('>'));
  await page.keyboard.type('fix safe issues in all');
  await until(() => /all notes/.test(document.querySelector('#palette .sel, #palette [aria-selected="true"], .pal-item.sel')?.textContent || ''), null, 4000).catch(() => {});
  await page.keyboard.press('Enter');
  await page.screenshot({ path: shots + '/fa0.png' });
  await until(() => document.querySelector('#fixall-dialog').open && !document.querySelector('#fa-go').disabled).catch(async (e) => { console.log(await ev(() => [document.querySelector('#fixall-dialog').open, document.querySelector('#fa-summary').textContent, document.querySelector('#fa-results').textContent.slice(0, 300), document.querySelector('#toasts').textContent])); throw e; });
  const s = await ev(() => document.querySelector('#fa-summary').textContent);
  if (!/rates/.test(s)) throw new Error('summary: ' + s);
  const groups = await ev(() => [...document.querySelectorAll('#fa-results .fa-head b')].map((x) => x.textContent));
  if (!groups.includes('“utilise” → “use”') || !groups.some((g) => /9 am/.test(g))) throw new Error('groups: ' + groups);
  const notes = await ev(() => [...document.querySelectorAll('#fa-results .fa-note')].map((x) => x.textContent));
  if (notes.some((t) => /rates|spelling/i.test(t))) throw new Error('listed: ' + notes);
  // untick Fix B's one fix: its group becomes partly ticked
  const rowB = page.locator('#fa-results .gr-hit', { has: page.locator('.fa-note', { hasText: 'Fix B' }) });
  await rowB.locator('input').uncheck();
  const ind = await ev(() => [...document.querySelectorAll('#fa-results .fa-head')].find((h) => h.textContent.includes('utilise')).querySelector('input').indeterminate);
  if (!ind) throw new Error('group not partly ticked');
  await page.screenshot({ path: shots + '/fa1-preview.png' });
  await page.click('#fa-go');
  await until(() => !document.querySelector('#fixall-dialog').open);
  if (!/use the form at 9 am/.test(await read('Fix A.md'))) throw new Error(await read('Fix A.md'));
  if (!/Please utilise the online form/.test(await read('Folder/Fix B.md'))) throw new Error('B changed though unticked');
  if (!/Utilise this rate/.test(await read('Rates/Fix rates.md'))) throw new Error('rates changed');
  if (!/Recieve/.test(await read('Fix spelling.md'))) throw new Error('spelling changed');
  const toast = await ev(() => document.querySelector('#toasts')?.textContent);
  if (!/fix(es)? in \d+ notes?/.test(toast)) throw new Error('toast: ' + toast);
  await page.screenshot({ path: shots + '/fa2-done.png' });
});
await step('page history has the version before', async () => {
  const h = await ev(() => __sakTest.readHistory('Fix A.md'));
  if (!h.some((v) => /utilise the form at 9am/.test(v.text))) throw new Error(JSON.stringify(h).slice(0, 300));
});
await step('undo later keeps edits made since', async () => {
  const t = await read('Fix A.md');
  await write('Fix A.md', t.replace('Other line stays.', 'Other line edited since.'));
  await ev(() => __sakFixAll.undoFixAll());
  const a = await read('Fix A.md');
  if (!/utilise the form at 9am/.test(a) || !/edited since/.test(a)) throw new Error(a);
  await ev(() => __sakFixAll.undoFixAll());
  const toast = await ev(() => document.querySelector('#toasts')?.textContent);
  if (!/Nothing to undo/.test(toast)) throw new Error('second undo: ' + toast);
});
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'all ok');
await b.close(); srv.close();
process.exit(errors.length ? 1 : 0);
