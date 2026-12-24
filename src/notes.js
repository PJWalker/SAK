// Note parsing and the in-memory knowledge graph: titles, aliases, tags,
// [[wiki links]], backlinks and plain-text mentions of other notes.
import * as yaml from 'js-yaml';
import { stem, dirOf, joinPath } from './vault.js';

/** FNV-1a hash of a string, base 36. */
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
export const WIKI_RE = /(!?)\[\[([^\[\]\n|#]*)(#[^\[\]\n|]*)?(?:\|([^\[\]\n]*))?\]\]/g;
const TAG_RE = /(^|[\s(,;])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu;

export function splitFrontmatter(text) {
  const m = text.match(FM_RE);
  if (!m) return { data: {}, body: text, raw: '' };
  let data = {};
  try { data = yaml.load(m[1]) || {}; } catch { data = {}; }
  if (typeof data !== 'object' || Array.isArray(data)) data = {};
  return { data, body: text.slice(m[0].length), raw: m[0] };
}

export function joinFrontmatter(data, body) {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined && v !== null && !(Array.isArray(v) && !v.length)));
  if (!Object.keys(clean).length) return body;
  return '---\n' + yaml.dump(clean, { lineWidth: -1 }).trimEnd() + '\n---\n' + body;
}

/** Replace code spans/blocks with spaces so offsets are preserved. */
export function maskCode(text) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return text
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, blank)
    .replace(/`[^`\n]+`/g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
}

const asList = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,\s]+/) : []).map((x) => String(x).replace(/^#/, '').trim()).filter(Boolean);

export function parseNote(path, text) {
  const { data, body } = splitFrontmatter(text);
  const masked = maskCode(body);
  const h1 = masked.match(/^#\s+(.+?)\s*#*\s*$/m);
  const title = (typeof data.title === 'string' && data.title.trim()) || stem(path);
  const aliases = asList(data.aliases);
  const tags = new Set(asList(data.tags).map((t) => t.toLowerCase()));
  for (const m of masked.matchAll(TAG_RE)) {
    if (/\p{L}/u.test(m[2])) tags.add(m[2].toLowerCase().replace(/[\/-]+$/, ''));
  }
  const links = [];
  for (const m of masked.matchAll(WIKI_RE)) {
    if (m[2].trim()) links.push({ target: m[2].trim(), embed: !!m[1], index: m.index });
  }
  for (const m of masked.matchAll(/\{\{([^{}#\n]+)#[^{}\n]*\}\}/g)) {
    links.push({ target: m[1].trim(), embed: true, value: true, index: m.index });
  }
  for (const m of masked.matchAll(/\[[^\]\n]*\]\(([^)\s]+\.md)(#[^)]*)?\)/gi)) {
    if (!/^[a-z]+:/i.test(m[1])) links.push({ target: joinPath(dirOf(path), decodeURI(m[1])), index: m.index, md: true });
  }
  const headings = [];
  for (const m of masked.matchAll(/^(#{1,6})\s+(.+?)\s*#*\s*$/gm)) headings.push({ level: m[1].length, text: m[2], index: m.index });
  return {
    path,
    title,
    h1: h1?.[1],
    aliases,
    tags: [...tags],
    links,
    headings,
    data,
    autolink: data.autolink !== false,
    words: (body.match(/[\p{L}\p{N}]+/gu) || []).length,
  };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (s) => s.toLowerCase().normalize('NFC');

const WORD_CH = /[\p{L}\p{N}_]/u;
const isWord = (c) => c !== undefined && WORD_CH.test(c);
/** The raw front matter block at the start of `text` ('' if none), without parsing the YAML. */
export const frontmatterRaw = (text) => text.match(FM_RE)?.[0] || '';
const nameKey = (n) => [n.title, ...n.aliases].join('\u0000');

export class NoteIndex {
  constructor() {
    this.notes = new Map(); // path -> parsed note
    this.text = new Map(); // path -> raw text
    this._names = null;
    this._matcher = null;
    this._back = null; // target path -> Set(source paths), built on first use
    this._lower = new Map(); // path -> lowercased text (fast prefilter for mentions)
    this._hash = new Map(); // path -> hash of its text
  }

  /** Hash of a note's text (cached until the text changes). */
  hashOf(path) {
    let h = this._hash.get(path);
    if (h === undefined) { const t = this.text.get(path); if (t == null) return null; h = hash(t); this._hash.set(path, h); }
    return h;
  }

  set(path, text, parsed = null) {
    const prev = this.notes.get(path);
    const n = parsed || parseNote(path, text);
    this.notes.set(path, n);
    this.text.set(path, text);
    this._lower.delete(path); this._hash.delete(path);
    // Names only change when a note is added or its title/aliases change: keep the
    // (costly) name map, mention matcher and backlink index otherwise.
    if (!prev || nameKey(prev) !== nameKey(n)) this._namesChanged();
    else if (this._back) { this._unlinkBack(path, prev); this._linkBack(n); }
  }
  delete(path) {
    const prev = this.notes.get(path);
    this.notes.delete(path); this.text.delete(path); this._lower.delete(path); this._hash.delete(path);
    if (prev) this._namesChanged();
  }
  rename(from, to) {
    const t = this.text.get(from);
    this.delete(from);
    if (t !== undefined) this.set(to, t);
  }
  /** Add many notes at once (from a cache): one names rebuild at the end. */
  setMany(entries) {
    for (const [path, text, parsed, h] of entries) { this.notes.set(path, parsed || parseNote(path, text)); this.text.set(path, text); this._lower.delete(path); if (h) this._hash.set(path, h); else this._hash.delete(path); }
    this._namesChanged();
  }
  _namesChanged() { this._names = null; this._matcher = null; this._back = null; }

  /** name (lowercase) -> path, for titles, aliases and file stems. */
  get names() {
    if (this._names) return this._names;
    const m = new Map();
    // stems first, then titles/aliases override (more intentional)
    for (const n of this.notes.values()) m.set(norm(stem(n.path)), n.path);
    for (const n of this.notes.values()) {
      m.set(norm(n.title), n.path);
      for (const a of n.aliases) m.set(norm(a), n.path);
    }
    this._names = m;
    this._matcher = null;
    return m;
  }

  /** Resolve a link target (name, path, or relative .md path) to a note path. */
  resolve(target, from = '') {
    if (!target) return null;
    const t = target.replace(/\\/g, '/').replace(/^\.\//, '');
    if (this.notes.has(t)) return t;
    if (this.notes.has(t + '.md')) return t + '.md';
    const rel = joinPath(dirOf(from), t);
    if (this.notes.has(rel)) return rel;
    if (this.notes.has(rel + '.md')) return rel + '.md';
    const key = norm(t.replace(/\.md$/i, '').split('/').pop());
    return this.names.get(norm(t)) || this.names.get(key) || null;
  }

  // ---- backlinks: a reverse link index, built once and kept up to date per note
  _linkBack(n) {
    for (const l of n.links) {
      const t = this.resolve(l.target, n.path);
      if (!t || t === n.path) continue;
      let s = this._back.get(t);
      if (!s) this._back.set(t, (s = new Set()));
      s.add(n.path);
    }
  }
  _unlinkBack(path, prev) {
    for (const l of prev.links) this._back.get(this.resolve(l.target, path))?.delete(path);
  }
  /** Paths of notes that link to `path`. */
  backlinkPaths(path) {
    if (!this._back) { this._back = new Map(); for (const n of this.notes.values()) this._linkBack(n); }
    return [...(this._back.get(path) || [])].filter((p) => this.notes.has(p));
  }
  backlinks(path) {
    const out = [];
    for (const p of this.backlinkPaths(path)) {
      const n = this.notes.get(p);
      const hits = n.links.filter((l) => this.resolve(l.target, n.path) === path);
      if (hits.length) out.push({ path: n.path, snippets: hits.map((h) => this.snippet(n.path, h.index)) });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  // ---- automatic mentions. A character trie of every linkable name, so finding mentions
  // costs the same however many notes there are (a regex alternation of thousands of names
  // took close to a second per note on a 6,000-note folder).
  _buildMatcher() {
    const names = this.names;
    const root = new Map();
    for (const k of names.keys()) {
      const n = this.notes.get(names.get(k));
      if (k.length < 3 || !n?.autolink || !/\p{L}/u.test(k)) continue;
      let node = root;
      for (const c of k) { let nx = node.get(c); if (!nx) node.set(c, (nx = new Map())); node = nx; }
      node.set('', k); // end marker holds the name
    }
    return (this._matcher = root);
  }
  /** Mentions of note names in `text`: [{index, length, text, path}], leftmost-longest, whole words only, any case. */
  mentions(text) {
    const root = this._matcher || this._buildMatcher();
    const names = this.names;
    const out = [];
    if (!root.size || !text) return out;
    let lower = text.toLowerCase();
    if (lower.length !== text.length) lower = [...text].map((c) => { const l = c.toLowerCase(); return l.length === c.length ? l : c; }).join('');
    const len = lower.length;
    for (let i = 0; i < len; i++) {
      if (!root.has(lower[i]) || (i > 0 && isWord(text[i - 1]))) continue;
      let node = root, j = i, best = -1, bestName = null;
      while (j < len) {
        node = node.get(lower[j]);
        if (!node) break;
        j++;
        const end = node.get('');
        if (end !== undefined && !isWord(text[j])) { best = j; bestName = end; }
      }
      if (best > 0) {
        out.push({ index: i, length: best - i, text: text.slice(i, best), path: names.get(bestName) });
        i = best - 1;
      }
    }
    return out;
  }

  _namesRegexFor(path) {
    const target = this.notes.get(path);
    if (!target) return null;
    const names = [target.title, stem(path), ...target.aliases].filter((s) => s.length >= 3);
    if (!names.length) return null;
    return new RegExp(`(?<![\\p{L}\\p{N}_\\[|/])(?:${[...new Set(names)].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})(?![\\p{L}\\p{N}_\\]])`, 'giu');
  }

  /** Unlinked mentions of note `path` inside `raw` (offsets into raw). */
  mentionHits(raw, path) {
    const re = this._namesRegexFor(path);
    if (!re) return [];
    const fm = frontmatterRaw(raw);
    const masked = maskLinks(maskCode(raw.slice(fm.length)));
    return [...masked.matchAll(re)].map((m) => ({ index: m.index + fm.length, length: m[0].length, text: m[0] }));
  }

  lower(path) {
    let l = this._lower.get(path);
    if (l === undefined) { l = (this.text.get(path) || '').toLowerCase(); this._lower.set(path, l); }
    return l;
  }

  /**
   * Plain-text mentions of `path`'s names in other notes that are not already linked.
   * Cheap substring test first; only notes that contain a name get the full check.
   * The async form pauses every few ms (`pause()` resolving true means stop: the result is null).
   */
  unlinkedMentions(path) {
    if (!this.notes.has(path)) return [];
    const out = [];
    const keys = this._mentionKeys(path);
    if (!keys) return out;
    for (const p of this.text.keys()) this._mentionsIn(p, path, keys, out);
    return out;
  }
  async unlinkedMentionsAsync(path, pause) {
    if (!this.notes.has(path)) return [];
    const out = [];
    const keys = this._mentionKeys(path);
    if (!keys) return out;
    let t = performance.now();
    for (const p of [...this.text.keys()]) {
      if (!this.text.has(p)) continue;
      this._mentionsIn(p, path, keys, out);
      if (performance.now() - t > 8) { if (await pause()) return null; t = performance.now(); }
    }
    return out;
  }
  _mentionKeys(path) {
    const target = this.notes.get(path);
    const keys = [target.title, stem(path), ...target.aliases].filter((s) => s.length >= 3).map((s) => s.toLowerCase());
    return keys.length ? keys : null;
  }
  _mentionsIn(p, path, keys, out) {
    if (p === path) return;
    const low = this.lower(p);
    if (!keys.some((k) => low.includes(k))) return;
    const raw = this.text.get(p);
    const hits = this.mentionHits(raw, path);
    const fmLen = frontmatterRaw(raw).length;
    if (hits.length) out.push({ path: p, hits, snippets: hits.slice(0, 3).map((h) => this.snippet(p, h.index - fmLen)) });
  }

  snippet(path, index, radius = 70) {
    const raw = this.text.get(path) || '';
    const body = raw.slice(frontmatterRaw(raw).length);
    let s = Math.max(0, index - radius), e = Math.min(body.length, index + radius);
    // snap to word boundaries
    if (s > 0) { const sp = body.indexOf(' ', s); if (sp > 0 && sp < index) s = sp + 1; }
    if (e < body.length) { const sp = body.lastIndexOf(' ', e); if (sp > index) e = sp; }
    return (s > 0 ? '…' : '') + plainText(body.slice(s, e)) + (e < body.length ? '…' : '');
  }

  tags() {
    const m = new Map();
    for (const n of this.notes.values()) for (const t of n.tags) m.set(t, (m.get(t) || 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }
}

/** Blank out existing [[links]], markdown links and URLs so mentions inside them are ignored. */
export function maskLinks(text) {
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  return text
    .replace(WIKI_RE, blank)
    .replace(/\{\{[^{}\n]*\}\}/g, blank)
    .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, blank)
    .replace(/<[^>\n]+>/g, blank)
    .replace(/\bhttps?:\/\/\S+/g, blank)
    .replace(/^#{1,6}\s.*$/gm, blank);
}

/** Turn the given mention hits (from unlinkedMentions) into [[links]] in `raw`. */
export function linkMentions(raw, hits, targetTitle) {
  let out = raw;
  for (const h of [...hits].sort((a, b) => b.index - a.index)) {
    const text = out.slice(h.index, h.index + h.length);
    const link = text.toLowerCase() === targetTitle.toLowerCase() ? `[[${text}]]` : `[[${targetTitle}|${text}]]`;
    out = out.slice(0, h.index) + link + out.slice(h.index + h.length);
  }
  return out;
}

/** Strip markdown syntax for display in snippets. */
export function plainText(md) {
  return md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/!?\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]\s+\[[ xX]\]|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|==|~~|`)/g, '')
    .replace(/(^|\W)[*_](\S[^*_]*?)[*_](?=\W|$)/g, '$1$2')
    .replace(/^\s*\|?\s*-{3,}.*$/gm, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
