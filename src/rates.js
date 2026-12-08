// Payment rates import: turn "A guide to Australian Government payments" (the
// Word version), saved web pages or pasted tables into rates notes made of data
// tables, so {{Rates note#Row > Column}} and calculations always quote the
// current figures.
//
// Everything is local: the user downloads the guide or copies a table, and SAK
// reads that. Nothing is fetched.
//
// A rates note keeps the imported tables between two marker comments. Text the
// user writes outside the markers is kept on every update.
import { splitFrontmatter, plainText } from './notes.js';
import { parseTables } from './embeds.js';

export const START = '<!-- sak:rates start: this part is replaced by Settings › Update rates -->';
export const END = '<!-- sak:rates end -->';
const MONEY = /(\$\s?\d|\d[\d,]*\.\d{2}\b|\b\d+(\.\d+)?\s?%)/;
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const DATE = new RegExp(`\\b(\\d{1,2})\\s+(${MONTHS})\\s+(\\d{4})\\b`, 'i');

const clean = (s) => String(s ?? '').replace(/[   ]/g, ' ').replace(/[​-‍﻿]/g, '').replace(/\s+/g, ' ').trim();
const cellMd = (s) => clean(s).replace(/\|/g, '\\|');
export const slugId = (s) => clean(s).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'rates';

/** Strip site suffixes from a page title: "5.1.8.20 Common benefit rates | Social Security Guide" → "5.1.8.20 Common benefit rates". */
export function pageTitle(t) {
  const s = clean(t).split(/\s+[|–—]\s+|\s+-\s+(?=[A-Z][\w ]*(Guide|Services|Department|DSS)\b)/)[0];
  return s.replace(/[\\/:*?"<>|#^[\]]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

/** The "rates as at" date stated on the page, as YYYY-MM-DD, or null. */
export function findAsAt(text) {
  const t = clean(text);
  const m = t.match(new RegExp(`(?:as\\s+(?:at|from|of)|effective(?:\\s+from)?|from|on and after|commenc\\w+)\\s+(\\d{1,2}\\s+(?:${MONTHS})\\s+\\d{4})`, 'i')) || t.match(DATE);
  if (!m) return null;
  const d = (m[1] && DATE.exec(m[1])) || m;
  const month = MONTHS.split('|').findIndex((x) => x.toLowerCase() === d[2].toLowerCase()) + 1;
  return `${d[3]}-${String(month).padStart(2, '0')}-${String(d[1]).padStart(2, '0')}`;
}

/** Does a table (array of rows of cells) look like it holds rates? */
export const isRateTable = (rows) => rows.length >= 2 && rows.some((r) => r.slice(1).some((c) => MONEY.test(c)));

/** Make a grid usable as a data table: header row, unique non-empty headers, a label in column 1. */
export function normalizeTable(grid) {
  let rows = grid.map((r) => r.map(clean)).filter((r) => r.some(Boolean));
  if (!rows.length) return null;
  const width = Math.max(...rows.map((r) => r.length));
  rows = rows.map((r) => [...r, ...Array(width - r.length).fill('')]);
  // drop columns that are empty everywhere
  const keep = [...Array(width).keys()].filter((c) => rows.some((r) => r[c]));
  rows = rows.map((r) => keep.map((c) => r[c]));
  let [head, ...body] = rows;
  // a header row whose cells are all money is really data: invent headers
  if (head.slice(1).some((c) => MONEY.test(c)) && head.every((c) => !c || MONEY.test(c) || c.length < 60)) {
    if (head.slice(1).every((c) => MONEY.test(c))) { body = rows; head = rows[0].map((_, i) => (i === 0 ? 'Item' : i === 1 ? 'Rate' : `Rate ${i}`)); }
  }
  const seen = new Map();
  head = head.map((h, i) => {
    let name = h || (i === 0 ? 'Item' : `Column ${i + 1}`);
    const k = name.toLowerCase();
    if (seen.has(k)) { seen.set(k, seen.get(k) + 1); name += ` (${seen.get(k)})`; } else seen.set(k, 1);
    return name;
  });
  // repeated row labels (rowspan leftovers like "Single" twice) become unique too
  const labels = new Map();
  body = body.map((r) => {
    const k = r[0].toLowerCase();
    const n = (labels.get(k) || 0) + 1;
    labels.set(k, n);
    return n > 1 ? [`${r[0] || 'Row'} (${n})`, ...r.slice(1)] : r;
  });
  return { headers: head, rows: body };
}

/** Pasted plain text: tab-separated lines (what Edge copies from a table). */
export function tablesFromText(text) {
  const blocks = String(text).replace(/\r/g, '').split(/\n\s*\n/);
  const out = [];
  let heading = '';
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim());
    const tabbed = lines.filter((l) => l.includes('\t'));
    if (tabbed.length >= 2) {
      const pre = lines.slice(0, lines.indexOf(tabbed[0])).filter((l) => !l.includes('\t'));
      if (pre.length) heading = pre[pre.length - 1];
      const grid = lines.slice(lines.indexOf(tabbed[0])).map((l) => l.split('\t'));
      if (isRateTable(grid)) out.push({ heading: clean(heading), grid });
    } else if (lines.length && lines.length <= 2) heading = lines[lines.length - 1];
  }
  return out;
}

/** Expand an HTML table into a grid, honouring rowspan/colspan. */
function gridOf(table) {
  const grid = [];
  [...table.rows].forEach((tr, r) => {
    grid[r] ||= [];
    let c = 0;
    for (const cell of tr.cells) {
      while (grid[r][c] != null) c++;
      const txt = cell.innerText ?? cell.textContent;
      const rs = Math.max(1, Math.min(50, Number(cell.rowSpan) || 1)), cs = Math.max(1, Math.min(20, Number(cell.colSpan) || 1));
      for (let i = 0; i < rs; i++) for (let j = 0; j < cs; j++) { grid[r + i] ||= []; grid[r + i][c + j] = i === 0 && j === 0 ? txt : (j > 0 ? '' : txt); }
      c += cs;
    }
  });
  return grid.slice(0, table.rows.length).map((r) => [...r].map((x) => x ?? ''));
}

/** The nearest heading (or caption) before a table. */
function headingFor(table) {
  const cap = table.querySelector('caption');
  if (cap && clean(cap.textContent)) return clean(cap.textContent);
  let el = table;
  for (let n = 0; n < 400 && el; n++) {
    if (el.previousElementSibling) {
      el = el.previousElementSibling;
      while (el.lastElementChild && !/^(H[1-6]|TABLE)$/.test(el.tagName)) el = el.lastElementChild;
      if (/^H[1-6]$/.test(el.tagName)) return clean(el.textContent);
      if (/^(P|STRONG|B)$/.test(el.tagName) && clean(el.textContent).length < 90 && el.querySelector?.('strong,b') && clean(el.querySelector('strong,b').textContent) === clean(el.textContent)) return clean(el.textContent);
    } else el = el.parentElement;
  }
  return '';
}

/** Rate tables in an HTML page. Needs a DOM (browser). */
export function ratesFromHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,nav,header,footer,aside').forEach((e) => e.remove());
  const title = pageTitle(doc.querySelector('h1')?.textContent || doc.title || '');
  const url = doc.querySelector('link[rel=canonical]')?.getAttribute('href') || doc.querySelector('meta[property="og:url"]')?.getAttribute('content') || '';
  const tables = [];
  for (const t of doc.querySelectorAll('table')) {
    if (t.querySelector('table')) continue; // layout wrapper
    const grid = gridOf(t);
    if (isRateTable(grid)) tables.push({ heading: headingFor(t), grid });
  }
  return { title, url, asAt: findAsAt(doc.body?.textContent || ''), tables };
}

