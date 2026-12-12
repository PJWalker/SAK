// End-to-end test of the on-device AI features with a stand-in for Edge's
// built-in model (window.LanguageModel), plus a check that nothing shows or
// breaks when the model isn't there.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve('dist');
const srv = http.createServer((req, res) => { const f = path.join(root, decodeURIComponent(req.url.split('?')[0])); fs.existsSync(f) ? (res.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : 'text/html' }), fs.createReadStream(f).pipe(res)) : (res.writeHead(404), res.end()); }).listen(0);
const port = srv.address().port;
const shots = process.env.SHOTS || '/tmp';
const b = await chromium.launch({ executablePath: process.env.CHROME || '/opt/pw-browsers/chromium', args: ['--no-sandbox'] });
const errors = [];
const step = async (name, fn) => { try { await fn(); console.log('ok  ', name); } catch (e) { console.log('FAIL', name, e.message.split('\n')[0]); errors.push(name); } };

// A fake model: answers by which system prompt it was given. The phrasing reply
// carries zero-width characters, as a watermark would.
function fakeModel() {
  window.__aiCalls = [];
  window.Rewriter = {
    availability: async () => 'available',
    create: async (opts) => ({
      destroy() {},
      async rewrite(text) { window.__rwOpts = opts; return '\u200B\u034F\u2060\u200B' + text.replace(/customer/g, 'client') + '\u200B\u034F\u2060\u200B'; },
    }),
  };
  window.LanguageModel = {
    availability: async () => 'available',
    create: async ({ initialPrompts }) => {
      const sys = initialPrompts?.[0]?.content || '';
      return {
        destroy() {},
        async prompt(text) {
          window.__aiCalls.push(sys.slice(0, 20));
          await new Promise((r) => setTimeout(r, 50));
          if (/ways a member of the public/.test(sys)) return JSON.stringify({ phrasings: ['My payment​ stopped', 'why didn⁠t I get paid', 'Payment suspension', 'centrelink cut me off', 'x'] });
          if (/rewrite search queries/.test(sys)) return JSON.stringify({ queries: ['payment suspension'] });
          if (/where a note answers/.test(sys)) { const m = text.match(/\[(\d+)\][^\n]*lift the suspension/); return JSON.stringify({ passage: m ? Number(m[1]) : 0 }); }
          if (/You edit notes/.test(sys)) return '\u200B\u034F\u2060\u200B' + text.replace(/customer/g, 'client');
          return '{}';
        },
      };
    },
  };
}

const NOTE = `# Payment suspension

A payment is suspended when a customer doesn't report income by the due date.

Check the customer's record for the last report date and any compliance flags.

To lift the suspension, have the customer report now; payment resumes and arrears are paid if within 13 weeks.

Escalate to a team leader if the record shows a debt hold.
`;

async function openApp(withModel) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  if (withModel) await ctx.addInitScript(fakeModel);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
  page.on('request', (r) => { if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(`http://localhost:${port}/`)) errors.push('NETWORK: ' + r.url()); });
  await page.goto(`http://localhost:${port}/sak.html`);
  await page.click('#btn-browser');
  await page.waitForFunction(() => __sak.index.notes.size >= 3);
  await page.waitForFunction(() => /ready/.test(document.querySelector('#st-index').textContent), null, { timeout: 20000 });
  await page.evaluate(async (t) => { await __sak.vault.write('Payment suspension.md', t); await __sak.vault.write('Debts.md', '# Debts\n\nRecovering an overpayment through withholding.\n'); await __sakTest.scan(); }, NOTE);
  return { ctx, page, ev: (fn, ...a) => page.evaluate(fn, ...a) };
}

