// End-to-end test of the retrieval and upkeep features: vocabulary, learning
// search, template, review, duplicates, suggested tags, embeds and values.
// All note content here is made up.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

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
page.on('dialog', (d) => d.accept(d.message().startsWith('Name for this table') ? 'example-rates' : 'test phrasing'));
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); errors.push(name); } };
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const write = (p, t) => ev(async ([p, t]) => { await __sak.vault.write(p, t); await __sakTest.scan(); }, [p, t]);
const open = (p) => ev((p) => __sakTest.openNote(p), p);
const search = async (q) => { await page.fill('#search-input', q); await page.waitForTimeout(400); return ev(() => [...document.querySelectorAll('#search-results .result')].map((x) => x.querySelector('.t').firstChild.textContent)); };

const NOTES = {
  'Payments/JobSeeker Payment.md': '---\nsays: []\nchecked: 2025-01-10\n---\n## Question\nCan someone get JobSeeker Payment while studying part time?\n\n## Answer\nUsually yes, if they meet mutual obligation requirements. The rate is {{Example rates#Single}} a fortnight.\n',
  'Payments/Carer Allowance.md': '---\ntags: [carers]\n---\n## Question\nWho can get Carer Allowance?\n\n## Answer\nA person giving daily care to someone with a disability or medical condition.\n',
  'Payments/Carer Payment.md': '---\ntags: [carers]\n---\n## Question\nWhat is Carer Payment?\n\n## Answer\nIncome support for people who give constant care.\n',
  'Admin/Change of address.md': '## Question\nHow does a client update their address?\n\n## Answer\nOnline account, app, or phone. Confirm identity first.\n',
  'Example rates.md': '# Example rates\n\nMade-up figures for testing.\n\n| Situation | Fortnightly |\n| --- | --- |\n| Single | $100.00 |\n| Couple, each | $90.00 |\n\n^example-rates\n',
};

await page.goto(`http://localhost:${port}/sak.html`);
await step('open vault', async () => {
  await page.click('#btn-browser');
  await page.waitForFunction(() => __sak.index.notes.size >= 3);
  for (const [p, t] of Object.entries(NOTES)) await ev(([p, t]) => __sak.vault.write(p, t), [p, t]);
  await ev(() => __sakTest.scan());
  await page.waitForFunction(() => /semantic index ready/.test(document.querySelector('#st-index').textContent), null, { timeout: 30000 });
  if (!(await ev(() => __sak.search.sp.size > 5))) throw new Error('sparse index empty');
});

await step('vocabulary: starter note + expansion', async () => {
  await page.keyboard.press('Control+/'); await page.keyboard.type('vocabulary'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => __sak.current?.path === 'Vocabulary.md');
  await page.waitForFunction(() => __sak.search.vocab.size > 5);
  let r = await search('dole while studying');
  if (r[0] !== 'JobSeeker Payment') throw new Error('dole: ' + r);
  r = await search('jobseeka');
  if (r[0] !== 'JobSeeker Payment') throw new Error('misspelling: ' + r);
  await page.screenshot({ path: shots + '/f01-vocab-search.png' });
});

await step('result card shows the answer, with values filled in', async () => {
  await search('JSP');
  const ans = await ev(() => document.querySelector('#search-results .result .ans')?.textContent);
  if (!ans?.includes('$100.00')) throw new Error('answer: ' + ans);
});

await step('learning search offers to add phrasings', async () => {
  await search('zqx unknown thing');
  await page.waitForTimeout(1700);
  await search('Carer Allowance');
  await page.waitForTimeout(200);
  await ev(() => [...document.querySelectorAll('#search-results .result')].find((x) => x.textContent.startsWith('Carer Allowance')).click());
  await page.waitForSelector('.banner.phrasing');
  await page.screenshot({ path: shots + '/f02-phrasing-banner.png' });
  await ev(() => document.querySelector('.banner.phrasing .btn.primary').click());
  await page.waitForFunction(() => /zqx unknown thing/.test(__sak.index.text.get('Payments/Carer Allowance.md')));
  const r = await search('zqx unknown');
  if (r[0] !== 'Carer Allowance') throw new Error('learned phrasing not found: ' + r);
});

await step('search gaps list', async () => {
  await search('qqq no such policy');
  await page.waitForTimeout(1700);
  await ev(() => __sakTest.endSearchSession());
  await ev(() => __sakTest.openGaps());
  const t = await ev(() => document.querySelector('#list-body').textContent);
  if (!t.includes('qqq no such policy')) throw new Error(t);
  await page.screenshot({ path: shots + '/f03-gaps.png' });
  await ev(() => document.querySelector('#list-dialog').close());
});

await step('template for new notes', async () => {
  await ev(() => __sakTest.newNote('', 'Template test'));
  await page.waitForFunction(() => __sak.current?.path === 'Template test.md');
  const t = await ev(() => __sak.current.text || __sak.index.text.get('Template test.md'));
  for (const s of ['## Question', '## Context', '## Cause', '## Answer', 'checked:']) if (!t.includes(s)) throw new Error('missing ' + s + ' in ' + t);
  await page.screenshot({ path: shots + '/f04-template.png' });
});

