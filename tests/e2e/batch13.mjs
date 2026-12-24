// End-to-end tests for the editing batch: links (click, Ctrl+K, hover, headings, popups),
// context menu + refactoring, history, folder notes, slow file systems, find/replace,
// clipping, columns, settings and calculations. All note content is made up.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { makePdf } from './pdf.mjs';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
// a stand-in "web site" on another origin, for column view
const shots = process.env.SHOTS || '/tmp';

const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const errors = [];
const watch = (pg) => {
  pg.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  pg.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
};
watch(page);
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(`http://localhost:${port}/`)) errors.push('NETWORK: ' + r.url()); });
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n').filter((l) => !/Call log|waiting for/.test(l)).slice(0, 8).join('\n     ')); errors.push(name); } };
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const write = (p, t) => ev(async ([p, t]) => { await __sak.vault.write(p, t); await __sakTest.scan(); }, [p, t]);
const read = (p) => ev((p) => __sak.vault.readTextOrNull(p), p);
const open = (p) => ev((p) => __sakTest.openNote(p), p);
const cur = () => ev(() => __sak.current?.path);
const until = (fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).catch((e) => { throw new Error(`timed out: ${String(fn).slice(0, 160)}`); });
const menuClick = async (...labels) => {
  for (const l of labels) {
    const btn = page.locator(`.menu:not([hidden]) button:has(> .ml:text-is(${JSON.stringify(l)}))`).last();
    try { await btn.hover({ timeout: 4000 }); await btn.click({ timeout: 4000 }); } catch (e) {
      const dump = await ev(() => [...document.querySelectorAll('.menu')].map((m) => `${m.id || m.className} hidden=${m.hidden} :: ${[...m.querySelectorAll('button')].map((b) => b.textContent).join(' | ')}`).join('\n'));
      throw new Error(`menu item “${l}”: ${e.message.split('\n').slice(0, 6).join(' ')}\n${dump}`);
    }
  }
};


await page.goto(`http://localhost:${port}/sak.html`);
await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
await step('open vault', async () => {
  await page.click('#btn-browser');
  await until(() => __sak.index.notes.size >= 3);
  await write('Rates/Carers.md', '# Carers\n\n| Situation | Per fortnight | Per year |\n| --- | --- | --- |\n| Single | $100.00 | $2,600 |\n| Couple | $90.00 | $2,340 |\n\n^carer-rates\n\n## Other\n\n| Situation | Per fortnight |\n| --- | --- |\n| Single | $5.00 |\n\n^other\n');
});

await step('copy reference from a table cell (rich and code)', async () => {
  await open('Rates/Carers.md');
  await ev(() => __sakTest.setMode('rich'));
  await until(() => !!document.querySelector('.rich td'));
  const cell = page.locator('.rich td', { hasText: '$90.00' });
  await cell.click({ button: 'right' });
  await menuClick('Copy reference');
  await until(() => navigator.clipboard.readText().then((t) => t === '{{Carers#Couple > Per fortnight}}'));
  // second table: same row and column as the first, so the ^id is added
  await page.locator('.rich td', { hasText: '$5.00' }).click({ button: 'right' });
  await menuClick('Copy reference');
  await until(() => navigator.clipboard.readText().then((t) => t === '{{Carers#^other > Single > Per fortnight}}'));
  await ev(() => __sakTest.setMode('code'));
  const pos = await ev(() => __sakTest.docText().indexOf('$2,340') + 2);
  const r = await ev((pos) => __sakTest.cellReferenceItem(pos)?.label, pos);
  if (r !== 'Copy reference') throw new Error('code mode: ' + r);
  await ev(() => __sakTest.setMode('rich'));
});

