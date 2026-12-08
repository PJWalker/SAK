// Follow mode: run a note as a step-by-step workflow during a call.
//
// A workflow is an ordinary note. Headings are steps, task lists are things to do, and
// a question is a callout whose bullets are the answers; each answer's last link is where it goes:
//
//   > [!question] Relationship status {{$status = ?}}
//   > - Single → [[#Single test]]
//   > - Partnered → [[#Partnered test]]
//
// Bullets that start with a comparison (`< 500`, `>= 3`, `1–2`, `0`) make a number question.
// A {{= …}} or {{$x}} in the question line suggests the matching answer. [!success] and
// [!failure] callouts are outcomes. Ticks and answers are never written to the note.
import { Calc, scanValues, parseValue } from './calc.js';

const QUESTION = /^>\s*\[!question\][+-]?\s*(.*)$/i;
const OUTCOME = /^>\s*\[!(success|failure)\][+-]?\s*(.*)$/i;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const LINK_END = /\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|[^\]]*)?\]\]\s*$/;
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/** A note's text without front matter. */
const bodyOf = (md) => md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');

/** Does this note have anything to follow (a question or a task list)? */
export function isFollowable(md) {
  const b = bodyOf(md);
  return /^>\s*\[!question\]/mi.test(b) || /^\s*[-*+]\s+\[[ xX]\]\s/m.test(b);
}

/** The condition at the start of an answer, if any: {op, rhs} or {lo, hi}. */
export function parseCond(label) {
  const s = label.trim().replace(/≤/g, '<=').replace(/≥/g, '>=');
  let m = /^(<=|>=|<|>|==|=)\s*(\S.*)$/.exec(s);
  if (m) return { op: m[1] === '=' ? '==' : m[1], rhs: m[2].trim() };
  m = /^(-?\$?[\d,]*\.?\d+)\s*(?:–|—|-|to)\s*(-?\$?[\d,]*\.?\d+)$/.exec(s);
  if (m) return { lo: m[1], hi: m[2] };
  if (/^-?\$?[\d,]*\.?\d+$/.test(s)) return { op: '==', rhs: s };
  return null;
}

function parseAnswer(text) {
  const m = LINK_END.exec(text);
  const target = m ? { note: m[1].trim(), heading: m[2] != null ? m[2].trim() : null } : null;
  const label = (m ? text.slice(0, m.index) : text).replace(/\s*(?:→|->|=>|:)\s*$/, '').trim() || (target ? target.heading || target.note : '');
  return { label, target, cond: parseCond(label) };
}

/** Question line text: the ask ({{$x = ?}}), the value that suggests an answer, and the words. */
function parseQuestionTitle(raw) {
  let ask = null, auto = null, text = raw;
  for (const v of scanValues(raw).reverse()) {
    const p = parseValue(v.inner);
    if (p.kind === 'ask') ask = p.name;
    else if (!auto && (p.kind === 'calc' || p.kind === 'show')) auto = v.inner;
    text = text.slice(0, v.from) + text.slice(v.to);
  }
  return { ask, auto, title: raw, text: text.replace(/\s+/g, ' ').trim() };
}

/**
 * Split a note into steps. Each section: {key, title, parts, outcome}; parts are
 * {type:'md', md} or {type:'question', title, text, ask, auto, numeric, answers, notes}.
 */
