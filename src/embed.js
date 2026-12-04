// Offline sentence embeddings with a Model2Vec static model (potion-base-8M).
// Embedding = mean of the token vectors from a BERT WordPiece tokenizer, then
// L2-normalised. No network, no WASM, a few microseconds per sentence.

export class Embedder {
  /** @param {ArrayBuffer|Uint8Array} bin contents of model.bin (see scripts/prepare-model.mjs) */
  constructor(bin) {
    const u8 = bin instanceof Uint8Array ? bin : new Uint8Array(bin);
    const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    const dv = new DataView(buf);
    const magic = String.fromCharCode(...new Uint8Array(buf, 0, 4));
    if (magic !== 'SAKM') throw new Error('Not a SAK model file');
    this.rows = dv.getUint32(8, true);
    this.dims = dv.getUint32(12, true);
    const vocabLen = dv.getUint32(16, true);
    const vocab = new TextDecoder().decode(new Uint8Array(buf, 20, vocabLen)).split('\n');
    let off = 20 + vocabLen;
    off += (4 - (off % 4)) % 4;
    this.scales = new Float32Array(buf, off, this.rows);
    off += this.rows * 4;
    this.q = new Int8Array(buf, off, this.rows * this.dims);
    this.vocab = new Map();
    vocab.forEach((tok, i) => this.vocab.set(tok, i));
    this.unk = this.vocab.get('[UNK]');
    this.special = new Set(['[PAD]', '[UNK]', '[CLS]', '[SEP]', '[MASK]'].map((t) => this.vocab.get(t)));
  }

  /** BERT basic tokenizer: clean, lowercase, strip accents, split CJK & punctuation. */
  basicTokens(text) {
    text = text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
    // drop control chars, surround CJK ideographs with spaces
    text = text.replace(/[\u0000�\p{Cc}]/gu, (c) => (/\s/.test(c) ? ' ' : ''));
    text = text.replace(/[一-鿿㐀-䶿豈-﫿\u{20000}-\u{2fa1f}]/gu, ' $& ');
    const out = [];
    for (const word of text.split(/\s+/)) {
      if (!word) continue;
      let cur = '';
      for (const ch of word) {
        if (/[\p{P}\p{S}]/u.test(ch) || /[!-\/:-@\[-`{-~]/.test(ch)) {
          if (cur) out.push(cur);
          out.push(ch);
          cur = '';
        } else cur += ch;
      }
      if (cur) out.push(cur);
    }
    return out;
  }

  /** WordPiece ids, without special or unknown tokens. */
  tokenize(text) {
    const ids = [];
    for (const word of this.basicTokens(text)) {
      if (word.length > 100) continue;
      let start = 0;
      const pieces = [];
      let bad = false;
      while (start < word.length) {
        let end = word.length;
        let id;
        while (start < end) {
          const sub = (start > 0 ? '##' : '') + word.slice(start, end);
          id = this.vocab.get(sub);
          if (id !== undefined) break;
          end--;
        }
        if (id === undefined || start === end) { bad = true; break; }
        pieces.push(id);
        start = end;
      }
      if (!bad) for (const id of pieces) if (!this.special.has(id)) ids.push(id);
    }
    return ids;
  }

  /** @returns {Float32Array|null} unit vector, or null when no known tokens. */
  embed(text, maxTokens = 512) {
    const ids = this.tokenize(text).slice(0, maxTokens);
    if (!ids.length) return null;
    const d = this.dims;
    const v = new Float32Array(d);
    for (const id of ids) {
      const s = this.scales[id];
      const base = id * d;
      for (let i = 0; i < d; i++) v[i] += this.q[base + i] * s;
    }
    let n = 0;
    for (let i = 0; i < d; i++) n += v[i] * v[i];
    n = Math.sqrt(n) || 1;
    for (let i = 0; i < d; i++) v[i] /= n;
    return v;
  }
}

export function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

/** Quantise a unit vector to int8 (for compact storage in .sak/). */
export function toInt8(v) {
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round(v[i] * 127)));
  return q;
}
export function fromInt8(q) {
  const v = new Float32Array(q.length);
  for (let i = 0; i < q.length; i++) v[i] = q[i] / 127;
  return v;
}