export const GUIDE_URL = 'https://www.servicesaustralia.gov.au/guide-to-australian-government-payments';
export const GUIDE_NAME = 'A guide to Australian Government payments';

/**
 * Rates from "A guide to Australian Government payments" (the Word version,
 * converted to HTML by mammoth). The guide is one long document, so it is split
 * into one rates note per payment: at the highest heading level that is used
 * for many sections. Sections without rates tables are skipped.
 */
export function guideSections(html, { url = GUIDE_URL, asAt = null } = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const body = doc.body;
  const text = body?.textContent || '';
  asAt ||= findAsAt(text);
  const heads = [...body.querySelectorAll('h1,h2,h3,h4')];
  const count = (l) => heads.filter((h) => h.tagName === 'H' + l).length;
  const level = [1, 2, 3, 4].find((l) => count(l) >= 5) || [1, 2, 3, 4].find((l) => count(l) > 0) || 0;
  const sections = [];
  let cur = { title: '', tables: [] };
  let sub = '';
  // walk top-level blocks in order (mammoth output is flat)
  for (const el of body.querySelectorAll('h1,h2,h3,h4,h5,h6,table,p')) {
    if (el.closest('table') && el.tagName !== 'TABLE') continue;
    if (/^H\d$/.test(el.tagName)) {
      const l = Number(el.tagName[1]);
      const t = clean(el.textContent);
      if (!t) continue;
      if (l <= level) { if (cur.tables.length) sections.push(cur); cur = { title: t, tables: [] }; sub = ''; }
      else sub = t;
      continue;
    }
    if (el.tagName === 'P') {
      // short bold paragraphs work as headings in some Word files
      const b = el.querySelector('strong,b');
      const t = clean(el.textContent);
      if (b && t && t.length < 90 && clean(b.textContent) === t) sub = t;
      continue;
    }
    if (el.querySelector('table')) continue;
    const grid = gridOf(el);
    if (isRateTable(grid)) cur.tables.push({ heading: sub || cur.title, grid });
  }
  if (cur.tables.length) sections.push(cur);
  return sections.map((sec) => ({
    title: pageTitle(sec.title || GUIDE_NAME),
    url: `${url}#${slugId(sec.title || 'rates')}`,
    asAt,
    tables: sec.tables,
    sourceName: GUIDE_NAME,
  }));
}

