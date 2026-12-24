// Sparse lexical retrieval with MinishLab's shimmer (Model2Vec SparseStaticModel).
// A port of model2vec/sparse.py: each token has a sparse code over the
// vocabulary (so a word also lights up related words). A document is the summed
// codes of its tokens ^0.7, divided by length^lengthExp, saturated like BM25
// (b = 0). A query token activates only itself, weighted by its own code value
// ^normCoef. Score = dot product. No corpus statistics needed.

const POOL_EXPONENT = 0.7;

export class SparseEncoder {
  /** @param {ArrayBuffer|Uint8Array} bin contents of sparse.bin (see scripts/prepare-model.mjs) */
  constructor(bin, tokenizer) {
    const u8 = bin instanceof Uint8Array ? bin : new Uint8Array(bin);
    const buf = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
    const dv = new DataView(buf);
    if (String.fromCharCode(...new Uint8Array(buf, 0, 4)) !== 'SAKS') throw new Error('Not a SAK sparse model');
    this.rows = dv.getUint32(8, true);
    const nnz = dv.getUint32(12, true);
    this.k1 = dv.getFloat32(16, true);
    this.normCoef = dv.getFloat32(20, true);
    this.lengthExp = dv.getFloat32(24, true);
    let off = 28;
    this.indptr = new Uint32Array(buf, off, this.rows + 1); off += (this.rows + 1) * 4;
    this.indices = new Uint16Array(buf, off, nnz); off += nnz * 2; off += (4 - (off % 4)) % 4;
    this.data = new Float32Array(buf, off, nnz);
    this.tok = tokenizer; // an Embedder (same vocabulary)
    this.diag = new Float32Array(this.rows);
    for (let r = 0; r < this.rows; r++) {
      for (let k = this.indptr[r]; k < this.indptr[r + 1]; k++) if (this.indices[k] === r) { this.diag[r] = this.data[k]; break; }
    }
  }

  bag(text, maxTokens) {
    const ids = this.tok.tokenize(text).slice(0, maxTokens);
    const counts = new Map();
    for (const id of ids) counts.set(id, (counts.get(id) || 0) + 1);
    return counts;
  }

  /** @returns {Map<number, number>} token id -> weight */
  encodeDocument(text, maxTokens = 2048) {
    const counts = this.bag(text, maxTokens);
    let length = 0;
    const pooled = new Map();
    for (const [id, c] of counts) {
      length += c * this.diag[id];
      for (let k = this.indptr[id]; k < this.indptr[id + 1]; k++) {
        const j = this.indices[k];
        pooled.set(j, (pooled.get(j) || 0) + c * this.data[k]);
      }
    }
    const norm = Math.max(length, 1) ** -this.lengthExp;
    const k1 = this.k1;
    for (const [j, v] of pooled) {
      const w = v ** POOL_EXPONENT * norm;
      if (w > 0) pooled.set(j, (w * (k1 + 1)) / (w + k1));
      else pooled.delete(j);
    }
    return pooled;
  }

  /** @returns {Map<number, number>} token id -> weight */
  encodeQuery(text, maxTokens = 2048) {
    const out = new Map();
    for (const [id, c] of this.bag(text, maxTokens)) {
      const d = this.diag[id];
      if (d > 0) out.set(id, Math.sqrt(c) * d ** this.normCoef);
    }
    return out;
  }
}

/** A document code packed for storage and fast scoring: sorted token ids + weights. */
export function packSparse(m) {
  const k = Uint16Array.from(m.keys()).sort();
  const v = new Float32Array(k.length);
  for (let i = 0; i < k.length; i++) v[i] = m.get(k[i]);
  return { k, v };
}
/** Dot product of a query (Map) with a packed document code. */
export function sparseDotPacked(q, d) {
  const { k, v } = d;
  let s = 0;
  for (const [id, w] of q) {
    let lo = 0, hi = k.length - 1;
    while (lo <= hi) { const mid = (lo + hi) >> 1, x = k[mid]; if (x === id) { s += w * v[mid]; break; } if (x < id) lo = mid + 1; else hi = mid - 1; }
  }
  return s;
}

export function sparseDot(q, d) {
  let s = 0;
  for (const [id, w] of q) { const x = d.get(id); if (x) s += w * x; }
  return s;
}
