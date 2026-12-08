// Embeds: show part of one note inside another, so details live in one place.
//
//   ![[Note]]                 the whole note
//   ![[Note#Heading]]         one section
//   ![[Note#^block-id]]       one block (a table, list or paragraph) marked with ^block-id
//   {{Note#Key}}              one value: a front matter `values:` entry, or the row "Key" of a table (2nd column)
//   {{Note#Row > Column}}     one table cell, by row label and column header
//   {{Note#^table > Row > Column}}  the same, only looking in the table marked ^table
//
// A block is marked by a line holding only `^block-id` right after it (after a
// blank line for tables), or by ` ^block-id` at the end of a paragraph line.
import { splitFrontmatter, plainText } from './notes.js';

export const VALUE_RE = /\{\{([^{}\n]+?)\}\}/g;
const ID_LINE = /^\s*\^([\w-]+)\s*$/;
const ID_END = /\s\^([\w-]+)\s*$/;
const isTableLine = (l) => /^\s*\|.*\|\s*$/.test(l);
const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const lc = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();

/** Parse `Note#path` (the inside of {{ }}). Empty note = the current note. */
export function parseValueRef(inner) {
  const i = inner.indexOf('#');
  if (i < 0) return null;
  const note = inner.slice(0, i).trim();
  const segs = inner.slice(i + 1).split('>').map((s) => s.trim()).filter(Boolean);
  if (!segs.length) return null;
  let table = null;
  if (segs[0].startsWith('^')) table = segs.shift().slice(1);
  return { note, table, segs };
}

/** Split a markdown table row into cell strings. */
function cells(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

/** Tables in a note body: {id, headers, rows, start, end} (line numbers). */
export function parseTables(body) {
  const lines = body.split('\n');
  const out = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
    if (inFence) continue;
    if (isTableLine(lines[i]) && i + 1 < lines.length && isSep(lines[i + 1])) {
      const start = i;
      const headers = cells(lines[i]);
      const rows = [];
      i += 2;
      while (i < lines.length && isTableLine(lines[i])) rows.push(cells(lines[i++]));
      const end = i - 1;
      let j = i;
      while (j < lines.length && !lines[j].trim()) j++;
      const id = j < lines.length && j - i <= 1 ? lines[j].match(ID_LINE)?.[1] || null : null;
      out.push({ id, headers, rows, start, end });
      i--;
    }
  }
  return out;
}

/** Look up a value in note text. Returns {value, table, row, col} or null. */
export function lookupValue(text, ref) {
  const { data, body } = splitFrontmatter(text);
  const { table, segs } = ref;
  if (!table && segs.length === 1) {
    const vals = data.values && typeof data.values === 'object' ? data.values : {};
    const k = Object.keys(vals).find((x) => lc(x) === lc(segs[0]));
    if (k != null && vals[k] != null && typeof vals[k] !== 'object') return { value: String(vals[k]), key: k };
  }
  let tables = parseTables(body);
  if (table) tables = tables.filter((t) => t.id === table);
  const rowKey = lc(segs[0]);
  const colKey = segs[1] != null ? lc(segs[1]) : null;
  for (const t of tables) {
    const row = t.rows.find((r) => lc(plainText(r[0] || '')) === rowKey);
    if (!row) continue;
    let col = 1;
    if (colKey != null) {
      col = t.headers.findIndex((h) => lc(plainText(h)) === colKey);
      if (col < 0) continue;
    }
    if (row[col] == null) continue;
    return { value: row[col], table: t.id, row: row[0], col: t.headers[col] };
  }
  return null;
}

/** Contiguous non-blank lines around line `i`. */
function blockAround(lines, i) {
  let s = i, e = i;
  while (s > 0 && lines[s - 1].trim()) s--;
  while (e < lines.length - 1 && lines[e + 1].trim()) e++;
  return [s, e];
}

