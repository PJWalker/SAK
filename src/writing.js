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

// ---------------------------------------------------------------- simpler words, carefully
// retext-simplify swaps words without looking at grammar ("entry permit" → "entry let",
// "An initial" → "an first"). Its hints are refined here, and only a short list of
// swaps that read correctly anywhere are "safe" (made by Fix safe issues).

/** Swaps that are correct wherever the phrase appears. */
export const SAFE_SWAPS = {
  'in order to': 'to', 'in an effort to': 'to',
  'utilise': 'use', 'utilize': 'use', 'utilisation': 'use', 'utilization': 'use',
  'prior to': 'before',
  'due to the fact that': 'because', 'because of the fact that': 'because', 'owing to the fact that': 'because', 'in light of the fact that': 'because',
  'in the near future': 'soon', 'in excess of': 'more than', 'each and every': 'each',
  'for a period of': 'for', 'during the period of': 'during the',
  'until such time as': 'until', 'with the exception of': 'except for', 'in lieu of': 'instead of',
  'is applicable to': 'applies to', 'adjacent to': 'next to',
  'already existing': 'existing', 'various different': 'different', 'refer back': 'refer', 'in between': 'between',
  // from the Social Security Act 1991: wordy forms that read the same with the plain one
  'by reason of': 'because of', 'for the reason that': 'because',
  'is unable to': 'cannot', 'are unable to': 'cannot', 'is able to': 'can', 'are able to': 'can', 'in a position to': 'able to',
  'with effect from': 'from', 'on and from': 'from', 'commencing on': 'starting on', 'otherwise than': 'other than',
  'subsequent to': 'after', 'forthwith': 'immediately', 'thereafter': 'after that',
  'make a claim for': 'claim', 'makes a claim for': 'claims', 'made a claim for': 'claimed',
  'make an application': 'apply', 'makes an application': 'applies', 'made an application': 'applied',
  'make a decision': 'decide', 'makes a decision': 'decides', 'made a decision': 'decided',
  'whilst': 'while', 'amongst': 'among', 'per annum': 'a year',
};
/** Wordy phrases retext doesn't know, found in the Social Security Act 1991: hints only, a person decides. */
const ACT_HINTS = {
  'in respect of': ['for', 'about'], 'on account of': ['because of'], 'for the purposes of': ['for', 'in'], 'is taken to be': ['is treated as'], 'are taken to be': ['are treated as'], 'is taken to have': ['is treated as having'],
  'by way of': ['as', 'by'], 'in the case of': ['for'], 'is required to': ['must'], 'are required to': ['must'], 'in receipt of': ['getting'],
  'take into account': ['consider'], 'takes into account': ['considers'], 'having regard to': ['considering'], 'in the course of': ['during'],
  'upon': ['on'], 'in addition to': ['as well as'], 'for the duration of': ['during', 'for'], 'make a determination': ['decide'],
  'in circumstances where': ['when', 'if'], 'period of time': ['period', 'time'], 'in so far as': ['as far as'], 'insofar as': ['as far as'],
  'so long as': ['if', 'while'], 'whereby': ['by which'], 'in the absence of': ['without'], 'in conjunction with': ['with'],
};
const ACT_RE = new RegExp(`(?<![\\p{L}'’-])(?:${[...Object.keys(SAFE_SWAPS), ...Object.keys(ACT_HINTS)].sort((a, b) => b.length - a.length).map((k) => k.replace(/ /g, '\\s+')).join('|')})(?![\\p{L}'’-])`, 'giu');
/** Hints for the phrases above that retext-simplify didn't flag. */
function actHints(text, taken) {
  const out = [];
  for (const m of text.matchAll(ACT_RE)) {
    const from = m.index, to = from + m[0].length;
    if (taken(from, to)) continue;
    const key = m[0].toLowerCase().replace(/\s+/g, ' ');
    out.push({ from, to, rule: 'simplify', label: LABEL.simplify, message: `“${m[0]}” has a plainer word`, expected: [...(ACT_HINTS[key] || [SAFE_SWAPS[key]])] });
  }
  return out;
}
/** Better suggestions than retext's for some phrases ([] drops the hint). */
const SUGGEST = {
  'for the purpose of': ['for', 'in'],
  'in lieu of': ['instead of'],
  'in the event of': [],
  'as a means of': [],
  'provide': ['give'],
  'residence': [],
  'implement': ['carry out', 'put in place'],
  'took advantage of': [],
  'satisfy': ['meet'], 'purchase': ['buy'], 'attributable to': ['due to'], 'subsequent': ['later', 'next'], 'depart': ['leave'],
  ...ACT_HINTS,
  // terms of art in legislation and policy, or swaps that change the meaning
  'determine': [], 'practicable': [], 'initial': [], 'overall': [], 'require': [], 'equitable': [], 'whether or not': [],
};
/** "a enough reason": words that don't take "a" or "an". */
const NO_ARTICLE = new Set(['enough', 'much', 'many', 'some', 'more', 'most', 'all', 'few', 'any']);
/** Hints that only read correctly in some places: true drops the hint. */
const DROP_WHEN = {
  'multiple': (b, a) => /^\s+of\b/i.test(a) || !/^\s+\p{L}/u.test(a), // "the nearest multiple of $5.20", "pension multiple (see…)"
  'however': (b, a) => !/^,/.test(a), // "(however described)"
  'provide': (b, a) => /^\s+for\b/i.test(a), // "to provide for"
  'all of': (b, a) => /^\s+(them|us|you|it|these|those|which|whom|this|that)\b/i.test(a),
  'cease': (b, a) => /^\s+to\b/i.test(a), // "cease to be" ≠ "stop to be"
  'failed to': (b) => /\b(has|have|had|having|is|was|been)\s+$/i.test(b), // "has failed to" ≠ "has didn't"
  'as to': (b) => /\bso\s+$/i.test(b), // "so as to"
  'upon': (b) => /\b(incumbent|based|depend(s|ent|ing)?|rel(y|ies|ying)|call(s|ed)?|agreed)\s+$/i.test(b),
};
/** Words retext treats as verbs that are often nouns or adjectives ("entry permit", "a request"). */
const NOUN_OR_VERB = new Set(['permit', 'request', 'purchase', 'function', 'forward', 'benefit', 'address', 'attempt', 'desire', 'warrant', 'effect', 'interface', 'monitor', 'implement', 'exhibit', 'option', 'objective', 'type', 'requirement', 'remainder', 'type', 'vice', 'combined', 'maximum', 'minimum', 'equivalent', 'aggregate', 'component', 'elect', 'remain', 'observe', 'reflect', 'satisfy', 'designate', 'deem', 'aircraft']);
/** Words before a verb: "to permit", "will request", "please forward", "we address". */
const VERB_LEAD = new Set(['to', 'will', 'would', 'can', 'could', 'may', 'might', 'must', 'shall', 'should', 'not', 'do', 'does', 'did', "don't", 'don’t', "doesn't", 'doesn’t', "can't", 'can’t', 'cannot', 'please', 'i', 'we', 'you', 'they', 'also', 'then', 'and', 'or']);
/** Words that make "immediately" a matter of exact timing, not speed. */
const EXACT_TIME = /^\s+(before|after|preceding|following|prior|before,|after,)\b/i;
/** "a" or "an" before a word, by its sound (good enough for plain English words). */
const articleFor = (w) => {
  if (/^h(our|onest|onou?r|eir)/i.test(w)) return 'an';
  if (!/^[aeiou]/i.test(w)) return 'a';
  if (/^(one|once|eu|ewe|uni|ur[aeiou])/i.test(w)) return 'a';
  if (/^un/i.test(w)) return 'an';
  return /^u[bcdfgklmprstvz][aeiou]/i.test(w) ? 'a' : 'an'; // "a user", "a utility"; "an update"
};
const matchCase = (src, t) => (/^\p{Lu}/u.test(src) && (src.length === 1 || src !== src.toUpperCase()) ? t[0].toUpperCase() + t.slice(1) : t);

