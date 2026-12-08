// Calculations in notes (in the spirit of the Obsidian Numerals plugin), using math.js
// bundled into the page, so it works offline.
//
//   `#: 3ft * 4ft`            inline: shows the result            → 12 ft^2
//   `#=: 2 * (3ft + 4ft)`     inline: shows the sum and result    → 2 * (3 ft + 4 ft) = 14 ft
//   `$rate = $150/hr`         defines a variable for the rest of the note
//   ```math                   a block: every line is calculated, results shown beside it
//
// $123.45 means 123.45 dollars (a unit, so $150/hr * 40 hr = $6,000.00).
// {{Note#Row}} / {{Note#Row > Column}} pull a value from a data table (see embeds.js).
import { create, all } from 'mathjs';

let math = null;
let evaluate, parse, format;
function M() {
  if (math) return math;
  math = create(all, { number: 'number', precision: 64 });
  math.createUnit('AUD', { aliases: ['aud'] });
  ({ evaluate, parse, format } = math);
  // Expressions come from notes: switch off the functions that could change math.js itself.
  const off = (name) => () => { throw new Error(`${name} isn't available in notes`); };
  math.import({ import: off('import'), createUnit: off('createUnit'), reviver: off('reviver'), evaluate: off('evaluate'), parse: off('parse'), compile: off('compile'), simplify: off('simplify'), derivative: off('derivative'), resolve: off('resolve') }, { override: true });
  return math;
}

/** Inline code that is a calculation: {mode:'result'|'equation'|'define', expr} or null. */
export function parseInline(code) {
  const s = code.trim();
  let m = /^#(=?):\s*(.+)$/s.exec(s);
  if (m) return { mode: m[1] ? 'equation' : 'result', expr: m[2] };
  m = /^\$[A-Za-z_][\w]*\s*=(?!=)\s*\S/.exec(s);
  if (m) return { mode: 'define', expr: s };
  return null;
}
export const isMathLang = (lang) => /^(math|calc|numerals)$/i.test(String(lang || '').trim());

let refResolver = null;
/** fn(ref) => the text of a {{Note#…}} value, or null. Set by the app. */
export function setRefResolver(fn) { refResolver = fn; }

/** A table cell as a number: "$1,234.50", "10%", "38 hours", "$95.30 a fortnight" → the leading quantity. */
export function cellToExpr(text) {
  const t = String(text).trim();
  const m = /^(-?\$?\s?-?[\d,]*\.?\d+(?:e[+-]?\d+)?)\s*(%|[A-Za-z]+(?:\s*\/\s*[A-Za-z]+)?)?/.exec(t);
  if (!m) throw new Error(`“${t}” isn't a number`);
  const num = m[1].replace(/\s/g, '');
  let unit = m[2] || '';
  if (unit && unit !== '%') {
    try { M(); evaluate(`1 ${unit}`); } catch { unit = ''; } // words like "a fortnight" aren't units
  }
  return `(${num}${unit === '%' ? '%' : unit ? ' ' + unit : ''})`;
}
function resolveRefs(expr) {
  return expr.replace(/\{\{([^{}\n]+?)\}\}/g, (all, ref) => {
    const v = refResolver?.(ref.trim());
    if (v == null) throw new Error(`Can't find {{${ref.trim()}}}`);
    return cellToExpr(v);
  });
}

/** Turn note-style input into math.js syntax: $150 → (150 AUD), 1,000 → 1000, × ÷ → * /. */
export function prep(expr) {
  return resolveRefs(expr)
    .replace(/(\d),(?=\d{3}(?!\d))/g, '$1')
    .replace(/(^|[^\w$])\$(\d+(?:\.\d+)?)/g, (a, p, n) => `${p}(${n} AUD)`)
    .replace(/[×·]/g, '*').replace(/÷/g, '/').replace(/−/g, '-');
}

