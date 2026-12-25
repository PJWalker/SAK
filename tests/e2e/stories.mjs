// User stories: what a service desk agent does in a day, driven through the real screen
// (clicks, keys and the clipboard). Folders are browser-storage folders behind a stand-in
// folder picker, so switching folders can be tested too. Run: node tests/e2e/stories.mjs [filter]
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';

const only = process.argv[2];
const srv = http.createServer((q, r) => { const js = q.url.endsWith('/sak-models.js'); r.writeHead(200, { 'content-type': js ? 'text/javascript' : 'text/html' }); fs.createReadStream(js ? 'dist/sak-models.js' : 'dist/sak.html').pipe(r); }).listen(0);
const url = `http://localhost:${srv.address().port}/`;
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const failed = [];
let clipboard = Promise.resolve();

/** A fresh window. Folders are named; `open(name, files)` fills one and opens it with the folder picker. */
async function desk() {
  const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: url.slice(0, -1) });
  const errors = [];
  const win = async () => {
    const p = await ctx.newPage();
    p.on('pageerror', (e) => errors.push(e.stack));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await p.addInitScript(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(window.__pick, { create: true });
    });
    await p.goto(url);
    const d = {
      p, errors, ctx, win,
      ev: (f, a) => p.evaluate(f, a),
      key: async (...ks) => { for (const k of ks) await p.keyboard.press(k); },
      type: (t) => p.keyboard.type(t),
      wait: (f, a) => p.waitForFunction(f, a, { timeout: 8000 }),
      async open(name, files = {}) {
        await p.evaluate(async ([name, files]) => {
          window.__pick = name;
          const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
          for (const [path, text] of Object.entries(files)) {
            const seg = path.split('/'); let dir = root;
            for (const s of seg.slice(0, -1)) dir = await dir.getDirectoryHandle(s, { create: true });
            const w = await (await dir.getFileHandle(seg.at(-1), { create: true })).createWritable();
            await w.write(text.startsWith('data:') ? await (await fetch(text).catch(() => null))?.blob() ?? Uint8Array.from(atob(text.split(',')[1]), (c) => c.charCodeAt(0)) : text); await w.close();
          }
        }, [name, files]);
        if (await p.isVisible('#btn-open')) await p.click('#btn-open');
        else { await p.click('#vault-name'); await p.click('.menu >> text=Open another folder'); }
        const n = Object.keys(files).filter((x) => x.endsWith('.md')).length;
        await p.waitForFunction(([name, n]) => window.__sak?.vault?.name === name && __sak.index.notes.size >= n && __sak.ready.keyword, [name, n], { timeout: 20000 });
      },
      /** Jump to a note the way people do: Ctrl+P and its name. */
      async go(name) {
        await p.keyboard.press('Control+p'); await p.keyboard.type(name); await p.waitForTimeout(80); await p.keyboard.press('Enter');
        await p.waitForFunction((n) => __sak.current?.path.split('/').pop().replace(/\.md$/, '') === n, name, { timeout: 8000 });
        await p.waitForTimeout(80);
      },
      disk: (path) => p.evaluate((path) => __sak.vault.readTextOrNull(path), path),
      files: () => p.evaluate(async () => (await __sak.vault.list()).filter((e) => e.kind === 'file').map((e) => e.path)),
      async save() { await p.keyboard.press('Control+s'); await p.waitForFunction(() => !__sak.current?.dirty); await p.evaluate(() => __sakTest.saveNow()); },
      async paste(text, html) {
        // the clipboard is shared by every window: one paste at a time
        const before = clipboard; let done; clipboard = new Promise((r) => (done = r)); await before;
        await p.evaluate(async ([text, html]) => { const i = { 'text/plain': new Blob([text], { type: 'text/plain' }) }; if (html) i['text/html'] = new Blob([html], { type: 'text/html' }); await navigator.clipboard.write([new ClipboardItem(i)]); }, [text, html]);
        await p.keyboard.press('Control+v'); await p.waitForTimeout(200); done();
      },
      mode: (m) => p.evaluate((m) => __sakTest.setMode(m), m),
      shown: () => p.evaluate(() => __sakTest.docText()),
    };
    return d;
  };
  return win();
}
const eq = (a, e, what = '') => { if (a !== e) throw new Error(`${what}\n  got:      ${JSON.stringify(a)}\n  expected: ${JSON.stringify(e)}`); };
const has = (t, x, what = '') => { if (!String(t).includes(x)) throw new Error(`${what} missing ${JSON.stringify(x)} in ${JSON.stringify(t)}`); };
const stories = [];
const story = (name, fn) => stories.push([name, fn]);
const body = '.rich-doc, .ProseMirror';