export function parseFlow(md) {
  const lines = bodyOf(md).split('\n');
  const sections = [];
  let sec = { key: '', title: '', lines: [] };
  let fence = null;
  for (const l of lines) {
    const f = /^\s*(```+|~~~+)/.exec(l);
    if (f) { if (!fence) fence = f[1]; else if (l.trim().startsWith(fence)) fence = null; }
    const h = !fence && !f && HEADING.exec(l);
    if (h) { sections.push(sec); sec = { key: norm(h[2]), title: h[2].trim(), level: h[1].length, lines: [] }; continue; }
    sec.lines.push(l);
  }
  sections.push(sec);
  const out = [];
  for (const s of sections) {
    if (!s.title && !s.lines.join('').trim()) continue;
    const parts = [];
    let buf = [];
    let outcome = null;
    const flush = () => { if (buf.join('').trim()) parts.push({ type: 'md', md: buf.join('\n') }); buf = []; };
    for (let i = 0; i < s.lines.length; i++) {
      const q = QUESTION.exec(s.lines[i]);
      const o = OUTCOME.exec(s.lines[i]);
      if (o && !outcome) outcome = { kind: o[1].toLowerCase(), title: o[2].trim() || (o[1].toLowerCase() === 'success' ? 'Done' : 'Stop') };
      if (!q) { buf.push(s.lines[i]); continue; }
      flush();
      const body = [];
      while (i + 1 < s.lines.length && /^>/.test(s.lines[i + 1])) body.push(s.lines[++i].replace(/^>\s?/, ''));
      const answers = [], notes = [];
      for (const b of body) {
        const m = /^[-*+]\s+(.*)$/.exec(b);
        if (m) answers.push(parseAnswer(m[1])); else if (b.trim()) notes.push(b);
      }
      const t = parseQuestionTitle(q[1]);
      parts.push({ type: 'question', ...t, answers, notes: notes.join('\n'), numeric: answers.some((a) => a.cond) });
    }
    flush();
    out.push({ key: s.key, title: s.title, parts, outcome });
  }
  return out;
}

/** The first answer whose condition holds for `value` (via `calc`, which knows earlier values). */
export function matchAnswer(q, value, calc) {
  if (value == null || String(value).trim() === '') return -1;
  const name = '$__answer';
  calc.answer(name, value);
  for (let i = 0; i < q.answers.length; i++) {
    const c = q.answers[i].cond;
    if (!c) continue;
    const expr = c.lo != null ? `${name} >= ${c.lo} and ${name} <= ${c.hi}` : `${name} ${c.op} ${c.rhs}`;
    const r = calc.value('= ' + expr);
    if (r.text === 'true') return i;
  }
  return -1;
}

/** Which answer a computed value suggests: true → Yes, false → No, text → that label, number → its range. */
export function suggestAnswer(q, r, calc) {
  if (!r || r.error || r.text == null) return -1;
  const t = norm(r.text);
  const pick = (re) => q.answers.findIndex((a) => re.test(norm(a.label)));
  if (t === 'true') return pick(/^(yes|true|y)\b/);
  if (t === 'false') return pick(/^(no|false|n)\b/);
  const exact = q.answers.findIndex((a) => norm(a.label) === t);
  if (exact >= 0) return exact;
  return q.numeric ? matchAnswer(q, r.value ?? r.text, calc) : -1;
}

/**
 * The Follow view. `deps`:
 *   getText(path) → note text · resolve(target, from) → path · titleOf(path)
 *   render(md, from, ctx) → DocumentFragment of rendered Markdown, where ctx = {calc, inputs, ask(name, choices, label) → element}
 *   setRefs(from) / resetRefs() · onClose() · copy(text)
 *   chart(el, path, trail, pick(key)) draws the flowchart (optional)
 */
export function createFollow(root, startPath, deps, { view = 'steps' } = {}) {
  const st = { path: [], answers: {}, inputs: {}, ticks: {}, nexts: {}, view };
  const flows = new Map();
  const flowOf = (p) => { if (!flows.has(p)) flows.set(p, parseFlow(deps.getText(p) || '')); return flows.get(p); };
  const sectionAt = (step) => flowOf(step.path).find((s) => s.key === step.key) || flowOf(step.path)[0];
  const indexOf = (step) => flowOf(step.path).indexOf(sectionAt(step));
  const startStep = (p, heading) => {
    const f = flowOf(p);
    const s = heading ? f.find((x) => x.key === norm(heading)) : (f[0]?.parts.length ? f[0] : f[1] || f[0]);
    return s ? { path: p, key: s.key, stack: [] } : null;
  };
  const first = startStep(startPath);
  if (first) st.path.push(first);

  /** The step after `i`: where `target` points, else the next section (or back to the note that sent us). */
  function nextStep(i, target) {
    const cur = st.path[i];
    if (target) {
      const p = target.note ? deps.resolve(target.note, cur.path) : cur.path;
      if (!p) return null;
      const n = startStep(p, target.heading);
      if (!n) return null;
      if (p !== cur.path) { const after = flowOf(cur.path)[indexOf(cur) + 1]; n.stack = [...cur.stack, ...(after ? [{ path: cur.path, key: after.key }] : [])]; }
      else n.stack = cur.stack;
      return n;
    }
    const after = flowOf(cur.path)[indexOf(cur) + 1];
    if (after) return { path: cur.path, key: after.key, stack: cur.stack };
    if (cur.stack.length) { const r = cur.stack[cur.stack.length - 1]; return { ...r, stack: cur.stack.slice(0, -1) }; }
    return null;
  }
  function cut(i) {
    st.path = st.path.slice(0, i + 1);
    for (const k of Object.keys(st.answers)) if (+k.split(':')[0] > i) delete st.answers[k];
    for (const k of Object.keys(st.nexts)) if (+k > i) delete st.nexts[k];
    for (const k of Object.keys(st.ticks)) if (+k.split(':')[0] > i) delete st.ticks[k];
  }
  function go(i, target) {
    cut(i);
    const n = nextStep(i, target);
    if (n) st.path.push(n);
    draw(true);
  }
  function choose(i, qi, ai) {
    const sec = sectionAt(st.path[i]);
    const qs = sec.parts.filter((p) => p.type === 'question');
    const q = qs[qi];
    const a = q.answers[ai];
    const was = st.answers[`${i}:${qi}`];
    if (was === ai && (st.path.length > i + 1 || !a.target && qi < qs.length - 1)) return;
    st.answers[`${i}:${qi}`] = ai;
    if (q.ask && !q.numeric) st.inputs[q.ask] = a.label;
    if (a.target || qi === qs.length - 1) go(i, a.target);
    else { cut(i); draw(); }
  }

  const el = (tag, attrs = {}, ...kids) => {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else e.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : String(c));
    return e;
  };
  const head = el('div', { class: 'follow-head' });
  const body = el('div', { class: 'follow-body' });
  root.replaceChildren(head, body);

  /** From the flowchart: go back to a step already taken, or start from that step. */
  function pickStep(key) {
    st.view = 'steps';
    let i = -1;
    st.path.forEach((s, k) => { if (s.path === startPath && s.key === key) i = k; });
    if (i >= 0) { cut(i); for (const k of Object.keys(st.answers)) if (k.startsWith(i + ':')) delete st.answers[k]; delete st.nexts[i]; }
    else { st.path = [{ path: startPath, key, stack: [] }]; st.answers = {}; st.ticks = {}; st.nexts = {}; }
    draw(true);
  }
  function drawHead() {
    head.replaceChildren(
      el('strong', { class: 'follow-title' }, (st.view === 'chart' ? 'Flowchart: ' : 'Following: ') + deps.titleOf(startPath)),
      deps.chart ? el('button', { type: 'button', class: 'btn small', 'aria-pressed': String(st.view === 'chart'), title: st.view === 'chart' ? 'Back to the steps' : 'See the whole workflow as a flowchart', onclick: () => { st.view = st.view === 'chart' ? 'steps' : 'chart'; draw(); } }, st.view === 'chart' ? 'Steps' : 'Flowchart') : null,
      el('button', { type: 'button', class: 'btn small', disabled: st.view === 'chart' || st.path.length < 2, onclick: () => { const i = st.path.length - 2; cut(i); for (const k of Object.keys(st.answers)) if (k.startsWith(i + ':')) delete st.answers[k]; delete st.nexts[i]; draw(); } }, 'Back'),
      el('button', { type: 'button', class: 'btn small', onclick: () => { st.path = first ? [first] : []; st.answers = {}; st.inputs = {}; st.ticks = {}; st.nexts = {}; flows.clear(); draw(); } }, 'Start again'),
      el('button', { type: 'button', class: 'btn small', title: 'Back to editing (Esc)', onclick: () => deps.onClose() }, 'Close'),
    );
  }

  let summaryText = '';
  function draw(scrollToEnd) {
    if (st.view === 'chart' && deps.chart) {
      drawHead();
      const box = el('div', { class: 'follow-chart' });
      body.replaceChildren(box);
      deps.chart(box, startPath, { steps: st.path.map((s) => (s.path === startPath ? s : { key: '\u0000' })), answers: st.answers }, pickStep);
      return;
    }
    const focused = root.querySelector(':focus')?.dataset.key;
    const calc = new Calc();
    const cards = [];
    const sum = [];
    let ended = null;
    st.path.forEach((step, i) => {
      deps.setRefs(step.path);
      const sec = sectionAt(step);
      const last = i === st.path.length - 1;
      const card = el('section', { class: 'follow-step' + (last ? ' current' : '') });
      if (sec.title) card.append(el('h3', {}, sec.title + (step.path !== startPath ? ` · ${deps.titleOf(step.path)}` : '')));
      let qi = 0, tick = 0;
      const ctx = {
        calc, inputs: st.inputs,
        ask: (name, choices, label) => {
          if (label) sum.push([label, () => st.inputs[name]]);
          const key = `${i}:${name}`;
          if (choices?.length) {
            const s = el('select', { class: 'follow-input', 'data-key': key, onchange: (e) => { st.inputs[name] = e.target.value; draw(); } }, el('option', { value: '' }, 'Choose…'), choices.map((c) => el('option', { value: c, selected: st.inputs[name] === c }, c)));
            return s;
          }
          return el('input', { class: 'follow-input', 'data-key': key, value: st.inputs[name] ?? '', placeholder: '…', onchange: (e) => { st.inputs[name] = e.target.value; draw(); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); } });
        },
        task: (done) => {
          const k = `${i}:${tick++}`;
          return el('input', { type: 'checkbox', checked: st.ticks[k] ?? done, onchange: (e) => { st.ticks[k] = e.target.checked; } });
        },
      };
      for (const part of sec.parts) {
        if (part.type === 'md') { card.append(deps.render(part.md, step.path, ctx)); continue; }
        const q = part, myQ = qi++;
        const box = el('div', { class: 'follow-q' });
        const titleFrag = deps.render(q.title.replace(/\{\{\s*\$[A-Za-z_]\w*\s*=\s*\?[^}]*\}\}/g, ''), step.path, ctx);
        box.append(el('div', { class: 'follow-q-title' }, ...titleFrag.firstElementChild?.childNodes ? [...titleFrag.firstElementChild.childNodes] : [titleFrag]));
        if (q.notes) box.append(deps.render(q.notes, step.path, ctx));
        if (q.ask && st.inputs[q.ask] != null && !q.numeric) calc.answer(q.ask, st.inputs[q.ask]);
        const chosen = st.answers[`${i}:${myQ}`];
        let suggested = -1;
        if (q.auto) suggested = suggestAnswer(q, calc.value(q.auto), calc);
        if (q.numeric) {
          const key = `${i}:q${myQ}`;
          const val = q.ask ? st.inputs[q.ask] : st.inputs[key];
          if (q.ask && val != null && val !== '') calc.answer(q.ask, val);
          const inp = el('input', { class: 'follow-input', inputmode: 'decimal', 'data-key': key, value: val ?? '', placeholder: 'Number', onkeydown: (e) => { if (e.key === 'Enter') e.target.blur(); },
            onchange: (e) => {
              const v = e.target.value;
              if (q.ask) st.inputs[q.ask] = v; else st.inputs[key] = v;
              const idx = matchAnswer(q, v, new Calc());
              if (idx >= 0) choose(i, myQ, idx); else { delete st.answers[`${i}:${myQ}`]; cut(i); draw(); }
            } });
          box.append(el('div', { class: 'follow-num' }, inp));
          box.append(el('ul', { class: 'follow-conds' }, q.answers.map((a, ai) => el('li', { class: ai === chosen ? 'on' : '' }, a.label))));
          if (val != null && val !== '' && chosen == null) box.append(el('div', { class: 'follow-none' }, 'No answer matches that number.'));
        } else {
          box.append(el('div', { class: 'follow-answers' }, q.answers.map((a, ai) => el('button', {
            type: 'button',
            class: 'btn follow-a' + (ai === chosen ? ' on' : chosen != null ? ' off' : ai === suggested ? ' suggested' : ''),
            'aria-pressed': String(ai === chosen),
            title: ai === suggested && chosen == null ? 'Suggested from the figures so far' : null,
            onclick: () => choose(i, myQ, ai),
          }, a.label))));
        }
        if (chosen != null) sum.push([q.text || sec.title, q.answers[chosen].label]);
        card.append(box);
      }
      const hasQ = qi > 0;
      if (sec.outcome) ended = sec.outcome;
      else if (!hasQ) {
        const n = nextStep(i, null);
        if (n) card.append(el('div', { class: 'follow-answers' }, el('button', { type: 'button', class: 'btn follow-a' + (st.nexts[i] ? ' on' : ''), onclick: () => { st.nexts[i] = true; go(i, null); } }, 'Next')));
        else if (last) ended = { kind: 'done', title: 'End of steps' };
      }
      cards.push(card);
    });
    deps.resetRefs();
    if (!st.path.length) cards.push(el('p', { class: 'muted' }, 'Nothing to follow in this note.'));
    if (ended) {
      const lines = [deps.titleOf(startPath), ...sum.map(([k, v]) => { const val = typeof v === 'function' ? v() : v; return val == null || val === '' ? null : `- ${String(k).replace(/[\s:?]+$/, '')}: ${val}`; }).filter(Boolean)];
      if (ended.kind !== 'done') lines.push(`- Outcome: ${ended.title}`);
      summaryText = lines.join('\n');
      cards.push(el('section', { class: 'follow-summary' }, el('div', { class: 'follow-sum-head' }, el('h3', {}, 'Summary'), el('button', { type: 'button', class: 'btn small', onclick: () => deps.copy(summaryText) }, 'Copy')), el('pre', {}, summaryText)));
    } else summaryText = '';
    const y = body.scrollTop;
    body.replaceChildren(...cards);
    body.scrollTop = y;
    if (focused) root.querySelector(`[data-key="${CSS.escape(focused)}"]`)?.focus();
    drawHead();
    if (scrollToEnd) {
      const lastCard = body.querySelector('.follow-step:last-of-type');
      const target = body.querySelector('.follow-summary') || lastCard;
      target?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      lastCard?.querySelector('input.follow-input, select.follow-input')?.focus({ preventScroll: true });
    }
  }
  draw();
  return { refresh: () => { flows.clear(); draw(); }, summary: () => summaryText, state: st };
}