/** Markdown of the block marked ^id, or null. */
export function findBlock(body, id) {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const own = lines[i].match(ID_LINE);
    if (own && own[1] === id) {
      let j = i - 1;
      while (j >= 0 && !lines[j].trim()) j--;
      if (j < 0) return null;
      const [s, e] = blockAround(lines, j);
      return lines.slice(s, e + 1).join('\n');
    }
    const end = lines[i].match(ID_END);
    if (end && end[1] === id) {
      const [s, e] = blockAround(lines, i);
      return lines.slice(s, e + 1).map((l, k) => (s + k === i ? l.replace(ID_END, '') : l)).join('\n');
    }
  }
  return null;
}

/** Markdown of the section under `heading` (without the heading line), or null. */
export function findSection(body, heading) {
  const lines = body.split('\n');
  let inFence = false, start = -1, level = 0;
  const want = lc(heading);
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(```|~~~)/.test(lines[i])) inFence = !inFence;
    if (inFence) continue;
    const m = lines[i].match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    if (start >= 0 && m[1].length <= level) return lines.slice(start, i).join('\n').trim();
    if (start < 0 && lc(m[2]) === want) { start = i + 1; level = m[1].length; }
  }
  return start >= 0 ? lines.slice(start).join('\n').trim() : null;
}

/** Markdown for ![[target#heading]] given the target note's text. */
export function embedMarkdown(text, heading) {
  const { body } = splitFrontmatter(text);
  if (!heading) return body.trim();
  const h = heading.trim();
  if (h.startsWith('^')) return findBlock(body, h.slice(1));
  return findSection(body, h);
}

/** Everything in a note that can be embedded elsewhere, for the picker. */
export function embedCatalog(title, text) {
  const { data, body } = splitFrontmatter(text);
  const out = [];
  out.push({ kind: 'note', label: title, insert: `![[${title}]]` });
  for (const m of body.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gm)) out.push({ kind: 'section', label: `${title} › ${m[2]}`, insert: `![[${title}#${m[2]}]]` });
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const id = lines[i].match(ID_LINE)?.[1] || lines[i].match(ID_END)?.[1];
    if (id) out.push({ kind: 'block', label: `${title} › ^${id}`, insert: `![[${title}#^${id}]]` });
  }
  if (data.values && typeof data.values === 'object') {
    for (const [k, v] of Object.entries(data.values)) if (typeof v !== 'object') out.push({ kind: 'value', label: `${title} › ${k}`, detail: String(v), insert: `{{${title}#${k}}}` });
  }
  for (const t of parseTables(body)) {
    for (const r of t.rows) {
      const rowName = plainText(r[0] || '');
      if (!rowName) continue;
      for (let c = 1; c < t.headers.length; c++) {
        if (r[c] == null || r[c] === '') continue;
        const col = plainText(t.headers[c]);
        const ref = c === 1 && t.headers.length === 2 ? rowName : `${rowName} > ${col}`;
        out.push({ kind: 'value', label: `${title} › ${rowName} › ${col}`, detail: plainText(r[c]), insert: `{{${title}#${t.id ? '^' + t.id + ' > ' : ''}${ref}}}` });
      }
    }
  }
  return out;
}

/**
 * The {{Note#Row > Column}} reference for a cell of the `tableIndex`th table in `text`
 * (row 0 is the first data row; col 0, the row label, gives the first figure).
 * Adds the table's ^id when an earlier table would answer the same Row > Column.
 */
export function valueRefFor(text, note, tableIndex, row, col) {
  const { body } = splitFrontmatter(text);
  const tables = parseTables(body);
  const t = tables[tableIndex];
  if (!t || row < 0 || !t.rows[row]) return null;
  const c = Math.max(1, col);
  const rowKey = plainText(t.rows[row][0] || ''), colKey = plainText(t.headers[c] || '');
  if (!rowKey || !colKey) return null;
  const ref = (id) => `{{${note}#${id ? '^' + id + ' > ' : ''}${rowKey} > ${colKey}}}`;
  const first = lookupValue(text, parseValueRef(`${note}#${rowKey} > ${colKey}`));
  const ambiguous = !first || first.table !== t.id || tables.findIndex((x) => x.rows.some((r) => lc(plainText(r[0] || '')) === lc(rowKey)) && x.headers.some((h) => lc(plainText(h)) === lc(colKey))) !== tableIndex;
  return { ref: ref(ambiguous ? t.id : null), ambiguous: ambiguous && !t.id };
}
