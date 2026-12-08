// End-to-end tests for the {{ }} syntax and Follow mode. All note content is made up.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
const shots = process.env.SHOTS || '/tmp';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(`http://localhost:${port}/`)) errors.push('NETWORK: ' + r.url()); });
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n').slice(0, 8).join('\n     ')); errors.push(name); } };
const ev = (fn, ...a) => page.evaluate(fn, ...a);
const until = (fn, arg, ms = 8000) => page.waitForFunction(fn, arg, { timeout: ms }).catch(() => { throw new Error(`timed out: ${String(fn).slice(0, 160)}`); });
const tops = () => ev(() => [...document.querySelectorAll('#follow .follow-step')].map((s) => Math.round(s.getBoundingClientRect().top + document.querySelector('#follow .follow-body').scrollTop)));

const NOTES = {
  'Rates.md': '# Rates\n\nMade-up numbers.\n\n| Test | Limit |\n| --- | --- |\n| Single | $1,000.00 |\n',
  'Income change.md': `## Start
- [ ] Confirm identity
- [ ] Ask what changed and when

Fortnightly income: {{$income = ?}}

> [!question] Relationship status {{$status = ?}}
> - Single → [[#Single test]]
> - Partnered → [[#Partnered test]]

## Single test
> [!question] Over the income limit? {{= $income > {{Rates#Single}}}}
> - Yes → [[#Over the limit]]
> - No → [[#Under the limit]]

## Partnered test
Same as the single test, for couples.

## Over the limit
> [!failure] Not payable
> Explain the income test.

## Under the limit
> [!success] Payable
> - [ ] Submit the change

Weekly figure {{= $income / 2}}.
`,
  'Children.md': '> [!question] How many dependent children? {{$kids = ?}}\n> - 0 → [[#No children]]\n> - 1–2 → [[#Standard rate]]\n> - >= 3 → [[#Large family]]\n\n## No children\n> [!success] None\n\n## Standard rate\n> [!success] Standard\n\n## Large family\n> [!success] Large\n',
  'Plain.md': 'Just text.\n',
};

await page.goto(`http://localhost:${port}/sak.html`);
await step('open vault', async () => {
  await page.click('#btn-browser');
  await until(() => __sak.index.notes.size >= 3);
  for (const [p, t] of Object.entries(NOTES)) await ev(([p, t]) => __sak.vault.write(p, t), [p, t]);
  await ev(() => __sakTest.scan());
});

await step('Follow appears only on notes with questions or task lists', async () => {
  await ev(() => __sakTest.openNote('Plain.md'));
  await page.waitForTimeout(200);
  if (await page.locator('#note-meta button:text-is("Follow")').count()) throw new Error('Follow on a plain note');
  await ev(() => __sakTest.openNote('Income change.md'));
  await page.locator('#note-meta button:text-is("Follow")').click();
  await until(() => !document.querySelector('#follow').hidden && document.querySelectorAll('#follow .follow-step').length === 1);
});

await step('inputs, questions and suggestions; earlier steps never move', async () => {
  await page.locator('#follow .follow-step input[type=checkbox]').first().check();
  const inp = page.locator('#follow input.follow-input').first();
  await inp.fill('1200');
  await inp.press('Enter');
  const t1 = await tops();
  await page.locator('#follow .follow-a:text-is("Single")').click();
  await until(() => document.querySelectorAll('#follow .follow-step').length === 2);
  const t2 = await tops();
  if (t2[0] !== t1[0]) throw new Error('first step moved ' + JSON.stringify([t1, t2]));
  // the income is over the made-up limit: Yes is suggested
  await until(() => document.querySelector('#follow .follow-step:nth-of-type(2) .follow-a.suggested')?.textContent === 'Yes');
  if (!(await page.locator('#follow .follow-step:nth-of-type(1) .follow-a.on:text-is("Single")').count())) throw new Error('chosen answer not marked');
  if (!(await page.locator('#follow .follow-step:nth-of-type(1) input[type=checkbox]').first().isChecked())) throw new Error('tick lost');
  await page.locator('#follow .follow-a:text-is("Yes")').click();
  await until(() => document.querySelector('#follow .follow-summary pre')?.textContent.includes('Outcome: Not payable'));
  const sum = await ev(() => document.querySelector('#follow .follow-summary pre').textContent);
  for (const w of ['Fortnightly income: 1200', 'Relationship status: Single', 'Over the income limit: Yes']) if (!sum.includes(w)) throw new Error('summary: ' + sum);
  const t3 = await tops();
  if (t3[0] !== t1[0] || t3[1] !== t2[1]) throw new Error('steps moved ' + JSON.stringify([t2, t3]));
  await page.screenshot({ path: shots + '/f1-follow.png' });
});

