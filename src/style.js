// Australian Government Style Manual (stylemanual.gov.au) checks: plain,
// deterministic rules for the conventions it sets, each with a fix where there
// is one clear answer. Used by the writing helper alongside retext.
//
//   Latin shortened forms   e.g. → for example, i.e. → that is, etc. → and so on
//   titles                  Mr, Mrs, Ms, Dr: no full stop
//   times                   9 am, 4:30 pm: a space, lower case, no full stops
//   dates                   8 December 2026: day month year, no "th", no commas
//   per cent                5%: the symbol, no space
//   numbers                 numerals for 2 and above; $1,500 with a comma
//   spans                   from 5 to 10 / between 5 and 10; 5–10 with an en dash
//   dashes                  a spaced en dash ( – ), not a spaced hyphen
//   quotation marks         single quotation marks: ‘like this’
//   and/or, &, shall        write it out: "or", "and", "must"
//   spacing                 one space after a full stop
//   headings                sentence case

const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';
const WORD_NUM = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const commas = (n) => n.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** [{re, message, fix(m) → replacement or null}] — `re` must be global. */
const RULES = [
  { re: /\b(e\.g\.|eg\.)(,)?/gi, message: 'Style Manual: write “for example”', fix: () => 'for example' },
  { re: /\b(i\.e\.|ie\.)(,)?/gi, message: 'Style Manual: write “that is”', fix: () => 'that is' },
  { re: /,?\s\b(etc\.?)(?![\p{L}])/giu, message: 'Style Manual: write “and so on”, or list everything', fix: () => ' and so on' },
  { re: /\b(Mr|Mrs|Ms|Dr|Prof)\.(?=\s)/g, message: 'Style Manual: no full stop after titles', fix: (m) => m[1] },
  { re: /\b(\d{1,2}(?:[:.]\d{2})?)(?:\s?(a\.m\.?|p\.m\.?|am|pm)|(am|pm))(?![\p{L}])/giu, message: 'Style Manual: times look like “9 am” or “4:30 pm”', fix: (m) => `${m[1]} ${(m[2] || m[3]).replace(/\./g, '').toLowerCase()}` },
  { re: new RegExp(`\\b(\\d{1,2})(st|nd|rd|th)(\\s+(?:of\\s+)?)(${MONTHS})\\b`, 'gi'), message: 'Style Manual: dates have no “st”, “nd” or “th”', fix: (m) => `${m[1]} ${m[4]}` },
  { re: new RegExp(`\\b(${MONTHS})\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'g'), message: 'Style Manual: dates are day month year, without commas', fix: (m) => `${m[2]} ${m[1]} ${m[3]}` },
  { re: /\b((?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day),(\s+\d{1,2}\s)/g, message: 'Style Manual: no comma after the day', fix: (m) => `${m[1]}${m[2]}` },
  { re: /\b(\d+(?:\.\d+)?)\s?(?:per\s?cent(?!\p{L})|percent(?!\p{L})|%)/giu, message: 'Style Manual: use “%” with numerals, no space', fix: (m) => `${m[1]}%`, keep: (m) => m[0] === `${m[1]}%` },
  { re: /\$(\d{4,})(\.\d{2})?\b/g, message: 'Style Manual: use a comma in amounts of $1,000 or more', fix: (m) => `$${commas(m[1])}${m[2] || ''}` },
  { re: /(?<![\p{L}\p{N}$.,-])(\d{5,})(?![\p{L}\p{N},.])/gu, message: 'Style Manual: use commas in large numbers', fix: (m) => commas(m[1]), unsafe: true, skip: (m, text) => /\b(section|subsection|item|items|paragraph|clause|part|s\.|ss\.)\s+$/i.test(text.slice(0, m.index)) }, // could be a phone or reference number
  { re: /\b(from)\s+(\$?\d[\d,.]*)\s*[-–]\s*(\$?\d[\d,.]*)\b/gi, message: 'Style Manual: “from … to”, not a dash', fix: (m) => `${m[1]} ${m[2]} to ${m[3]}` },
  { re: /\b(between)\s+(\$?\d[\d,.]*)\s*[-–]\s*(\$?\d[\d,.]*)\b/gi, message: 'Style Manual: “between … and”, not a dash', fix: (m) => `${m[1]} ${m[2]} and ${m[3]}` },
  { re: /(?<![\p{L}\p{N}-])(\$?\d[\d,.]*)\s?-\s?(\$?\d[\d,.]*)(?![\p{N}-])/gu, message: 'Style Manual: use an en dash (–) in a span', fix: (m) => `${m[1]}–${m[2]}`, skip: (m, text) => /^\d{4}$/.test(m[1]) && /^\d{2}$/.test(m[2]) && text[m.index + m[0].length] === '-' },
  { re: /(?<=[\p{L}\p{N},.)'"’”])\s-\s(?=[\p{L}\p{N}'"‘“])/gu, message: 'Style Manual: use a spaced en dash ( – )', fix: () => ' – ' },
  { re: /"([^"\n]{1,200})"|“([^”\n]{1,200})”/g, message: 'Style Manual: use single quotation marks', fix: (m) => (/[‘’']/.test(m[1] ?? m[2]) ? null : `‘${m[1] ?? m[2]}’`) }, // quotes inside quotes: a person decides
  { re: /\band\/or\b/gi, message: 'Style Manual: avoid “and/or”: say “a, b or both”', fix: () => null },
  { re: /(?<=\p{L}\s)&(?=\s\p{L})/gu, message: 'Style Manual: write “and”', fix: () => 'and' },
  { re: /\bshall\b/gi, message: 'Style Manual: write “must” (or “will”)', fix: (m) => (m[0][0] === 'S' ? 'Must' : 'must'), unsafe: true }, // "must" or "will": a person decides
  { re: /([.?!])( {2,})(?=\S)/g, message: 'Style Manual: one space after a full stop', fix: (m) => `${m[1]} ` },
  { re: /\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b(?![-–])/gi, message: 'Style Manual: use numerals for 2 and above', fix: (m) => String(WORD_NUM[m[1].toLowerCase()]),
    // not at the start of a sentence (rephrase or keep the word there), and not "one or two"-style pairs
    skip: (m, text) => /(^|[.?!:]\s+|\n)$/.test(text.slice(0, m.index)) || /\bor\s+$/i.test(text.slice(0, m.index)) || /^\s+(quarters?|thirds?|fifths?|halves|times)\b/i.test(text.slice(m.index + m[0].length)) },
];

/**
 * Style Manual hits in plain text: [{from, to, message, expected}].
 * `heading` adds the sentence-case check; `isWord(w)` says whether a lower-case
 * word is an ordinary dictionary word (so it can be lower-cased safely).
 */
export function styleHits(text, { heading = false, isWord = null, protect = [] } = {}) {
  const out = [];
  const guarded = (a, b) => protect.some(([x, y]) => a < y && b > x);
  for (const r of RULES) {
    r.re.lastIndex = 0;
    for (const m of text.matchAll(r.re)) {
      if (r.keep?.(m) || r.skip?.(m, text)) continue;
      const from = m.index, to = m.index + m[0].length;
      if (guarded(from, to)) continue;
      if (out.some((x) => from < x.to && to > x.from)) continue; // an earlier rule already covers it
      const fix = r.fix(m);
      if (fix === m[0]) continue;
      out.push({ from, to, message: r.message, expected: fix == null ? [] : [fix], ...(r.unsafe ? { safe: false } : {}) });
    }
  }
  if (heading) {
    // Sentence case: capitals only on the first word, names and acronyms
    const words = [...text.matchAll(/\p{Lu}\p{Ll}+/gu)].filter((w) => w.index > text.search(/\p{L}/u));
    const common = words.filter((w) => !guarded(w.index, w.index + w[0].length) && (isWord ? isWord(w[0].toLowerCase()) : true));
    if (common.length >= 2) {
      const start = text.search(/\S/), end = text.trimEnd().length;
      let fixed = null;
      if (isWord) { fixed = text.slice(start, end); for (const w of [...common].reverse()) fixed = fixed.slice(0, w.index - start) + w[0].toLowerCase() + fixed.slice(w.index - start + w[0].length); }
      out.push({ from: start, to: end, message: 'Style Manual: use sentence case for headings', expected: fixed ? [fixed] : [], safe: false }); // names can look like ordinary words
    }
  }
  return out.sort((a, b) => a.from - b.from);
}
