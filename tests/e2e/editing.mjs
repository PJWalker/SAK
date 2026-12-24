// End-to-end tests for the editing batch: links (click, Ctrl+K, hover, headings, popups),
// context menu + refactoring, history, folder notes, slow file systems, find/replace,
// clipping, columns, settings and calculations. All note content is made up.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { makeDocx } from './docx.mjs';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
// a stand-in "web site" on another origin, for column view
let articleHtml = '<h1>Article</h1>';
const web = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(req.url.startsWith('/article') ? articleHtml : '<h1>External page</h1>'); }).listen(0);
const webUrl = `http://127.0.0.1:${web.address().port}/page`;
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
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(`http://localhost:${port}/`) && r.url() !== webUrl) errors.push('NETWORK: ' + r.url()); });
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

const NOTES = {
  'Payments/Payments.md': '# Payments\n\nOverview of the payment notes.\n',
  'Payments/JobSeeker.md': '## Question\nWho can get it?\n\n## Answer\nPeople looking for work. See [[Rates#Single]] and [[Contact centre]].\n\n## Rates\n\nThe single rate.\n\n### Couples\n\nCouples get less each.\n\n## History\n\nIt replaced an older payment.\n',
  'Rates.md': '# Rates\n\nMade-up numbers.\n\n## Single\n\n| Situation | Fortnightly | Hours |\n| --- | --- | --- |\n| Single | $100.00 | 38 hours |\n| Couple | $90.00 | 38 hours |\n\n^rates\n',
  'Contact centre.md': '---\ntags: [contact]\n---\nCall the made-up line on 1800 000 000.\n',
  'Web links.md': `A [web link](${webUrl}) and [Example site](https://example.com/info?utm_source=x).\n`,
  'Calc.md': 'Area {{= 3ft * 4ft}} here.\n\nWorking {{= 2 * (3ft + 4ft) =}}.\n\nRate {{$rate = $150/hr}} then {{= $rate * 40hr}}.\n\nTable {{= {{Rates#Single}} * 2}} and {{= {{Rates#Couple > Fortnightly}} * 26 =}}.\n\nAsk {{$income = ?}} and `{{= 1}}` stays code.\n\n```calc\nweeks = 52\n$rate * 38 hr * weeks\n```\n',
};

await page.goto(`http://localhost:${port}/sak.html`);
await step('open vault', async () => {
  await page.click('#btn-browser');
  await until(() => __sak.index.notes.size >= 3);
  for (const [p, t] of Object.entries(NOTES)) await ev(([p, t]) => __sak.vault.write(p, t), [p, t]);
  await ev(() => __sakTest.scan());
  await ev(() => __sakTest.setMode('rich'));
});

// ---------------------------------------------------------------- 2, 7: shortcuts, history
await step('Ctrl+/ opens the command palette, Ctrl+K edits links', async () => {
  await open('Payments/JobSeeker.md');
  await page.click('.ProseMirror');
  await page.keyboard.press('Control+/');
  await until(() => document.querySelector('#palette').open && document.querySelector('#palette-input').value === '>');
  await page.keyboard.press('Escape');
  await page.click('.ProseMirror p');
  await page.keyboard.press('Control+k');
  await until(() => !document.querySelector('#link-editor').hidden);
  await page.keyboard.press('Escape');
  await until(() => document.querySelector('#link-editor').hidden);
});