await step('aliases are chips; source is editable; reading age shown', async () => {
  await write('Long read.md', '---\nsource: https://example.com/old\n---\nThe administrative arrangements regarding compensation recovery necessitate comprehensive documentation. Eligibility determinations require substantial consideration of circumstances. Retrospective entitlements involve complicated calculations. Notwithstanding these considerations, administrative determinations remain comprehensively documented.\n');
  await open('Long read.md');
  await ev(() => __sakTest.inspTab('info'));
  await until(() => !!document.querySelector('#insp-info .aliases input'));
  await page.fill('#insp-info .aliases input', 'Comp recovery');
  await page.press('#insp-info .aliases input', 'Enter');
  await until(() => /aliases:/.test(__sakTest.docText()) && /Comp recovery/.test(__sakTest.docText()));
  await until(() => [...document.querySelectorAll('#insp-info .aliases .chip')].some((c) => c.textContent.startsWith('Comp recovery')));
  await page.fill('#insp-info .kv-input', 'A guide to payments');
  await page.press('#insp-info .kv-input', 'Enter');
  await until(() => /source: "?A guide to payments/.test(__sakTest.docText()));
  const age = await ev(() => { const dt = [...document.querySelectorAll('#insp-info dt')].find((d) => d.textContent === 'Reading age'); return dt?.nextElementSibling.textContent; });
  if (!age || parseInt(age) < 17) throw new Error('reading age ' + age);
  if (await ev(() => [...document.querySelectorAll('#insp-info button')].some((b) => b.textContent === 'Add alias'))) throw new Error('Add alias button still there');
  await page.screenshot({ path: shots + '/b01-info.png' });
});

await step('passive underline covers "be"; ^refs not spell checked; fix safe issues', async () => {
  await write('Passive.md', 'Customers must be served first. Recieve help to utilise the form at 9am. ^zqxref\n');
  await open('Passive.md');
  await until(() => [...document.querySelectorAll('.rich .write-hint')].some((e) => e.textContent === 'be served'));
  if (await ev(() => [...document.querySelectorAll('.rich .write-spell')].some((e) => /zqxref/.test(e.textContent)))) throw new Error('^ref spell checked');
  await ev(() => __sakTest.fixSafe());
  await until(() => /to use the form at 9 am/.test(__sakTest.docText()) && /Recieve/.test(__sakTest.docText()));
  await until(() => document.querySelectorAll('.rich .fixed-hint').length >= 2);
  await page.screenshot({ path: shots + '/b02-fixed.png' });
  await page.locator('.toast button', { hasText: 'Undo' }).click();
  await until(() => /utilise the form at 9am/.test(__sakTest.docText()));
});

await step('Enter renames in Files; breadcrumb folders open', async () => {
  await ev(() => document.querySelector('#side-tabs [data-tab="files"]').click());
  await ev(() => __sakTest.revealFolder('Rates'));
  await page.click('#tree .tree-item[data-path="Rates/Carers.md"]');
  await page.keyboard.press('Enter');
  await until(() => !!document.querySelector('#tree input.rename'));
  await page.keyboard.press('Escape');
  await until(() => !document.querySelector('#tree input.rename'));
  await page.keyboard.press('ArrowUp');
  if (!(await ev(() => document.activeElement.dataset?.path === 'Rates'))) throw new Error('arrow keys');
  await open('Rates/Carers.md');
  await page.click('#crumbs .crumb');
  await until(() => document.activeElement?.dataset?.path === 'Rates');
});

await step('outline follows the reading position', async () => {
  const secs = Array.from({ length: 6 }, (_, i) => `## Part ${i + 1}\n\n` + 'A line of text.\n\n'.repeat(25)).join('');
  await write('Outline.md', secs);
  await open('Outline.md');
  await ev(() => __sakTest.inspTab('outline'));
  await ev(() => [...document.querySelectorAll('.rich h2')][3].scrollIntoView());
  await until(() => document.querySelector('#insp-outline .outline-item.here')?.textContent === 'Part 4');
});

await step('folded headings are remembered', async () => {
  await ev(() => __sakTest.rich().foldAll(false));
  await page.locator('.rich h2', { hasText: 'Part 2' }).hover();
  await page.locator('.rich h2', { hasText: 'Part 2' }).locator('.fold-toggle').dispatchEvent('mousedown');
  await until(() => JSON.stringify(__sakTest.readFolds()['Outline.md']) === '["2:Part 2:0"]');
  await open('Passive.md');
  await open('Outline.md');
  await until(() => document.querySelector('.rich h2.is-folded')?.textContent.includes('Part 2'));
  await ev(() => __sakTest.setMode('code'));
  await until(() => JSON.stringify(__sakTest.ed().getFolds()) === '["2:Part 2:0"]');
  await ev(() => __sakTest.setMode('rich'));
});

await step('menus: submenu survives a diagonal move; keys', async () => {
  await open('Passive.md');
  const p = page.locator('.rich p').first();
  await p.click({ button: 'right' });
  const fmt = page.locator('#ctx-menu button:has(> .ml:text-is("Format"))');
  await fmt.hover();
  await until(() => !!document.querySelector('.menu.sub'));
  const fb = await fmt.boundingBox();
  const sb = await page.locator('.menu.sub').boundingBox();
  // move from Format towards the bottom of the submenu, crossing the item below
  await page.mouse.move(fb.x + fb.width - 30, fb.y + fb.height / 2);
  const steps = 6;
  for (let i = 1; i <= steps; i++) await page.mouse.move(fb.x + fb.width - 30 + (sb.x + 10 - (fb.x + fb.width - 30)) * i / steps, fb.y + fb.height / 2 + (sb.y + sb.height - 20 - fb.y - fb.height / 2) * i / steps);
  if (!(await ev(() => !!document.querySelector('.menu.sub')))) throw new Error('submenu closed while aiming');
  await page.keyboard.press('ArrowLeft');
  await until(() => !document.querySelector('.menu.sub') && document.activeElement?.textContent.startsWith('Format'));
  await page.keyboard.press('p');
  if (!(await ev(() => /^Paragraph/.test(document.activeElement?.textContent)))) throw new Error('type-ahead');
  await page.keyboard.press('Escape');
});

await step('settings tabs animate', async () => {
  await ev(() => __sakTest.openSettings('general'));
  await ev(() => document.querySelector('.set-tabs [data-tab="writing"]').click());
  const n = await ev(() => document.querySelector('#settings-dialog').getAnimations({ subtree: true }).length);
  if (!n) throw new Error('no animation');
  await page.keyboard.press('Escape');
});

await step('appearance: accent, fonts, sizes, line numbers', async () => {
  await ev(() => __sakTest.openSettings('appearance'));
  await page.click('#set-accents .accent-sw[title="Blue"]');
  await until(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#0a6cdc');
  await page.fill('#set-text-font', 'Georgia');
  await page.press('#set-text-font', 'Tab');
  await until(() => /Georgia/.test(getComputedStyle(document.querySelector('.rich.prose')).fontFamily));
  await page.screenshot({ path: shots + '/b03-appearance.png' });
  await ev(() => __sakTest.setPref('uiSize', 16));
  if (Math.abs((await ev(() => Number(getComputedStyle(document.querySelector('.sidebar')).zoom))) - 16 / 14) > 0.01) throw new Error('ui zoom');
  await ev(() => { __sakTest.setPref('uiSize', 14); __sakTest.setPref('accent', ''); __sakTest.setPref('textFont', ''); });
  await page.keyboard.press('Escape');
  await ev(() => __sakTest.setPref('lineNumbers', true));
  await ev(() => __sakTest.setMode('code'));
  await until(() => !!document.querySelector('.cm-lineNumbers'));
  await ev(() => { __sakTest.setPref('lineNumbers', false); __sakTest.setMode('rich'); });
});

await step('trash: keep for a chosen time', async () => {
  await ev(() => __sakTest.openSettings('folder'));
  await page.selectOption('#set-trash-days', '7');
  await until(() => __sak.settings.trashDays === 7);
  await page.keyboard.press('Escape');
});

await step('shortcuts can be changed', async () => {
  await ev(() => __sakTest.openSettings('shortcuts'));
  await page.fill('#set-keys-filter', 'go to a note');
  await page.click('#set-keys .key-row[data-id="quickopen"] .key-btn');
  await page.keyboard.press('Control+Alt+G');
  await until(() => __sakTest.prefs.keys.quickopen === 'Ctrl+Alt+G');
  await page.screenshot({ path: shots + '/b04-shortcuts.png' });
  await page.keyboard.press('Escape');
  await until(() => !document.querySelector('#settings-dialog').open);
  await ev(() => document.querySelector('.rich .ProseMirror, .ProseMirror').focus());
  await page.keyboard.press('Control+p');
  await page.waitForTimeout(200);
  if (await ev(() => document.querySelector('#palette').open)) throw new Error('old key still works');
  await page.keyboard.press('Control+Alt+g');
  await until(() => document.querySelector('#palette').open);
  await page.keyboard.press('Escape');
  await ev(() => __sakTest.setPref('keys', {}));
});

await step('search: the reranker reorders the best matches', async () => {
  await write('Rerank/Concession card.md', '# Concession card\n\nA card that gives cheaper medicines and other discounts. People on some payments get it automatically.\n');
  await write('Rerank/Card colours.md', '# Card colours\n\nThe card design uses blue and gold. Cards were redesigned in 2020 with a new logo and colour scheme for the card.\n');
  await write('Rerank/Lost card.md', '# Lost card\n\nIf a card is lost or stolen, ask for a replacement card online or by phone.\n');
  const scores = await ev(() => __sakTest.reranker().score('my card was stolen what do I do', ['Lost card. If a card is lost or stolen, ask for a replacement card online or by phone.', 'Card colours. The card design uses blue and gold.']));
  if (!scores || !(scores[0] > scores[1])) throw new Error('scores ' + scores);
  await ev(() => { document.querySelector('#side-tabs [data-tab="search"]').click(); });
  await page.fill('#search-input', 'card stolen what now');
  await until(() => document.querySelector('#search-results').dataset.reranked === 'card stolen what now', null, 20000);
  await page.waitForTimeout(100);
  const top = await ev(() => document.querySelector('#search-results .result')?.dataset.path);
  if (top !== 'Rerank/Lost card.md') throw new Error('top ' + top);
  await page.screenshot({ path: shots + '/b05-rerank.png' });
  await page.fill('#search-input', '');
});

await step('PDFs open inline, with find and highlighted matches; ![[x.pdf]] shows a card', async () => {
  const pdf = [...makePdf([['Example Payment guide', 'You must meet the income test.', 'Made-up content.'], ['Page two', 'The income test is checked every fortnight.']])];
  await ev(async (bytes) => { await __sak.vault.write('Docs/Guide.pdf', new Uint8Array(bytes)); await __sakTest.scan(); }, pdf);
  await ev(() => __sakTest.openPdf('Docs/Guide.pdf'));
  await until(() => !!document.querySelector('#pdf-view:not([hidden]) .textLayer span'), null, 15000);
  if (await page.$('#pdf-find')) throw new Error('the separate PDF find box should be gone');
  await page.keyboard.press('Control+f');
  await until(() => !document.querySelector('#find-bar').hidden && document.querySelector('#find-bar').classList.contains('pdf'));
  await page.fill('#find-q', 'income test');
  await until(() => /^1 of 2$/.test(document.querySelector('#find-count').textContent), null, 10000);
  await until(() => document.querySelectorAll('#pdf-view .textLayer .highlight').length >= 1);
  await page.press('#find-q', 'Enter');
  await until(() => /^2 of 2$/.test(document.querySelector('#find-count').textContent), null, 10000);
  await page.press('#find-q', 'Shift+Enter');
  await until(() => /^1 of 2$/.test(document.querySelector('#find-count').textContent), null, 10000);
  await page.click('#find-next');
  await until(() => /^2 of 2$/.test(document.querySelector('#find-count').textContent), null, 10000);
  await page.fill('#find-q', 'nothing like this');
  await until(() => document.querySelector('#find-count').textContent === 'No results', null, 10000);
  await page.fill('#find-q', 'income test');
  await until(() => /of 2$/.test(document.querySelector('#find-count').textContent), null, 10000);
  await page.screenshot({ path: shots + '/b06-pdf.png' });
  await page.press('#find-q', 'Escape');
  await until(() => document.querySelector('#find-bar').hidden && !document.querySelector('#pdf-view .textLayer .highlight'));
  await page.keyboard.press('Escape');
  await until(() => document.querySelector('#pdf-view').hidden);
  await write('Docs/Guide notes.md', 'See the guide:\n\n![[Guide.pdf]]\n');
  await open('Docs/Guide notes.md');
  await ev(() => __sakTest.setMode('rich'));
  await until(() => !!document.querySelector('.rich .pdf-embed img'), null, 15000);
  await page.click('.rich .pdf-embed');
  await until(() => !document.querySelector('#pdf-view').hidden);
  await ev(() => __sakTest.closePdf());
  // a find bar left open on a note searches the PDF when one opens, and the note again after
  await ev(() => __sakTest.openFind(false));
  await page.fill('#find-q', 'guide');
  await until(() => document.querySelector('#find-count').textContent === '1 of 1');
  await ev(() => __sakTest.openPdf('Docs/Guide.pdf'));
  await until(() => document.querySelector('#find-bar').classList.contains('pdf') && /^1 of 1$/.test(document.querySelector('#find-count').textContent) && !!document.querySelector('#pdf-view .textLayer .highlight'), null, 15000);
  await ev(() => __sakTest.closePdf());
  await until(() => !document.querySelector('#find-bar').classList.contains('pdf') && document.querySelector('#find-q').placeholder === 'Find in this note' && document.querySelector('#find-count').textContent === '1 of 1');
  await ev(() => __sakTest.closeFind());
});

await step('no save indicator while editing; "Saving…" only when a save is slow', async () => {
  await write('Quiet.md', '# Quiet\n\nText\n'); await open('Quiet.md');
  await ev(() => __sakTest.setMode('rich')); await page.locator('.ProseMirror p').last().click(); await page.keyboard.press('End'); await page.keyboard.type(' more');
  if (await ev(() => document.querySelector('#save-state').textContent)) throw new Error('indicator shown while typing');
  await until(async () => (await __sak.vault.readTextOrNull('Quiet.md')).includes('more'));
  if (await ev(() => document.querySelector('#save-state').textContent)) throw new Error('indicator shown after a normal save');
  await ev(() => { const w = __sak.vault.write.bind(__sak.vault); __sak.vault.write = async (...a) => { await new Promise((r) => setTimeout(r, 2500)); __sak.vault.write = w; return w(...a); }; });
  await page.keyboard.type(' slow');
  await until(() => document.querySelector('#save-state').textContent === 'Saving…', null, 5000);
  await until(() => document.querySelector('#save-state').textContent === '', null, 8000);
});
await step('no unexpected network requests or errors', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close();
srv.close();
process.exit(errors.length ? 1 : 0);
