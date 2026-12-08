// Live values in notes, using math.js bundled into the page, so it works offline.
// Everything live is written between {{ and }}; what follows {{ says what it is:
//
//   {{Note#Row > Column}}       a value from another note (see embeds.js)
//   {{= 3ft * 4ft}}             a calculation: shows 12 ft^2
//   {{= 2 * (3ft + 4ft) =}}     a trailing = shows the working: 2 * (3 ft + 4 ft) = 14 ft
//   {{$rate = $150/hr}}         defines a variable for the rest of the note (and shows it)
//   {{$rate}}                   shows a variable
//   {{$income = ?}}             asked while following the note during a call
//   {{$status = ? single | partnered}}   asked as a pick list
//   ```calc                     a block: every line is calculated; // starts a comment
//
// $123.45 means 123.45 dollars (a unit, so $150/hr * 40 hr = $6,000.00); $name is a variable.
// Values nest: {{= {{Rates#Single}} * 26}}.
import { create, all } from 'mathjs';

let math = null;
let evaluate, parse, format;
function M() {
  if (math) return math;
  math = create(all, { number: 'number', precision: 64 });
  math.createUnit('AUD', { aliases: ['aud'] });
  ({ evaluate, parse, format } = math);
  // A plain number next to an amount takes its unit, so an answer typed as 850 compares with $1,000.
  const like = (n, u) => math.unit(n, u.formatUnits());
  const mix = {};
  for (const name of ['larger', 'smaller', 'largerEq', 'smallerEq', 'equal', 'unequal', 'add', 'subtract']) {
    const f = math[name];
    mix[name] = math.typed(name, { 'number, Unit': (a, b) => f(like(a, b), b), 'Unit, number': (a, b) => f(a, like(b, a)) });
  }
  math.import(mix);
  // Expressions come from notes: switch off the functions that could change math.js itself.
  const off = (name) => () => { throw new Error(`${name} isn't available in notes`); };
  math.import({ import: off('import'), createUnit: off('createUnit'), reviver: off('reviver'), evaluate: off('evaluate'), parse: off('parse'), compile: off('compile'), simplify: off('simplify'), derivative: off('derivative'), resolve: off('resolve') }, { override: true });
  return math;
}

/**
 * Every {{…}} on one line of `text`, outermost only, with nesting balanced:
 * [{from, to, inner}] (from/to include the braces).
 */
export function scanValues(text) {
  const out = [];
  let i = 0;
  while ((i = text.indexOf('{{', i)) >= 0) {
    let depth = 0, j = i, end = -1;
    while (j < text.length) {
      if (text[j] === '\n') break;
      if (text.startsWith('{{', j)) { depth++; j += 2; continue; }
      if (text.startsWith('}}', j)) { depth--; j += 2; if (depth === 0) { end = j; break; } continue; }
      j++;
    }
    if (end < 0) { i += 2; continue; }
    const inner = text.slice(i + 2, end - 2);
    if (inner.trim()) out.push({ from: i, to: end, inner });
    i = end;
  }
  return out;
}

const VAR = /^\$[A-Za-z_]\w*$/;
/** A trailing "=" (not ==, <=, >=, !=) asks for the working. */
const splitWorking = (s) => { const m = /^(.*?[^=<>!\s])\s*=\s*$/s.exec(s); return m && !/=\s*$/.test(m[1]) ? { expr: m[1], working: true } : { expr: s, working: false }; };

/**
 * What the inside of {{ }} is:
 *   {kind:'ref', ref} | {kind:'calc', expr, working} | {kind:'define', name, expr, working}
 *   {kind:'show', name} | {kind:'ask', name, choices: string[]}
 */
