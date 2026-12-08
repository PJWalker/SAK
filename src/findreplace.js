// Find & replace helpers shared by the in-note find bar and "Replace in all notes".
import { splitFrontmatter } from './notes.js';

const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Build a global RegExp for a query. Returns null for an empty query,
 * or {error} for an invalid regular expression.
 */
export function buildRegex(query, { caseSensitive = false, wholeWord = false, regex = false } = {}) {
  if (!query) return null;
  let src = regex ? query : escRe(query);
  if (wholeWord) src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
  try { return new RegExp(src, 'gmu' + (caseSensitive ? '' : 'i')); } catch (e) {
    try { if (!wholeWord) return new RegExp(src, 'gm' + (caseSensitive ? '' : 'i')); } catch { /* fall through */ }
    return { error: e.message };
  }
}

/** All matches of `re` in `text`, as [{index, length, text}]. Zero-length matches are skipped. */
export function findAll(text, re, from = 0, to = text.length) {
  if (!re || re.error) return [];
  const out = [];
  re.lastIndex = from;
  let m;
  while ((m = re.exec(text)) && m.index < to) {
    if (!m[0].length) { re.lastIndex++; continue; }
    if (m.index + m[0].length > to) break;
    out.push({ index: m.index, length: m[0].length, text: m[0], groups: m.slice(1) });
  }
  return out;
}

/** The replacement text for one match: $1-style groups in regex mode, literal otherwise. */
export function expandReplacement(match, replacement, regex) {
  if (!regex) return replacement;
  return replacement.replace(/\$(\$|&|\d{1,2})/g, (all, g) => (g === '$' ? '$' : g === '&' ? match.text : match.groups[Number(g) - 1] ?? ''));
}

/** Apply replacements for `matches` (from findAll on `text`) and return the new text. */
export function applyReplacements(text, matches, replacement, regex) {
  let out = '', last = 0;
  for (const m of [...matches].sort((a, b) => a.index - b.index)) {
    out += text.slice(last, m.index) + expandReplacement(m, replacement, regex);
    last = m.index + m.length;
  }
  return out + text.slice(last);
}

/** Matches in a note, optionally skipping front matter. */
export function noteMatches(raw, re, { includeFrontmatter = false } = {}) {
  const start = includeFrontmatter ? 0 : splitFrontmatter(raw).raw.length;
  return findAll(raw, re, start);
}

/** One line of context around a match, for result lists. */
export function context(text, index, length, radius = 50) {
  const ls = text.lastIndexOf('\n', index - 1) + 1;
  let le = text.indexOf('\n', index + length); if (le < 0) le = text.length;
  const s = Math.max(ls, index - radius), e = Math.min(le, index + length + radius);
  return { before: (s > ls ? '…' : '') + text.slice(s, index), match: text.slice(index, index + length), after: text.slice(index + length, e) + (e < le ? '…' : ''), line: text.slice(0, index).split('\n').length };
}
