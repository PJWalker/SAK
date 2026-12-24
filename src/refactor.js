// Refactoring notes: extract a heading's section into its own note, and merge
// a linked note into the current one. Pure text functions (no I/O).
import { splitFrontmatter, joinFrontmatter } from './notes.js';

const HEAD_RE = /^(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);

/** Headings in `text` with their line offsets, skipping fenced code. */
export function headingsOf(text) {
  const out = [];
  let off = 0, fence = null;
  for (const line of text.split('\n')) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1];
    else if (!fence) {
      const m = HEAD_RE.exec(line);
      if (m) out.push({ level: m[1].length, text: m[2], start: off, end: off + line.length });
    }
    off += line.length + 1;
  }
  return out;
}

/** Shift every heading level in `md` by `delta` (clamped to 1..6). */
export function shiftHeadings(md, delta) {
  if (!delta) return md;
  let fence = null;
  return md.split('\n').map((line) => {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) { fence = fence ? (line.trim().startsWith(fence) ? null : fence) : f[1]; return line; }
    if (fence) return line;
    return line.replace(/^(#{1,6})(?=[ \t])/, (h) => '#'.repeat(Math.max(1, Math.min(6, h.length + delta))));
  }).join('\n');
}

/**
 * The section under the heading that contains offset `pos` (or starts there):
 * from the heading line to the next heading of the same or higher level.
 * @returns {{level, title, start, end, content}|null} offsets into `text`; content excludes the heading line
 */
export function sectionAt(text, pos) {
  const hs = headingsOf(text);
  let i = -1;
  for (let k = 0; k < hs.length; k++) if (hs[k].start <= pos) i = k;
  if (i < 0) return null;
  const h = hs[i];
  const next = hs.slice(i + 1).find((x) => x.level <= h.level);
  const end = next ? next.start : text.length;
  return { level: h.level, title: h.text.trim(), start: h.start, end, content: text.slice(h.end + 1, end) };
}

/**
 * Extract the section at `pos` into a new note.
 * @returns {{title, newNote, text}} newNote = the new note's markdown, text = the current note with the section replaced by a link
 */
export function extractSection(text, pos, linkTitle = null) {
  const s = sectionAt(text, pos);
  if (!s) return null;
  const body = shiftHeadings(s.content.replace(/^\s*\n/, '').replace(/\s*$/, '\n'), -(s.level - 1));
  const title = s.title.replace(/\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a).replace(/[*_`=~]/g, '').trim();
  const link = `[[${linkTitle || title}]]`;
  const rest = text.slice(s.end);
  const before = text.slice(0, s.start);
  const heading = text.slice(s.start, s.start + (text.slice(s.start).indexOf('\n') + 1 || text.length - s.start)).replace(/\n$/, '');
  // keep the heading, with a link to the new note under it
  const out = `${before}${heading}\n\n${link}\n${rest ? '\n' + rest.replace(/^\n+/, '') : ''}`;
  return { title, newNote: body, text: out };
}

/** Body of a link's line, if the line holds nothing but that link (and maybe a list marker). */
function soleLinkLine(text, from, to) {
  const ls = text.lastIndexOf('\n', from - 1) + 1;
  let le = text.indexOf('\n', to); if (le < 0) le = text.length;
  const line = text.slice(ls, le);
  const rest = (text.slice(ls, from) + text.slice(to, le)).replace(/^\s*([-*+]|\d+[.)])?\s*/, '').trim();
  return rest ? null : { ls, le, line };
}

/** Level of the heading the offset sits under (0 if none). */
function levelAt(text, pos) { let l = 0; for (const h of headingsOf(text)) if (h.start <= pos) l = h.level; return l; }

/**
 * Merge note `other` (its raw text, title `otherTitle`) into `text` at the link [from, to).
 * - A link alone on its line is replaced by the other note's content under a heading.
 * - A link inside a sentence becomes a link to the new heading; the content goes after that paragraph.
 * Front matter lists (tags, aliases, phrasings) are combined and the other title becomes an alias.
 */
export function mergeLinked(text, from, to, other, otherTitle, label = null) {
  const a = splitFrontmatter(text);
  const b = splitFrontmatter(other);
  const fmLen = a.raw.length;
  let body = a.body;
  const f = from - fmLen, t = to - fmLen;
  const level = Math.min(6, Math.max(2, levelAt(body, f) + 1));
  const otherBody = b.body.replace(/^\s+|\s+$/g, '');
  const hs = headingsOf(otherBody);
  const minL = hs.length ? Math.min(...hs.map((x) => x.level)) : level + 1;
  const content = shiftHeadings(otherBody, level + 1 - minL);
  const section = `${'#'.repeat(level)} ${otherTitle}\n\n${content}\n`;
  const sole = soleLinkLine(body, f, t);
  if (sole) {
    body = body.slice(0, sole.ls) + section + body.slice(sole.le).replace(/^\n?/, '\n');
  } else {
    const ref = `[[#${otherTitle}${label ? '|' + label : '|' + otherTitle}]]`;
    body = body.slice(0, f) + ref + body.slice(t);
    const after = f + ref.length;
    const m = /\n[ \t]*\n/.exec(body.slice(after));
    const at = m ? after + m.index + m[0].length : body.length;
    body = body.slice(0, at) + (m ? '' : '\n\n') + section + (m ? '\n' : '') + body.slice(at);
  }
  const data = { ...a.data };
  for (const k of ['tags', 'aliases', 'phrasings']) { const v = [...new Set([...listOf(a.data[k]), ...listOf(b.data[k])])]; if (v.length) data[k] = v; }
  data.aliases = [...new Set([...listOf(data.aliases), otherTitle])];
  return joinFrontmatter(data, body.replace(/\n{3,}/g, '\n\n'), a.raw);
}
