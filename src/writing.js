// Writing helper: plain-language suggestions from retext plugins, run locally.
//
//   syntax-urls   treats URLs and file paths as single words (no false hits on them)
//   assuming      "just", "simply", "obviously"… words that assume the reader knows
//   simplify      wordy phrases with simpler alternatives ("in order to" → "to")
//   passive       passive voice ("was approved by")
//   readability   sentences that are hard to read for the target age
//   intensify     weak or hedging words ("very", "quite", "maybe")
import { unified } from 'unified';
import retextEnglish from 'retext-english';
import retextSyntaxUrls from 'retext-syntax-urls';
import retextAssuming from 'retext-assuming';
import retextSimplify from 'retext-simplify';
import retextPassive from 'retext-passive';
import retextReadability from 'retext-readability';
import retextIntensify from 'retext-intensify';
import { VFile } from 'vfile';
import { syllable } from 'syllable';
import { SA_WORDS, termRanges } from './terms.js';
import { styleHits } from './style.js';

// Spelling: a Hunspell (nspell) checker with the en-AU dictionary, set by the
// app once the dictionary has loaded (see setSpeller).
let speller = null;
export function setSpeller(sp) { speller = sp; cache = { key: '', proc: null }; }
export const hasSpeller = () => !!speller;
/** Spelling suggestions for a word (slow-ish: call on demand). */
export function suggest(word) { try { return speller ? speller.suggest(word).slice(0, 5) : []; } catch { return []; } }

export const RULES = [
  { id: 'spell', label: 'Spelling', help: 'Australian English (Hunspell en-AU); Services Australia terms are allowed' },
  { id: 'style', label: 'Style Manual', help: 'Australian Government Style Manual: dates, times, numbers, quotation marks, sentence-case headings' },
  { id: 'assuming', label: 'Assumptions', help: '“just”, “simply”, “obviously”: words that assume the reader already knows' },
  { id: 'simplify', label: 'Simpler words', help: 'Wordy phrases with a plainer alternative' },
  { id: 'passive', label: 'Passive voice', help: '“was approved by”: say who does what' },
  { id: 'readability', label: 'Hard sentences', help: 'Sentences that are hard to read for the reading age below' },
  { id: 'intensify', label: 'Weak words', help: '“very”, “quite”, “maybe”: words that weaken or hedge' },
];
export const WRITING_DEFAULTS = { enabled: true, spell: true, style: true, saTerms: true, dictionary: [], assuming: true, simplify: true, passive: true, readability: true, intensify: true, age: 16, ignore: ['must', 'may', 'should'] };
// must / may / should carry meaning in policy notes, so they're ignored by default.

// retext-passive only knows irregular participles ("was paid", "is known"). This
// adds regular ones: a form of "be", maybe an -ly adverb, then a word ending in
// -ed ("was approved", "is usually processed"). Adjectives that look like
// participles are left alone.
const BE = new Set(['am', 'are', 'were', 'being', 'is', 'been', 'was', 'be', "isn't", "aren't", "wasn't", "weren't"]);
const NOT_PASSIVE = new Set(['interested', 'tired', 'excited', 'worried', 'concerned', 'pleased', 'scared', 'bored', 'confused', 'embarrassed', 'annoyed', 'surprised', 'disappointed', 'satisfied', 'relaxed', 'talented', 'aged', 'beloved', 'crooked', 'naked', 'wicked', 'ragged', 'rugged', 'sacred', 'wretched', 'learned', 'need', 'feed', 'seed', 'speed', 'bleed', 'breed', 'greed', 'indeed', 'exceed', 'proceed', 'succeed', 'shed', 'bed', 'red', 'wed']);
const wordText = (n) => (n.children || []).map((c) => c.value ?? wordText(c)).join('');
function retextPassiveRegular() {
  return (tree, file) => {
    const walk = (node) => {
      if (node.type !== 'SentenceNode') { for (const c of node.children || []) walk(c); return; }
      const words = node.children.filter((c) => c.type === 'WordNode');
      for (let i = 0; i < words.length - 1; i++) {
        if (!BE.has(wordText(words[i]).toLowerCase())) continue;
        let j = i + 1;
        if (/ly$/i.test(wordText(words[j])) && j + 1 < words.length) j++;
        if (wordText(words[j]).toLowerCase() === 'not' && j + 1 < words.length) j++;
        const w = wordText(words[j]).toLowerCase();
        if (w.length < 5 || !/^[a-z]+ed$/.test(w) || NOT_PASSIVE.has(w)) continue;
        const m = file.message('Unexpected use of the passive voice', { place: words[j].position, source: 'retext-passive', ruleId: w });
        m.actual = w; m.expected = [];
      }
    };
    walk(tree);
  };
}