await step('value and table embeds render and stay in sync', async () => {
  await write('Embed test.md', 'Single rate: {{Example rates#Single}}. Couple: {{Example rates#^example-rates > Couple, each > Fortnightly}}.\n\n![[Example rates#^example-rates]]\n');
  await open('Embed test.md');
  await page.waitForSelector('.rich .rich-value');
  const vals = await ev(() => [...document.querySelectorAll('.rich .rich-value')].map((x) => x.textContent));
  if (vals.join() !== '$100.00,$90.00') throw new Error('values ' + vals);
  if (!(await ev(() => document.querySelector('.rich-transclusion table')?.textContent.includes('$90.00')))) throw new Error('table embed missing');
  const md = await ev(() => __sakTest.docText());
  if (!md.includes('{{Example rates#Single}}') || !md.includes('![[Example rates#^example-rates]]')) throw new Error('round trip: ' + md);
  await page.screenshot({ path: shots + '/f05-embeds.png' });
  await write('Example rates.md', NOTES['Example rates.md'].replace('$100.00', '$105.50'));
  await page.waitForFunction(() => document.querySelector('.rich .rich-value').textContent === '$105.50');
  if (!(await ev(() => document.querySelector('.rich-transclusion table').textContent.includes('$105.50')))) throw new Error('table not refreshed');
});

await step('{{ autocomplete inserts a value', async () => {
  await ev(() => __sakTest.rich().editor.commands.focus('end'));
  await page.keyboard.type(' Rate {{couple');
  await page.waitForSelector('.suggest');
  await page.screenshot({ path: shots + '/f06-value-suggest.png' });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const md = await ev(() => __sakTest.docText());
  if (!/Rate \{\{Example rates#\^example-rates > Couple, each\}\}/.test(md)) throw new Error(JSON.stringify(md));
});

await step('insert data table command', async () => {
  await open('Template test.md');
  await ev(() => __sakTest.rich().editor.commands.focus('end'));
  await page.keyboard.press('Control+/'); await page.keyboard.type('insert a data table'); await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const md = await ev(() => __sakTest.docText());
  if (!/\| Item\s+\| Value\s+\|[\s\S]*\^example-rates/.test(md)) throw new Error(JSON.stringify(md));
});

await step('use-based review', async () => {
  await open('Payments/JobSeeker Payment.md');
  const label = await ev(() => document.querySelector('#note-meta .age').textContent);
  if (!/months ago|years ago/.test(label)) throw new Error(label);
  await ev(() => [...document.querySelectorAll('#note-meta button')].find((b) => b.textContent === 'Still right').click());
  await page.waitForFunction(() => /checked: '?\d{4}-\d\d-\d\d/.test(__sak.index.text.get('Payments/JobSeeker Payment.md')) && /today/.test(document.querySelector('#note-meta .age').textContent));
  await ev(() => [...document.querySelectorAll('#note-meta button')].find((b) => b.textContent === 'Needs update').click());
  await page.waitForFunction(() => /needs-review/.test(__sak.index.text.get('Payments/JobSeeker Payment.md')));
  await ev(() => __sakTest.openReviewQueue());
  const first = await ev(() => document.querySelector('#list-body .lrow .t').textContent);
  if (first !== 'JobSeeker Payment') throw new Error('queue first: ' + first);
  await page.screenshot({ path: shots + '/f07-review-queue.png' });
  await ev(() => document.querySelector('#list-dialog').close());
  await page.screenshot({ path: shots + '/f08-note-meta.png' });
});

await step('suggested tags', async () => {
  await write('Payments/Study and Newstart.md', 'A client on Newstart asked about study. Also see carers who give daily care to someone with a disability and constant care.\n');
  await open('Payments/Study and Newstart.md');
  await ev(() => document.querySelector('#insp-tabs [data-tab="info"]').click());
  await page.waitForTimeout(300);
  const s = await ev(() => [...document.querySelectorAll('#insp-info .chip.sugg')].map((x) => x.textContent));
  if (!s.includes('+ #jobseeker-payment')) throw new Error('suggestions: ' + s);
  await page.screenshot({ path: shots + '/f09-suggested-tags.png' });
});

await step('duplicate check on a new note + merge', async () => {
  await write('Admin/Updating an address.md', '## Question\nHow does a client update their address?\n\n## Answer\nOnline account, app, or phone. Confirm identity first.\n');
  await page.waitForFunction(() => __sak.dupes.length > 0, null, { timeout: 15000 });
  await open('Admin/Updating an address.md');
  await page.waitForSelector('.banner.dupe');
  await page.screenshot({ path: shots + '/f10-duplicate.png' });
  await ev(() => [...document.querySelectorAll('.banner.dupe .btn')].find((b) => b.textContent === 'Merge into it').click());
  await page.waitForFunction(() => __sak.current?.path === 'Admin/Change of address.md' && !__sak.index.notes.has('Admin/Updating an address.md'));
  const t = await ev(() => __sak.index.text.get('Admin/Change of address.md'));
  if (!/aliases:[\s\S]*Updating an address/.test(t) || !t.includes('Merged from')) throw new Error(t);
});

await step('rename updates {{value}} references', async () => {
  await ev(async () => { await __sakTest.openNote('Example rates.md'); document.querySelector('#title-input').value = 'Sample rates'; document.querySelector('#title-input').dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => /\{\{Sample rates#Single\}\}/.test(__sak.index.text.get('Embed test.md') || ''), null, { timeout: 5000 });
});

console.log(errors.length ? '\nERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close();
srv.close();
process.exit(errors.length ? 1 : 0);
