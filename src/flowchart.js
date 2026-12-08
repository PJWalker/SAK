// Diagrams with Mermaid, bundled into the page (gzipped) and loaded the first time one is drawn.
//   - ```mermaid blocks in notes render as diagrams
//   - flowchartOf(note) draws a workflow note (see follow.js) as a flowchart
import { embeddedText } from './assets.js';
import { parseFlow } from './follow.js';

let loading = null, themeNow = null, counter = 0;
const isDark = () => document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);

export function loadMermaid() {
  loading ||= (async () => {
    const js = await embeddedText('sak-mermaid');
    const url = URL.createObjectURL(new Blob([js], { type: 'text/javascript' }));
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = url; s.onload = res; s.onerror = () => rej(new Error('Couldn’t load the diagram tool')); document.head.append(s); });
    URL.revokeObjectURL(url);
    return window.__sakMermaid;
  })();
  return loading;
}

/** Render Mermaid source to SVG markup. Throws with Mermaid's message on a syntax error. */
export async function renderMermaid(code) {
  const m = await loadMermaid();
  const theme = isDark() ? 'dark' : 'neutral';
  if (theme !== themeNow) {
    m.initialize({ startOnLoad: false, securityLevel: 'strict', theme, fontFamily: getComputedStyle(document.body).fontFamily, flowchart: { curve: 'basis', padding: 12 } });
    themeNow = theme;
  }
  const { svg } = await m.render('sak-mm-' + ++counter, code);
  return svg;
}

const svgCache = new Map();
/** Fill `el` with the diagram for `code` (or the error), keeping the last good picture while it draws. */
export function drawInto(el, code) {
  el.classList.add('mermaid-diagram');
  const key = (isDark() ? 'd' : 'l') + code;
  if (svgCache.has(key)) { el.innerHTML = svgCache.get(key); return Promise.resolve(el); }
  if (!el.firstChild) el.append(Object.assign(document.createElement('div'), { className: 'mermaid-wait', textContent: 'Drawing…' }));
  return renderMermaid(code).then((svg) => {
    svgCache.set(key, svg);
    if (svgCache.size > 60) svgCache.delete(svgCache.keys().next().value);
    el.innerHTML = svg;
    return el;
  }, (e) => {
    el.replaceChildren(Object.assign(document.createElement('div'), { className: 'mermaid-error', textContent: '⚠ ' + String(e?.message || e).split('\n').slice(0, 3).join(' ') }));
    document.getElementById('dsak-mm-' + counter)?.remove();
    return el;
  });
}

const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const plain = (s) => String(s || '').replace(/\{\{[\s\S]*?\}\}+/g, '').replace(/\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/g, (a, n, h, l) => l || h || n).replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
const q = (s) => '"' + plain(s).replace(/"/g, '#quot;').slice(0, 80) + '"';

/**
 * Mermaid source for a workflow note. `trail` (optional) highlights what Follow has done:
 * {steps: [{key}], answers: {"step:question": answerIndex}}. Returns {code, nodes: Map(nodeId → section key)}.
 */
export function flowchartOf(md, title, trail = null) {
  const f = parseFlow(md);
  const L = ['flowchart TD'];
  const nodes = new Map();
  const idx = new Map(f.map((s, i) => [s.key, i]));
  const ext = new Map();
  const edges = [];
  const edge = (a, b, label, mark) => { edges.push(mark); L.push(`  ${a} -->${label ? `|${q(label)}|` : ''} ${b}`); };
  const visited = new Set(trail?.steps?.map((s) => s.key) || []);
  const current = trail?.steps?.length ? trail.steps[trail.steps.length - 1].key : null;
  const chosen = (key, qi) => { const out = new Set(); (trail?.steps || []).forEach((s, i) => { if (s.key === key && trail.answers[`${i}:${qi}`] != null) out.add(trail.answers[`${i}:${qi}`]); }); return out; };
  const after = (i) => (i + 1 < f.length ? `s${i + 1}` : null);
  let needEnd = false;
  f.forEach((s, i) => {
    const id = `s${i}`;
    nodes.set(id, s.key);
    const label = s.title || title;
    L.push(`  ${id}${s.outcome ? `([${q((s.outcome.kind === 'success' ? '✓ ' : '✕ ') + (s.title ? s.title + ': ' : '') + s.outcome.title)}])` : `(${q(label)})`}`);
    const cls = [s.outcome ? (s.outcome.kind === 'success' ? 'ok' : 'bad') : null, visited.has(s.key) ? 'seen' : null, s.key === current ? 'now' : null].filter(Boolean);
    if (cls.length) L.push(`  class ${id} ${cls.join(',')}`);
    const qs = s.parts.filter((p) => p.type === 'question');
    if (qs.length) {
      edge(id, `${id}q0`, '', visited.has(s.key));
      qs.forEach((qq, j) => {
        const qid = `${id}q${j}`;
        nodes.set(qid, s.key);
        L.push(`  ${qid}{${q(qq.text || 'Question')}}`);
        if (visited.has(s.key)) L.push(`  class ${qid} seen`);
        const picked = chosen(s.key, j);
        qq.answers.forEach((a, ai) => {
          let to;
          if (a.target && !a.target.note) { const t = idx.get(norm(a.target.heading)); to = t != null ? `s${t}` : null; }
          else if (a.target) {
            const k = a.target.note + (a.target.heading ? '#' + a.target.heading : '');
            if (!ext.has(k)) { ext.set(k, `x${ext.size}`); L.push(`  ${ext.get(k)}[[${q(k.replace('#', ' › '))}]]`); L.push(`  class ${ext.get(k)} ext`); }
            to = ext.get(k);
          } else to = j + 1 < qs.length ? `${id}q${j + 1}` : after(i);
          if (!to) { to = 'endnode'; needEnd = true; }
          edge(qid, to, a.label, picked.has(ai));
        });
      });
    } else if (!s.outcome) {
      const to = after(i);
      if (to) edge(id, to, '', visited.has(s.key) && visited.has(f[i + 1].key));
    }
  });
  if (needEnd) L.push('  endnode((" "))');
  L.push('  classDef seen fill:#ededfc,stroke:#5b5bd6,color:#1d1d22');
  L.push('  classDef now fill:#ededfc,stroke:#5b5bd6,stroke-width:3px,color:#1d1d22');
  L.push('  classDef ok fill:#e6f5ee,stroke:#2f9e6b,color:#1d1d22');
  L.push('  classDef bad fill:#fbeceb,stroke:#d0453a,color:#1d1d22');
  L.push('  classDef ext stroke-dasharray:4 3');
  const taken = edges.map((t, i) => (t ? i : -1)).filter((i) => i >= 0);
  if (taken.length) L.push(`  linkStyle ${taken.join(',')} stroke:#5b5bd6,stroke-width:3px`);
  return { code: L.join('\n'), nodes };
}

/** Node id (s0, s0q1, …) of a clicked element in a rendered flowchart. */
export function nodeIdAt(target) {
  const g = target.closest?.('g.node');
  const m = g && /flowchart-(s\d+(?:q\d+)?)-/.exec(g.id || '');
  return m ? m[1] : null;
}