/** Misspelt words (not names in capitals, acronyms, numbers, or allowed words). */
function retextHunspell(allowed) {
  return (tree, file) => {
    if (!speller) return;
    const walk = (node) => {
      if (node.type === 'WordNode') {
        const w = wordText(node).replace(/[’‘]/g, "'");
        const bare = w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '');
        if (bare.length < 2 || /[\d_]/.test(w) || /\./.test(bare) || bare === bare.toUpperCase() || allowed.has(bare.toLowerCase())) return;
        if (speller.correct(bare) || speller.correct(bare.replace(/'s$/i, ''))) return;
        const m = file.message(`“${bare}” may be misspelt`, { place: node.position, source: 'retext-spell', ruleId: bare });
        m.actual = bare; m.expected = [];
        return;
      }
      for (const c of node.children || []) walk(c);
    };
    walk(tree);
  };
}

let cache = { key: '', proc: null };
function processor(opts) {
  const key = JSON.stringify([RULES.map((r) => !!opts[r.id]), opts.age, opts.ignore, opts.saTerms, opts.dictionary, !!speller]);
  if (cache.key === key) return cache.proc;
  const ignore = (opts.ignore || []).map((w) => String(w).toLowerCase());
  // official terms, and the words inside them, are never "simpler word" hits
  const simplifyIgnore = opts.saTerms ? [...new Set([...ignore, ...SA_WORDS])] : ignore;
  const allowed = new Set([...ignore, ...(opts.dictionary || []).map((w) => String(w).toLowerCase()), ...(opts.saTerms ? SA_WORDS : [])]);
  let p = unified().use(retextEnglish).use(retextSyntaxUrls);
  if (opts.spell) p = p.use(retextHunspell, allowed);
  if (opts.assuming) p = p.use(retextAssuming, { ignore });
  if (opts.simplify) p = p.use(retextSimplify, { ignore: simplifyIgnore });
  if (opts.passive) p = p.use(retextPassive, { ignore }).use(retextPassiveRegular);
  if (opts.readability) p = p.use(retextReadability, { age: Number(opts.age) || 16, minWords: 6 });
  if (opts.intensify) p = p.use(retextIntensify, { ignore });
  cache = { key, proc: p };
  return p;
}

const LABEL = Object.fromEntries(RULES.map((r) => [r.id, r.label]));
/** Short, plain message for a retext message. */
function tidyMessage(m, word) {
  const q = `“${word}”`;
  switch (m.source) {
    case 'retext-spell': return `${q} may be misspelt`;
    case 'retext-readability': return 'Hard to read: try shorter sentences or simpler words';
    case 'retext-passive': return `${q} is passive: say who does it`;
    case 'retext-assuming': return `${q} assumes the reader already knows: leave it out`;
    case 'retext-simplify': return (m.expected || []).length ? `${q} has a plainer word` : `${q} adds little: leave it out`;
    case 'retext-intensify': {
      const kind = /^(weasel|hedge|filler)/.exec(String(m.reason))?.[1];
      return `${q} ${kind === 'hedge' ? 'hedges' : kind === 'filler' ? 'is filler' : 'is vague'}: leave it out or be specific`;
    }
    default: return String(m.reason || '').replace(/`/g, '');
  }
}

/**
 * Check a piece of plain text. Returns [{from, to, message, rule, expected}] with
 * offsets into `text`.
 */
const PASSIVE_LEAD = /(?<![\p{L}'’])(?:am|are|is|was|were|be|been|being|get|gets|got|getting|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)(?:\s+(?:not|\p{L}+ly))?\s+$/iu;

/** Flesch–Kincaid reading age (grade + 5) of plain text, or null if too short. */
export function readingAge(text) {
  const sentences = (text.match(/[^.!?\n]+[.!?]+|[^.!?\n]+$/gm) || []).filter((s) => /\p{L}/u.test(s));
  const words = text.match(/\p{L}[\p{L}'’-]*/gu) || [];
  if (words.length < 20 || !sentences.length) return null;
  const syl = words.reduce((n, w) => n + syllable(w), 0);
  const grade = 0.39 * (words.length / sentences.length) + 11.8 * (syl / words.length) - 15.59;
  return Math.max(5, Math.round(grade + 5));
}

export function checkText(text, opts = WRITING_DEFAULTS, { heading = false, raw = null } = {}) {
  if (!opts.enabled || !text || !text.trim()) return [];
  const proc = processor(opts);
  const file = new VFile({ value: text });
  try { proc.runSync(proc.parse(text), file); } catch { return []; }
  const ignore = new Set((opts.ignore || []).map((w) => String(w).toLowerCase()));
  const terms = opts.saTerms ? termRanges(text) : [];
  const inTerm = (a, b) => terms.some(([x, y]) => a < y && b > x);
  const out = [];
  for (const m of file.messages) {
    let from = m.place?.start?.offset ?? m.position?.start?.offset;
    const to = m.place?.end?.offset ?? m.position?.end?.offset;
    if (from == null || to == null || to <= from) continue;
    if (ignore.has(text.slice(from, to).toLowerCase())) continue;
    const rule = String(m.source || '').replace(/^retext-/, '');
    if (rule !== 'readability' && inTerm(from, to)) continue; // official names are written as they are
    if (rule === 'passive') {
      // underline the whole verb group: "be served", "was not approved"
      const pre = PASSIVE_LEAD.exec(text.slice(Math.max(0, from - 40), from));
      if (pre) from -= pre[0].length;
      if (ignore.has(text.slice(from, to).toLowerCase())) continue;
    }
    const hit = { from, to, rule, label: LABEL[rule] || rule, message: tidyMessage(m, text.slice(from, to)), expected: (m.expected || []).filter(Boolean) };
    // one hint per range: the first rule wins, a later one adds its suggestions
    const same = out.find((x) => x.from === from && x.to === to);
    if (same) { for (const e of hit.expected) if (!same.expected.includes(e)) same.expected.push(e); continue; }
    out.push(hit);
  }
  if (opts.style) {
    const isWord = speller ? (w) => speller.correct(w) : null;
    for (const h of styleHits(text, { heading, isWord, protect: terms })) {
      // skip anything touching masked text (links, code, formatting marks)
      if (raw != null && raw.slice(h.from, h.to) !== text.slice(h.from, h.to)) continue;
      // the Style Manual's fix wins over a general one for the same words
      const same = out.findIndex((x) => x.from === h.from && x.to === h.to);
      if (same >= 0 && out[same].rule === 'spell') continue;
      if (same >= 0) out.splice(same, 1);
      out.push({ ...h, rule: 'style', label: LABEL.style });
    }
  }
  return out.sort((x, y) => x.from - y.from);
}

/**
 * Plain-text blocks of a Markdown note for checking, with their offsets.
 * Skips front matter, code, tables, and masks links, URLs and inline code with spaces.
 */
export function markdownBlocks(md) {
  const out = [];
  const lines = md.split('\n');
  let off = 0, i = 0;
  const lineStart = [];
  for (const l of lines) { lineStart.push(off); off += l.length + 1; }
  if (lines[0] === '---') { i = 1; while (i < lines.length && lines[i] !== '---') i++; i++; }
  let fence = false, cur = null;
  const flush = () => { if (cur) { out.push(cur); cur = null; } };
  for (; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; flush(); continue; }
    if (fence || !l.trim() || /^\s*\|/.test(l) || /^\s*\^[\w-]+\s*$/.test(l)) { flush(); continue; }
    const masked = l
      .replace(/`[^`]*`/g, (s) => ' '.repeat(s.length))
      .replace(/!?\[\[[^\]]*\]\]/g, (s) => ' '.repeat(s.length))
      .replace(/!?\[[^\]]*\]\([^)]*\)/g, (s) => ' '.repeat(s.length))
      .replace(/\{\{[^}]*\}\}/g, (s) => ' '.repeat(s.length))
      .replace(/https?:\/\/\S+/g, (s) => ' '.repeat(s.length))
      .replace(/(^|\s)\^[\w-]+(?=\s|$)/g, (s) => ' '.repeat(s.length))
      .replace(/(^|[\s(,;])#[\p{L}\p{N}_][\p{L}\p{N}_\-/]*/gu, (s) => s.replace(/\S/g, ' '))
      .replace(/^(\s*)(#{1,6} |[-*+] (\[[ xX]\] )?|\d+[.)] |> ?)/, (s) => ' '.repeat(s.length))
      .replace(/[*_~=#[\]]/g, ' ');
    // a heading or list item is its own block
    const own = /^\s*(#{1,6} |[-*+] |\d+[.)] )/.test(l);
    if (own) flush();
    if (!cur) cur = { start: lineStart[i], text: masked, raw: l, heading: /^\s*#{1,6} /.test(l) };
    else { cur.text += '\n' + masked; cur.raw += '\n' + l; }
    if (own) flush();
  }
  flush();
  return out;
}

/** checkText with a per-text cache (paragraphs that haven't changed aren't checked again). */
export function cachedChecker(getOpts) {
  let key = '', cache = new Map();
  return (text, meta = {}) => {
    const opts = getOpts();
    const k = JSON.stringify(opts) + hasSpeller();
    if (k !== key) { key = k; cache = new Map(); }
    const ck = (meta.heading ? 'h' : 'p') + '\u0000' + text + '\u0000' + (meta.raw ?? '');
    let r = cache.get(ck);
    if (!r) { r = checkText(text, opts, meta); if (cache.size > 3000) cache.clear(); cache.set(ck, r); }
    return r;
  };
}

/**
 * Writing fixes for a whole Markdown note, without an editor: every hint that
 * `pick(hint)` gives replacement text for, skipping overlaps and any hint whose
 * words include masked Markdown (links, code, formatting marks).
 * Returns [{from, to, was, now}] in document order.
 */
export function noteFixes(md, check, pick) {
  const hints = [];
  for (const b of markdownBlocks(md)) {
    for (const h of check(b.text, { heading: b.heading, raw: b.raw })) {
      if (b.raw.slice(h.from, h.to) !== b.text.slice(h.from, h.to)) continue;
      hints.push({ ...h, from: b.start + h.from, to: b.start + h.to });
    }
  }
  hints.sort((a, b) => a.from - b.from || a.to - b.to);
  const out = [];
  let last = -1;
  for (const h of hints) {
    if (h.from < last) continue;
    const word = md.slice(h.from, h.to);
    const now = pick({ ...h, word });
    if (now == null) continue;
    out.push({ from: h.from, to: h.to, was: word, now });
    last = h.to;
  }
  return out;
}

/** Apply non-overlapping edits from noteFixes. */
export function applyFixes(md, fixes) {
  let out = '', at = 0;
  for (const f of fixes) { out += md.slice(at, f.from) + f.now; at = f.to; }
  return out + md.slice(at);
}