// ---------------------------------------------------------------- writing
story('I write a new note during a call and it is on disk', async (d) => {
  await d.open('A', { 'Home.md': 'x' });
  await d.key('Control+n'); await d.wait(() => document.activeElement.id === 'title-input' && __sak.current?.path === 'Untitled.md'); await d.type('Income stream review'); await d.key('Enter');
  await d.wait(() => __sak.current?.path === 'Income stream review.md');
  await d.p.click(body); await d.type('Ask for the letter date.'); await d.save();
  has(await d.disk('Income stream review.md'), 'Ask for the letter date.');
  if ((await d.files()).some((f) => /Untitled/.test(f))) throw new Error('Untitled left behind');
});
const newNoteNamed = async (d, name) => { await d.key('Control+n'); await d.wait(() => document.activeElement.id === 'title-input' && /(^|\/)Untitled/.test(__sak.current?.path)); await d.type(name); };
const suggested = (d) => d.ev(() => [...document.querySelectorAll('#title-sugg:not([hidden]) .suggest-item > span')].map((x) => x.textContent));
story('I start a new note, see I already have one, and open that instead', async (d) => {
  await d.open('A', { 'Home.md': 'x', 'Payments/JobSeeker Payment.md': '---\naliases: [JSP]\n---\nrates', 'Payments/JobSeeker reporting.md': 'r', 'Age Pension.md': 'a' });
  await d.go('Home');
  // arrow keys
  await newNoteNamed(d, 'jobs');
  eq((await suggested(d)).join('|'), 'JobSeeker Payment|JobSeeker reporting');
  await d.key('ArrowDown', 'ArrowDown', 'Enter');
  await d.wait(() => __sak.current?.path === 'Payments/JobSeeker reporting.md' && !__sak.index.notes.has('Untitled.md'));
  // mouse
  await newNoteNamed(d, 'pens age');
  await d.p.click('#title-sugg >> text=Age Pension');
  await d.wait(() => __sak.current?.path === 'Age Pension.md' && !__sak.files.has('Payments/Untitled.md'));
  // the exact name is picked already
  await newNoteNamed(d, 'jsp'); await d.key('Enter');
  await d.wait(() => __sak.current?.path === 'Payments/JobSeeker Payment.md' && !__sak.index.notes.has('Untitled.md'));
  await d.p.waitForTimeout(400);
  eq((await d.files()).filter((f) => f.endsWith('.md')).sort().join('|'), 'Age Pension.md|Home.md|Payments/JobSeeker Payment.md|Payments/JobSeeker reporting.md');
  // Back goes to the notes I was in, not the blank one
  await d.key('Control+['); await d.wait(() => __sak.current?.path === 'Age Pension.md');
  eq((await suggested(d)).length, 0);
});
story('I start a new note with a similar name to others and still get a new note', async (d) => {
  await d.open('A', { 'Home.md': 'x', 'Income test.md': 'i' });
  await d.go('Home');
  await newNoteNamed(d, 'Income'); eq((await suggested(d)).join(), 'Income test');
  await d.key('Enter'); await d.wait(() => __sak.current?.path === 'Income.md');
  eq((await suggested(d)).length, 0);
  // Escape closes the list and keeps what I typed; clicking into the note names it
  await newNoteNamed(d, 'Income t'); await d.key('Escape');
  eq((await suggested(d)).length, 0); eq(await d.p.inputValue('#title-input'), 'Income t');
  await d.p.click(body); await d.wait(() => __sak.current?.path === 'Income t.md');
  // renaming a note that has text in it doesn't offer others
  await d.go('Income test'); await d.p.click('#title-input'); await d.key('Control+a'); await d.type('Income');
  eq((await suggested(d)).length, 0);
  await d.key('Escape'); eq(await d.disk('Income test.md'), 'i');
});
story('I fix one word in a long note and nothing else in the file changes', async (d) => {
  const t = '---\n# from the Guide\nguide_ref: 1.10\ntags: [a, b]\n---\n# T\n\nPhone 13&nbsp;24 or a_b * c.\n\n1. one\n2. [ ] two\n\n| A | B |\n| --- | --- |\n| [[Home\\|h]] | x |\n\n<details><summary>More</summary>text</details>\n\n<!-- keep me -->\n\nLast line\n';
  await d.open('A', { 'Home.md': 'x', 'N.md': t });
  await d.go('N'); await d.p.click('.ProseMirror >> text=Last line'); await d.key('End'); await d.type(' edited'); await d.save();
  const out = await d.disk('N.md');
  for (const x of ['---\n# from the Guide\nguide_ref: 1.10\ntags: [a, b]\n---\n', '<details><summary>More</summary>text</details>', '<!-- keep me -->', 'a_b * c.', '[[Home\\|h]]', 'Last line edited']) has(out, x);
});
story('I paste a bulleted list from an email (• lines) and get real bullets', async (d) => {
  await d.open('A', { 'N.md': '' });
  await d.go('N'); await d.p.click(body);
  await d.paste('Client needs:\r\n• proof of identity\r\n• bank details\r\n    ◦ BSB\r\nCall back * 5 days');
  await d.save();
  eq((await d.p.$$('.ProseMirror li')).length, 3, 'list items on screen');
  eq((await d.disk('N.md')).trim(), 'Client needs:\n\n- proof of identity\n- bank details\n  - BSB\n\nCall back \\* 5 days'.replace('\\*', (await d.disk('N.md')).includes('\\*') ? '\\*' : '*'));
  await d.key('Control+z'); await d.save();
  eq((await d.disk('N.md')).trim(), '', 'undo removes the paste');
});
story('I paste a Word list (drawn bullets) and it nests properly', async (d) => {
  await d.open('A', { 'N.md': '' });
  await d.go('N'); await d.p.click(body);
  const li = (l, g, t) => `<p class=MsoListParagraph style='mso-list:l0 level${l} lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${g}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${t}</p>`;
  await d.paste('·\tOne\no\tTwo\n·\tThree', `<html><body><p class=MsoNormal>Intro</p>${li(1, '·', 'One')}${li(2, 'o', 'Two')}${li(1, '·', 'Three')}</body></html>`);
  await d.save();
  eq((await d.disk('N.md')).trim(), 'Intro\n\n- One\n  - Two\n- Three');
});
story('• pasted in Code mode becomes a list, but not inside a code block', async (d) => {
  await d.open('A', { 'N.md': '', 'C.md': '```\nx\n```\n' });
  await d.mode('code'); await d.go('N'); await d.p.click('.cm-content');
  await d.paste('• a\n• b'); await d.save();
  eq((await d.disk('N.md')).trim(), '- a\n- b');
  await d.go('C'); await d.p.click('.cm-line:nth-child(2)'); await d.key('End');
  await d.paste('\n• raw'); await d.save();
  has(await d.disk('C.md'), '• raw');
});
story('I import text and Markdown files with • lists into a folder inside a folder', async (d) => {
  await d.open('A', { 'N.md': '' });
  await d.p.click('#btn-import');
  await d.ev(() => { const f = (name, text) => ({ name, getFile: async () => new File([text], name) }); window.showOpenFilePicker = async () => [f('Checklist.txt', 'Before you start\r\n• log in\r\n• check ID'), f('Page.md', '---\nt: 1\n---\n• one\n• two\n')]; });
  await d.p.click('#import-files');
  await d.p.fill('#import-dest', 'Procedures/Phone'); await d.p.click('#import-go');
  await d.wait(() => __sak.index.notes.size >= 3);
  has(await d.disk('Procedures/Phone/Checklist.md'), '- log in\n- check ID');
  eq(await d.disk('Procedures/Phone/Page.md'), '---\nt: 1\n---\n- one\n- two\n');
});