// ---------------------------------------------------------------- 4, 11: clicking links, heading links
await step('click opens wiki links (WYSIWYG) and scrolls to headings', async () => {
  await open('Payments/JobSeeker.md');
  await page.click('.rich .wikilink >> text=Rates › Single');
  await until(() => __sak.current?.path === 'Rates.md');
  await page.waitForTimeout(200);
  const sel = await ev(() => __sakTest.rich().editor.state.selection.$from.parent.textContent);
  if (sel !== 'Single') throw new Error('cursor not at heading: ' + sel);
});
await step('back/forward buttons and Ctrl+[ / Ctrl+]', async () => {
  if (await ev(() => document.querySelector('#btn-back').disabled)) throw new Error('back disabled');
  await page.click('#btn-back');
  await until(() => __sak.current?.path === 'Payments/JobSeeker.md');
  await page.keyboard.press('Control+]');
  await until(() => __sak.current?.path === 'Rates.md');
  await page.keyboard.press('Control+[');
  await until(() => __sak.current?.path === 'Payments/JobSeeker.md');
});
await step('click opens links in Code mode; web links go to the browser', async () => {
  await ev(() => __sakTest.setMode('code'));
  await open('Payments/JobSeeker.md');
  await page.click('.cm-content >> text=Contact centre');
  await until(() => __sak.current?.path === 'Contact centre.md');
  await open('Web links.md');
  await ev(() => { window.__opened = []; window.__realOpen ||= window.open; window.open = (u) => { window.__opened.push(u); return {}; }; });
  await page.click('.cm-content >> text=Example site');
  await until(() => __opened.length === 1);
  if (!/^https:\/\/example\.com\/info/.test(await ev(() => __opened[0]))) throw new Error(await ev(() => __opened[0]));
  await ev(() => __sakTest.setMode('rich'));
  await page.click('.rich a >> text=Example site');
  await until(() => __opened.length === 2);
  await ev(() => { window.open = window.__realOpen; });
});
await step('[[Note# autocompletes headings', async () => {
  await write('Scratch.md', 'Start\n');
  await open('Scratch.md');
  await ev(() => __sakTest.rich().editor.commands.focus('end'));
  await page.keyboard.type('See [[JobSeeker#Ra');
  await until(() => [...document.querySelectorAll('.suggest .suggest-item')].some((x) => x.textContent.startsWith('Rates')));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  const md = await ev(() => __sakTest.docText());
  if (!md.includes('[[JobSeeker#Rates]]')) throw new Error(md);
});
await step('Ctrl+K link editor: create, edit and remove links', async () => {
  await write('Links.md', 'Call the centre today.\n');
  await open('Links.md');
  // select "centre"
  await ev(() => { const r = __sakTest.rich(); let from = null; r.editor.state.doc.descendants((n, p) => { if (n.isText && from == null) { const i = n.text.indexOf('centre'); if (i >= 0) from = p + i; } }); r.editor.commands.setTextSelection({ from, to: from + 6 }); r.focus(); });
  await page.keyboard.press('Control+k');
  await page.fill('#le-target', 'Contact');
  await until(() => document.querySelectorAll('#le-sugg .suggest-item').length > 0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  let md = await ev(() => __sakTest.docText());
  if (!md.includes('[[Contact centre|centre]]')) throw new Error('create: ' + md);
  // edit it into a web link
  await ev(() => { const r = __sakTest.rich(); let pos = null; r.editor.state.doc.descendants((n, p) => { if (n.type.name === 'wikiLink') pos = p; }); r.editor.commands.setNodeSelection(pos); r.focus(); });
  await page.keyboard.press('Control+k');
  await page.fill('#le-target', 'https://example.org/help');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(900);
  md = await ev(() => __sakTest.docText());
  if (!md.includes('[centre](https://example.org/help)')) throw new Error('edit: ' + md);
  // remove it from the right-click menu
  await page.click('.rich a >> text=centre', { button: 'right' });
  await menuClick('Remove link');
  await page.waitForTimeout(900);
  md = await ev(() => __sakTest.docText());
  if (md.trim() !== 'Call the centre today.') throw new Error('remove: ' + md);
});

// ---------------------------------------------------------------- 10: hover previews
await step('hovering a link shows a preview card', async () => {
  await open('Payments/JobSeeker.md');
  await page.hover('.rich .wikilink >> text=Contact centre');
  await until(() => !document.querySelector('#hover-card').hidden);
  const t = await ev(() => document.querySelector('#hover-card').textContent);
  if (!/Contact centre/.test(t) || !/1800 000 000/.test(t) || !/#contact/.test(t)) throw new Error(t);
  await page.hover('.rich .wikilink >> text=Rates › Single');
  await until(() => /Rates › Single/.test(document.querySelector('#hover-card').textContent));
  await page.screenshot({ path: shots + '/e10-hover.png' });
  await page.mouse.move(5, 5);
  await page.mouse.down(); await page.mouse.up();
});

// ---------------------------------------------------------------- 3, 6: context menu, formatting, refactoring
await step('context menu formats the selection', async () => {
  await write('Format.md', 'make this bold\n');
  await open('Format.md');
  await ev(() => { const r = __sakTest.rich(); r.editor.commands.setTextSelection({ from: 6, to: 10 }); r.focus(); });
  await page.click('.ProseMirror p', { button: 'right', position: { x: 50, y: 8 } });
  await until(() => !document.querySelector('#ctx-menu').hidden);
  await page.screenshot({ path: shots + '/e03-context-menu.png' });
  await menuClick('Format', 'Bold');
  await page.waitForTimeout(900);
  const md = await ev(() => __sakTest.docText());
  if (!md.includes('**this**')) throw new Error(md);
});
await step('extract a section to its own note (and update links)', async () => {
  await write('Links to rates.md', 'See [[JobSeeker#Rates]] and [[JobSeeker#Couples]].\n');
  await open('Payments/JobSeeker.md');
  await page.click('.ProseMirror p >> text=The single rate.', { button: 'right' });
  await menuClick('Refactor', 'Extract “Rates” to a new note');
  await until(() => __sak.index.notes.has('Payments/Rates.md'));
  const n = await read('Payments/Rates.md');
  if (!/The single rate\.\n\n## Couples\n\nCouples get less each\./.test(n)) throw new Error('new note: ' + n);
  const j = await ev(() => __sakTest.docText());
  if (!/## Rates\n\n\[\[Rates 2\]\]|## Rates\n\n\[\[Rates\]\]/.test(j) && !j.includes('[[Rates')) throw new Error('source: ' + j);
  if (j.includes('Couples get less')) throw new Error('section still in source');
  await page.waitForTimeout(300);
  const l = await read('Links to rates.md');
  if (!/\[\[Rates( 2)?\]\]/.test(l) || !/\[\[Rates( 2)?#Couples\]\]/.test(l)) throw new Error('links: ' + l);
});
await step('merge a linked note into this one', async () => {
  await write('Hub.md', '# Hub\n\nIntro.\n\n- [[Contact centre]]\n\nEnd.\n');
  await write('Elsewhere.md', 'Ring [[Contact centre]].\n');
  await open('Hub.md');
  await page.click('.rich .wikilink >> text=Contact centre', { button: 'right' });
  await menuClick('Refactor', 'Merge “Contact centre” into this note');
  await until(() => !__sak.index.notes.has('Contact centre.md'));
  const t = await ev(() => __sakTest.docText());
  if (!/## Contact centre\n\nCall the made-up line/.test(t)) throw new Error('merged: ' + t);
  if (!/aliases:\n\s+- Contact centre/.test(t) || !/tags:\n\s+- contact/.test(t)) throw new Error('front matter: ' + t);
  const e = await read('Elsewhere.md');
  if (!e.includes('[[Hub#Contact centre|Contact centre]]')) throw new Error('relink: ' + e);
  await page.waitForTimeout(500);
  // the merged-away note is in the Trash (recoverable)
  const trashed = await ev(async () => (await __sak.vault.listTrash()).length);
  if (!trashed) throw new Error('not in trash');
});

// ---------------------------------------------------------------- 5: popup windows
await step('middle-click opens a note in a popup window without sidebars', async () => {
  await open('Payments/JobSeeker.md');
  const [pop] = await Promise.all([ctx.waitForEvent('page'), page.click('.rich .wikilink >> nth=0', { button: 'middle' })]);
  watch(pop);
  await pop.waitForFunction(() => window.__sak?.current?.path, null, { timeout: 15000 });
  const r = await pop.evaluate(() => ({ path: __sak.current.path, popup: document.documentElement.classList.contains('popup'), side: getComputedStyle(document.querySelector('.sidebar')).display, insp: getComputedStyle(document.querySelector('.inspector')).display }));
  if (r.path !== 'Rates.md' || !r.popup || r.side !== 'none' || r.insp !== 'none') throw new Error(JSON.stringify(r));
  await pop.setViewportSize({ width: 760, height: 700 });
  await pop.screenshot({ path: shots + '/e05-popup.png' });
  await pop.close();
});

// ---------------------------------------------------------------- 8: folder notes
await step('folder notes: hidden in the list, opened by the folder', async () => {
  await ev(() => { __sak.openDirs.add('Payments'); });
  await ev(() => __sakTest.scan());
  await ev(() => document.querySelector('#tree') && null);
  await open('Rates.md');
  const listed = await ev(() => !!document.querySelector('#tree .tree-item[data-path="Payments/Payments.md"]'));
  if (listed) throw new Error('folder note listed separately');
  await page.click('#tree .tree-item.dir[data-path="Payments"] .name');
  await until(() => __sak.current?.path === 'Payments/Payments.md');
  if (!(await ev(() => document.querySelector('#tree .tree-item.dir[data-path="Payments"]').classList.contains('active')))) throw new Error('folder not highlighted');
  // remove, then add again from the context menu
  await page.click('#tree .tree-item.dir[data-path="Payments"] .name', { button: 'right' });
  await menuClick('Delete folder note');
  await until(() => !__sak.index.notes.has('Payments/Payments.md') && !document.querySelector('#tree .tree-item.dir[data-path="Payments"]').dataset.note);
  await page.click('#tree .tree-item.dir[data-path="Payments"] .name', { button: 'right' });
  await menuClick('Add folder note');
  await until(() => __sak.current?.path === 'Payments/Payments.md');
  // renaming the note renames its folder, and the other way round
  await ev(() => __sakTest.renameCurrent('Allowances'));
  await until(() => __sak.index.notes.has('Allowances/Allowances.md') && !__sak.files.has('Payments/Payments.md'));
  await ev(() => __sakTest.renameFolder('Allowances', 'Benefits'));
  await until(() => __sak.index.notes.has('Benefits/Benefits.md'));
  await page.screenshot({ path: shots + '/e08-folder-note.png' });
  // unlink: the hidden note appears, being renamed; Enter without a change explains folder notes
  await page.click('#tree .tree-item.dir[data-path="Benefits"] .name', { button: 'right' });
  await menuClick('Unlink folder note…');
  await until(() => !!document.querySelector('#tree .tree-item.unlinking input.rename'));
  if ((await ev(() => document.querySelector('#tree .tree-item.unlinking input.rename').value)) !== 'Benefits') throw new Error('rename value');
  await page.keyboard.press('Enter');
  await until(() => [...document.querySelectorAll('.toast')].some((t) => /folder’s note because it has the same name/.test(t.textContent)));
  if (!(await ev(() => __sak.index.notes.has('Benefits/Benefits.md')))) throw new Error('note moved');
  await page.click('#tree .tree-item.dir[data-path="Benefits"] .name', { button: 'right' });
  await menuClick('Unlink folder note…');
  await until(() => !!document.querySelector('#tree .tree-item.unlinking input.rename'));
  await page.fill('#tree .tree-item.unlinking input.rename', 'Benefits overview');
  await page.keyboard.press('Enter');
  await until(() => __sak.index.notes.has('Benefits/Benefits overview.md') && !document.querySelector('#tree .tree-item.dir[data-path="Benefits"]').dataset.note);
  // make it the folder note again for later steps
  await open('Benefits/Benefits overview.md');
  await ev(() => __sakTest.renameCurrent('Benefits'));
  await until(() => !!document.querySelector('#tree .tree-item.dir[data-path="Benefits"]')?.dataset.note);
});

// ---------------------------------------------------------------- 9: slow file system
await step('a busy file system: saves and renames are retried, nothing duplicated', async () => {
  await write('Slow.md', 'one\n');
  await open('Slow.md');
  await ev(() => {
    // the next 3 writes and 2 renames fail as if a sync client had the file locked
    const W = FileSystemFileHandle.prototype.createWritable;
    let fails = 3;
    FileSystemFileHandle.prototype.createWritable = function (...a) { if (fails-- > 0) return Promise.reject(new DOMException('locked', 'NoModificationAllowedError')); return W.apply(this, a); };
    const M = FileSystemHandle.prototype.move;
    let mf = 2;
    FileSystemHandle.prototype.move = function (...a) { if (mf-- > 0) return Promise.reject(new DOMException('busy', 'InvalidStateError')); return M.apply(this, a); };
    window.__restoreFs = () => { FileSystemFileHandle.prototype.createWritable = W; FileSystemHandle.prototype.move = M; };
  });
  await ev(() => __sakTest.replaceDoc('one two\n'));
  await ev(() => __sakTest.saveNow());
  if ((await read('Slow.md')) !== 'one two\n') throw new Error('not saved: ' + (await read('Slow.md')));
  await ev(() => __sakTest.renameCurrent('Slow renamed'));
  await until(() => __sak.current?.path === 'Slow renamed.md');
  const files = await ev(() => [...__sak.files.keys()].filter((p) => /^Slow/.test(p)));
  if (files.join() !== 'Slow renamed.md') throw new Error('files: ' + files);
  const toasts = await ev(() => [...document.querySelectorAll('.toast.bad')].map((t) => t.textContent));
  if (toasts.length) throw new Error('error shown: ' + toasts);
  await ev(() => __restoreFs());
});
await step('a file system that is slow to show our writes causes no false conflicts', async () => {
  await write('Lag.md', 'v1\n');
  await open('Lag.md');
  await ev(() => {
    // reads keep returning the previous contents for a second after each write
    const G = FileSystemFileHandle.prototype.getFile, W = FileSystemFileHandle.prototype.createWritable;
    const old = new Map();
    FileSystemFileHandle.prototype.createWritable = async function (...a) { if (this.name === 'Lag.md') { const f = await G.call(this); old.set(this.name, { file: new File([await f.text()], f.name, { lastModified: f.lastModified }), until: Date.now() + 1000 }); } return W.apply(this, a); };
    FileSystemFileHandle.prototype.getFile = async function () { const o = old.get(this.name); if (o && Date.now() < o.until) return o.file; return G.call(this); };
    window.__restoreFs = () => { FileSystemFileHandle.prototype.getFile = G; FileSystemFileHandle.prototype.createWritable = W; };
  });
  for (const t of ['v2\n', 'v3\n', 'v4\n']) { await ev((t) => __sakTest.replaceDoc(t), t); await ev(() => __sakTest.saveNow()); }
  await page.waitForTimeout(1200);
  await ev(() => __sakTest.scan());
  await ev(() => __restoreFs());
  const files = await ev(() => [...__sak.files.keys()].filter((p) => /^Lag/.test(p)));
  if (files.join() !== 'Lag.md') throw new Error('files: ' + files);
  if ((await read('Lag.md')) !== 'v4\n') throw new Error('content: ' + (await read('Lag.md')));
  if ((await ev(() => __sakTest.docText())) !== 'v4\n') throw new Error('editor reverted');
});

// ---------------------------------------------------------------- 15: find & replace
await step('find and replace in WYSIWYG', async () => {
  await write('Find.md', 'apple pie, Apple tart and pineapple.\n\n- apple\n');
  await open('Find.md');
  await page.keyboard.press('Control+f');
  await page.keyboard.type('apple');
  await until(() => document.querySelector('#find-count').textContent === '1 of 4');
  await page.click('[data-opt="wholeWord"]');
  await until(() => / of 3$/.test(document.querySelector('#find-count').textContent));
  await page.click('[data-opt="caseSensitive"]');
  await until(() => / of 2$/.test(document.querySelector('#find-count').textContent));
  await page.screenshot({ path: shots + '/e15-find.png' });
  await page.keyboard.press('Control+h');
  await page.fill('#find-r', 'pear');
  await page.click('#find-all');
  await page.waitForTimeout(900);
  const md = await ev(() => __sakTest.docText());
  if (md !== 'pear pie, Apple tart and pineapple.\n\n- pear\n') throw new Error(JSON.stringify(md));
  await page.keyboard.press('Escape');
});
await step('find and replace across all notes, with undo', async () => {
  await write('G1.md', 'The made-up line is 1800 000 000.\n');
  await write('G2.md', '---\nnote: 1800 000 000\n---\nPhone 1800 000 000 or 1800 000 000.\n');
  await ev(() => __sakTest.openGlobalReplace('1800 000 000', '1800 111 111'));
  await until(() => /Replace \d+ in \d+ notes/.test(document.querySelector('#gr-go').textContent));
  await page.screenshot({ path: shots + '/e15-global-replace.png' });
  // untick the second match in G2
  await ev(() => { const g = [...document.querySelectorAll('.gr-group')].find((x) => x.textContent.includes('G2')); g.querySelectorAll('.gr-hit input')[1].click(); });
  await page.click('#gr-go');
  await page.waitForTimeout(500);
  if ((await read('G1.md')) !== 'The made-up line is 1800 111 111.\n') throw new Error(await read('G1.md'));
  if ((await read('G2.md')) !== '---\nnote: 1800 000 000\n---\nPhone 1800 111 111 or 1800 000 000.\n') throw new Error(await read('G2.md'));
  await page.locator('.toast:has-text("Replaced") button:text-is("Undo")').last().click();
  await page.waitForTimeout(500);
  if ((await read('G1.md')) !== 'The made-up line is 1800 000 000.\n') throw new Error('undo: ' + (await read('G1.md')));
});

// ---------------------------------------------------------------- 13: clipping (bookmarklet)
await step('Clip to SAK bookmarklet copies clean Markdown; pasting it fills a new note', async () => {
  articleHtml = `<html><head><title>Made-up guide</title><style>p{color:red}</style></head><body>
    <nav><a href="/">Home</a> <a href="/a">About</a></nav>
    <div class="cookie-banner">We use cookies <button>OK</button></div>
    <div style="display:none">Hidden promo</div>
    <article><h1>Made-up guide</h1>
      <p><span style="font-family:Arial;color:#333"><font size="3">How to <b>update</b> an <u>address</u>.</font></span></p>
      <h2><strong>Steps</strong></h2>
      <ul><li><span>Open the <a href="https://example.com/x?utm_source=mail&amp;id=4">online account</a></span></li><li>Choose&nbsp;&nbsp;details</li></ul>
      <p><img src="https://example.com/tracker.gif"></p>
      <div class="share-buttons"><a href="#">Share</a></div>
      <table><tr><td><table><tr><td>Layout cell</td></tr></table></td></tr></table>
      <p>&nbsp;</p>
    </article>
    <aside>Related links</aside><footer>Footer stuff</footer></body></html>`;
  await ev(() => __sakTest.openSettings('clipper'));
  const href = await ev(() => document.querySelector('#set-clipper').getAttribute('href'));
  if (!href.startsWith('javascript:') || /__CLIPPER__/.test(href)) throw new Error('no bookmarklet');
  await page.screenshot({ path: shots + '/e13-clipper-setting.png' });
  await ev(() => document.querySelector('#settings-dialog').close());
  const tab = await ctx.newPage();
  await tab.goto(webUrl.replace('/page', '/article'));
  await tab.evaluate(() => { window.__copied = null; navigator.clipboard.writeText = async (t) => { window.__copied = t; }; });
  await tab.evaluate(decodeURIComponent(href.slice('javascript:'.length)));
  await tab.waitForFunction(() => window.__copied);
  const md = await tab.evaluate(() => window.__copied);
  await tab.close();
  const bad = ['Home', 'cookies', 'Hidden promo', 'Share', 'Related', 'Footer', 'utm_source', 'tracker', '<', 'font', 'color'].filter((x) => md.includes(x));
  if (bad.length) throw new Error('kept: ' + bad + '\n' + md);
  for (const want of ['source: "http://127.0.0.1', 'imported: 20', '# Made-up guide', 'How to **update** an address.', '## Steps', '- Open the [online account](https://example.com/x?id=4)', 'Layout cell']) if (!md.includes(want)) throw new Error('missing ' + want + ':\n' + md);
  // paste into a new note: title, front matter and body fill in
  await ev(() => __sakTest.newNote('', 'Untitled', ''));
  await page.click('.ProseMirror');
  await ev((md) => { const dt = new DataTransfer(); dt.setData('text/plain', md); document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, md);
  await until(() => __sak.current?.path === 'Made-up guide.md');
  const t = await read('Made-up guide.md');
  if (!/^---\n[\s\S]*source: http:\/\/127\.0\.0\.1[\s\S]*imported[\s\S]*---\n/.test(t) || !/How to \*\*update\*\* an address\./.test(t) || /^# Made-up guide/m.test(t)) throw new Error('note: ' + t);
  // pasted Markdown text is formatted in WYSIWYG
  await ev(() => __sakTest.replaceDoc('x\n'));
  await ev(() => { const dt = new DataTransfer(); dt.setData('text/plain', '## Plain md\n\n- one **bold**\n- two\n'); document.querySelector('.ProseMirror').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
  if (!(await ev(() => !!document.querySelector('.ProseMirror h2') && !!document.querySelector('.ProseMirror li strong')))) throw new Error('markdown paste not formatted');
  if (await ev(() => !!document.querySelector('#btn-clip, #clip-dialog'))) throw new Error('old Clip still there');
});

await step('missing pages lists links to notes that don’t exist', async () => {
  await write('Gap A.md', 'See [[Nowhere note]] and [[Nowhere note#Part]] and [[Welcome]].\n');
  await write('Gap B.md', 'Also [[nowhere note]], ![[missing.png]] and {{Phantom#Row}}.\n');
  const list = await ev(() => __sakTest.missingPages().map((m) => `${m.name}:${m.refs.length}`));
  if (list[0] !== 'Nowhere note:3' || !list.includes('Phantom:1') || list.some((x) => /missing\.png|Welcome/.test(x))) throw new Error(list.join());
  await page.keyboard.press('Control+/');
  await page.keyboard.type('missing pages');
  await page.keyboard.press('Enter');
  await until(() => document.querySelector('#list-dialog').open && /Missing pages/.test(document.querySelector('#list-title').textContent));
  await page.screenshot({ path: shots + '/e20-missing.png' });
  await page.locator('#list-body .lrow:has-text("Nowhere note") button:text-is("Create")').click();
  await until(() => __sak.current?.path === 'Nowhere note.md');
  if ((await ev(() => __sakTest.missingPages().map((m) => m.name))).includes('Nowhere note')) throw new Error('still missing');
});

// ---------------------------------------------------------------- 14: columns
await step('column view: links open to the right, click a column to edit it', async () => {
  await ev(() => __sakTest.setPref('liveExternal', true));
  await open('Payments/JobSeeker.md').catch(() => {});
  await open('Benefits/JobSeeker.md');
  await page.click('#btn-columns');
  await until(() => document.querySelectorAll('#columns .col').length === 1);
  await page.click('.rich .wikilink >> text=Rates › Single');
  await until(() => document.querySelectorAll('#columns .col').length === 2);
  if ((await cur()) !== 'Benefits/JobSeeker.md') throw new Error('editor moved');
  const pv = await ev(() => document.querySelector('#columns .col:nth-child(2) .col-preview').textContent);
  if (!/Made-up numbers/.test(pv)) throw new Error(pv);
  // a link in the preview opens a third column; clicking the second edits it
  await write('Rates.md', '# Rates\n\nMade-up numbers. See [[Web links]].\n\n## Single\n\n| Situation | Fortnightly | Hours |\n| --- | --- | --- |\n| Single | $100.00 | 38 hours |\n| Couple | $90.00 | 38 hours |\n\n^rates\n');
  await page.click('#columns .col:nth-child(2) .col-preview a >> text=Web links');
  await until(() => document.querySelectorAll('#columns .col').length === 3);
  await page.click('#columns .col:nth-child(3) .col-preview .col-title-text');
  await until(() => __sak.current?.path === 'Web links.md');
  if (!(await ev(() => document.querySelector('#columns .col:nth-child(3)').contains(document.querySelector('#pane-edit'))))) throw new Error('editor not in column 3');
  await page.screenshot({ path: shots + '/e14-columns.png' });
  // web links open in the browser, not in a column
  await ev(() => { window.__opened = []; window.__realOpen ||= window.open; window.open = (u) => { window.__opened.push(u); return {}; }; });
  await page.click('.ProseMirror a >> text=web link');
  await page.waitForTimeout(200);
  await ev(() => { window.open = window.__realOpen; });
  if ((await ev(() => __opened.length)) !== 1 || (await ev(() => document.querySelectorAll('#columns iframe').length))) throw new Error('web link not sent to browser');
  await page.click('#btn-columns');
  await until(() => !document.querySelector('#columns') && !document.querySelector('#doc').hidden);
});

// ---------------------------------------------------------------- 18, 12, 16, 17: settings, help, chrome
await step('settings dialog changes this computer and this folder', async () => {
  await page.keyboard.press('Control+,');
  await until(() => document.querySelector('#settings-dialog').open);
  await page.click('.set-tabs [data-tab="general"]');
  await page.screenshot({ path: shots + '/e18-settings.png' });
  await page.click('.set-tabs [data-tab="appearance"]');
  await page.fill('#set-font', '19');
  await page.locator('#set-font').dispatchEvent('change');
  if ((await ev(() => getComputedStyle(document.querySelector('.ProseMirror')).fontSize)) !== '19px') throw new Error('font size');
  await page.click('.set-tabs [data-tab="folder"]');
  await page.click('#set-autolink');
  await page.waitForTimeout(300);
  const s = JSON.parse(await ev(async () => (await (await __sak.vault.readMeta('settings.json')).text())));
  if (s.autolinkOnSave !== true) throw new Error('vault setting: ' + JSON.stringify(s));
  await page.click('#set-autolink');
  const gone = await ev(() => ['#set-mode', '#set-view', '#set-live', '#set-daily', '#set-attach', '#set-vocab', '#set-template'].filter((x) => document.querySelector(x)));
  if (gone.length) throw new Error('still in settings: ' + gone);
  await page.keyboard.press('Escape');
});
await step('help describes vocabulary, data tables and calculations', async () => {
  await page.keyboard.press('F1');
  const t = await ev(() => document.querySelector('#help-dialog').textContent);
  for (const w of ['Edit vocabulary', 'JobSeeker Payment = JSP', 'Insert a data table', '{{Payment rates#Single}}', '{{= 3ft * 4ft}}', '{{$rate = $150/hr}}', '```calc', '[!question]']) if (!t.includes(w)) throw new Error('help missing ' + w);
  await page.screenshot({ path: shots + '/e12-help.png' });
  await page.keyboard.press('Escape');
});
await step('vault chevron is vertically centred; palette icon is a terminal', async () => {
  const d = await ev(() => { const b = document.querySelector('#vault-name').getBoundingClientRect(); const s = getComputedStyle(document.querySelector('#vault-name'), '::after'); return { display: getComputedStyle(document.querySelector('#vault-name')).display, h: s.height, mask: s.webkitMaskImage || s.maskImage, bh: b.height }; });
  if (!/flex/.test(d.display) || !/svg/.test(d.mask)) throw new Error(JSON.stringify(d));
  await page.locator('.side-head').screenshot({ path: shots + '/e16-chevron.png' });
  await page.locator('.topbar').screenshot({ path: shots + '/e17-topbar.png' });
});

// ---------------------------------------------------------------- calculations
await step('calculations: inline results, equations, variables, tables, inputs, calc blocks', async () => {
  await open('Calc.md');
  await page.waitForTimeout(200);
  const outs = await ev(() => [...document.querySelectorAll('.rich .calc-out')].map((x) => x.textContent));
  const want = ['12 ft^2', '2 * (3 ft + 4 ft) = 14 ft', '$150.00/hr', '$6,000.00', '$200.00', '{{Rates#Couple > Fortnightly}} * 26 = $2,340.00', '$income', '52', '$296,400.00'];
  if (JSON.stringify(outs) !== JSON.stringify(want)) throw new Error(JSON.stringify(outs));
  await page.screenshot({ path: shots + '/e19-calc.png' });
  // a table change updates the result
  await write('Rates.md', (await read('Rates.md')).replace('$100.00', '$110.00'));
  await ev(() => __sakTest.rich().refreshEmbeds());
  await until(() => [...document.querySelectorAll('.rich .calc-out')].some((x) => x.textContent === '$220.00'));
  // clicking a result shows the source for editing
  await page.click('.rich .calc-result >> text=12 ft^2');
  await until(() => [...document.querySelectorAll('.rich .sak-expr')].some((c) => c.textContent === '= 3ft * 4ft' && getComputedStyle(c).display !== 'none'));
  // typing a value closes it into a live result, and the file keeps the plain syntax
  await page.keyboard.press('End');
  await page.keyboard.type(' and {{= 2 * 3}}');
  await page.keyboard.press('ArrowDown');
  await until(() => [...document.querySelectorAll('.rich .calc-out')].some((x) => x.textContent === '6'));
  await until(async () => /Area \{\{= 3ft \* 4ft\}\} here\. and \{\{= 2 \* 3\}\}/.test(await __sak.vault.readTextOrNull('Calc.md')), null, 6000);
  const saved = await read('Calc.md');
  for (const w of ['{{$rate = $150/hr}}', '{{= {{Rates#Single}} * 2}}', '{{$income = ?}}', '`{{= 1}}`']) if (!saved.includes(w)) throw new Error('saved file lost ' + w + '\n' + saved);
  // code mode shows the source with results beside it
  await ev(() => __sakTest.setMode('code'));
  await until(() => [...document.querySelectorAll('.cm-content .calc-out')].some((x) => x.textContent === '= 12 ft^2'));
  await ev(() => __sakTest.setMode('rich'));
});

await step('update rates from a saved Guide page: preview changes, keep own text, undo', async () => {
  // a made-up page shaped like a DSS Guide rates page (figures are not real)
  const pg = (single, couple) => `<!-- saved from url=(0040)https://example.test/guide/5/1/8/20 -->
<html><head><title>5.1.8.20 Example benefit rates | Example Guide</title></head><body>
<nav>Menu</nav><main><h1>5.1.8.20 Example benefit rates</h1><p>Rates as at 20 September 2026.</p>
<h2>Maximum basic rates</h2><table><thead><tr><th>Family situation</th><th>Per fortnight</th></tr></thead>
<tbody><tr><td>Single, no children</td><td>${single}</td></tr><tr><td rowspan="2">Partnered</td><td>${couple}</td></tr></tbody></table>
<h2>Contacts</h2><table><tr><td>Phone</td><td>Ask the team</td></tr></table></main></body></html>`;
  const plan = (html) => ev(async (html) => {
    __sakTest.openRates();
    const page = await __sakTest.readRatesFile(new File([html], 'Example benefit rates.html', { type: 'text/html' }));
    await __sakTest.planRates([page]);
    return document.querySelector('#rates-preview').innerText;
  }, html);
  const pv1 = await plan(pg('$100.00', '$90.00'));
  if (!/New note/.test(pv1) || !/Rates\/5\.1\.8\.20 Example benefit rates\.md/.test(pv1) || !/2026-09-20/.test(pv1)) throw new Error('preview 1: ' + pv1);
  await page.click('#rates-go');
  const p = 'Rates/5.1.8.20 Example benefit rates.md';
  await until((p) => __sak.index.notes.has(p), p);
  let t = await read(p);
  if (!/\| Single, no children \| \$100\.00 \|/.test(t) || !/\^maximum-basic-rates/.test(t) || /Ask the team/.test(t)) throw new Error('note 1: ' + t);
  if ((await ev(() => __sakTest.resolveValue('5.1.8.20 Example benefit rates#Single, no children > Per fortnight')?.value)) !== '$100.00') throw new Error('ref');
  // own text survives an update; the preview lists what changed
  await ev(async (p) => { await __sak.vault.editNote(p, (x) => x + '\nMy own tip.\n'); await __sakTest.scan(); }, p);
  const pv2 = await plan(pg('$105.50', '$90.00'));
  if (!/Update/.test(pv2) || !/Single, no children › Per fortnight\s*\$100\.00\s*→\s*\$105\.50/.test(pv2) || !/1 figure unchanged/.test(pv2)) throw new Error('preview 2: ' + pv2);
  await page.screenshot({ path: shots + '/e19-rates.png' });
  await page.click('#rates-go');
  await until((p) => /\$105\.50/.test(__sak.index.text.get(p) || ''), p);
  t = await read(p);
  if (!/My own tip\./.test(t)) throw new Error('own text lost');
  if ((t.match(/sak:begin rates/g) || []).length !== 1) throw new Error('block duplicated');
  await page.locator('.toast:has-text("rates note") button:text-is("Undo")').last().click();
  await until((p) => /\$100\.00/.test(__sak.index.text.get(p) || ''), p);
});

await step('update rates from the Word version of the payments guide: one note per payment', async () => {
  // shaped like "A guide to Australian Government payments"; all figures made up
  const pay = (name, single) => [{ h1: name }, { p: 'Who can get it and what it pays.' }, { h3: 'Maximum rates' }, { table: [['Situation', 'Per fortnight'], ['Single, no children', single], ['Partnered (each)', '$80.00']] }];
  const blocks = [{ h1: 'A guide to Australian Government payments' }, { p: 'Payment rates from 20 September 2026 to 31 December 2026.' },
    ...pay('Example Seeker Payment', '$100.00'), ...pay('Example Pension', '$200.00'), ...pay('Example Allowance', '$50.00'),
    { h1: 'Contacts' }, { table: [['Line', 'Number'], ['Example line', 'Call us']] }, { h1: 'Glossary' }, { p: 'Words.' }, { h1: 'Index' }];
  const bytes = [...makeDocx(blocks)];
  const pv = await ev(async (bytes) => {
    __sakTest.openRates();
    const pages = await __sakTest.readRatesFile(new File([new Uint8Array(bytes)], 'co029-2609.docx'));
    await __sakTest.planRates(pages);
    return [pages.map((p) => p.title), document.querySelector('#rates-preview').innerText];
  }, bytes);
  if (pv[0].join() !== 'Example Seeker Payment,Example Pension,Example Allowance') throw new Error('sections: ' + pv[0]);
  if (!/2026-09-20/.test(pv[1])) throw new Error('as-at date: ' + pv[1]);
  await page.click('#rates-go');
  await until(() => __sak.index.notes.has('Rates/Example Pension.md'));
  const t = await read('Rates/Example Pension.md');
  if (!/\| Single, no children \| \$200\.00 \|/.test(t) || !/^source: .*guide-to-australian-government-payments#example-pension/m.test(t) || /Imported from|Your own notes go here/.test(t)) throw new Error('note: ' + t);
  // a second import updates the same notes rather than making new ones
  const pv2 = await ev(async (bytes) => { __sakTest.openRates(); const pages = await __sakTest.readRatesFile(new File([new Uint8Array(bytes)], 'co029-2612.docx')); await __sakTest.planRates(pages); return document.querySelector('#rates-preview').innerText; }, bytes);
  if (/New note/.test(pv2) || !/No figures changed/.test(pv2)) throw new Error('second import: ' + pv2);
  await page.keyboard.press('Escape');
});

await step('layout: sidebar hide/show, footer icons, top bar order, full-width find bar', async () => {
  const vis = (sel) => ev((sel) => { const e = document.querySelector(sel); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'; }, sel);
  if (await vis('#btn-toggle-side')) throw new Error('show-sidebar button visible while sidebar is open');
  if (!(await ev(() => document.querySelector('#sidebar').contains(document.querySelector('#btn-hide-side'))))) throw new Error('hide button not in sidebar');
  await page.click('#btn-hide-side');
  await page.waitForTimeout(350);
  if ((await ev(() => document.querySelector('#sidebar').getBoundingClientRect().right)) > 1) throw new Error('sidebar not hidden');
  if (!(await vis('#btn-toggle-side'))) throw new Error('show button missing');
  await page.screenshot({ path: shots + '/e21-sidebar-hidden.png' });
  await page.click('#btn-toggle-side');
  await page.waitForTimeout(350);
  if ((await ev(() => document.querySelector('#sidebar').getBoundingClientRect().left)) < 0) throw new Error('sidebar not shown');
  // nothing in the sidebar sticks out past its edge
  const over = await ev(() => { const sb = document.querySelector('#sidebar').getBoundingClientRect(); return [...document.querySelectorAll('#sidebar .side-head, #sidebar .side-search, #sidebar #side-tabs, #sidebar .side-body, #sidebar .side-foot')].filter((e) => e.getBoundingClientRect().right > sb.right + 0.5).map((e) => e.className || e.id); });
  if (over.length) throw new Error('overflowing: ' + over);
  // info panel
  await page.click('#btn-hide-right');
  await page.waitForTimeout(350);
  if (!(await vis('#btn-toggle-right'))) throw new Error('show info button missing');
  await page.click('#btn-toggle-right');
  await page.waitForTimeout(350);
  if (await vis('#btn-toggle-right')) throw new Error('show info button still visible');
  // footer: icons only, palette there, all visible at the narrowest sidebar
  await ev(() => document.documentElement.style.setProperty('--side-w', '236px'));
  await page.waitForTimeout(300);
  const foot = await ev(() => { const f = document.querySelector('.side-foot').getBoundingClientRect(); return [...document.querySelectorAll('.side-foot button')].map((b) => { const r = b.getBoundingClientRect(); return { id: b.id, text: b.textContent.trim(), inside: r.left >= f.left - 0.5 && r.right <= f.right + 0.5 && r.width > 0 }; }); });
  if (!foot.some((b) => b.id === 'btn-palette')) throw new Error('palette not in footer');
  if (foot.some((b) => !b.inside || b.text)) throw new Error('footer: ' + JSON.stringify(foot));
  await ev(() => document.documentElement.style.removeProperty('--side-w'));
  // top bar: columns button left of back/forward
  const order = await ev(() => [...document.querySelectorAll('.topbar button')].map((b) => b.id).filter(Boolean));
  if (order.indexOf('btn-columns') > order.indexOf('btn-back')) throw new Error('order ' + order);
  // find bar is as wide as the pane
  await page.keyboard.press('Control+f');
  const w = await ev(() => [document.querySelector('#find-q').closest('.fb-row').getBoundingClientRect().width, document.querySelector('#find-bar').getBoundingClientRect().width]);
  if (w[0] < w[1] - 40) throw new Error('find bar ' + w);
  await page.keyboard.press('Escape');
  if (await ev(() => !!document.querySelector('#empty-daily') || [...document.querySelectorAll('#help-dialog *')].some((e) => /journal/i.test(e.textContent) && !e.children.length))) throw new Error('journal still there');
});

await step('WYSIWYG formatting toolbar and table editing', async () => {
  await write('Toolbar.md', 'Some words here\n');
  await open('Toolbar.md');
  if (!(await ev(() => !document.querySelector('#fmt-bar').hidden))) throw new Error('toolbar hidden');
  await ev(() => __sakTest.rich().editor.commands.setTextSelection({ from: 1, to: 5 }));
  await page.click('#fmt-bar [data-cmd="bold"]');
  await until(() => document.querySelector('#fmt-bar [data-cmd="bold"]').classList.contains('on'));
  await page.selectOption('#fmt-style', 'h2');
  await page.waitForTimeout(100);
  let md = await ev(() => __sakTest.docText());
  if (!/^## \*\*Some\*\* words here/m.test(md)) throw new Error(md);
  // insert a table, edit it
  await ev(() => __sakTest.rich().editor.commands.focus('end'));
  await page.click('#fmt-bar [data-cmd="table"]');
  await until(() => !document.querySelector('#fmt-table').hidden);
  await page.keyboard.type('Situation');
  await page.keyboard.press('Tab'); await page.keyboard.type('Rate');
  await page.click('#fmt-bar [data-cmd="colRight"]');
  await page.click('#fmt-bar [data-cmd="rowBelow"]');
  await page.screenshot({ path: shots + '/e22-toolbar-table.png' });
  md = await ev(() => __sakTest.docText());
  const head = md.split('\n').find((l) => l.includes('Situation'));
  if (!head || (head.match(/\|/g) || []).length !== 5) throw new Error('header: ' + head + '\n' + md);
  await page.click('#fmt-bar [data-cmd="delCol"]');
  await page.click('#fmt-bar [data-cmd="delTable"]');
  await until(() => !/Situation/.test(__sakTest.docText()));
  await until(() => document.querySelector('#fmt-table').hidden);
  await ev(() => __sakTest.setMode('code'));
  if (!(await ev(() => document.querySelector('#fmt-bar').hidden))) throw new Error('toolbar in code mode');
  await ev(() => __sakTest.setMode('rich'));
});

await step('attachments folders are hidden; unused ones can be cleaned up with undo', async () => {
  await ev(async () => {
    const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    await __sak.vault.write('Pics/attachments/used.png', png);
    await __sak.vault.write('Pics/attachments/unused.png', png);
    await __sak.vault.write('Pics/Uses image.md', '![[used.png]]\n');
    __sak.openDirs.add('Pics');
    await __sakTest.scan();
  });
  await page.waitForTimeout(200);
  if (await ev(() => !!document.querySelector('#tree .tree-item.dir[data-path="Pics/attachments"]'))) throw new Error('attachments folder shown');
  const orphans = await ev(() => __sakTest.orphanAttachments().map((o) => o.path));
  if (orphans.join() !== 'Pics/attachments/unused.png') throw new Error('orphans: ' + orphans);
  await ev(() => __sakTest.openSettings('folder'));
  await page.click('#set-orphans');
  await until(() => /Unused attachments \(1/.test(document.querySelector('#list-title').textContent));
  await page.screenshot({ path: shots + '/e23-orphans.png' });
  await page.click('#orphans-go');
  await until(() => !__sak.files.has('Pics/attachments/unused.png'));
  if (!(await ev(() => __sak.files.has('Pics/attachments/used.png')))) throw new Error('used file removed');
  await page.locator('.toast:has-text("unused attachment") button:text-is("Undo")').last().click();
  await until(() => __sak.files.has('Pics/attachments/unused.png'));
});

await step('search opens a result at the matching passage, highlighted', async () => {
  const filler = Array.from({ length: 60 }, (_, i) => `Filler paragraph ${i} about unrelated matters.`).join('\n\n');
  await write('Deep.md', `# Deep\n\n${filler}\n\nThe zebracrossing procedure is explained here.\n`);
  await page.keyboard.press('Control+Shift+f');
  await page.fill('#search-input', 'zebracrossing');
  await until(() => [...document.querySelectorAll('#search-results .result')].some((r) => r.dataset.path === 'Deep.md'));
  await page.click('#search-results .result[data-path="Deep.md"]');
  await until(() => __sak.current?.path === 'Deep.md' && !!document.querySelector('#pane-edit.search-flash .find-cur'));
  await page.waitForTimeout(400);
  const vis = await ev(() => { const r = document.querySelector('.find-cur').getBoundingClientRect(); const p = document.querySelector('#pane-edit').getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom; });
  if (!vis) throw new Error('match not scrolled into view');
  if ((await ev(() => document.querySelector('.find-cur').textContent.toLowerCase())) !== 'zebracrossing') throw new Error('wrong match');
  await page.screenshot({ path: shots + '/e24-search-jump.png' });
  // typing clears the highlight
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await until(() => !document.querySelector('.find-hit') && !document.querySelector('#pane-edit.search-flash'));
});

await step('start screen shows pinned and recent notes', async () => {
  await ev(() => __sakTest.togglePin('Calc.md'));
  await open('Toolbar.md');
  await ev(() => __sakTest.showEmpty());
  const lists = await ev(() => ({ pinned: [...document.querySelectorAll('#home-pinned-list .home-item')].map((x) => x.dataset.path), recent: [...document.querySelectorAll('#home-recent-list .home-item')].map((x) => x.dataset.path) }));
  if (lists.pinned.join() !== 'Calc.md') throw new Error('pinned ' + lists.pinned);
  if (lists.recent[0] !== 'Toolbar.md' || lists.recent.includes('Calc.md')) throw new Error('recent ' + lists.recent);
  await page.screenshot({ path: shots + '/e25-home.png' });
  await page.click('#home-recent-list .home-item[data-path="Toolbar.md"]');
  await until(() => __sak.current?.path === 'Toolbar.md');
  await ev(() => __sakTest.showEmpty());
  await page.hover('#home-pinned-list .home-item');
  await page.click('#home-pinned-list .home-unpin');
  await until(() => document.querySelector('#home-pinned').hidden);
  const saved = await ev(async () => JSON.parse(await (await __sak.vault.readUserMeta('usage')).text()).pins);
  if (!Array.isArray(saved)) throw new Error('pins not saved');
});

await step('headings fold in both modes', async () => {
  await write('Fold.md', '## One\n\nalpha text\n\n### Sub\n\nbeta text\n\n## Two\n\ngamma text\n');
  await open('Fold.md');
  await page.hover('.rich h2');
  await page.click('.rich h2 .fold-toggle');
  await until(() => [...document.querySelectorAll('.rich p')].filter((p) => p.offsetParent).map((p) => p.textContent).join() === 'gamma text');
  if ((await ev(() => document.querySelector('.rich h2.is-folded').dataset.hidden)) !== '3') throw new Error('hidden count');
  await page.screenshot({ path: shots + '/e26-fold.png' });
  if (!(await ev(() => __sakTest.docText())).includes('beta text')) throw new Error('fold changed the text');
  await page.click('.rich h2 .fold-toggle');
  await until(() => [...document.querySelectorAll('.rich p')].filter((p) => p.offsetParent).length === 3);
  await ev(() => __sakTest.setMode('code'));
  await until(() => document.querySelectorAll('.cm-fold-marker').length >= 2);
  await page.locator('.cm-fold-marker:visible').first().click();
  await until(() => !!document.querySelector('.cm-foldPlaceholder'));
  if (await ev(() => [...document.querySelectorAll('.cm-line')].some((l) => l.textContent.includes('alpha text')))) throw new Error('code fold');
  await ev(() => __sakTest.setMode('rich'));
});

await step('print shows just the note', async () => {
  await open('Calc.md');
  await page.emulateMedia({ media: 'print' });
  const r = await ev(() => ({ side: getComputedStyle(document.querySelector('.sidebar')).display, top: getComputedStyle(document.querySelector('.topbar')).display, bar: getComputedStyle(document.querySelector('#fmt-bar')).display, doc: !!document.querySelector('.ProseMirror').offsetParent }));
  await page.pdf({ path: shots + '/e27-print.pdf' });
  await page.emulateMedia({ media: 'screen' });
  if (r.side !== 'none' || r.top !== 'none' || r.bar !== 'none' || !r.doc) throw new Error(JSON.stringify(r));
});

await step('columns: resizable, no jump when switching, pop-out icon; bars can be hidden', async () => {
  await write('ColA.md', 'First column, see [[ColB]].\n');
  await write('ColB.md', 'Second column text.\n');
  await open('ColA.md');
  await page.click('#btn-columns');
  await until(() => document.querySelectorAll('#columns .col').length === 1);
  await page.click('.rich .wikilink >> text=ColB');
  await until(() => document.querySelectorAll('#columns .col').length === 2);
  // resize the first column (narrower), then check the second
  await page.waitForTimeout(700); // let the columns finish scrolling
  const grip = page.locator('#columns .col:nth-child(1) .col-resize');
  const gb = await grip.boundingBox();
  const w0 = await ev(() => document.querySelector('#columns .col:nth-child(1)').getBoundingClientRect().width);
  await page.mouse.move(gb.x + 3, gb.y + 200); await page.mouse.down(); await page.mouse.move(gb.x - 117, gb.y + 200, { steps: 5 }); await page.mouse.up();
  const w1 = await ev(() => document.querySelector('#columns .col:nth-child(1)').getBoundingClientRect().width);
  if (Math.abs(w1 - w0 + 120) > 6) throw new Error(`width ${w0} → ${w1}`);
  const w = await ev(() => document.querySelector('#columns .col:nth-child(2)').getBoundingClientRect().width);
  // switching the editor to column 2 doesn't move its title or text
  const pos = () => ev(() => { const c = document.querySelector('#columns .col:nth-child(2)'); const t = c.querySelector('.title-input, .col-title-text').getBoundingClientRect(); const p = c.querySelector('.rich p').getBoundingClientRect(); const m = c.querySelector('.note-meta').getBoundingClientRect(); const c0 = c.getBoundingClientRect(); return [Math.round(t.top), Math.round(t.left - c0.left), Math.round(m.top), Math.round(p.top), Math.round(p.left - c0.left)]; });
  const before = await pos();
  await page.click('#columns .col:nth-child(2) .rich p');
  await until(() => __sak.current?.path === 'ColB.md');
  await page.waitForTimeout(200);
  const after = await pos();
  if (before.some((v, i) => Math.abs(v - after[i]) > 2)) throw new Error(`jumped: ${before} → ${after}`);
  if ((await ev(() => document.querySelector('#columns .col:nth-child(1)').getBoundingClientRect().width)) !== w1) throw new Error('width lost');
  if (!(await ev(() => document.querySelector('.col-head .icon-btn[title="Open in a window"] svg.ic-tabler path')?.getAttribute('d')?.startsWith('M11 5h-6')))) throw new Error('pop-out icon');
  if (await ev(() => !!document.querySelector('#pane-edit #fmt-bar') || document.querySelector('#fmt-bar').parentElement.className !== 'main')) throw new Error('formatting bar not under the top bar');
  await page.screenshot({ path: shots + '/e28-columns-resize.png' });
  await page.click('#btn-columns');
  // hide/show the formatting bar and status bar from the palette
  for (const [cmd, sel] of [['formatting bar', '#fmt-bar'], ['status bar', '.statusbar']]) {
    await page.keyboard.press('Control+/'); await page.keyboard.type('hide the ' + cmd); await page.keyboard.press('Enter');
    await until((sel) => document.querySelector(sel).hidden, sel);
    await page.keyboard.press('Control+/'); await page.keyboard.type('hide the ' + cmd); await page.keyboard.press('Enter');
    await until((sel) => !document.querySelector(sel).hidden, sel);
  }
});

await step('settings tabs; writing helper underlines, explains and fixes', async () => {
  // tabs along the top, one panel at a time, arrow keys move between them
  await page.keyboard.press('Control+,');
  await until(() => document.querySelector('#settings-dialog').open);
  await page.click('.set-tabs [data-tab="general"]');
  const shown = () => ev(() => [...document.querySelectorAll('#settings-dialog section[data-tab]')].filter((s) => !s.hidden).map((s) => s.dataset.tab).join());
  if ((await shown()) !== 'general') throw new Error('panels: ' + (await shown()));
  await page.keyboard.press('ArrowRight');
  if ((await shown()) !== 'appearance') throw new Error('arrow: ' + (await shown()));
  await page.keyboard.press('ArrowRight');
  if ((await shown()) !== 'writing') throw new Error('arrow 2: ' + (await shown()));
  if ((await ev(() => document.querySelectorAll('#set-wr-rules input').length)) !== 6) throw new Error('rules');
  if (await ev(() => !document.querySelector('#set-wr-on').checked)) throw new Error('on by default');
  if ((await page.inputValue('#set-wr-ignore')) !== 'must, may, should') throw new Error('ignore list');
  await page.screenshot({ path: shots + '/e29-settings-writing.png' });
  await page.keyboard.press('Escape');
  // underlines in WYSIWYG
  await write('Writing.md', '# Writing\n\nYou just need to utilise the form in order to claim. The claim was paid by the team. The form was approved. You must call us. See https://example.com/just/simply for more.\n\nTry `simply code` and [a link that is very obvious](https://example.com).\n');
  await open('Writing.md');
  await ev(() => __sakTest.setMode('rich'));
  await until(() => document.querySelectorAll('.rich .write-hint').length >= 4);
  const words = await ev(() => [...document.querySelectorAll('.rich .write-hint')].map((e) => e.textContent));
  for (const w of ['just', 'utilise', 'in order to', 'was paid', 'was approved']) if (!words.includes(w)) throw new Error('missing ' + w + ': ' + words);
  for (const w of ['must', 'simply', 'very', 'obvious']) if (words.some((x) => x.includes(w))) throw new Error('false hit ' + w + ': ' + words);
  const tip = await ev(() => [...document.querySelectorAll('.rich .write-hint')].find((e) => e.textContent === 'utilise').title);
  if (!/plainer word → use/.test(tip)) throw new Error('tooltip: ' + tip);
  await page.screenshot({ path: shots + '/e30-writing-rich.png' });
  // right-click › change to the suggestion
  await page.locator('.rich .write-hint', { hasText: 'utilise' }).click({ button: 'right' });
  await menuClick('Change to “use”');
  await until(() => /need to use the form/.test(__sakTest.docText()));
  // ignore a word from now on
  await page.locator('.rich .write-hint', { hasText: /^just$/ }).click({ button: 'right' });
  await menuClick('Ignore “just” from now on');
  await until(() => ![...document.querySelectorAll('.rich .write-hint')].some((e) => e.textContent === 'just'));
  if (!(await ev(() => __sakTest.prefs.writing.ignore.includes('just')))) throw new Error('ignore not saved');
  // code mode too
  await ev(() => __sakTest.setMode('code'));
  await until(() => [...document.querySelectorAll('.cm-content .write-hint')].some((e) => e.textContent === 'in order to'));
  const cmWords = await ev(() => [...document.querySelectorAll('.cm-content .write-hint')].map((e) => e.textContent));
  if (cmWords.some((x) => /just|simply|very|must|example/.test(x))) throw new Error('code mode false hits: ' + cmWords);
  // turning a rule off in settings clears its underlines
  await ev(() => __sakTest.setWriting('passive', false));
  await until(() => ![...document.querySelectorAll('.cm-content .write-hint')].some((e) => e.textContent === 'was paid'));
  await ev(() => __sakTest.setWriting('enabled', false));
  await until(() => !document.querySelector('.cm-content .write-hint'));
  await ev(() => { __sakTest.setWriting('enabled', true); __sakTest.setWriting('passive', true); __sakTest.setWriting('ignore', ['must', 'may', 'should']); });
  await ev(() => __sakTest.setMode('rich'));
  // text-wrap: pretty on paragraphs
  if ((await ev(() => getComputedStyle(document.querySelector('.rich p')).textWrap)) !== 'pretty') throw new Error('text-wrap');
  // spelling (en-AU, Services Australia terms allowed) and Style Manual, with fix-all
  await write('Style.md', '## Payment Rates For Carers\n\nRecieve your Jobseeker payment from Centrelink on 8th December at 9am, e.g. by phone.\n');
  await open('Style.md');
  await until(() => [...document.querySelectorAll('.rich .write-spell')].some((e) => e.textContent === 'Recieve'));
  const sp = await ev(() => [...document.querySelectorAll('.rich .write-spell')].map((e) => e.textContent));
  if (sp.some((w) => /Jobseeker|Centrelink/.test(w))) throw new Error('SA terms flagged: ' + sp);
  if (await ev(() => document.querySelector('.ProseMirror').getAttribute('spellcheck')) !== 'false') throw new Error('Edge spell check still on');
  await page.locator('.rich .write-spell', { hasText: 'Recieve' }).click({ button: 'right' });
  await menuClick('Receive');
  await until(() => /Receive your/.test(__sakTest.docText()));
  await ev(() => __sakTest.fixSafe());
  // heading capitals are a suggestion only (names can look like ordinary words)
  await until(() => /on 8 December at 9 am, for example by phone/.test(__sakTest.docText()) && /## Payment Rates For Carers/.test(__sakTest.docText()));
  await page.screenshot({ path: shots + '/e33-style.png' });
});
await step('help has a section sidebar that follows scrolling', async () => {
  await page.keyboard.press('F1');
  await until(() => document.querySelector('#help-dialog').open);
  await page.click('#help-nav a[href="#help-calc"]');
  await until(() => document.querySelector('#help-nav a.on')?.getAttribute('href') === '#help-calc');
  await page.screenshot({ path: shots + '/e34-help.png' });
  await page.keyboard.press('Escape');
});

await step('presentation: table numbers line up, header row sticks, hyphens only in narrow columns', async () => {
  const rows = Array.from({ length: 40 }, (_, i) => '| Row ' + i + ' | ' + (1000 + i * 37.5).toFixed(2) + ' |').join('\n');
  await write('Long table.md', 'The administrative arrangements for compensation recovery are comprehensively documented.\n\n| Situation | Fortnightly |\n| --- | --- |\n' + rows + '\n');
  await open('Long table.md');
  await ev(() => __sakTest.setMode('rich'));
  await until(() => !!document.querySelector('.rich tr:nth-child(30)'));
  await ev(() => document.querySelector('.rich tr:nth-child(30)').scrollIntoView());
  const r = await ev(() => { const th = document.querySelector('.rich tr:first-child th'); const pane = th.closest('.rich').parentElement.closest('[class]').getBoundingClientRect(); return { num: getComputedStyle(document.querySelector('.rich td')).fontVariantNumeric, visible: th.getBoundingClientRect().top >= 40 && th.getBoundingClientRect().bottom < 200, hy: getComputedStyle(document.querySelector('.rich p')).hyphens }; });
  if (!/tabular-nums/.test(r.num) || !r.visible) throw new Error(JSON.stringify(r));
  if (r.hy !== 'manual') throw new Error('hyphens in a wide column: ' + r.hy);
  await page.click('#btn-columns');
  await ev(() => __sakTest.setPref('columnWidth', 380));
  await until(() => getComputedStyle(document.querySelector('#columns .rich p')).hyphens === 'auto');
  await ev(() => __sakTest.setPref('columnWidth', 520));
  await page.click('#btn-columns');
});

await step('renaming works where Edge refuses move() (real folders), from the title and from Files', async () => {
  await write('Ren/Old name.md', '# Old\n\nBody.\n');
  await write('Ren/Links here.md', 'See [[Old name]].\n');
  // what Edge does on a real folder: move() exists but fails
  await ev(() => { window.__realMove = FileSystemHandle.prototype.move; FileSystemHandle.prototype.move = function () { return Promise.reject(new DOMException('The operation was aborted.', 'AbortError')); }; __sak.vault.noNativeMove = false; });
  await open('Ren/Old name.md');
  await page.click('#title-input'); await page.keyboard.press('Control+a'); await page.keyboard.type('New name'); await page.keyboard.press('Enter');
  await until(() => __sak.current?.path === 'Ren/New name.md', null, 6000);
  await open('Ren/Links here.md');
  if (await ev(() => __sak.index.notes.has('Ren/Old name.md'))) throw new Error('old file still there');
  if ((await read('Ren/New name.md')) !== '# Old\n\nBody.\n') throw new Error('content');
  if (!/\[\[New name\]\]/.test(await read('Ren/Links here.md'))) throw new Error('link not updated');
  // right-click › Rename in Files: the box goes away and the name changes
  await ev(() => { __sakTest.scan(); });
  await page.waitForTimeout(300);
  await ev(() => { document.querySelector('#app').classList.remove('no-side'); document.querySelector('#side-tabs [data-tab="files"]').click(); });
  await page.waitForTimeout(300);
  if (!(await page.locator('#tree .tree-item[data-path="Ren/New name.md"]').isVisible())) await page.click('#tree .tree-item[data-path="Ren"]');
  await page.locator('#tree .tree-item[data-path="Ren/New name.md"]').click({ button: 'right' });
  await menuClick('Rename');
  await page.keyboard.press('Control+a'); await page.keyboard.type('Third name'); await page.keyboard.press('Enter');
  await until(() => __sak.index.notes.has('Ren/Third name.md') && !document.querySelector('#tree input.rename'), null, 6000);
  // a change of capitals only
  await open('Ren/Third name.md');
  await page.click('#title-input'); await page.keyboard.press('Control+a'); await page.keyboard.type('Third Name'); await page.keyboard.press('Enter');
  await until(() => __sak.current?.path === 'Ren/Third Name.md', null, 6000);
  await ev(() => { FileSystemHandle.prototype.move = window.__realMove; __sak.vault.noNativeMove = false; });
});

await step('page history: versions after a pause, diff view, restore', async () => {
  await write('History.md', '# History\n\nFirst line.\n');
  await open('History.md');
  await ev(() => __sakTest.setMode('code'));
  await ev(() => { __sakTest.replaceDoc('# History\n\nFirst line.\nSecond line.\n'); });
  await ev(() => __sakTest.saveNow());
  await ev(() => __sakTest.flushHistory());
  await ev(() => { __sakTest.replaceDoc('# History\n\nFirst line, changed.\nSecond line.\n'); });
  await ev(() => __sakTest.saveNow());
  // stored in .sak/history, not in the note's folder
  const v = await ev(async () => (await __sakTest.readHistory('History.md')).map((x) => x.text));
  if (v.length !== 3 || v[2] !== '# History\n\nFirst line.\n' || !v[0].includes('changed')) throw new Error('versions: ' + JSON.stringify(v));
  if (!(await ev(async () => { const d = await (await __sak.vault.root.getDirectoryHandle('.sak')).getDirectoryHandle('history'); for await (const n of d.keys()) if (/^History\./.test(n)) return true; return false; }))) throw new Error('not in .sak/history');
  await page.click('#note-meta button:text-is("History")');
  await until(() => document.querySelector('#history-dialog').open && document.querySelectorAll('#hist-list .hist-item').length === 3);
  await page.click('#hist-modes [data-mode="changes"]');
  const lines = await ev(() => [...document.querySelectorAll('#hist-view .hist-line')].map((l) => l.className.replace('hist-line', '').trim() + ':' + l.textContent));
  if (!lines.some((l) => l === 'del:-First line.') || !lines.some((l) => l === 'add:+First line, changed.')) throw new Error('diff: ' + lines);
  await page.screenshot({ path: shots + '/e31-history.png' });
  // restore the first version
  await page.click('#hist-list .hist-item:nth-child(3)');
  await page.click('#hist-restore');
  await until(() => !document.querySelector('#history-dialog').open);
  await until(() => __sakTest.docText() === '# History\n\nFirst line.\n');
  let disk;
  for (let i = 0; i < 20 && (disk = await read('History.md')) !== '# History\n\nFirst line.\n'; i++) await page.waitForTimeout(250);
  if (disk !== '# History\n\nFirst line.\n') throw new Error('not saved: ' + JSON.stringify(disk) + ' editor: ' + JSON.stringify(await ev(() => [__sak.current?.path, __sakTest.docText()])));
  // renaming the note keeps its history
  await ev(() => __sakTest.renameCurrent('History renamed'));
  await until(() => __sak.current?.path === 'History renamed.md');
  const n = await ev(async () => (await __sakTest.readHistory('History renamed.md')).length);
  if (n < 3) throw new Error('history lost on rename: ' + n);
});

await step('Trash: deleted notes go to .sak/trash, restore, delete for good, old items purged', async () => {
  await write('Bin/Gone.md', 'Gone note.\n');
  await write('Bin/Also gone.md', 'Also gone.\n');
  await ev(async () => { const it = document.querySelector('#tree .tree-item[data-path="Bin/Gone.md"]'); });
  await ev(() => __sak.vault.trash('Bin/Gone.md'));
  await ev(() => __sak.vault.trash('Bin/Also gone.md'));
  await ev(() => __sakTest.scan());
  if (await ev(() => __sak.index.notes.has('Bin/Gone.md'))) throw new Error('still listed');
  if (await ev(async () => { try { await __sak.vault.root.getDirectoryHandle('.trash'); return true; } catch { return false; } }) && (await ev(async () => (await __sak.vault.listTrash()).some((x) => x.root.startsWith('.trash'))))) throw new Error('used .trash');
  await ev(() => __sakTest.openTrash());
  await until(() => /Trash \(\d+\)/.test(document.querySelector('#list-title').textContent));
  await page.screenshot({ path: shots + '/e32-trash.png' });
  const row = page.locator('#list-body .lrow', { hasText: 'Gone' }).filter({ hasNotText: 'Also' });
  await row.locator('button:text-is("Restore")').click();
  await until(() => __sak.index.notes.has('Bin/Gone.md'));
  await page.locator('#list-body .lrow', { hasText: 'Also gone' }).locator('button:text-is("Delete for good")').click();
  await page.waitForTimeout(300);
  const left = await ev(async () => (await __sak.vault.listTrash()).map((x) => x.path));
  if (left.includes('Bin/Also gone.md') || left.includes('Bin/Gone.md')) throw new Error('trash: ' + left);
  await page.keyboard.press('Escape');
  // items older than 30 days go by themselves
  await write('Bin/Old.md', 'Old.\n');
  const at = await ev(() => __sak.vault.trash('Bin/Old.md'));
  await ev(async (at) => { const stamp = at.split('/')[2]; await __sak.vault.write(`.sak/trash/${stamp}.json`, JSON.stringify({ path: 'Bin/Old.md', kind: 'file', t: Date.now() - 40 * 864e5, user: 'x' })); }, at);
  await ev(() => __sakTest.purgeOldTrash());
  if ((await ev(async () => (await __sak.vault.listTrash()).map((x) => x.path))).includes('Bin/Old.md')) throw new Error('old item kept');
});

await step('no unexpected network requests or errors', async () => { if (errors.length) throw new Error(errors.join(' | ')); });
console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close();
srv.close(); web.close();
process.exit(errors.length ? 1 : 0);
