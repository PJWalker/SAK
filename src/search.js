// Hybrid search, fused with reciprocal-rank fusion:
//  - keyword: MiniSearch BM25 with stemming, length-scaled typo tolerance,
//    prefix matching and sound-alike (Double Metaphone) matching;
//  - sparse: shimmer, a learned lexical model that also matches related words;
//  - semantic: blink-8M chunk vectors (cached in .sak/semantic.json).
// Queries are expanded through the vocabulary note (synonyms, acronyms, lay terms).
import MiniSearch from 'minisearch';
import { stemmer } from 'stemmer';
import { doubleMetaphone } from 'double-metaphone';
import { splitFrontmatter, maskCode, hash } from './notes.js';
import { dot, toInt8, fromInt8 } from './embed.js';
import { sparseDotPacked, packSparse } from './sparse.js';
import { Vocabulary } from './vocab.js';

const MODEL_ID = 'blink-8M/int8/v1';

export { hash };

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

const STOP = new Set('a an and are as at be but by can do does for from has have how i if in is it its me my of on or our so that the their them then there they this to was we what when where which who why will with you your'.split(' '));

/** Lowercase + Porter stem (keeps very short words and numbers as they are). */
// Memoised: a big folder has tens of thousands of distinct words but millions of occurrences.
const memo = (fn, max = 200000) => { let m = new Map(); return (k) => { let v = m.get(k); if (v === undefined) { if (m.size >= max) m = new Map(); v = fn(k); m.set(k, v); } return v; }; };
const stemLower = memo((t) => (t.length < 4 || /\d/.test(t) ? t : stemmer(t)));
export function stemTerm(term) {
  return stemLower(term.toLowerCase());
}
const soundsOf = memo((w) => doubleMetaphone(w).filter((c) => c && c.length >= 2).map((c) => c.toLowerCase()));

/** Sound-alike codes for the words of a text (Double Metaphone, primary + alternate). */
export function phonetic(text) {
  const words = new Set(text.toLowerCase().match(/\p{L}{3,}/gu));
  const out = new Set();
  for (const w of words) {
    if (STOP.has(w)) continue;
    for (const c of soundsOf(w)) out.add(c);
  }
  return [...out];
}

/** Typo tolerance that grows with word length: none ≤3, 1 edit for 4–6 letters, 2 from 7. */
export const fuzzyFor = (term) => (term.length <= 3 ? 0 : term.length <= 6 ? 1 : 2);

const noteSays = (n) => {
  const v = n.data?.phrasings;
  return (Array.isArray(v) ? v : typeof v === 'string' ? [v] : []).map((x) => String(x).trim()).filter(Boolean);
};

export class SearchEngine {
  constructor(index) {
    this.index = index; // NoteIndex
    this.embedder = null;
    this.sparse = null;
    this.vocab = new Vocabulary();
    this.miniOpts = {
      fields: ['title', 'aliases', 'says', 'tags', 'headings', 'body', 'phon'],
      storeFields: ['title'],
      processTerm: (term, field) => (field === 'phon' ? term.toLowerCase() : STOP.has(term.toLowerCase()) && field !== 'title' ? null : stemTerm(term)),
      searchOptions: {
        boost: { title: 4, aliases: 3, says: 3, tags: 2, headings: 1.5, phon: 0.3 },
        prefix: (term) => term.length >= 2,
        fuzzy: fuzzyFor,
        maxFuzzy: 2,
        combineWith: 'AND',
        processTerm: (term) => (STOP.has(term.toLowerCase()) ? null : stemTerm(term)),
      },
    };
    this.mini = new MiniSearch(this.miniOpts);
    this.kwIds = new Map(); // path -> hash of the text in the keyword index
    this.onDerived = null; // called with a path when its sparse or semantic codes change
    this.vec = new Map(); // path -> {hash, chunks:[{start, heading, v:Float32Array}], note: Float32Array}
    this.sp = new Map(); // path -> {hash, chunks:[{start, k:Uint16Array, v:Float32Array}]}
    this.dirty = false;
  }

  setEmbedder(e) { this.embedder = e; }
  setSparse(s) { this.sparse = s; }
  setVocabulary(text) { this.vocab = new Vocabulary(text || ''); }