// ---------------------------------------------------------------- finding
story('A client uses their own words and I still find the note', async (d) => {
  await d.open('A', { 'Payment suspension.md': '---\nphrasings: [my money didn\'t come in]\n---\nCheck whether the report was lodged.', 'Rent.md': 'Rent Assistance needs a lease.', 'Travel.md': 'Portability rules overseas.' });
  await d.key('Control+Shift+f'); await d.type("my money didnt come in"); 
  await d.wait(() => document.querySelector('#search-results .result')?.dataset.path === 'Payment suspension.md');
  await d.p.click('#search-results .result'); await d.wait(() => __sak.current?.path === 'Payment suspension.md');
});
story('Search shows & and quotes correctly, whatever I search for', async (d) => {
  await d.open('A', { 'N.md': 'Terms & conditions: "amp" <b>quot</b> it\'s 39 days' });
  for (const q of ['amp', '39']) {
    await d.key('Control+Shift+f'); await d.p.fill('#search-input', q);
    await d.wait((q) => document.querySelector('#search-results mark')?.textContent === q, q);
    has(await d.p.textContent('#search-results .s'), 'Terms & conditions: "amp"', q);
  }
});
story('I click three notes quickly: the last one opens, and nothing I typed is lost', async (d) => {
  await d.open('A', { 'One.md': 'one', 'Two.md': 'two', 'Three.md': 'three' });
  await d.go('One'); await d.p.click('.ProseMirror >> text=one'); await d.key('End');
  await d.ev(() => { const v = __sak.vault, r = v.readFile.bind(v); v.readFile = async (p) => { await new Promise((ok) => setTimeout(ok, p === 'Two.md' ? 900 : 300)); return r(p); }; });
  await d.type(' typed'); // unsaved
  await d.ev(() => { __sakTest.openNote('Two.md'); setTimeout(() => __sakTest.openNote('Three.md'), 100); });
  await d.p.waitForTimeout(150); await d.type(' more');
  await d.p.waitForTimeout(1800);
  eq(await d.ev(() => __sak.current.path), 'Three.md');
  eq((await d.disk('One.md')).trim(), 'one typed more');
  eq((await d.disk('Three.md')).trim(), 'three');
});

