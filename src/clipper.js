// The "Clip to SAK" bookmarklet. It runs on the page being read, in the user's
// browser, and copies the page (or the selected part) as clean Markdown, ready to
// paste into a SAK note. It sends nothing anywhere.
import { clipToMarkdown } from './htmlmd.js';

const pad = (n) => String(n).padStart(2, '0');
const today = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const yamlStr = (s) => JSON.stringify(String(s));

/** The page's HTML without what the reader can't see (CSS-hidden menus, pop-ups). */
function visibleHtml() {
  const MARK = 'data-sak-hidden';
  const marked = [];
  for (const el of document.body.querySelectorAll('*')) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || (cs.position === 'fixed' && el.tagName !== 'MAIN' && !el.querySelector('h1, article'))) { el.setAttribute(MARK, ''); marked.push(el); }
  }
  const clone = document.documentElement.cloneNode(true);
  marked.forEach((el) => el.removeAttribute(MARK));
  clone.querySelectorAll(`[${MARK}]`).forEach((el) => el.remove());
  return '<!doctype html>' + clone.outerHTML;
}

function selectionHtml() {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return null;
  const box = document.createElement('div');
  for (let i = 0; i < sel.rangeCount; i++) box.append(sel.getRangeAt(i).cloneContents());
  return `<!doctype html><html><head><title>${document.title.replace(/</g, '&lt;')}</title></head><body>${box.innerHTML}</body></html>`;
}

export function clipPage() {
  const part = selectionHtml();
  const r = clipToMarkdown(part || visibleHtml(), { distill: !part, baseUrl: location.href });
  const title = (r.title || document.title || location.hostname).replace(/\s+/g, ' ').trim();
  const fm = ['---', `source: ${yamlStr(location.href)}`, `imported: ${today()}`, 'tags: [clipped]', '---'].join('\n');
  return `${fm}\n# ${title}\n\n${r.markdown.trim()}\n`;
}

function notice(msg, md) {
  const host = document.createElement('div');
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    .b{position:fixed;z-index:2147483647;right:16px;bottom:16px;max-width:420px;font:14px/1.4 system-ui,sans-serif;background:#1f2330;color:#fff;border-radius:12px;padding:12px 14px;box-shadow:0 8px 30px rgba(0,0,0,.3)}
    textarea{width:100%;height:160px;margin-top:8px;font:12px ui-monospace,monospace}
    button{margin-top:8px;font:inherit;border:0;border-radius:8px;padding:4px 10px;cursor:pointer}</style>
    <div class="b"><div class="m"></div></div>`;
  root.querySelector('.m').textContent = msg;
  const b = root.querySelector('.b');
  if (md != null) {
    const ta = document.createElement('textarea');
    ta.value = md;
    b.append(ta);
    setTimeout(() => { ta.focus(); ta.select(); }, 0);
  }
  const close = document.createElement('button');
  close.textContent = 'Close';
  close.onclick = () => host.remove();
  b.append(close);
  document.documentElement.append(host);
  if (md == null) setTimeout(() => host.remove(), 4000);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back */ }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
  document.documentElement.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* blocked */ }
  ta.remove();
  return ok;
}

export async function run() {
  let md;
  try { md = clipPage(); } catch (e) { notice(`Clip to SAK couldn't read this page: ${e.message}`); return; }
  if (await copy(md)) notice('Copied as Markdown. In SAK, make a new note (Ctrl+N) and paste (Ctrl+V).');
  else notice('Your browser blocked copying. Press Ctrl+C now, then paste into a new SAK note.', md);
}

if (!globalThis.__SAK_CLIPPER_NO_RUN) run();