  upsertKeyword(path) {
    const n = this.index.notes.get(path);
    if (!n) return;
    if (this.mini.has(path)) this.mini.discard(path);
    this.kwIds.set(path, this.index.hashOf(path));
    const { body } = splitFrontmatter(this.index.text.get(path) || '');
    const says = noteSays(n);
    this.mini.add({
      id: path, title: n.title, aliases: n.aliases.join(' '), says: says.join(' · '), tags: n.tags.join(' '),
      headings: n.headings.map((h) => h.text).join(' '), body,
      phon: phonetic([n.title, ...n.aliases, ...says, body].join(' ')).join(' '),
    });
  }
  remove(path) {
    if (this.mini.has(path)) this.mini.discard(path);
    this.kwIds.delete(path);
    this.sp.delete(path);
    if (this.vec.delete(path)) this.dirty = true;
  }

  /** Text pieces to embed for a note: a header chunk (title, aliases, client phrasings) + body chunks. */
  pieces(path) {
    const text = this.index.text.get(path);
    const n = this.index.notes.get(path);
    if (text == null || !n) return null;
    const { body } = splitFrontmatter(text);
    const clean = maskCode(body).replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, a, b) => b || a).replace(/\]\([^)]*\)/g, ']').replace(/\{\{([^{}#\n]*)#([^{}\n]*)\}\}/g, '$2');
    const head = [n.title, ...n.aliases, ...noteSays(n)].join('. ');
    const out = [{ start: 0, heading: '', text: head + (n.tags.length ? '. ' + n.tags.join(' ') : '') }];
    for (const c of chunk(clean)) out.push({ start: c.start, heading: c.heading, text: `${n.title}. ${c.heading ? c.heading + '. ' : ''}${c.text}` });
    return { hash: this.index.hashOf(path), pieces: out };
  }

  /** (Re)embed a note if its text changed. Returns true if work was done. */
  upsertVector(path) {
    if (!this.embedder) return false;
    const p = this.pieces(path);
    if (!p) return false;
    this.upsertSparse(path, p);
    if (this.vec.get(path)?.hash === p.hash) return false;
    const chunks = [];
    for (const c of p.pieces) {
      const v = this.embedder.embed(c.text);
      if (v) chunks.push({ start: c.start, heading: c.heading, v });
    }
    this.vec.set(path, { hash: p.hash, chunks, note: meanVec(chunks.map((c) => c.v)) });
    this.dirty = true;
    this.onDerived?.(path);
    return true;
  }

  upsertSparse(path, p = this.pieces(path)) {
    if (!this.sparse || !p || this.sp.get(path)?.hash === p.hash) return;
    this.sp.set(path, { hash: p.hash, chunks: p.pieces.map((c) => ({ start: c.start, ...packSparse(this.sparse.encodeDocument(c.text)) })) });
    this.onDerived?.(path);
  }

  /** Does the keyword index hold an older version of this note (or none)? */
  needsKeyword(path) { return this.kwIds.get(path) !== this.index.hashOf(path); }
  /** Does this note still need sparse codes or vectors? */
  needsCodes(path) {
    const h = this.index.hashOf(path);
    return (this.sparse && this.sp.get(path)?.hash !== h) || (this.embedder && this.vec.get(path)?.hash !== h);
  }
  /** The keyword index in a form IndexedDB can store. */
  exportKeyword() { return { mini: this.mini.toJSON(), ids: Object.fromEntries(this.kwIds) }; }
  async importKeyword(rec) {
    if (!rec?.mini || !rec.ids) return false;
    try {
      this.mini = await MiniSearch.loadJSAsync(rec.mini, this.miniOpts);
      this.kwIds = new Map(Object.entries(rec.ids));
      return true;
    } catch (e) { console.warn('keyword cache unusable', e); return false; }
  }
  /** A note's sparse codes and vectors, to cache. */
  exportCodes(path) {
    const s = this.sp.get(path), v = this.vec.get(path);
    const h = this.index.hashOf(path);
    return {
      h,
      sp: s?.hash === h ? s.chunks : null,
      vec: v?.hash === h ? v.chunks.map((c) => [c.start, c.heading, toInt8(c.v)]) : null,
    };
  }
  /** Take cached codes for a note if they were made from the same text. */
  importCodes(path, rec) {
    if (!rec || rec.h !== this.index.hashOf(path)) return false;
    if (rec.sp && this.sp.get(path)?.hash !== rec.h) this.sp.set(path, { hash: rec.h, chunks: rec.sp });
    if (rec.vec && this.vec.get(path)?.hash !== rec.h) {
      const chunks = rec.vec.map(([start, heading, v]) => ({ start, heading, v: fromInt8(v) }));
      this.vec.set(path, { hash: rec.h, chunks, note: meanVec(chunks.map((c) => c.v)) });
      this.dirty = true;
    }
    return true;
  }

  semantic(query, limit = 30) {
    if (!this.embedder || !this.vec.size) return [];
    const qs = this.vocab.variants(query).map((q) => this.embedder.embed(q)).filter(Boolean);
    if (!qs.length) return [];
    const out = [];
    for (const [path, e] of this.vec) {
      let best = -1, bestChunk = null;
      for (const c of e.chunks) for (const q of qs) { const s = dot(q, c.v); if (s > best) { best = s; bestChunk = c; } }
      if (bestChunk) out.push({ path, score: best, start: bestChunk.start });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  lexical(query, limit = 30) {
    if (!this.sparse || !this.sp.size) return [];
    const variants = this.vocab.variants(query);
    const q = this.sparse.encodeQuery(variants[variants.length - 1]);
    if (!q.size) return [];
    const out = [];
    for (const [path, e] of this.sp) {
      let best = 0, start = 0;
      for (const c of e.chunks) { const s = sparseDotPacked(q, c); if (s > best) { best = s; start = c.start; } }
      if (best > 0) out.push({ path, score: best, start });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** MiniSearch query tree: every query phrase must match, as itself, a synonym, or a sound-alike. */
  keywordQuery(query, combineWith = 'AND') {
    const segs = this.vocab.segments(query).filter((s) => s.alts.length || !STOP.has(s.text));
    if (!segs.length) return null;
    const phrase = (p) => ({ queries: [p], combineWith: 'AND' });
    const sounds = (w) => {
      if (w.length < 4 || /\d/.test(w)) return [];
      const codes = doubleMetaphone(w).filter((c) => c && c.length >= 2).map((c) => c.toLowerCase());
      return codes.length ? [{ queries: [...new Set(codes)], fields: ['phon'], combineWith: 'OR', fuzzy: false, prefix: (t) => t.length >= 3, processTerm: (t) => t.toLowerCase() }] : [];
    };
    const queries = segs.map((s) => {
      const alts = [phrase(s.text), ...s.alts.map(phrase)];
      if (!s.text.includes(' ')) alts.push(...sounds(s.text));
      return alts.length === 1 ? alts[0] : { queries: alts, combineWith: 'OR' };
    });
    return { queries, combineWith };
  }

  keyword(query, limit = 50) {
    const q = this.keywordQuery(query);
    if (!q) return [];
    let r = this.mini.search(q), loose = false;
    if (!r.length) {
      const loose_ = this.keywordQuery(query, 'OR');
      const need = Math.ceil(loose_.queries.length / 2);
      r = this.mini.search(loose_).filter((x) => x.queryTerms.length >= need);
      loose = true;
    }
    return r.slice(0, limit).map((x) => ({ path: x.id, score: x.score, loose, terms: Object.entries(x.match).filter(([, f]) => f.some((k) => k !== 'phon')).map(([t]) => t) }));
  }

  /** mode: 'hybrid' | 'keyword' | 'semantic' */
  search(query, mode = 'hybrid', limit = 40) {
    query = query.trim();
    if (!query) return [];
    const kw = mode === 'semantic' ? [] : this.keyword(query);
    const lex = mode === 'semantic' ? [] : this.lexical(query);
    let sem = mode === 'keyword' ? [] : this.semantic(query);
    if (sem.length) { const floor = Math.max(0.15, sem[0].score * 0.55); sem = sem.filter((r) => r.score >= floor); }
    const fused = new Map();
    const K = 60;
    const get = (path) => { if (!fused.has(path)) fused.set(path, { path, score: 0, kw: null, lex: null, sem: null }); return fused.get(path); };
    kw.forEach((r, i) => { const f = get(r.path); f.score += (r.loose ? 0.5 : 1) / (K + i); f.kw = r; });
    lex.forEach((r, i) => { const f = get(r.path); f.score += 0.8 / (K + i); f.lex = r; });
    sem.forEach((r, i) => { const f = get(r.path); f.score += (mode === 'semantic' ? 1 : 0.9) / (K + i); f.sem = r; });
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
    for (const p of this.sp.keys()) if (!this.index.notes.has(p)) this.sp.delete(p);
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