/** Markdown for the imported tables, each with a ^id from its heading. */
export function tablesMarkdown(tables) {
  const ids = new Set();
  const parts = [];
  tables.forEach((t, i) => {
    const n = normalizeTable(t.grid);
    if (!n) return;
    let id = slugId(t.heading || `table ${i + 1}`), k = 2;
    while (ids.has(id)) id = `${slugId(t.heading || 'table')}-${k++}`;
    ids.add(id);
    const md = [`| ${n.headers.map(cellMd).join(' | ')} |`, `| ${n.headers.map(() => '---').join(' | ')} |`, ...n.rows.map((r) => `| ${r.map(cellMd).join(' | ')} |`)].join('\n');
    parts.push(`${t.heading ? `### ${clean(t.heading)}\n\n` : ''}${md}\n\n^${id}`);
  });
  return parts.join('\n\n');
}

const yamlStr = (s) => (/^[\w .,/()-]+$/.test(s) && !/^\d/.test(s) ? s : JSON.stringify(s));

/**
 * The rates note text: new, or `existing` with only its marked block and
 * rate fields in front matter replaced.
 */
export function buildRatesNote({ title, url, asAt, tables, today, sourceName }, existing = null) {
  const block = `${START}\n\n${tablesMarkdown(tables)}\n\n${END}`;
  const fields = { source: url || null, 'rates-as-at': asAt || null, imported: today, checked: today };
  if (existing == null) {
    const fm = ['---', `title: ${yamlStr(title)}`, 'tags: [rates]', ...Object.entries(fields).filter(([, v]) => v).map(([k, v]) => `${k}: ${yamlStr(v)}`), '---'].join('\n');
    return `${fm}\n\nImported from ${url ? `[${sourceName ? `“${sourceName}”` : 'a saved page'}](${url})` : 'a saved page'}. Use a figure elsewhere with \`{{${title}#Row > Column}}\`, or in a calculation: \`#: {{${title}#Row > Column}} * 2\`.\n\n${block}\n\nYour own notes go here, outside the imported part, and are kept when the rates are updated.\n`;
  }
  let { raw, body } = splitFrontmatter(existing);
  // front matter: replace or add our fields, keep everything else as written
  let fm = (raw.match(/^---\r?\n([\s\S]*?)\r?\n?---/) || [])[1] || '';
  for (const [k, v] of Object.entries(fields)) {
    const re = new RegExp(`^${k}:.*$`, 'm');
    if (v == null) continue;
    fm = re.test(fm) ? fm.replace(re, `${k}: ${yamlStr(v)}`) : `${fm}${fm && !fm.endsWith('\n') ? '\n' : ''}${k}: ${yamlStr(v)}`;
  }
  const s = body.indexOf(START.slice(0, 20)), e = body.indexOf(END);
  if (s >= 0 && e > s) body = body.slice(0, s) + block + body.slice(e + END.length);
  else body = `${body.replace(/\s*$/, '')}\n\n${block}\n`;
  return `---\n${fm.replace(/\s+$/, '')}\n---\n${body.startsWith('\n') ? '' : '\n'}${body}`;
}

/** What changed between two versions of a rates note: [{table, row, col, from, to}] plus added/removed tables. */
export function diffRates(before, after) {
  const tabs = (text) => {
    const { body } = splitFrontmatter(text || '');
    const s = body.indexOf(START.slice(0, 20)), e = body.indexOf(END);
    return parseTables(s >= 0 && e > s ? body.slice(s, e) : body).filter((t) => t.id);
  };
  const a = new Map(tabs(before).map((t) => [t.id, t])), b = new Map(tabs(after).map((t) => [t.id, t]));
  const changes = [], added = [], removed = [];
  let same = 0;
  for (const [id, t] of b) {
    const o = a.get(id);
    if (!o) { added.push(id); continue; }
    for (const r of t.rows) {
      const orow = o.rows.find((x) => plainText(x[0]).toLowerCase() === plainText(r[0]).toLowerCase());
      t.headers.forEach((h, c) => {
        if (c === 0) return;
        const oc = o.headers.findIndex((x) => plainText(x).toLowerCase() === plainText(h).toLowerCase());
        const from = orow && oc >= 0 ? orow[oc] ?? '' : null;
        if (from === r[c]) same++;
        else changes.push({ table: id, row: plainText(r[0]), col: plainText(h), from, to: r[c] });
      });
    }
  }
  for (const id of a.keys()) if (!b.has(id)) removed.push(id);
  return { changes, added, removed, same };
}