const money = (n) => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Display a math.js value: units as math.js writes them, dollars as $1,234.56. */
export function formatValue(v) {
  M();
  if (v == null) return '';
  if (typeof v === 'function') return 'function';
  if (v && v.type === 'ResultSet') v = v.entries[v.entries.length - 1];
  let s = format(v, { precision: 10, lowerExp: -9, upperExp: 15 });
  // dollars: "6000 AUD" → "$6,000.00", "150 AUD / hr" → "$150.00/hr"
  s = s.replace(/^(-?[\d.]+(?:e[+-]?\d+)?) AUD(?:\s*\/\s*(.+))?$/, (all, n, per) => money(Number(n)) + (per ? '/' + per.replace(/\s+/g, '') : ''));
  return s;
}

/** How an expression looks in "equation" mode: math.js spacing, dollars written back as $. */
function showExpr(expr) {
  try {
    M();
    if (/\{\{/.test(expr)) return expr.trim().replace(/\s+/g, ' ');
    return parse(prep(expr)).toString().replace(/\((-?[\d.]+) AUD\)/g, '$$$1').replace(/(-?[\d.]+) AUD\b/g, '$$$1');
  } catch { return expr.trim(); }
}

/** Evaluates a note's calculations in order, sharing variables. */
export class Calc {
  constructor() { this.scope = new Map(); }
  /** @returns {{text?: string, error?: string, mode: string}} */
  run(expr, mode = 'result') {
    M();
    const src = expr.trim();
    if (!src) return { mode, text: '' };
    try {
      const v = evaluate(prep(src), this.scope);
      const val = formatValue(v);
      if (mode === 'equation') {
        const assign = /^\s*(\$?[A-Za-z_]\w*)\s*=(?!=)\s*(.+)$/s.exec(src);
        return { mode, text: assign ? `${assign[1]} = ${showExpr(assign[2])} = ${val}` : `${showExpr(src)} = ${val}` };
      }
      return { mode, text: val };
    } catch (e) {
      return { mode, error: String(e.message || e).replace(/^Error: /, '') };
    }
  }
  /** One line of a math block: comments (# …, // …) and blank lines are skipped. */
  runLine(line) {
    const t = line.trim();
    if (!t || /^(#(?!=?:)|\/\/)/.test(t)) return null;
    const m = /^#(=?):\s*(.+)$/.exec(t);
    if (m) return this.run(m[2], m[1] ? 'equation' : 'result');
    return this.run(t.replace(/\s*=>\s*$/, ''), 'result');
  }
}

/**
 * Every calculation in a Markdown note, in order: inline code spans and math blocks.
 * Returns [{kind:'inline'|'line', from, to, mode, text?, error?}] with offsets into `md`.
 */
export function calcMarkdown(md) {
  const calc = new Calc();
  const out = [];
  const fence = /^(\s*)(```+|~~~+)\s*([^\n`]*)\n([\s\S]*?)^\1\2[ \t]*$/gm;
  const blocks = [];
  let m;
  while ((m = fence.exec(md))) blocks.push({ start: m.index, end: m.index + m[0].length, lang: m[3].trim().split(/\s+/)[0], bodyStart: m.index + m[0].indexOf('\n') + 1, body: m[4] });
  let pos = 0;
  const inlineIn = (from, to) => {
    const seg = md.slice(from, to);
    for (const c of seg.matchAll(/(`+)([^`\n]|[^`\n][\s\S]*?[^`])\1(?!`)/g)) {
      const p = parseInline(c[2]);
      if (!p) continue;
      const r = calc.run(p.expr, p.mode);
      out.push({ kind: 'inline', from: from + c.index, to: from + c.index + c[0].length, ...r, mode: p.mode });
    }
  };
  for (const b of blocks) {
    inlineIn(pos, b.start);
    if (isMathLang(b.lang)) {
      let off = b.bodyStart;
      for (const line of b.body.split('\n')) {
        const r = calc.runLine(line);
        if (r) out.push({ kind: 'line', from: off, to: off + line.length, ...r });
        off += line.length + 1;
      }
    }
    pos = b.end;
  }
  inlineIn(pos, md.length);
  return out;
}
