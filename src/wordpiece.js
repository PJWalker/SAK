// BERT WordPiece tokeniser (uncased), as used by ms-marco-MiniLM-L-6-v2.
// Matches Hugging Face's BertTokenizer: lower-case, strip accents, split on
// whitespace and punctuation, then greedy longest-match sub-words with "##".

const isPunct = (ch) => {
  const c = ch.codePointAt(0);
  if ((c >= 33 && c <= 47) || (c >= 58 && c <= 64) || (c >= 91 && c <= 96) || (c >= 123 && c <= 126)) return true;
  return /\p{P}/u.test(ch);
};
const isCjk = (c) => (c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf) || (c >= 0x20000 && c <= 0x2a6df) || (c >= 0x2a700 && c <= 0x2b73f) || (c >= 0x2b740 && c <= 0x2b81f) || (c >= 0x2b820 && c <= 0x2ceaf) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0x2f800 && c <= 0x2fa1f);

export class WordPiece {
  /** @param {string} vocabText vocab.txt, one token per line */
  constructor(vocabText) {
    this.vocab = new Map();
    vocabText.split(/\r?\n/).forEach((t, i) => { if (t) this.vocab.set(t, i); });
    this.unk = this.vocab.get('[UNK]');
    this.cls = this.vocab.get('[CLS]');
    this.sep = this.vocab.get('[SEP]');
    this.pad = this.vocab.get('[PAD]') ?? 0;
  }

  /** Basic tokenisation: words and punctuation marks. */
  basic(text) {
    const clean = text.normalize('NFD').replace(/\p{Mn}/gu, '').toLowerCase();
    const out = [];
    let cur = '';
    const flush = () => { if (cur) { out.push(cur); cur = ''; } };
    for (const ch of clean) {
      const c = ch.codePointAt(0);
      if (c === 0 || c === 0xfffd || (/\p{Cc}/u.test(ch) && !/\s/.test(ch))) continue;
      if (/\s/.test(ch)) flush();
      else if (isPunct(ch) || isCjk(c)) { flush(); out.push(ch); }
      else cur += ch;
    }
    flush();
    return out;
  }

  /** Token ids for a piece of text (no special tokens). */
  encode(text) {
    const ids = [];
    for (const w of this.basic(text)) {
      if (w.length > 100) { ids.push(this.unk); continue; }
      const sub = [];
      let start = 0, bad = false;
      while (start < w.length) {
        let end = w.length, hit = null;
        while (start < end) {
          const piece = (start > 0 ? '##' : '') + w.slice(start, end);
          if (this.vocab.has(piece)) { hit = this.vocab.get(piece); break; }
          end--;
        }
        if (hit == null) { bad = true; break; }
        sub.push(hit);
        start = end;
      }
      if (bad) ids.push(this.unk); else ids.push(...sub);
    }
    return ids;
  }

  /**
   * [CLS] query [SEP] passage [SEP], with segment ids, cut to maxLen tokens
   * (the passage is shortened first).
   */
  pair(query, passage, maxLen = 256) {
    let q = this.encode(query), p = this.encode(passage);
    if (q.length > 64) q = q.slice(0, 64);
    const room = maxLen - q.length - 3;
    if (p.length > room) p = p.slice(0, Math.max(0, room));
    const ids = [this.cls, ...q, this.sep, ...p, this.sep];
    const types = ids.map((_, i) => (i <= q.length + 1 ? 0 : 1));
    return { ids, types };
  }
}