export function parseValue(inner) {
  const s = String(inner).trim();
  let m = /^(\$[A-Za-z_]\w*)\s*=\s*\?\s*(.*)$/s.exec(s);
  if (m) return { kind: 'ask', name: m[1], choices: m[2].split('|').map((x) => x.trim()).filter(Boolean) };
  m = /^(\$[A-Za-z_]\w*)\s*=(?!=)\s*(\S.*)$/s.exec(s);
  if (m) { const w = splitWorking(m[2]); return { kind: 'define', name: m[1], expr: w.expr, working: w.working }; }
  if (VAR.test(s)) return { kind: 'show', name: s };
  m = /^=(?!=)\s*(\S.*)$/s.exec(s);
  if (m) { const w = splitWorking(m[1]); return { kind: 'calc', expr: w.expr, working: w.working }; }
  return { kind: 'ref', ref: s };
}
export const isRefValue = (inner) => parseValue(inner).kind === 'ref';
export const isMathLang = (lang) => /^calc$/i.test(String(lang || '').trim());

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
  if (typeof v === 'string') return v;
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
  /** Sets an answer given during a call: numbers and amounts become quantities, anything else text. */
  answer(name, raw) {
    M();
    const t = String(raw ?? '').trim();
    if (!t) { this.scope.delete(name); return; }
    try { const v = evaluate(prep(t)); if (typeof v !== 'function') { this.scope.set(name, v); return; } } catch {}
    this.scope.set(name, t);
  }
  /**
   * One {{…}} value. `inputs` holds the answers given so far ({$name: text}).
   * @returns {{kind, text?, error?, value?, pending?, name?, choices?, working?}}
   */
  value(inner, inputs = {}) {
    const p = parseValue(inner);
    if (p.kind === 'ref') return { kind: 'ref' };
    if (p.kind === 'ask') {
      if (inputs[p.name] != null && inputs[p.name] !== '') { this.answer(p.name, inputs[p.name]); return { ...p, text: formatValue(this.scope.get(p.name)), value: this.scope.get(p.name) }; }
      return { ...p, pending: true };
    }
    if (p.kind === 'show') return { ...p, ...this.run(p.name, 'result') };
    if (p.kind === 'define') {
      const r = this.run(`${p.name} = ${p.expr}`, p.working ? 'equation' : 'result');
      return { ...p, ...r, value: this.scope.get(p.name) };
    }
    const r = this.run(p.expr, p.working ? 'equation' : 'result');
    return { ...p, ...r };
  }
  /** One line of a ```calc block: blank lines and // comments are skipped. */
  runLine(line, inputs = {}) {
    const t = line.trim();
    if (!t || t.startsWith('//')) return null;
    if (/^\$[A-Za-z_]\w*\s*=(?!=)/.test(t)) return this.value(t, inputs);
    return this.value('= ' + t, inputs);
  }
}

/** Code spans and fenced blocks, as [start, end) ranges. */
export function codeRanges(md) {
  const out = [];
  const fence = /^(\s*)(```+|~~~+)[^\n]*\n[\s\S]*?^\1\2[ \t]*$/gm;
  let m;
  while ((m = fence.exec(md))) out.push([m.index, m.index + m[0].length]);
  const inFence = (i) => out.some(([a, b]) => i >= a && i < b);
  for (const c of md.matchAll(/(`+)([^`\n]|[^`\n][\s\S]*?[^`])\1(?!`)/g)) if (!inFence(c.index)) out.push([c.index, c.index + c[0].length]);
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * Every live value in a Markdown note, in order: {{…}} outside code, and ```calc blocks.
 * Returns [{kind:'inline'|'line', from, to, vkind, text?, error?, pending?, ...}] with offsets into `md`.
 * References ({{Note#…}}) are left out: they are shown by the editors directly.
 */
export function calcMarkdown(md, inputs = {}) {
  const calc = new Calc();
  const out = [];
  const fence = /^(\s*)(```+|~~~+)\s*([^\n`]*)\n([\s\S]*?)^\1\2[ \t]*$/gm;
  const code = codeRanges(md);
  const items = [];
  let m;
  while ((m = fence.exec(md))) {
    if (!isMathLang(m[3].trim().split(/\s+/)[0])) continue;
    items.push({ at: m.index, block: { bodyStart: m.index + m[0].indexOf('\n') + 1, body: m[4] } });
  }
  for (const v of scanValues(md)) if (!code.some(([a, b]) => v.from >= a && v.from < b)) items.push({ at: v.from, v });
  items.sort((a, b) => a.at - b.at);
  for (const it of items) {
    if (it.v) {
      const r = calc.value(it.v.inner, inputs);
      if (r.kind !== 'ref') out.push({ ...r, kind: 'inline', from: it.v.from, to: it.v.to, vkind: r.kind });
      continue;
    }
    let off = it.block.bodyStart;
    for (const line of it.block.body.split('\n')) {
      const r = calc.runLine(line, inputs);
      if (r) out.push({ ...r, kind: 'line', from: off, to: off + line.length, vkind: r.kind });
      off += line.length + 1;
    }
  }
  return out;
}