// ---------------------------------------------------------------- links and names
const rename = async (d, name) => { await d.p.fill('#title-input', name); await d.p.press('#title-input', 'Enter'); };
story('I rename a note and every link, value and file link follows', async (d) => {
  await d.open('A', { 'Rates.md': '| Type | Max |\n|--|--|\n| Single | $100 |', 'Use.md': 'See [[Rates]] and [here](Rates.md). Now {{Rates#Single > Max}}.', 'Other.md': 'x' });
  await d.go('Use'); await d.go('Rates'); await rename(d, 'Payment rates');
  await d.wait(() => __sak.current?.path === 'Payment rates.md' && __sak.index.text.get('Use.md').includes('Payment'));
  eq(await d.disk('Use.md'), 'See [[Payment rates]] and [here](Payment%20rates.md). Now {{Payment rates#Single > Max}}.');
  await d.go('Use'); await d.wait(() => document.querySelector('.ProseMirror').textContent.includes('$100'));
  await d.go('Other'); await d.key('Control+[', 'Control+['); await d.wait(() => __sak.current?.path === 'Payment rates.md');
});
story('Renaming to a name that is taken changes nothing and puts the title back', async (d) => {
  await d.open('A', { 'One.md': '1', 'Two.md': '2' });
  await d.go('One'); await rename(d, 'Two'); await d.wait(() => document.querySelector('#title-input').value === 'One');
  eq(await d.disk('Two.md'), '2');
});
story('Two notes called Rates in different folders keep their own links when a folder is renamed', async (d) => {
  await d.open('A', { 'JSP/Rates.md': 'j', 'DSP/Rates.md': 'd', 'JSP/How.md': '[[Rates]]', 'All.md': '[[JSP/Rates]] [[DSP/Rates]]' });
  await d.ev(() => __sakTest.renameFolder('JSP', 'JobSeeker'));
  eq(await d.disk('All.md'), '[[JobSeeker/Rates]] [[DSP/Rates]]');
  eq(await d.disk('JobSeeker/How.md'), '[[Rates]]');
  eq(await d.ev(() => __sak.index.resolve('Rates', 'JobSeeker/How.md')), 'JobSeeker/Rates.md');
});
story('I click a link to a page named as a question, twice: one page is made', async (d) => {
  await d.open('A', { 'N.md': 'See [[Who is eligible?]]' });
  for (let i = 0; i < 2; i++) { await d.go('N'); await d.p.click('.ProseMirror .wikilink, .ProseMirror [data-type="wikiLink"], .ProseMirror .wiki', { modifiers: ['Control'] }); await d.wait(() => __sak.current?.path === 'Who is eligible.md'); }
  eq((await d.files()).filter((f) => f.startsWith('Who')).length, 1);
});
story('I drag a note with a picture into a folder and the picture still shows', async (d) => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  await d.open('A', { 'N.md': '![pic](attachments/a%20b.png)', 'attachments/a b.png': png, 'P/x.md': '' });
  await d.go('N'); await d.wait(() => document.querySelector('.ProseMirror img')?.src.startsWith('blob:'));
  await d.ev(async () => { const from = document.querySelector('.tree-item[data-path="N.md"]'), to = document.querySelector('.tree-item[data-path="P"]'); const dt = new DataTransfer(); const f = (el, t) => el.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true })); f(from, 'dragstart'); f(to, 'dragover'); f(to, 'drop'); });
  await d.wait(() => __sak.current?.path === 'P/N.md' && document.querySelector('.ProseMirror img')?.src.startsWith('blob:'));
  eq(await d.disk('P/N.md'), '![pic](../attachments/a%20b.png)');
});
story('Linking mentions on save leaves values, tags and comments alone', async (d) => {
  await d.open('A', { '.sak/settings.json': '{"autolinkOnSave":true}', 'Rates.md': '| T | Max |\n|--|--|\n| Single | $1 |', 'N.md': '#rates {{Rates#Single > Max}} <!-- a\nRates --> then Rates apply\n' });
  await d.go('N'); await d.mode('code'); await d.p.click('.cm-content'); await d.key('Control+End'); await d.type('x'); await d.save();
  eq((await d.disk('N.md')).trim(), '#rates {{Rates#Single > Max}} <!-- a\nRates --> then [[Rates]] apply\nx');
});
story('Merging a linked note keeps its client phrasings, and Undo brings it back', async (d) => {
  await d.open('A', { 'N.md': 'Intro\n\n[[Child]]\n', 'Child.md': '---\nphrasings: [where is my money]\n---\nChild text', 'Z.md': '[[Child]]' });
  await d.go('N');
  await d.ev(async () => { const t = __sakTest.docText(); await __sakTest.setMode('code'); const from = t.indexOf('[[Child]]'); await __sakTest.mergeLinkedHere({ target: 'Child', from, to: from + 9 }, from); });
  const n = await d.disk('N.md'); has(n, 'where is my money'); has(n, 'Child text');
  eq(await d.disk('Z.md'), '[[N#Child|Child]]');
  await d.p.click('.toast >> text=Undo'); await d.wait(() => __sak.index.notes.has('Child.md'));
  eq(await d.disk('Z.md'), '[[Child]]'); eq((await d.disk('N.md')).trim(), 'Intro\n\n[[Child]]');
});

