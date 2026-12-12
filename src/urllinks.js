// Web links → note links: a link to a web address that some note records in
// its front matter (`url:` or `source:`) becomes a [[link]] to that note.
// Pure text functions (no I/O), so they can be tested on their own.

/** A web address reduced to what identifies the page: no scheme, www., trailing slash or #part. */
export function urlKey(url) {
  let u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  u = u.replace(/#.*$/, '');
  try { u = decodeURI(u); } catch { /* keep as is */ }
  const m = /^https?:\/\/(?:www\.)?([^/?#]+)([^?#]*)(\?[^#]*)?$/i.exec(u);
  if (!m) return null;
  const path = m[2].replace(/\/(index\.html?)?$/i, '').replace(/\/+$/, '');
  return m[1].toLowerCase() + path + (m[3] && m[3] !== '?' ? m[3] : '');
}

/** The #part of a web address, decoded, or ''. */
export function urlFragment(url) {
  const i = String(url).indexOf('#');
  if (i < 0) return '';
  try { return decodeURIComponent(String(url).slice(i + 1)); } catch { return String(url).slice(i + 1); }
}

/** How web pages name a heading's anchor: lower case, words joined by hyphens. */
export const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/<[^>]+>/g, '').replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');

/**
 * Map of urlKey → note path, from each note's `url` and `source` front matter.
 * @param {Iterable<[string, {data?: object}]>} notes
 */
export function buildUrlMap(notes) {
  const map = new Map();
  for (const [path, n] of notes) {
    for (const k of ['url', 'source']) {
      const vals = Array.isArray(n?.data?.[k]) ? n.data[k] : [n?.data?.[k]];
      for (const v of vals) {
        const key = typeof v === 'string' ? urlKey(v) : null;
        if (key && !map.has(key)) map.set(key, path);
      }
    }
  }
  return map;
}

const blank = (s) => s.replace(/[^\n]/g, ' ');
// markdown link (not an image), <autolink>, or a bare address
const LINK_RE = /(!?)\[((?:[^\][\n]|\[[^\]\n]*\])*)\]\(\s*<?(https?:\/\/[^\s)>]+)>?(?:\s+"[^"\n]*")?\s*\)|<(https?:\/\/[^\s>]+)>|(https?:\/\/[^\s<>()[\]]+(?:\([^\s()]*\)[^\s<>()[\]]*)*)/g;

/**
 * Rewrite web links in `text` whose page is a note.
 * @param {string} text the whole note (front matter is left alone)
 * @param {object} o
 * @param {Map<string,string>} o.map from buildUrlMap
 * @param {string} [o.self] this note's path (links to itself are kept)
 * @param {(path:string)=>string} o.linkName the name to write in [[ ]] for a path
 * @param {(path:string)=>string[]} [o.headings] heading texts of a note, to keep #parts
 * @returns {{text: string, count: number}}
 */
export function webLinksToNotes(text, { map, self = null, linkName, headings = () => [] }) {
  if (!map?.size) return { text, count: 0 };
  const fmEnd = /^---\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text)?.[0].length || 0;
  // hide code and existing [[links]] so addresses inside them are left alone
  const masked = text.slice(0, fmEnd).replace(/[^\n]/g, ' ') + text.slice(fmEnd)
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, blank)
    .replace(/`[^`\n]+`/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/!?\[\[[^\]\n]*\]\]/g, blank);
  const edits = [];
  LINK_RE.lastIndex = 0;
  let m;
  while ((m = LINK_RE.exec(masked))) {
    if (m[1]) continue; // images stay images
    let url = m[3] || m[4] || m[5];
    let end = m.index + m[0].length;
    if (m[5]) { // bare address: trailing punctuation belongs to the sentence
      const trail = /[.,;:!?'"*_]+$/.exec(url)?.[0] || '';
      url = url.slice(0, url.length - trail.length);
      end -= trail.length;
    }
    const key = urlKey(url);
    const path = key && map.get(key);
    if (!path || path === self) continue;
    let label = m[3] ? text.slice(m.index + 1, m.index + 1 + m[2].length).trim() : '';
    if (label === url || urlKey(label) === key) label = '';
    const frag = urlFragment(url);
    let heading = '';
    if (frag) heading = headings(path).find((hd) => slug(hd) === slug(frag) || hd.toLowerCase() === frag.toLowerCase()) || '';
    const name = linkName(path);
    if (label && label.toLowerCase() === (heading || name).toLowerCase()) label = '';
    const lineStart = text.lastIndexOf('\n', m.index) + 1;
    const inTable = /^\s*\|/.test(text.slice(lineStart, m.index + 1));
    const sep = inTable ? '\\|' : '|';
    const clean = label.replace(/\]\]/g, '] ]').replace(/(?<!\\)\|/g, inTable ? '\\|' : '/');
    edits.push({ from: m.index, to: end, insert: `[[${name}${heading ? '#' + heading : ''}${clean ? sep + clean : ''}]]` });
  }
  let out = text;
  for (const e of edits.reverse()) out = out.slice(0, e.from) + e.insert + out.slice(e.to);
  return { text: out, count: edits.length };
}