/** Refine one retext-simplify hit in its sentence. Returns the hit (maybe changed) or null to drop it. */
function refineSimplify(hit, text) {
  let { from, to } = hit;
  let key = text.slice(from, to).toLowerCase().replace(/\s+/g, ' ');
  // "during the period" only reads well as "during the" when "of" follows
  if (key === 'during the period') {
    const of = /^\s+of\b/i.exec(text.slice(to));
    if (!of) return null;
    to += of[0].length; key = 'during the period of';
  }
  if (key === 'for a period of' && !/^\s+(\d|one|two|three|four|five|six|seven|eight|nine|ten|twelve|a |an )/i.test(text.slice(to))) return null;
  if (key === 'immediately' && EXACT_TIME.test(text.slice(to))) return null;
  const before = text.slice(0, from), after = text.slice(to);
  if (DROP_WHEN[key]?.(before, after)) return null;
  if (NOUN_OR_VERB.has(key)) {
    // only as a verb: "to permit", "will request", "please forward"
    const prev = /([\p{L}'’]+)\W*$/u.exec(before)?.[1]?.toLowerCase();
    if (!(prev && VERB_LEAD.has(prev))) return null;
  }
  let expected = SAFE_SWAPS[key] != null ? [SAFE_SWAPS[key]] : SUGGEST[key] ?? hit.expected;
  if (SAFE_SWAPS[key] == null && SUGGEST[key] && !SUGGEST[key].length) return null;
  expected = expected.filter(Boolean);
  // "An initial" → "A first": take the article along when it has to change. Only a real
  // article ("a", "an", or "A"/"An" starting a sentence; not "Subdivision A").
  const art = /(^|[.!?:;(]\s*|\s)(an?|An?)\s+$/.exec(before);
  if (expected.length && art && !/\s/.test(key) && (/^a/.test(art[2]) || /^$|[.!?:;(]/.test(art[1]))) {
    expected = expected.filter((e) => !NO_ARTICLE.has(e.split(' ')[0].toLowerCase()));
    if (!expected.length) return null;
    if (expected.some((e) => articleFor(e) !== articleFor(text.slice(from, to)))) {
      from -= art[0].length - art[1].length;
      expected = expected.map((e) => matchCase(art[2], articleFor(e)) + ' ' + e);
    }
  }
  const out = { ...hit, from, to, expected, safe: SAFE_SWAPS[key] != null };
  if (!expected.length && /\s/.test(key)) out.message = `“${text.slice(from, to)}” is wordy: try rewording the sentence`;
  return out;
}

/**
 * The text a hint can safely be replaced with, or null. Only Style Manual fixes and
 * the swaps in SAFE_SWAPS qualify: never spelling, deletions or guesses.
 */
export function safeFix(h) {
  if (h.expected?.length !== 1 || !h.expected[0]) return null;
  if (!((h.rule === 'style' && h.safe !== false) || (h.rule === 'simplify' && h.safe))) return null;
  let t = h.expected[0];
  // keep a capital at the start of a sentence ("In order to" → "To")
  if (h.rule !== 'style') t = matchCase(h.word, t);
  return t === h.word ? null : t;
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
    let hit = { from, to, rule, label: LABEL[rule] || rule, message: tidyMessage(m, text.slice(from, to)), expected: (m.expected || []).filter(Boolean) };
    if (rule === 'simplify') { hit = refineSimplify(hit, text); if (!hit) continue; }
    // one hint per range: the first rule wins, a later one adds its suggestions
    const same = out.find((x) => x.from === hit.from && x.to === hit.to);
    if (same) { for (const e of hit.expected) if (!same.expected.includes(e)) same.expected.push(e); continue; }
    out.push(hit);
  }
  if (opts.simplify) {
    const ignoreSet = new Set((opts.ignore || []).map((w) => String(w).toLowerCase()));
    const taken = (a, b) => inTerm(a, b) || out.some((x) => a < x.to && b > x.from) || (raw != null && raw.slice(a, b) !== text.slice(a, b)) || ignoreSet.has(text.slice(a, b).toLowerCase());
    for (const h of actHints(text, taken)) { const r = refineSimplify(h, text); if (r) out.push(r); }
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
    out.push({ from: h.from, to: h.to, was: word, now, rule: h.rule, message: h.message });
    last = h.to;
  }
  return out;
}

/** What kind of fix this is, for grouping: the Style Manual rule, or the word swap. */
export function fixKind(f) {
  if (f.rule === 'style') return { key: 'style:' + f.message, label: f.message.replace(/^Style Manual:\s*/, ''), tag: 'Style Manual' };
  const k = `${f.was.toLowerCase()} → ${f.now.toLowerCase()}`;
  return { key: 'swap:' + k, label: `“${f.was.toLowerCase()}” → “${f.now.toLowerCase()}”`, tag: 'Simpler words' };
}
/** Ids that stay the same when a note is checked again: the swap and which occurrence of it. */
export function fixIds(fixes) {
  const seen = new Map();
  return fixes.map((f) => { const k = f.was + '\u0000' + f.now; const n = seen.get(k) || 0; seen.set(k, n + 1); return k + '\u0000' + n; });
}

/** Apply non-overlapping edits from noteFixes. */
export function applyFixes(md, fixes) {
  let out = '', at = 0;
  for (const f of fixes) { out += md.slice(at, f.from) + f.now; at = f.to; }
  return out + md.slice(at);
}