// ---------------------------------------------------------------- details
story('I add an alias in Info and the rest of the front matter stays as written', async (d) => {
  for (const [name, fm] of [['Ok', 'guide_ref: 1.10\nas-at: 2026-07-01'], ['Odd', 'title: Rates: 2026\nguide_ref: 3.20']]) {
    await d.open(name, { 'N.md': `---\n${fm}\n---\nText` });
    await d.go('N');
    await d.ev(() => __sakTest.inspTab?.('info'));
    await d.p.fill('.says.aliases input', 'Job Seeker Payment'); await d.p.press('.says.aliases input', 'Enter');
    await d.wait(() => __sak.index.notes.get('N.md').aliases.includes('Job Seeker Payment'));
    await d.save();
    const t = await d.disk('N.md');
    has(t, 'Job Seeker Payment'); has(t, fm.split('\n')[1]); has(t, name === 'Ok' ? 'guide_ref: 1.10' : 'Rates: 2026');
  }
});
story('When the drive is offline, Save says so and keeps my text', async (d) => {
  await d.open('A', { 'N.md': 'a' });
  await d.go('N'); await d.p.click(body); await d.key('End');
  await d.ev(() => { __sak.vault._w = __sak.vault.writeNote; __sak.vault.writeNote = async () => { throw new Error('drive offline'); }; });
  await d.type(' kept'); await d.key('Control+s'); await d.wait(() => /drive offline/.test(document.body.textContent));
  if (await d.ev(() => [...document.querySelectorAll('.toast')].some((t) => t.textContent.trim() === 'Saved'))) throw new Error('claimed it saved');
  await d.ev(() => { __sak.vault.writeNote = __sak.vault._w; }); await d.save();
  eq((await d.disk('N.md')).trim(), 'a kept');
});
story('I delete a note by mistake and get it back', async (d) => {
  await d.open('A', { 'N.md': 'precious', 'M.md': 'm' });
  await d.go('N'); await d.p.click('.tree-item[data-path="N.md"]', { button: 'right' }); await d.p.click('.menu >> text=/^Delete$/');
  await d.wait(() => !__sak.index.notes.has('N.md'));
  await d.p.click('.toast >> text=Undo'); await d.wait(() => __sak.index.notes.has('N.md'));
  eq(await d.disk('N.md'), 'precious');
});

