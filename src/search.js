// Hybrid search: BM25 keyword (MiniSearch) + semantic (Model2Vec chunk vectors),
// fused with reciprocal-rank fusion. Vectors are cached in .sak/semantic.json.
import MiniSearch from 'minisearch';
import { splitFrontmatter, maskCode } from './notes.js';
import { dot, toInt8, fromInt8 } from './embed.js';

const MODEL_ID = 'potion-base-8M/int8/v1';

export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const b64 = (i8) => { let s = ''; const u = new Uint8Array(i8.buffer, i8.byteOffset, i8.byteLength); for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s); };
const unb64 = (s) => { const bin = atob(s); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new Int8Array(u.buffer); };

/** Split a note body into ~600 char chunks on paragraph/heading boundaries. */
export function chunk(body, target = 600) {
  const paras = body.split(/\n\s*\n/);
  const out = [];
  let cur = '', start = 0, pos = 0, heading = '';
  for (const p of paras) {
    const h = p.match(/^#{1,6}\s+(.+)/);
    if (h) heading = h[1];
    if (cur && cur.length + p.length > target) { out.push({ text: cur, start, heading }); cur = ''; }
    if (!cur) start = pos;
    cur += (cur ? '\n\n' : '') + p;
    pos += p.length + 2;
    while (cur.length > target * 2) { out.push({ text: cur.slice(0, target * 2), start, heading }); cur = cur.slice(target * 2); start += target * 2; }
  }
  if (cur.trim()) out.push({ text: cur, start, heading });
  return out;
}

export class SearchEngine {
  constructor(index) {
    this.index = index; // NoteIndex
    this.embedder = null;
    this.mini = new MiniSearch({
      fields: ['title', 'aliases', 'tags', 'headings', 'body'],
      storeFields: ['title'],
      searchOptions: { boost: { title: 4, aliases: 3, tags: 2, headings: 1.5 }, prefix: true, fuzzy: 0.15, combineWith: 'AND' },
    });
    this.vec = new Map(); // path -> {hash, chunks:[{start, heading, v:Float32Array}], note: Float32Array}
    this.dirty = false;
  }

  setEmbedder(e) { this.embedder = e; }

  upsertKeyword(path) {
    const n = this.index.notes.get(path);
    if (!n) return;
    if (this.mini.has(path)) this.mini.discard(path);
    const { body } = splitFrontmatter(this.index.text.get(path) || '');
    this.mini.add({ id: path, title: n.title, aliases: n.aliases.join(' '), tags: n.tags.join(' '), headings: n.headings.map((h) => h.text).join(' '), body });
  }
  remove(path) {
    if (this.mini.has(path)) this.mini.discard(path);
    if (this.vec.delete(path)) this.dirty = true;
  }

  /** (Re)embed a note if its text changed. Returns true if work was done. */
  upsertVector(path) {
    if (!this.embedder) return false;
    const text = this.index.text.get(path);
    const n = this.index.notes.get(path);
    if (text == null || !n) return false;
    const h = hash(text);
    if (this.vec.get(path)?.hash === h) return false;
    const { body } = splitFrontmatter(text);
    const clean = maskCode(body).replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a).replace(/\]\([^)]*\)/g, ']');
    const chunks = [];
    for (const c of chunk(clean)) {
      const v = this.embedder.embed(`${n.title}. ${c.heading ? c.heading + '. ' : ''}${c.text}`);
      if (v) chunks.push({ start: c.start, heading: c.heading, v });
    }
    if (!chunks.length) {
      const v = this.embedder.embed(n.title + ' ' + n.tags.join(' '));
      if (v) chunks.push({ start: 0, heading: '', v });
    }
    this.vec.set(path, { hash: h, chunks, note: meanVec(chunks.map((c) => c.v)) });
    this.dirty = true;
    return true;
  }

  semantic(query, limit = 30) {
    if (!this.embedder || !this.vec.size) return [];
    const q = this.embedder.embed(query);
    if (!q) return [];
    const out = [];
    for (const [path, e] of this.vec) {
      let best = -1, bestChunk = null;
      for (const c of e.chunks) { const s = dot(q, c.v); if (s > best) { best = s; bestChunk = c; } }
      if (bestChunk) out.push({ path, score: best, start: bestChunk.start });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  keyword(query, limit = 50) {
    let r = this.mini.search(query);
    if (!r.length) r = this.mini.search(query, { combineWith: 'OR' });
    return r.slice(0, limit).map((x) => ({ path: x.id, score: x.score, terms: x.terms }));
  }

  /** mode: 'hybrid' | 'keyword' | 'semantic' */
  search(query, mode = 'hybrid', limit = 40) {
    query = query.trim();
    if (!query) return [];
    const kw = mode === 'semantic' ? [] : this.keyword(query);
    const sem = mode === 'keyword' ? [] : this.semantic(query).filter((r) => r.score > 0.2);
    const fused = new Map();
    const K = 60;
    kw.forEach((r, i) => fused.set(r.path, { path: r.path, score: 1 / (K + i), kw: r, sem: null }));
    sem.forEach((r, i) => {
      const f = fused.get(r.path) || { path: r.path, score: 0, kw: null, sem: null };
      f.score += (mode === 'semantic' ? 1 : 0.9) / (K + i);
      f.sem = r;
      fused.set(r.path, f);
    });
    return [...fused.values()].sort((a, b) => b.score - a.score).slice(0, limit);
  }

  related(path, limit = 8) {
    const e = this.vec.get(path);
    if (!e?.note) return [];
    const links = new Set(this.index.notes.get(path)?.links.map((l) => this.index.resolve(l.target, path)));
    const out = [];
    for (const [p, o] of this.vec) {
      if (p === path || !o.note) continue;
      out.push({ path: p, score: dot(e.note, o.note), linked: links.has(p) });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  serialize() {
    const notes = {};
    for (const [p, e] of this.vec) notes[p] = { h: e.hash, c: e.chunks.map((c) => [c.start, c.heading, b64(toInt8(c.v))]) };
    return JSON.stringify({ model: MODEL_ID, notes });
  }
  load(json) {
    try {
      const d = JSON.parse(json);
      if (d.model !== MODEL_ID) return;
      for (const [p, e] of Object.entries(d.notes)) {
        const chunks = e.c.map(([start, heading, v]) => ({ start, heading, v: fromInt8(unb64(v)) }));
        this.vec.set(p, { hash: e.h, chunks, note: meanVec(chunks.map((c) => c.v)) });
      }
    } catch { /* corrupt cache: rebuild */ }
  }
  /** Drop vectors for notes that no longer exist. */
  prune() {
    for (const p of this.vec.keys()) if (!this.index.notes.has(p)) { this.vec.delete(p); this.dirty = true; }
  }
}

function meanVec(vs) {
  if (!vs.length) return null;
  const v = new Float32Array(vs[0].length);
  for (const x of vs) for (let i = 0; i < v.length; i++) v[i] += x[i];
  let n = 0;
  for (let i = 0; i < v.length; i++) n += v[i] * v[i];
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}
