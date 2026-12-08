// Vocabulary: the different ways people say the same thing.
//
// Bullet points in the vocabulary note (other lines, and bullets with `code`, are ignored):
//   JobSeeker = JSP, Newstart, JobSeeker Payment     two-way: all find each other
//   dole, unemployment benefit -> JobSeeker          one-way: left finds right
// The first term of a two-way group (or the right side of a one-way rule) is the
// "canonical" name, used for tag suggestions.

export const VOCAB_HELP = `How to use this note: each bullet point maps the ways clients say something to the words your notes use. Search expands every query through it.

- \`A = B, C\` means all of these find each other.
- \`a, b -> C\` means \`a\` and \`b\` find C, but not the other way round.
- The first name in a bullet is the main name. It is also used to suggest tags.
- Only bullet points are read, so you can write notes in between. Bullets containing \`code\`, like these, are ignored.`;

export const VOCAB_STARTER = `---
tags: [vocabulary]
autolink: false
---
${VOCAB_HELP}

## Payments and programs

Starter list: check and edit these to match the names you use.

- JobSeeker Payment = JobSeeker, JSP, Newstart
- dole, unemployment benefit, unemployment -> JobSeeker Payment
- Age Pension = pension, old age pension
- Disability Support Pension = DSP, disability pension
- Family Tax Benefit = FTB, family payment
- Parenting Payment = PP, parenting payment single, PPS
- Carer Payment = CP
- Carer Allowance = CA
- Commonwealth Rent Assistance = Rent Assistance, CRA, rent help
- Youth Allowance = YA
- Child Care Subsidy = CCS, childcare subsidy, child care rebate
- Health Care Card = HCC
- Pensioner Concession Card = PCC
- Customer Reference Number = CRN
- group certificate, payment summary -> Income Statement

## Everyday words

- spouse, de facto, husband, wife, boyfriend, girlfriend -> partner
- separated = split up, broke up, separation
- backpay, back pay -> arrears
- overpayment = debt, money owed
`;

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/\p{Mn}/gu, '').replace(/[’']/g, '').replace(/[^\p{L}\p{N}$.%]+/gu, ' ').trim();
const words = (s) => norm(s).split(' ').filter(Boolean);

export class Vocabulary {
  constructor(text = '') {
    this.map = new Map(); // normalised phrase -> Set(normalised phrase) it expands to (excluding itself)
    this.canon = new Map(); // normalised phrase -> canonical display name
    this.display = new Map(); // normalised phrase -> original spelling
    this.maxLen = 1;
    this.rules = 0;
    if (text) this.parse(text);
  }

  parse(text) {
    const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^(```|~~~)[\s\S]*?^\1/gm, '');
    for (let line of body.split(/\r?\n/)) {
      if (!/^\s*[-*+]\s+/.test(line) || line.includes('`')) continue; // rules are bullet points; help text uses `code`
      line = line.replace(/^\s*[-*+]\s+/, '').trim();
      if (!line || /^(#|\/\/|>)/.test(line)) continue;
      const one = line.match(/^(.+?)\s*(?:->|→|=>)\s*(.+)$/);
      const two = !one && line.match(/^([^=]+?)\s*=\s*(.+)$/);
      if (one) {
        const from = split(one[1]), to = split(one[2]);
        if (!from.length || !to.length) continue;
        for (const f of from) for (const t of to) this.add(f, t);
        for (const t of to) this.setCanon(t, to[0]);
        for (const f of from) this.setCanon(f, to[0], true);
        this.rules++;
      } else if (two) {
        const all = [...split(two[1]), ...split(two[2])];
        if (all.length < 2) continue;
        for (const a of all) for (const b of all) if (a !== b) this.add(a, b);
        for (const a of all) this.setCanon(a, all[0]);
        this.rules++;
      }
    }
    return this;
  }

  add(from, to) {
    const f = norm(from), t = norm(to);
    if (!f || !t || f === t) return;
    if (!this.map.has(f)) this.map.set(f, new Set());
    this.map.get(f).add(t);
    if (!this.display.has(f)) this.display.set(f, from.trim());
    if (!this.display.has(t)) this.display.set(t, to.trim());
    this.maxLen = Math.max(this.maxLen, f.split(' ').length, t.split(' ').length);
  }
  setCanon(term, canon, weak = false) {
    const k = norm(term);
    if (!k || (weak && this.canon.has(k))) return;
    if (!this.canon.has(k) || !weak) this.canon.set(k, canon.trim());
  }

  get size() { return this.rules; }

  /**
   * Split a query into segments. Each segment is a phrase from the query, with
   * the alternative phrases the vocabulary gives for it (empty when none).
   */
  segments(query) {
    const ws = words(query);
    const out = [];
    let i = 0;
    while (i < ws.length) {
      let hit = null;
      for (let n = Math.min(this.maxLen, ws.length - i); n >= 1; n--) {
        const phrase = ws.slice(i, i + n).join(' ');
        if (this.map.has(phrase)) { hit = { text: phrase, alts: [...this.map.get(phrase)], n }; break; }
      }
      if (hit) { out.push(hit); i += hit.n; } else { out.push({ text: ws[i], alts: [], n: 1 }); i++; }
    }
    return out.map(({ text, alts }) => ({ text, alts }));
  }

  /** Query variants with each matched phrase swapped for its main name (for semantic search). */
  variants(query) {
    const segs = this.segments(query);
    if (!segs.some((s) => s.alts.length)) return [query];
    const canonical = segs.map((s) => (s.alts.length ? norm(this.canon.get(s.text) || s.alts[0]) : s.text)).join(' ');
    const expanded = segs.map((s) => (s.alts.length ? [s.text, ...s.alts].join(' ') : s.text)).join(' ');
    return [...new Set([query, canonical, expanded])];
  }

  /** Main names of vocabulary phrases that occur in `text` (for tag suggestions). */
  mentions(text) {
    const ws = words(text);
    const found = new Map();
    for (let i = 0; i < ws.length; i++) {
      for (let n = Math.min(this.maxLen, ws.length - i); n >= 1; n--) {
        const phrase = ws.slice(i, i + n).join(' ');
        if (this.map.has(phrase) || this.canon.has(phrase)) {
          const c = this.canon.get(phrase);
          if (c) found.set(norm(c), c);
          i += n - 1;
          break;
        }
      }
    }
    return [...found.values()];
  }
}

function split(s) {
  return s.split(/\s*[,;]\s*/).map((x) => x.trim()).filter(Boolean);
}

export const slugTag = (s) => norm(s).replace(/[$.%]/g, '').trim().replace(/\s+/g, '-');
export { norm as normPhrase };