// ---------------------------------------------------------------- sharing and folders
for (const mode of ['rich', 'code']) story(`A colleague edits the note while I am typing (${mode}): both stay, my cursor does not jump`, async (d) => {
  const t = 'Top line\n\nMiddle\n\nMy line\n\nEnd\n';
  await d.open('S', { 'N.md': t });
  await d.mode(mode); await d.go('N');
  await d.p.click('text=My line'); await d.key('End'); await d.type(' one');
  // their version lands on disk, and my save takes a while during which I keep typing
  await d.ev(async (t) => {
    const v = __sak.vault, w = v.writeNote.bind(v);
    const f = await (await v.root.getFileHandle('N.md')).createWritable(); await f.write(t.replace('Top line', 'Top line, changed by a colleague and much longer')); await f.close();
    v.writeNote = async (...a) => { await new Promise((r) => setTimeout(r, 400)); return w(...a); };
  }, t);
  await d.key('Control+s'); await d.p.waitForTimeout(150); await d.type(' two');
  await d.wait(() => __sakTest.docText().includes('colleague')); await d.type(' three');
  await d.p.waitForTimeout(300); await d.save(); await d.p.waitForTimeout(500);
  eq((await d.disk('N.md')).trim(), 'Top line, changed by a colleague and much longer\n\nMiddle\n\nMy line one two three\n\nEnd');
  eq((await d.files()).filter((f) => f.endsWith('.md')).length, 1, 'no conflict copies');
});
story('I switch to another folder and back: notes, settings and pins do not mix', async (d) => {
  await d.open('Work', { '.sak/settings.json': '{"attachments":"files","autolinkOnSave":true}', 'Same.md': 'work text', 'W.md': 'w' });
  await d.go('Same'); await d.ev(() => __sakTest.togglePin('Same.md'));
  await d.p.click(body); await d.key('End'); await d.type(' typed'); // not saved yet
  await d.open('Home', { 'Same.md': 'home text', 'H.md': 'h' });
  eq(await d.ev(() => [__sak.current?.path ?? null, __sak.settings.attachments, __sak.settings.autolinkOnSave, __sak.pins.length, [...__sak.index.notes.keys()].sort().join()].join('|')), '|attachments|false|0|H.md,Same.md');
  await d.go('Same'); eq((await d.shown()).trim(), 'home text');
  await d.p.waitForTimeout(2200);
  eq(await d.disk('Same.md'), 'home text');
  await d.open('Work');
  await d.wait(() => __sak.pins.length === 1 && __sak.settings.attachments === 'files');
  eq((await d.disk('Same.md')).trim(), 'work text typed');
  await d.wait(() => document.body.dataset.ready === 'semantic');
});

// four windows at a time: each story has its own browser profile
const todo = stories.filter(([n]) => !only || n.includes(only));
await Promise.all([0, 1, 2, 3].map(async () => {
  for (let s; (s = todo.shift());) {
    const [name, fn] = s;
    let d;
    try { d = await desk(); await fn(d); const bad = d.errors.filter((e) => !/drive offline/.test(e)); if (bad.length) throw new Error('page error: ' + bad[0]); console.log('ok  ', name); }
    catch (e) { failed.push(name); console.log('FAIL', name, '\n    ', e.message.split('\n').slice(0, 6).join('\n     ')); await d?.p.screenshot({ path: `/tmp/story-${failed.length}.png` }).catch(() => {}); }
    await d?.ctx.close();
  }
}));
console.log(failed.length ? `\n${failed.length} of ${stories.length} stories failed` : '\nall stories pass');
await b.close(); srv.close();
process.exit(failed.length ? 1 : 0);