{
  const { ctx, page, ev } = await openApp(true);
  await step('phrasings written into front matter, watermark stripped, title skipped', async () => {
    await ev(() => __sakTest.openNote('Payment suspension.md'));
    const ok = await ev(() => __sakTest.writeAiPhrasings('Payment suspension.md'));
    if (!ok) throw new Error('writeAiPhrasings returned false');
    await page.waitForFunction(() => /phrasings:/.test(__sak.index.text.get('Payment suspension.md')));
    const fm = await ev(() => __sak.current.text);
    for (const want of ['my payment stopped', 'why didnt i get paid', 'centrelink cut me off']) if (!fm.includes(want)) throw new Error(`missing ${want}: ${fm.slice(0, 300)}`);
    if (/​|⁠/.test(fm)) throw new Error('watermark characters kept');
    if (/- payment suspension/i.test(fm)) throw new Error('title repeated as a phrasing');
    if (!fm.includes('To lift the suspension')) throw new Error('body changed');
  });
  await step('same text: model not asked again; removed phrasing never comes back', async () => {
    const n = await ev(() => __aiCalls.length);
    await ev(() => __sakTest.writeAiPhrasings('Payment suspension.md'));
    if ((await ev(() => __aiCalls.length)) !== n) throw new Error('model asked again for unchanged note');
    await ev(() => { const t = __sakTest.docText().replace(/\n  - centrelink cut me off|, 'centrelink cut me off'|, centrelink cut me off|- centrelink cut me off\n/, ''); __sakTest.replaceDoc(t); });
    await ev(() => __sakTest.saveNow());
    if (/centrelink cut me off/.test(await ev(() => __sak.current.text))) throw new Error('could not remove phrasing in test');
    await ev(() => __sakTest.writeAiPhrasings('Payment suspension.md', { force: true }));
    const t = await ev(() => __sak.current.text);
    if (/centrelink cut me off/.test(t)) throw new Error('rejected phrasing came back');
    if (!/my payment stopped/.test(t)) throw new Error('phrasings lost on rewrite');
  });
  await step('Info panel marks model phrasings', async () => {
    await ev(() => __sakTest.inspTab('info'));
    await page.waitForSelector('.chip.phr.ai');
    await page.screenshot({ path: shots + '/ai-01-phrasings.png' });
  });
  await step('search finds the note by a generated phrasing', async () => {
    const r = await ev(() => __sak.search.search('why didnt i get paid', 'keyword'));
    if (r[0]?.path !== 'Payment suspension.md') throw new Error(JSON.stringify(r.map((x) => x.path)));
  });
  await step('save schedules phrasings for the note', async () => {
    await ev(() => { __sakTest.replaceDoc(__sakTest.docText() + '\nOne more line.\n'); return __sakTest.saveNow(); });
    if (!(await ev(() => __sakTest.aiPending().has('Payment suspension.md')))) throw new Error('not scheduled');
  });
  await step('a search that misses is reworded', async () => {
    await ev(() => __sakTest.openNote('Debts.md'));
    await page.keyboard.press('Control+Shift+F');
    await page.fill('#search-input', 'zzgarble stoppage thing');
    await page.waitForSelector('#search-results .ai-also', { timeout: 8000 });
    const t = await ev(() => document.querySelector('#search-results').innerText);
    if (!/Also searched: payment suspension/.test(t)) throw new Error(t);
    if (!(await ev(() => !!document.querySelector('#search-results .result[data-path="Payment suspension.md"] .badge.alt')))) throw new Error('no reworded result');
    await page.screenshot({ path: shots + '/ai-02-reworded.png' });
  });
  await step('opening a result highlights the passage that answers', async () => {
    await page.fill('#search-input', 'how do I get their payment back on');
    await page.waitForSelector('#search-results .result[data-path="Payment suspension.md"]', { timeout: 8000 });
    await page.click('#search-results .result[data-path="Payment suspension.md"]');
    await page.waitForFunction(() => document.querySelector('#pane-edit.answer-flash') && /To lift the suspension/.test(window.getSelection().toString() + (document.querySelector('.find-cur')?.closest('p')?.textContent || '')), null, { timeout: 8000 });
    await page.screenshot({ path: shots + '/ai-03-answer.png' });
  });
  const selectPara = () => ev(() => { const ed = __sakTest.rich().editor; let from = null, to = null; ed.state.doc.descendants((n, pos) => { if (from == null && n.isTextblock && /Check the customer/.test(n.textContent)) { from = pos + 1; to = pos + 1 + n.content.size; } }); ed.commands.setTextSelection({ from, to }); });
  await step('rewrite selection in WYSIWYG (one paragraph) and undo', async () => {
    await ev(() => __sakTest.openNote('Payment suspension.md'));
    await page.waitForFunction(() => __sak.current?.path === 'Payment suspension.md');
    await page.click('.ProseMirror p:has-text("Check the customer")', { button: 'right' });
    await page.waitForSelector('.menu');
    if (!(await ev(() => [...document.querySelectorAll('.menu button')].some((b) => /^Rewrite/.test(b.textContent))))) throw new Error('no Rewrite in menu');
    await page.keyboard.press('Escape');
    await selectPara();
    await ev(() => __sakTest.rewriteSelection('shorter'));
    await page.waitForFunction(() => /Check the client's record/.test(__sakTest.docText()));
    const t = await ev(() => __sakTest.docText());
    if (/[\u200B\u034F\u2060]/.test(t)) throw new Error('watermark kept');
    if (!/A payment is suspended when a customer/.test(t)) throw new Error('other paragraph changed');
    if ((await ev(() => __rwOpts.length)) !== 'shorter') throw new Error('length option not passed');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Check the customer's record/.test(__sakTest.docText()));
  });
  await step('rewrite across paragraphs in WYSIWYG keeps paragraphs', async () => {
    await ev(() => { const ed = __sakTest.rich().editor; let from = null, to = null; ed.state.doc.descendants((n, pos) => { if (n.isTextblock && /Check the customer/.test(n.textContent)) from = pos + 3; if (n.isTextblock && /To lift/.test(n.textContent)) to = pos + 8; }); ed.commands.setTextSelection({ from, to }); });
    await ev(() => __sakTest.rewriteSelection('plain'));
    await page.waitForFunction(() => /have the client report/.test(__sakTest.docText()));
    const t = await ev(() => __sakTest.docText());
    if (!/\n\nCheck the client's record[^\n]*\n\nTo lift the suspension, have the client report[^\n]*\n\nEscalate/.test(t)) throw new Error(JSON.stringify(t));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /have the customer report/.test(__sakTest.docText()));
  });
  await step('without the Rewriter API, rewriting falls back to the Prompt API', async () => {
    await ev(() => { window.__RW = window.Rewriter; delete window.Rewriter; });
    await ev(() => __sakTest.renderAiStatus(true));
    await selectPara();
    const n = await ev(() => __aiCalls.length);
    await ev(() => __sakTest.rewriteSelection('plain'));
    await page.waitForFunction((n) => __aiCalls.length > n, n);
    await page.waitForFunction(() => /Check the client's record/.test(__sakTest.docText()));
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => /Check the customer's record/.test(__sakTest.docText()));
    await ev(() => { window.Rewriter = window.__RW; });
    await ev(() => __sakTest.renderAiStatus(true));
  });
  await step('rewrite a multi-paragraph selection in Code mode', async () => {
    await ev(() => __sakTest.setMode('code'));
    await page.waitForFunction(() => !!document.querySelector('.cm-editor'));
    await ev(() => { const e = __sakTest.ed(); const t = __sakTest.docText(); const a = t.indexOf('Check the customer'); const b = t.indexOf('debt hold.') + 'debt hold.'.length; e.view.dispatch({ selection: { anchor: a, head: b } }); });
    await ev(() => __sakTest.rewriteSelection('formal'));
    await page.waitForFunction(() => /Check the client's record[\s\S]*have the client report/.test(__sakTest.docText()));
    if ((await ev(() => __rwOpts.format)) !== 'markdown') throw new Error('multi-line not sent as markdown');
    await ev(() => __sakTest.setMode('rich'));
  });
  await ctx.close();
}

{
  const { ctx, page, ev } = await openApp(false);
  await step('no model: nothing written, nothing shown, search works', async () => {
    if (await ev(() => __sakTest.writeAiPhrasings('Payment suspension.md'))) throw new Error('wrote without a model');
    await page.keyboard.press('Control+Shift+F');
    await page.fill('#search-input', 'zzgarble stoppage thing');
    await page.waitForTimeout(1500);
    if (await ev(() => !!document.querySelector('#search-results .ai-also, #search-results .ai-wait'))) throw new Error('AI hint shown without a model');
    await page.fill('#search-input', 'suspension');
    await page.waitForSelector('#search-results .result[data-path="Payment suspension.md"]');
    await ev(() => __sakTest.openSettings('general'));
    await page.waitForFunction(() => /not available/.test(document.querySelector('#ai-status').textContent));
    if (!(await page.isDisabled('#set-ai'))) throw new Error('AI checkbox enabled without a model');
    if (await page.isDisabled('#set-rerank')) throw new Error('rerank disabled though sak-models.js is present');
    await page.keyboard.press('Escape');
    await ev(() => __sakTest.openNote('Payment suspension.md'));
    await page.click('.ProseMirror p:has-text("Check the customer")', { button: 'right' });
    await page.waitForSelector('.menu');
    if (await ev(() => [...document.querySelectorAll('.menu button')].some((b) => /^Rewrite/.test(b.textContent)))) throw new Error('Rewrite shown without the API');
  });
  await ctx.close();
}

{
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.addInitScript(() => {
    let state = 'downloadable';
    window.LanguageModel = {
      availability: async () => state,
      create: async ({ monitor } = {}) => {
        const t = new EventTarget();
        monitor?.(t);
        for (const f of [0.25, 0.5, 1]) { await new Promise((r) => setTimeout(r, 150)); t.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: f })); }
        state = 'available';
        return { destroy() {}, prompt: async () => '{}' };
      },
    };
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.stack));
  await page.goto(`http://localhost:${port}/sak.html`);
  await page.click('#btn-browser');
  await page.waitForFunction(() => __sak.index.notes.size >= 3);
  await step('settings: model not downloaded → Download → ready', async () => {
    await page.evaluate(() => __sakTest.openSettings('general'));
    await page.waitForSelector('#ai-download:visible');
    if (!/not downloaded/.test(await page.textContent('#ai-status'))) throw new Error(await page.textContent('#ai-status'));
    if (!(await page.isDisabled('#set-ai'))) throw new Error('AI checkbox enabled before download');
    await page.screenshot({ path: shots + '/ai-04-settings.png' });
    await page.click('#ai-download');
    await page.waitForFunction(() => /Downloading… \d+%/.test(document.querySelector('#ai-status').textContent));
    await page.waitForFunction(() => /ready/.test(document.querySelector('#ai-status').textContent), null, { timeout: 5000 });
    if (await page.isVisible('#ai-download')) throw new Error('download button still shown');
    if (await page.isDisabled('#set-ai')) throw new Error('AI checkbox still disabled');
    await page.screenshot({ path: shots + '/ai-05-settings-ready.png' });
  });
  await ctx.close();
}

await b.close();
srv.close();
if (errors.length) { console.log('\nERRORS:\n' + errors.join('\n')); process.exit(1); }
console.log('\nall ok');
