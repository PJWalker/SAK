// Note parsing and the in-memory knowledge graph: titles, aliases, tags,
// [[wiki links]], backlinks and plain-text mentions of other notes.
import * as yaml from 'js-yaml';
import { stem, dirOf, joinPath } from './vault.js';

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
  const aliases = asList(data.aliases ?? data.alias);
  const tags = new Set(asList(data.tags ?? data.tag).map((t) => t.toLowerCase()));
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

export class NoteIndex {
  constructor() {
    this.notes = new Map(); // path -> parsed note
    this.text = new Map(); // path -> raw text
    this._names = null;
  }

  set(path, text) {
    this.notes.set(path, parseNote(path, text));
    this.text.set(path, text);
    this._names = null;
  }
  delete(path) { this.notes.delete(path); this.text.delete(path); this._names = null; }
  rename(from, to) {
    const t = this.text.get(from);
    this.delete(from);
    if (t !== undefined) this.set(to, t);
  }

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
    this._mentionRe = null;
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

  backlinks(path) {
    const out = [];
    for (const n of this.notes.values()) {
      if (n.path === path) continue;
      const hits = n.links.filter((l) => this.resolve(l.target, n.path) === path);
      if (hits.length) out.push({ path: n.path, snippets: hits.map((h) => this.snippet(n.path, h.index)) });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Regex matching any linkable note name, longest first, on word boundaries. */
  mentionRegex() {
    const names = this.names;
    if (this._mentionRe) return this._mentionRe;
    const list = [...names.keys()].filter((k) => {
      const n = this.notes.get(names.get(k));
      return k.length >= 3 && n?.autolink && /\p{L}/u.test(k);
    });
    list.sort((a, b) => b.length - a.length);
    this._mentionRe = list.length ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${list.map(escapeRe).join('|')})(?![\\p{L}\\p{N}_])`, 'giu') : null;
    return this._mentionRe;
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
    const { body, raw: fm } = splitFrontmatter(raw);
    const masked = maskLinks(maskCode(body));
    return [...masked.matchAll(re)].map((m) => ({ index: m.index + fm.length, length: m[0].length, text: m[0] }));
  }

  /** Plain-text mentions of `path`'s names in other notes that are not already linked. */
  unlinkedMentions(path) {
    if (!this.notes.has(path)) return [];
    const out = [];
    for (const [p, raw] of this.text) {
      if (p === path) continue;
      const hits = this.mentionHits(raw, path);
      const fmLen = splitFrontmatter(raw).raw.length;
      if (hits.length) out.push({ path: p, hits, snippets: hits.slice(0, 3).map((h) => this.snippet(p, h.index - fmLen)) });
    }
    return out;
  }

  snippet(path, index, radius = 70) {
    const { body } = splitFrontmatter(this.text.get(path) || '');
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