await step('changing an earlier answer re-branches; the note file is untouched', async () => {
  await page.locator('#follow .follow-step:nth-of-type(2) .follow-a:text-is("No")').click();
  await until(() => [...document.querySelectorAll('#follow .follow-step h3')].map((x) => x.textContent).join('|') === 'Start|Single test|Under the limit');
  await until(() => document.querySelector('#follow .follow-summary pre')?.textContent.includes('Outcome: Payable'));
  if (!(await ev(() => document.querySelector('#follow').textContent.includes('Weekly figure 600')))) throw new Error('calc with input missing');
  await page.locator('#follow .follow-step:nth-of-type(1) .follow-a:text-is("Partnered")').click();
  await until(() => [...document.querySelectorAll('#follow .follow-step h3')].map((x) => x.textContent).join('|') === 'Start|Partnered test');
  await page.locator('#follow .follow-a:text-is("Next")').click();
  await until(() => document.querySelectorAll('#follow .follow-step').length === 3);
  const t = await ev(() => __sak.vault.readTextOrNull('Income change.md'));
  if (t !== NOTES['Income change.md']) throw new Error('note changed');
  await page.keyboard.press('Escape');
  await until(() => document.querySelector('#follow').hidden && !document.querySelector('#pane-edit').hidden);
});

await step('number questions pick the matching bullet', async () => {
  await ev(() => __sakTest.openNote('Children.md'));
  await page.locator('#note-meta button:text-is("Follow")').click();
  const inp = page.locator('#follow input.follow-input').first();
  await inp.fill('2');
  await inp.press('Enter');
  await until(() => document.querySelector('#follow .follow-conds li.on')?.textContent === '1–2' && document.querySelectorAll('#follow .follow-step').length === 2);
  await until(() => document.querySelector('#follow .follow-summary pre')?.textContent.includes('Outcome: Standard'));
  await inp.fill('4');
  await inp.press('Enter');
  await until(() => document.querySelector('#follow .follow-summary pre')?.textContent.includes('Outcome: Large'));
  await page.screenshot({ path: shots + '/f2-number.png' });
  await page.keyboard.press('Escape');
});

await step('the note view shows inputs as placeholders', async () => {
  await ev(() => __sakTest.openNote('Income change.md'));
  await until(() => [...document.querySelectorAll('.rich .calc-ask')].some((x) => x.textContent === '$income'));
  await page.screenshot({ path: shots + '/f3-note.png' });
});

await step('flowchart: drawn from the questions, path highlighted, click a step to follow from it', async () => {
  await ev(() => __sakTest.openNote('Income change.md'));
  await page.locator('#note-meta button:text-is("Follow")').click();
  await page.locator('#follow input.follow-input').first().fill('500');
  await page.locator('#follow input.follow-input').first().press('Enter');
  await page.locator('#follow .follow-a:text-is("Single")').click();
  await page.locator('#follow .follow-head button:text-is("Flowchart")').click();
  await until(() => document.querySelectorAll('#follow .follow-chart svg g.node').length >= 7, null, 20000);
  const labels = await ev(() => [...document.querySelectorAll('#follow .follow-chart g.node')].map((g) => g.textContent.trim()));
  for (const w of ['Start', 'Relationship status', 'Over the income limit?', '✓ Under the limit: Payable', '✕ Over the limit: Not payable']) if (!labels.includes(w)) throw new Error(JSON.stringify(labels));
  const seen = await ev(() => [...document.querySelectorAll('#follow .follow-chart g.node.seen')].length);
  if (seen < 3) throw new Error('highlight ' + seen);
  await page.screenshot({ path: shots + '/f4-chart.png' });
  await page.locator('#follow .follow-chart g.node', { hasText: 'Partnered test' }).click();
  await until(() => [...document.querySelectorAll('#follow .follow-step h3')].map((x) => x.textContent).join('|') === 'Partnered test');
  await page.keyboard.press('Escape');
});

await step('```mermaid blocks draw in the editor', async () => {
  await ev(() => __sak.vault.write('Diagram.md', 'A diagram:\n\n```mermaid\nflowchart LR\n  A[Call] --> B{ID ok?}\n  B -->|Yes| C[Help]\n```\n'));
  await ev(() => __sakTest.scan());
  await ev(() => __sakTest.openNote('Diagram.md'));
  await until(() => document.querySelectorAll('.rich .mermaid-diagram svg g.node').length === 3, null, 20000);
  await page.screenshot({ path: shots + '/f5-mermaid.png' });
});

console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : '\nno errors');
await b.close(); srv.close();
process.exit(errors.length ? 1 : 0);
