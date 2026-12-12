// WYSIWYG Markdown editor (Tiptap / ProseMirror). The note body round-trips
// through Markdown; front matter is kept outside the editor by the caller.
import { Editor, Node, Mark, Extension, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Plugin, PluginKey, TextSelection, NodeSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { findAll } from './findreplace.js';
import { Calc, isMathLang, scanValues, isRefValue } from './calc.js';
import { drawInto } from './flowchart.js';

const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

/**
 * Lighter escaping than Tiptap's default: only escape characters where they
 * would really change the meaning, so files stay readable (a & b, snake_case,
 * [!tip] callouts, etc.).
 */
function escapeText(text) {
  return text
    .replace(/\\(?=[\\`*_[\]#+\-.!~=<>|])/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\*/g, (m, i, s) => ((s.match(/\*/g) || []).length < 2 && !/^\s*\*\s/.test(s) ? m : '\\*'))
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) => m.replace('_', '\\_'))
    .replace(/~~/g, '\\~\\~')
    .replace(/==/g, '\\==')
    .replace(/\[\[/g, '\\[\\[')
    .replace(/\[(?=[^\]\n]*\]\()/g, '\\[')
    .replace(/<(?=[a-zA-Z\/!?])/g, '&lt;')
    .replace(/&(?=#?\w+;)/g, '&amp;');
}

// ---------------------------------------------------------------- wiki links
const WikiLink = Node.create({
  name: 'wikiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions: () => ({ resolve: () => null, loadAsset: async () => null, onOpen: () => {}, renderEmbed: () => null, renderFileEmbed: () => null }),
  addAttributes: () => ({ target: { default: '' }, heading: { default: null }, label: { default: null }, embed: { default: false } }),
  parseHTML: () => [{ tag: 'span[data-wikilink]', getAttrs: (el) => ({ target: el.dataset.target, heading: el.dataset.heading || null, label: el.dataset.label || null, embed: el.dataset.embed === '1' }) }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-wikilink': '', 'data-target': node.attrs.target, 'data-heading': node.attrs.heading || '', 'data-label': node.attrs.label || '', 'data-embed': node.attrs.embed ? '1' : '' }), node.attrs.label || node.attrs.target],
  renderText: ({ node }) => node.attrs.label || node.attrs.target,
  addNodeView() {
    return ({ node }) => {
      const { resolve, loadAsset, onOpen, renderEmbed, renderFileEmbed } = this.options;
      const a = node.attrs;
      const file = a.embed && renderFileEmbed(a.target, a.heading);
      if (file) return { dom: file, ignoreMutation: () => true, stopEvent: () => false };
      if (a.embed && IMG_EXT.test(a.target)) {
        const img = document.createElement('img');
        img.className = 'rich-embed';
        img.alt = a.label || a.target;
        loadAsset(a.target).then((u) => { if (u) img.src = u; else img.classList.add('missing'); });
        return { dom: img };
      }
      if (a.embed && resolve(a.target || '')) {
        const dom = document.createElement('div');
        dom.className = 'rich-transclusion';
        dom.contentEditable = 'false';
        const draw = () => { dom.replaceChildren(...(renderEmbed(a.target, a.heading) || [])); };
        dom.sakRefresh = draw;
        draw();
        dom.addEventListener('mousedown', (e) => {
          if (e.button !== 0) return;
          const l = e.target.closest('[data-open]');
          if (l) { e.preventDefault(); onOpen({ kind: 'wiki', target: l.dataset.open, heading: null }, {}); return; }
          if (e.target.closest('.rt-head')) { e.preventDefault(); onOpen({ kind: 'wiki', target: a.target, heading: a.heading && !a.heading.startsWith('^') ? a.heading : null }, {}); }
        });
        return { dom, stopEvent: (e) => !!e.target.closest?.('.rt-body') && e.type !== 'mousedown', ignoreMutation: () => true };
      }
      const dom = document.createElement('span');
      dom.className = 'wikilink';
      const p = resolve(a.target);
      if (!p && a.target) dom.classList.add('broken');
      dom.textContent = a.label || (a.target ? a.target + (a.heading ? ' › ' + a.heading : '') : a.heading || '');
      dom.dataset.target = a.target;
      dom.dataset.heading = a.heading || '';
      const link = { kind: 'wiki', target: a.target, heading: a.heading, label: a.label };
      dom.addEventListener('mousedown', (e) => {
        if (e.button === 0 && !e.shiftKey) { e.preventDefault(); onOpen(link, {}); }
        else if (e.button === 1) { e.preventDefault(); onOpen(link, { popup: true }); }
      });
      return { dom };
    };
  },
  renderMarkdown: (node) => {
    const a = node.attrs || {};
    return `${a.embed ? '!' : ''}[[${a.target}${a.heading ? '#' + a.heading : ''}${a.label ? '|' + a.label : ''}]]`;
  },
  parseMarkdown: (token, h) => h.createNode('wikiLink', { target: token.target, heading: token.heading, label: token.label, embed: token.embed }),
  markdownTokenizer: {
    name: 'wikiLink',
    level: 'inline',
    start: (src) => { const i = src.search(/!?\[\[/); return i; },
    tokenize(src) {
      const m = /^(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/.exec(src);
      if (m) return { type: 'wikiLink', raw: m[0], embed: !!m[1], target: m[2].trim(), heading: m[3] || null, label: m[4] ?? null };
    },
  },
});

// ---------------------------------------------------------------- {{Note#value}} references
const DataRef = Node.create({
  name: 'dataRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addOptions: () => ({ resolveValue: () => null, onOpen: () => {} }),
  addAttributes: () => ({ ref: { default: '' } }),
  parseHTML: () => [{ tag: 'span[data-ref]', getAttrs: (el) => ({ ref: el.dataset.ref }) }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-ref': node.attrs.ref }), `{{${node.attrs.ref}}}`],
  renderText: ({ node }) => `{{${node.attrs.ref}}}`,
  addNodeView() {
    return ({ node }) => {
      const { resolveValue, onOpen } = this.options;
      const dom = document.createElement('span');
      dom.className = 'rich-value';
      const draw = () => {
        const r = resolveValue(node.attrs.ref);
        dom.classList.toggle('broken', !r);
        dom.textContent = r ? r.value : `{{${node.attrs.ref}}}`;
        dom.title = r ? `From “${r.title}” · ${r.where} · click to open` : `Can't find {{${node.attrs.ref}}}`;
      };
      dom.sakRefresh = draw;
      draw();
      dom.addEventListener('mousedown', (e) => { if (e.button === 0 && (e.ctrlKey || e.metaKey || e.detail === 2)) { e.preventDefault(); onOpen(node.attrs.ref); } });
      dom.addEventListener('click', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); });
      return { dom };
    };
  },
  renderMarkdown: (node) => `{{${node.attrs?.ref || ''}}}`,
  parseMarkdown: (token, h) => h.createNode('dataRef', { ref: token.ref }),
  markdownTokenizer: {
    name: 'dataRef',
    level: 'inline',
    start: (src) => src.indexOf('{{'),
    tokenize(src) {
      if (!src.startsWith('{{')) return;
      const v = scanValues(src.slice(0, src.indexOf('\n') < 0 ? src.length : src.indexOf('\n')))[0];
      if (v && v.from === 0 && isRefValue(v.inner) && !v.inner.includes('{{')) return { type: 'dataRef', raw: src.slice(0, v.to), ref: v.inner.trim() };
    },
  },
});

// ---------------------------------------------------------------- {{= calculations}}, {{$x = …}}, {{$x = ?}}
// Kept as editable text with a code-like mark (no Markdown escaping); SakCalc shows the result.
const SakExpr = Mark.create({
  name: 'sakExpr',
  code: true,
  excludes: '_',
  inclusive: false,
  parseHTML: () => [{ tag: 'span[data-expr]' }],
  renderHTML: () => ['span', { 'data-expr': '', class: 'sak-expr', spellcheck: 'false' }, 0],
  renderMarkdown: (node, h) => `{{${h.renderChildren(node)}}}`,
  parseMarkdown: (token, h) => h.applyMark('sakExpr', [{ type: 'text', text: token.text }]),
  markdownTokenizer: {
    name: 'sakExpr',
    level: 'inline',
    start: (src) => src.indexOf('{{'),
    tokenize(src) {
      if (!src.startsWith('{{')) return;
      const v = scanValues(src.slice(0, src.indexOf('\n') < 0 ? src.length : src.indexOf('\n')))[0];
      if (v && v.from === 0 && (!isRefValue(v.inner) || v.inner.includes('{{'))) return { type: 'sakExpr', raw: src.slice(0, v.to), text: v.inner };
    },
  },
});

// ---------------------------------------------------------------- images with local paths
const LocalImage = Image.extend({
  addOptions() { return { ...this.parent?.(), loadAsset: async () => null }; },
  addNodeView() {
    return ({ node }) => {
      const img = document.createElement('img');
      img.alt = node.attrs.alt || '';
      if (node.attrs.title) img.title = node.attrs.title;
      const src = node.attrs.src || '';
      if (/^(data:|blob:)/i.test(src)) img.src = src;
      else if (/^https?:/i.test(src)) { img.classList.add('remote'); img.title = 'Remote image (not loaded: offline)'; }
      else this.options.loadAsset(decodeURI(src)).then((u) => { if (u) img.src = u; else img.classList.add('missing'); });
      return { dom: img };
    };
  },
});

// ---------------------------------------------------------------- decorations: #tags and note mentions
const decoKey = new PluginKey('sakDecorations');
function buildDecorations(doc, getCtx) {
  const { index, path } = getCtx();
  const re = index?.mentionRegex();
  const decos = [];
  doc.descendants((node, pos, parent) => {
    if (node.type.name === 'codeBlock' || node.type.name === 'heading') return false;
    if (!node.isText) return;
    if (node.marks.some((m) => m.type.name === 'code' || m.type.name === 'link' || m.type.name === 'sakExpr')) return;
    const text = node.text;
    for (const m of text.matchAll(/(^|\s)\^[\w-]+\s*$/g)) decos.push(Decoration.inline(pos + m.index + m[1].length, pos + m.index + m[0].length, { class: 'block-id', title: 'Block id: embed this block elsewhere with ![[Note#^id]]' }));
    for (const m of text.matchAll(/(^|[\s(,;])#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/gu)) {
      if (!/\p{L}/u.test(m[2])) continue;
      const from = pos + m.index + m[1].length;
      decos.push(Decoration.inline(from, from + m[2].length + 1, { class: 'rich-tag', 'data-tag': m[2].toLowerCase() }));
    }
    if (re) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        const target = index.names.get(m[0].toLowerCase().normalize('NFC'));
        if (!target || target === path) continue;
        decos.push(Decoration.inline(pos + m.index, pos + m.index + m[0].length, { class: 'rich-mention', 'data-path': target, title: `Mention of “${index.notes.get(target)?.title}” · Ctrl+click to open · Alt+Enter to link` }));
      }
    }
    void parent;
  });
  // callouts: > [!type] Title
  doc.descendants((node, pos) => {
    if (node.type.name !== 'blockquote') return;
    const first = node.firstChild;
    const m = first && /^\[!(\w+)\][+-]?/.exec(first.textContent);
    if (m) {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'callout callout-' + m[1].toLowerCase() }));
      decos.push(Decoration.inline(pos + 2, pos + 2 + m[0].length, { class: 'callout-marker' }));
    }
    return false;
  });
  return DecorationSet.create(doc, decos);
}

const SakDecorations = Extension.create({
  name: 'sakDecorations',
  addOptions: () => ({ getCtx: () => ({}) }),
  addProseMirrorPlugins() {
    const getCtx = this.options.getCtx;
    return [new Plugin({
      key: decoKey,
      state: {
        init: (_, { doc }) => buildDecorations(doc, getCtx),
        apply: (tr, old) => (tr.docChanged || tr.getMeta(decoKey) ? buildDecorations(tr.doc, getCtx) : old),
      },
      props: { decorations: (state) => decoKey.getState(state) },
    })];
  },
});

// ---------------------------------------------------------------- live values: {{= …}}, {{$x = …}}, {{$x = ?}}, ```calc
const calcKey = new PluginKey('sakCalc');
function calcWidget(text, cls, title, onDown) {
  const el = document.createElement('span');
  el.className = 'calc-out ' + cls;
  el.textContent = text;
  if (title) el.title = title;
  el.contentEditable = 'false';
  if (onDown) el.addEventListener('mousedown', onDown);
  return el;
}
/** How a value looks when the cursor isn't in it. */
export function valueLook(r) {
  if (r.error) return { text: '⚠', cls: 'calc-err', title: r.error };
  if (r.kind === 'ask') return r.pending ? { text: r.name + (r.choices?.length ? ': ' + r.choices.join(' / ') : ''), cls: 'calc-ask', title: 'Asked when you follow this note' } : { text: r.text, cls: 'calc-result' };
  return { text: r.text, cls: 'calc-result' + (r.mode === 'equation' ? ' calc-eq' : '') + (r.kind === 'define' ? ' calc-defined' : ''), title: r.kind === 'define' ? `${r.name} = ${r.expr}` : r.kind === 'calc' ? r.expr : r.name };
}
function buildCalc(state, view) {
  const { doc, selection } = state;
  const calc = new Calc();
  const decos = [];
  const touching = (from, to) => selection.from <= to && selection.to >= from;
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      if (!isMathLang(node.attrs.language)) return false;
      let off = pos + 1;
      for (const line of node.textContent.split('\n')) {
        const r = calc.runLine(line);
        const end = off + line.length;
        if (r && !(r.kind === 'ask' && r.pending)) decos.push(Decoration.widget(end, () => calcWidget(r.error ? '⚠ ' + r.error : r.text, r.error ? 'calc-err calc-line' : 'calc-line'), { side: 1, key: 'l' + end + (r.text || r.error) }));
        off = end + 1;
      }
      return false;
    }
    if (!node.isTextblock) return true;
    // runs of {{…}} text inside this paragraph
    let run = null;
    const flush = () => {
      if (!run) return;
      const r = calc.value(run.text);
      const { from, to } = run;
      const editing = touching(from, to);
      const down = (e) => { e.preventDefault(); view?.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, Math.min(to - 1, from + 1)))); view?.focus(); };
      if (editing || r.error) {
        decos.push(Decoration.widget(from, () => calcWidget('{{', 'calc-brace'), { side: -1, key: 'b' + from }));
        decos.push(Decoration.widget(to, () => calcWidget('}}', 'calc-brace'), { side: 1, key: 'c' + to }));
        if (r.error) decos.push(Decoration.inline(from, to, { class: 'calc-bad', title: r.error }), Decoration.widget(to, () => calcWidget('⚠', 'calc-err', r.error), { side: 1 }));
        else if (r.text != null && !(r.kind === 'ask' && r.pending)) decos.push(Decoration.widget(to, () => calcWidget('= ' + r.text, 'calc-editing'), { side: 1, key: 'e' + to + r.text }));
      } else {
        const look = valueLook(r);
        decos.push(Decoration.inline(from, to, { class: 'calc-hide' }), Decoration.widget(to, () => calcWidget(look.text, look.cls, (look.title ? look.title + ' · ' : '') + 'click to edit', down), { side: -1, key: 'r' + to + look.text + look.cls }));
      }
      run = null;
    };
    node.forEach((child, offset) => {
      const from = pos + 1 + offset;
      const isExpr = child.isText && child.marks.some((m) => m.type.name === 'sakExpr');
      if (isExpr && run && run.to === from) { run.text += child.text; run.to = from + child.nodeSize; }
      else { flush(); if (isExpr) run = { from, to: from + child.nodeSize, text: child.text }; }
    });
    flush();
    return false;
  });
  return DecorationSet.create(doc, decos);
}
/** Typing the closing }} of {{…}} turns it into a live value (or a value reference). */
function closeValue(view, from, to, text) {
  if (text !== '}') return false;
  const { state } = view;
  const $from = state.doc.resolve(from);
  if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock' || from !== to) return false;
  if ($from.marks().some((m) => m.type.name === 'code' || m.type.name === 'sakExpr')) return false;
  const before = $from.parent.textBetween(0, $from.parentOffset, null, '￼') + '}';
  if (!before.endsWith('}}')) return false;
  const v = scanValues(before).filter((x) => x.to === before.length).pop();
  if (!v || v.inner.includes('￼')) return false;
  const start = from - ($from.parentOffset - v.from);
  const { schema } = state;
  let tr;
  if (isRefValue(v.inner) && !v.inner.includes('{{')) tr = state.tr.replaceWith(start, to, schema.nodes.dataRef.create({ ref: v.inner.trim() }));
  else tr = state.tr.replaceWith(start, to, schema.text(v.inner, [schema.marks.sakExpr.create()]));
  view.dispatch(tr.setStoredMarks([]));
  return true;
}
// ```mermaid blocks: the diagram is drawn under the source
const mermaidKey = new PluginKey('sakMermaid');
function buildMermaid(doc) {
  const decos = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return true;
    if (/^mermaid$/i.test(node.attrs.language || '') && node.textContent.trim()) {
      const code = node.textContent;
      decos.push(Decoration.widget(pos + node.nodeSize, () => { const d = document.createElement('div'); d.contentEditable = 'false'; drawInto(d, code); return d; }, { side: -1, key: 'mm' + code.length + ':' + code.slice(0, 40) + code.slice(-40), ignoreSelection: true }));
    }
    return false;
  });
  return DecorationSet.create(doc, decos);
}
const SakMermaid = Extension.create({
  name: 'sakMermaid',
  addProseMirrorPlugins() {
    return [new Plugin({ key: mermaidKey, state: { init: (_, st) => buildMermaid(st.doc), apply: (tr, old, _o, st) => (tr.docChanged ? buildMermaid(st.doc) : old) }, props: { decorations: (st) => mermaidKey.getState(st) } })];
  },
});
const SakCalc = Extension.create({
  name: 'sakCalc',
  addProseMirrorPlugins() {
    let view = null;
    return [new Plugin({
      key: calcKey,
      view(v) { view = v; return {}; },
      state: {
        init: (_, state) => buildCalc(state, null),
        apply: (tr, old, _o, state) => (tr.docChanged || tr.selectionSet || tr.getMeta(calcKey) ? buildCalc(state, view) : old),
      },
      props: { decorations: (state) => calcKey.getState(state), handleTextInput: (v, from, to, text) => closeValue(v, from, to, text) },
    })];
  },
});

// ---------------------------------------------------------------- find (the app's find bar drives this)
const findKey = new PluginKey('sakFind');
/** Matches of `re` in the visible text: [{from, to, text, groups}] in document positions. */
function findMatches(doc, re) {
  const out = [];
  if (!re) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const start = pos + 1;
    const text = doc.textBetween(start, pos + node.nodeSize - 1, null, '\ufffc');
    for (const m of findAll(text, re)) out.push({ from: start + m.index, to: start + m.index + m.length, text: m.text, groups: m.groups, index: m.index, length: m.length });
    return false;
  });
  return out.slice(0, 10000);
}
const SakFind = Extension.create({
  name: 'sakFind',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: findKey,
      state: {
        init: () => ({ re: null, matches: [] }),
        apply(tr, v) {
          const meta = tr.getMeta(findKey);
          const re = meta !== undefined ? meta : v.re;
          if (meta === undefined && !(tr.docChanged && re)) return v;
          return { re, matches: findMatches(tr.doc, re) };
        },
      },
      props: {
        decorations(state) {
          const { matches } = findKey.getState(state);
          if (!matches.length) return null;
          const sel = state.selection;
          return DecorationSet.create(state.doc, matches.map((m) => Decoration.inline(m.from, m.to, { class: m.from === sel.from && m.to === sel.to ? 'find-hit find-cur' : 'find-hit' })));
        },
      },
    })];
  },
});

// ---------------------------------------------------------------- writing suggestions (retext, see writing.js)
// Checked a moment after typing stops, one paragraph at a time; results are
// cached by text so only changed paragraphs are checked again.
export const writingKey = new PluginKey('sakWriting');
const fixedKey = new PluginKey('sakFixed');
function blockRaw(node) {
  let s = '';
  node.forEach((child) => { s += child.isText ? child.text : '\ufffc'.repeat(child.nodeSize); });
  return s;
}
function blockText(node) {
  // code, links and atoms are masked with spaces so offsets stay 1:1 with positions
  let s = '';
  node.forEach((child) => {
    if (child.isText) s += child.marks.some((m) => m.type.name === 'code' || m.type.name === 'link' || m.type.name === 'sakExpr') ? ' '.repeat(child.text.length) : child.text;
    else s += ' '.repeat(child.nodeSize);
  });
  return s.replace(/(^|[\s(,;])#[\p{L}\p{N}_][\p{L}\p{N}_\-/]*/gu, (m) => m.replace(/\S/g, ' ')).replace(/\{\{[^}]*\}\}/g, (m) => ' '.repeat(m.length)).replace(/(^|\s)\^[\w-]+(?=\s|$)/g, (m) => ' '.repeat(m.length));
}
function buildWriting(doc, getCtx) {
  const { opts, check } = getCtx();
  if (!opts?.enabled || !check) return DecorationSet.empty;
  const decos = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock' || node.type.name === 'table') return false;
    if (!node.isTextblock) return true;
    const text = blockText(node);
    for (const h of check(text, { heading: node.type.name === 'heading', raw: blockRaw(node) })) decos.push(Decoration.inline(pos + 1 + h.from, pos + 1 + h.to, { class: 'write-hint write-' + h.rule, title: h.label + ': ' + h.message + (h.expected.length ? ' → ' + h.expected.slice(0, 3).join(', ') : '') }, { hint: h }));
    return false;
  });
  return DecorationSet.create(doc, decos);
}
const SakWriting = Extension.create({
  name: 'sakWriting',
  addOptions: () => ({ getCtx: () => ({}) }),
  addProseMirrorPlugins() {
    const getCtx = this.options.getCtx;
    let timer = null;
    return [new Plugin({
      key: writingKey,
      view: (view) => ({
        update(v, prev) {
          if (v.state.doc === prev.doc) return;
          clearTimeout(timer);
          timer = setTimeout(() => { if (!v.isDestroyed) v.dispatch(v.state.tr.setMeta(writingKey, 'run')); }, 600);
        },
        destroy() { clearTimeout(timer); },
      }),
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, old) => (tr.getMeta(writingKey) ? buildWriting(tr.doc, getCtx) : tr.docChanged ? old.map(tr.mapping, tr.doc) : old),
      },
      props: { decorations: (state) => writingKey.getState(state) },
    }), new Plugin({
      // brief highlight of text changed by "Fix safe issues"
      key: fixedKey,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, old) => { const m = tr.getMeta(fixedKey); return m !== undefined ? (m ? DecorationSet.create(tr.doc, m.map(([a, b]) => Decoration.inline(a, b, { class: 'fixed-hint' }))) : DecorationSet.empty) : old.map(tr.mapping, tr.doc); },
      },
      props: { decorations: (state) => fixedKey.getState(state) },
    })];
  },
});

// ---------------------------------------------------------------- collapsible headings
// A chevron beside each top-level heading folds everything under it, up to the
// next heading of the same or a higher level. Folding is view-only: the Markdown
// is unchanged.
export const foldKey = new PluginKey('sakFold');
function foldRanges(doc, folded) {
  const tops = [];
  doc.forEach((node, offset) => tops.push({ node, pos: offset }));
  const out = [];
  tops.forEach((t, i) => {
    if (t.node.type.name !== 'heading') return;
    const level = t.node.attrs.level;
    let j = i + 1;
    while (j < tops.length && !(tops[j].node.type.name === 'heading' && tops[j].node.attrs.level <= level)) j++;
    out.push({ pos: t.pos, level, folded: folded.has(t.pos), hide: tops.slice(i + 1, j), empty: j === i + 1 });
  });
  return out;
}
/** Folded headings as "level:text:n" keys (n = which of the same heading), which survive reloads. */
export function foldKeys(doc, set) {
  const seen = new Map(), out = [];
  doc.forEach((n, pos) => {
    if (n.type.name !== 'heading') return;
    const k = n.attrs.level + ':' + n.textContent;
    const i = seen.get(k) || 0; seen.set(k, i + 1);
    if (set.has(pos)) out.push(k + ':' + i);
  });
  return out;
}
function foldPositions(doc, keys) {
  const want = new Set(keys), seen = new Map(), out = new Set();
  doc.forEach((n, pos) => {
    if (n.type.name !== 'heading') return;
    const k = n.attrs.level + ':' + n.textContent;
    const i = seen.get(k) || 0; seen.set(k, i + 1);
    if (want.has(k + ':' + i)) out.add(pos);
  });
  return out;
}
const SakFold = Extension.create({
  name: 'sakFold',
  addOptions: () => ({ onChange: null }),
  addProseMirrorPlugins() {
    const onChange = this.options.onChange;
    return [new Plugin({
      key: foldKey,
      view: () => ({ update(v, prev) { if (onChange && foldKey.getState(v.state) !== foldKey.getState(prev)) onChange(foldKeys(v.state.doc, foldKey.getState(v.state))); } }),
      state: {
        init: () => new Set(),
        apply(tr, set) {
          const meta = tr.getMeta(foldKey);
          if (meta === 'reset') return new Set();
          if (meta && meta.keys) return foldPositions(tr.doc, meta.keys);
          let next = set;
          if (tr.docChanged && set.size) {
            next = new Set();
            for (const p of set) { const m = tr.mapping.mapResult(p); if (!m.deleted && tr.doc.nodeAt(m.pos)?.type.name === 'heading') next.add(m.pos); }
          }
          if (meta && typeof meta.toggle === 'number') { next = new Set(next); next.has(meta.toggle) ? next.delete(meta.toggle) : next.add(meta.toggle); }
          if (meta && meta.all !== undefined) { next = new Set(); if (meta.all) tr.doc.forEach((n, o) => { if (n.type.name === 'heading') next.add(o); }); }
          return next;
        },
      },
      props: {
        decorations(state) {
          const folded = foldKey.getState(state);
          const decos = [];
          for (const r of foldRanges(state.doc, folded)) {
            if (r.empty) continue;
            decos.push(Decoration.widget(r.pos + 1, (view) => {
              const b = document.createElement('button');
              b.className = 'fold-toggle' + (r.folded ? ' folded' : '');
              b.contentEditable = 'false';
              b.tabIndex = -1;
              b.title = r.folded ? 'Show this section' : 'Fold this section';
              b.innerHTML = '<svg viewBox="0 0 20 20"><path d="M6 8l4 4 4-4"/></svg>';
              b.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); view.dispatch(view.state.tr.setMeta(foldKey, { toggle: r.pos })); });
              return b;
            }, { side: -1, key: `fold-${r.pos}-${r.folded}`, ignoreSelection: true }));
            if (r.folded) {
              decos.push(Decoration.node(r.pos, r.pos + state.doc.nodeAt(r.pos).nodeSize, { class: 'is-folded', 'data-hidden': String(r.hide.length) }));
              for (const t of r.hide) decos.push(Decoration.node(t.pos, t.pos + t.node.nodeSize, { class: 'fold-hidden' }));
            }
          }
          return decos.length ? DecorationSet.create(state.doc, decos) : null;
        },
      },
      // typing or moving into a folded section opens it
      appendTransaction(trs, old, state) {
        const folded = foldKey.getState(state);
        if (!folded.size || !trs.some((t) => t.selectionSet || t.docChanged)) return null;
        const { from } = state.selection;
        for (const r of foldRanges(state.doc, folded)) {
          if (!r.folded) continue;
          if (r.hide.some((t) => from > t.pos && from < t.pos + t.node.nodeSize)) return state.tr.setMeta(foldKey, { toggle: r.pos });
        }
        return null;
      },
    })];
  },
});

// ---------------------------------------------------------------- [[ and # autocomplete
function fuzzyScore(q, label) {
  if (!q) return 0;
  const t = label.toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const w of words) { const i = t.indexOf(w); if (i < 0) return -1; score += 10 - Math.min(9, i / 10); }
  return score - t.length / 100;
}

function suggestPlugin({ getNotes, getTags, getEmbeds = () => [], getHeadings = () => [], onOpenChange }) {
  const key = new PluginKey('sakSuggest');
  let menu = null, items = [], sel = 0, active = null, view = null;

  const close = () => { menu?.remove(); menu = null; active = null; onOpenChange?.(false); };
  const choose = (i) => {
    const it = items[i];
    if (!it || !active) return;
    const { state, dispatch } = view;
    let tr;
    if (active.kind === 'value' && state.selection.$from.marks().some((mk) => mk.type.name === 'sakExpr')) {
      // inside a calculation: keep {{…}} as text in it
      tr = state.tr.insertText(it.value.startsWith('{{') ? it.value : `{{${it.value}}}`, active.from, active.to);
      const end = tr.mapping.map(active.to);
      if (tr.doc.textBetween(end, Math.min(tr.doc.content.size, end + 2)) === '}}') tr.delete(end, end + 2);
    } else if (active.kind === 'value') {
      const m = /^(!?)\[\[([^\]#|]*)(?:#([^\]|]*))?\]\]$/.exec(it.value);
      const node = m ? state.schema.nodes.wikiLink.create({ target: m[2], heading: m[3] || null, embed: true }) : state.schema.nodes.dataRef.create({ ref: it.value.replace(/^\{\{|\}\}$/g, '') });
      tr = state.tr.replaceWith(active.from, active.to, node);
      const after = tr.doc.textBetween(tr.mapping.map(active.to), Math.min(tr.doc.content.size, tr.mapping.map(active.to) + 2));
      if (after === '}}') tr.delete(tr.mapping.map(active.to), tr.mapping.map(active.to) + 2);
    } else if (active.kind === 'link' || active.kind === 'heading') {
      const node = active.kind === 'heading'
        ? state.schema.nodes.wikiLink.create({ target: active.target, heading: it.value, embed: !!active.embed })
        : state.schema.nodes.wikiLink.create({ target: it.value, embed: !!active.embed });
      tr = state.tr.replaceWith(active.from, active.to, node);
      // swallow auto-closed "]]"
      const after = tr.doc.textBetween(tr.mapping.map(active.to), Math.min(tr.doc.content.size, tr.mapping.map(active.to) + 2));
      if (after === ']]') tr.delete(tr.mapping.map(active.to), tr.mapping.map(active.to) + 2);
    } else {
      tr = state.tr.insertText(it.value + ' ', active.from, active.to);
    }
    dispatch(tr.scrollIntoView());
    close();
    view.focus();
  };
  const render = () => {
    if (!active) return close();
    const q = active.query.toLowerCase();
    items = active.kind === 'value'
      ? getEmbeds().map((e) => ({ ...e, score: fuzzyScore(q, e.label) })).filter((e) => e.score > -1).sort((a, b) => b.score - a.score).slice(0, 14).map((e) => ({ label: e.label, value: e.insert, detail: e.detail || e.kind }))
      : active.kind === 'heading'
      ? getHeadings(active.target).filter((x) => !q || x.text.toLowerCase().includes(q)).slice(0, 14).map((x) => ({ label: x.text, value: x.text, detail: 'H' + x.level }))
      : active.kind === 'link'
      ? getNotes().filter((n) => !q || n.label.toLowerCase().includes(q)).sort((a, b) => (b.label.toLowerCase().startsWith(q) - a.label.toLowerCase().startsWith(q)) || a.label.localeCompare(b.label)).slice(0, 12)
      : getTags().filter(([t]) => !q || t.includes(q)).slice(0, 12).map(([t, n]) => ({ label: '#' + t, value: '#' + t, detail: String(n) }));
    if (active.kind === 'link' && q && !items.some((i) => i.label.toLowerCase() === q)) items.push({ label: `Create “${active.query}”`, value: active.query, detail: 'new' });
    if (!items.length) { menu?.remove(); menu = null; return; }
    sel = Math.min(sel, items.length - 1);
    if (!menu) { menu = document.createElement('div'); menu.className = 'suggest'; document.body.append(menu); onOpenChange?.(true); }
    menu.replaceChildren(...items.map((it, i) => {
      const d = document.createElement('div');
      d.className = 'suggest-item' + (i === sel ? ' sel' : '');
      d.innerHTML = `<span></span><small></small>`;
      d.firstChild.textContent = it.label;
      d.lastChild.textContent = it.detail || '';
      d.onmousedown = (e) => { e.preventDefault(); choose(i); };
      return d;
    }));
    const c = view.coordsAtPos(active.from);
    menu.style.left = Math.min(c.left, innerWidth - 300) + 'px';
    menu.style.top = c.bottom + 6 + 'px';
    // keep the chosen suggestion in view when the list scrolls
    menu.children[sel]?.scrollIntoView({ block: 'nearest' });
  };

  return new Plugin({
    key,
    view(v) { view = v; return { update(v2) { view = v2; check(v2); }, destroy: close }; },
    props: {
      handleKeyDown(v, e) {
        if (!menu || !active) return false;
        if (e.key === 'ArrowDown') { sel = (sel + 1) % items.length; render(); return true; }
        if (e.key === 'ArrowUp') { sel = (sel - 1 + items.length) % items.length; render(); return true; }
        if (e.key === 'Enter' || e.key === 'Tab') { choose(sel); return true; }
        if (e.key === 'Escape') { close(); return true; }
        return false;
      },
    },
  });

  function check(v) {
    const { state } = v;
    const { $from, empty } = state.selection;
    if (!empty || !$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return close();
    const before = $from.parent.textBetween(Math.max(0, $from.parentOffset - 80), $from.parentOffset, null, '￼');
    let m = /\{\{([^{}\n￼]*)$/.exec(before);
    if (m && /^\s*[=$]/.test(m[1])) return close();
    if (m) { const from = $from.pos - m[0].length; if (active?.kind !== 'value' || active.from !== from) sel = 0; active = { kind: 'value', from, to: $from.pos, query: m[1] }; return render(); }
    m = /(!?)\[\[([^\[\]\n|#￼]*)#([^\[\]\n|#￼]*)$/.exec(before);
    if (m) { const from = $from.pos - m[0].length; if (active?.kind !== 'heading' || active.from !== from) sel = 0; active = { kind: 'heading', from, to: $from.pos, target: m[2], query: m[3], embed: !!m[1] }; return render(); }
    m = /(!?)\[\[([^\[\]\n|￼]*)$/.exec(before);
    if (m) { const from = $from.pos - m[0].length; if (active?.kind !== 'link' || active.from !== from) sel = 0; active = { kind: 'link', from, to: $from.pos, query: m[2], embed: !!m[1] }; return render(); }
    m = /(?:^|[\s(,;])#([\p{L}\p{N}_\-/]*)$/u.exec(before);
    if (m && m[1].length) { const from = $from.pos - m[1].length - 1; if (active?.kind !== 'tag' || active.from !== from) sel = 0; active = { kind: 'tag', from, to: $from.pos, query: m[1] }; return render(); }
    close();
  }
}

const SakSuggest = Extension.create({
  name: 'sakSuggest',
  addOptions: () => ({ getNotes: () => [], getTags: () => [], getEmbeds: () => [], getHeadings: () => [] }),
  addProseMirrorPlugins() { return [suggestPlugin(this.options)]; },
});

/**
 * @param {HTMLElement} parent
 * @param {{getIndex, getPath, onChange(md), onOpenLink(target, heading), onOpenPath(path), onPaste(e, api), onDropFiles(files, api), loadAsset(src)}} ctx
 */
function linkFromAnchor(a) {
  const href = a.getAttribute('href') || '';
  return { kind: 'md', url: href, text: a.textContent };
}

export function createRichEditor(parent, ctx) {
  let suppress = false;
  const editor = new Editor({
    element: parent,
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, linkOnPaste: true, HTMLAttributes: { rel: 'noopener', target: null } }, codeBlock: { HTMLAttributes: { spellcheck: 'false' } } }),
      Markdown.configure({ indentation: { style: 'space', size: 2 }, markedOptions: { gfm: true } }),
      Highlight,
      LocalImage.configure({ inline: false, allowBase64: true, loadAsset: (src) => ctx.loadAsset(src) }),
      TaskList,
      TaskItem.configure({ nested: true }),
      TableKit.configure({ table: { resizable: false } }),
      WikiLink.configure({ resolve: (t) => ctx.getIndex().resolve(t, ctx.getPath()), loadAsset: (src) => ctx.loadAsset(src), onOpen: (l, o) => ctx.onOpenLink(l, o), renderEmbed: (t, h) => ctx.renderEmbed?.(t, h), renderFileEmbed: (t, h) => ctx.renderFileEmbed?.(t, h) }),
      SakFind,
      SakWriting.configure({ getCtx: () => ({ opts: ctx.getWriting?.(), check: ctx.checkWriting }) }),
      SakFold.configure({ onChange: (keys) => { if (!suppress) ctx.onFoldChange?.(keys); } }),
      SakCalc,
      SakExpr,
      SakMermaid,
      DataRef.configure({ resolveValue: (ref) => ctx.resolveValue?.(ref), onOpen: (ref) => ctx.onOpenValue?.(ref) }),
      SakDecorations.configure({ getCtx: () => ({ index: ctx.getIndex(), path: ctx.getPath() }) }),
      SakSuggest.configure({
        getNotes: () => {
          const out = [];
          for (const n of ctx.getIndex().notes.values()) {
            if (n.path === ctx.getPath()) continue;
            out.push({ label: n.title, value: n.title, detail: n.path.replace(/\.md$/, '') !== n.title ? n.path.replace(/\.md$/, '') : '' });
            for (const a of n.aliases) out.push({ label: a, value: a, detail: '→ ' + n.title });
          }
          return out;
        },
        getTags: () => ctx.getIndex().tags(),
        getEmbeds: () => ctx.getEmbeds?.() || [],
        getHeadings: (t) => ctx.getHeadings?.(t) || [],
      }),
      Placeholder.configure({ placeholder: 'Start writing…  type [[ to link a note, # to tag, or paste a web page' }),
    ],
    editorProps: {
      attributes: { class: 'rich prose', spellcheck: 'true' },
      handlePaste: (view, e) => ctx.onPaste(e, api),
      handleDrop: (view, e, slice, moved) => {
        if (moved || !e.dataTransfer?.files?.length) return false;
        e.preventDefault();
        const pos = view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (pos) editor.commands.setTextSelection(pos.pos);
        ctx.onDropFiles([...e.dataTransfer.files], api);
        return true;
      },
      handleClick: (view, pos, e) => {
        const t = e.target;
        if ((e.ctrlKey || e.metaKey) && t.closest?.('.rich-mention')) { ctx.onOpenPath(t.closest('.rich-mention').dataset.path); return true; }
        if (t.closest?.('.rich-tag') && (e.ctrlKey || e.metaKey)) { ctx.onTag?.(t.closest('.rich-tag').dataset.tag); return true; }
        const a = t.closest?.('a[href]');
        // A plain click opens the link; edit it with Ctrl+K or the context menu.
        if (a && !e.shiftKey && !e.altKey && view.state.selection.empty) { ctx.onOpenLink(linkFromAnchor(a), {}); return true; }
        return false;
      },
      handleDOMEvents: {
        mousedown: (view, e) => {
          if (e.button !== 1) return false;
          const a = e.target.closest?.('a[href]');
          const m = e.target.closest?.('.rich-mention');
          if (a) { e.preventDefault(); ctx.onOpenLink(linkFromAnchor(a), { popup: true }); return true; }
          if (m) { e.preventDefault(); ctx.onOpenPath(m.dataset.path, { popup: true }); return true; }
          return false;
        },
        auxclick: (view, e) => { if (e.button === 1) e.preventDefault(); return false; },
        contextmenu: (view, e) => {
          const hit = view.posAtCoords({ left: e.clientX, top: e.clientY });
          const sel = view.state.selection;
          let pos = hit ? hit.pos : sel.from;
          const wl = e.target.closest?.('.wikilink');
          if (wl && hit?.inside >= 0) pos = hit.inside;
          if (sel.empty || pos < sel.from || pos > sel.to) {
            if (wl && hit?.inside >= 0) view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, hit.inside)));
            else view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)));
          }
          const m = e.target.closest?.('.rich-mention');
          ctx.onContextMenu?.(e, { pos, link: api.linkAtCursor(), mention: m ? { path: m.dataset.path, from: null } : null, writing: api.writingAt(pos) });
          e.preventDefault();
          return true;
        },
      },
      handleKeyDown: (view, e) => {
        if (e.altKey && e.key === 'Enter') return linkMentionAtCursor();
        if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') { e.preventDefault(); ctx.onEditLink?.(); return true; }
        return false;
      },
    },
    onUpdate: () => { if (!suppress) ctx.onChange(serialize()); },
    onTransaction: () => ctx.onSelection?.(),
  });

  // Swap in readable escaping (see escapeText)
  if (editor.markdown) {
    const mm = editor.markdown;
    mm.encodeTextForMarkdown = function (text, node, parentNode) {
      const inCode = (parentNode?.type != null && this.codeTypes.has(parentNode.type)) || (node.marks || []).some((m) => this.codeTypes.has(typeof m === 'string' ? m : m.type));
      return inCode ? text : escapeText(text);
    };
  }

  function serialize() {
    return editor.getMarkdown().replace(/ /g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^\s+/, '').replace(/\s*$/, '\n');
  }

  function linkMentionAtCursor() {
    const { state } = editor;
    const pos = state.selection.from;
    const set = decoKey.getState(state);
    const found = set.find(pos - 1, pos + 1, (spec) => true).find((d) => d.type.attrs?.class === 'rich-mention');
    if (!found) return false;
    const path = found.type.attrs['data-path'];
    const text = state.doc.textBetween(found.from, found.to);
    const title = ctx.getIndex().notes.get(path)?.title || text;
    const node = state.schema.nodes.wikiLink.create({ target: title, label: text.toLowerCase() === title.toLowerCase() ? null : text });
    editor.view.dispatch(state.tr.replaceWith(found.from, found.to, node));
    return true;
  }

  function findText(needle) {
    if (!needle) return null;
    let hit = null;
    editor.state.doc.descendants((node, pos) => {
      if (hit != null) return false;
      if (node.isTextblock) {
        const t = node.textContent;
        const i = t.toLowerCase().indexOf(needle.toLowerCase());
        if (i >= 0) hit = pos + 1 + i;
        return false;
      }
    });
    return hit;
  }

  const api = {
    editor,
    kind: 'rich',
    setMarkdown(md) {
      suppress = true;
      editor.view.dispatch(editor.state.tr.setMeta(foldKey, 'reset'));
      // loading a note isn't an edit: Ctrl+Z must never undo back to the previous note or an empty page
      editor.chain().setMeta('addToHistory', false).setContent(md || '', { contentType: 'markdown', emitUpdate: false }).run();
      // and start a fresh undo history, so undo never replays the last note's edits here
      const plugins = editor.state.plugins, hist = plugins.find((p) => p.key.startsWith('history$'));
      if (hist) { editor.view.updateState(editor.state.reconfigure({ plugins: plugins.filter((p) => p !== hist) })); editor.view.updateState(editor.state.reconfigure({ plugins })); }
      editor.commands.setTextSelection(1);
      suppress = false;
      editor.view.dispatch(editor.state.tr.setMeta(writingKey, 'run'));
    },
    getMarkdown: serialize,
    /** Insert markdown at the cursor (or a position). */
    insertMarkdown(md, pos) {
      if (pos != null) editor.commands.setTextSelection(pos);
      editor.chain().focus().insertContent(md, { contentType: 'markdown' }).run();
    },
    focus: () => editor.commands.focus(),
    refreshDecorations: () => editor.view.dispatch(editor.state.tr.setMeta(decoKey, true)),
    refreshEmbeds: () => { parent.querySelectorAll('.rich-transclusion, .rich-value').forEach((el) => el.sakRefresh?.()); editor.view.dispatch(editor.state.tr.setMeta(calcKey, true)); },
    scrollToHeading(text, nth = 0) {
      let target = null, n = 0;
      editor.state.doc.descendants((node, pos) => { if (target == null && node.type.name === 'heading' && node.textContent.trim().toLowerCase() === text.trim().toLowerCase()) { if (n++ === nth) target = pos + 1; } return target == null; });
      if (target == null) return;
      this.scrollToPos(target);
      const dom = editor.view.nodeDOM(target - 1);
      if (dom?.classList) { dom.classList.remove('flash'); void dom.offsetWidth; dom.classList.add('flash'); }
    },
    scrollToText(needle) { const p = findText(needle); if (p != null) this.scrollToPos(p); },
    scrollToPos(p) {
      editor.chain().focus().setTextSelection(p).run();
      const dom = editor.view.domAtPos(p).node;
      (dom.nodeType === 1 ? dom : dom.parentElement)?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    },
    destroy: () => editor.destroy(),
    /**
     * The selection, ready to rewrite: inside one paragraph it's plain text;
     * across blocks it's widened to whole blocks and given as Markdown.
     */
    selectionForRewrite() {
      const { state } = editor;
      let { from, to, $from, $to } = state.selection;
      if (from === to) return null;
      if ($from.sameParent($to) && $from.parent.isTextblock) return { from, to, text: state.doc.textBetween(from, to, ' '), markdown: false };
      from = $from.depth ? $from.before(1) : from;
      to = $to.depth ? $to.after(1) : to;
      let text;
      try { text = editor.markdown.serialize(state.doc.cut(from, to).toJSON()); } catch { text = state.doc.textBetween(from, to, '\n\n'); }
      return { from, to, text, markdown: true };
    },
    replaceRewrite(sel, out) {
      if (!sel.markdown) { editor.view.dispatch(editor.state.tr.insertText(out, sel.from, sel.to)); editor.commands.setTextSelection({ from: sel.from, to: sel.from + out.length }); editor.commands.focus(); return; }
      editor.chain().focus().insertContentAt({ from: sel.from, to: sel.to }, out, { contentType: 'markdown' }).run();
    },
    /** Selection: {from, to, text} in document positions. */
    selection() { const { from, to } = editor.state.selection; return { from, to, text: editor.state.doc.textBetween(from, to, ' ') }; },
    /** The link at the cursor: a [[wiki link]] node or a link mark. Ranges are document positions. */
    linkAtCursor() {
      const { state } = editor;
      const sel = state.selection;
      if (sel instanceof NodeSelection && sel.node.type.name === 'wikiLink') return { kind: 'wiki', from: sel.from, to: sel.to, ...sel.node.attrs };
      const $p = state.doc.resolve(sel.from);
      for (const n of [$p.nodeAfter, $p.nodeBefore]) {
        if (n?.type.name === 'wikiLink' && sel.empty) { const from = n === $p.nodeAfter ? sel.from : sel.from - 1; return { kind: 'wiki', from, to: from + 1, ...n.attrs }; }
      }
      const markType = state.schema.marks.link;
      const mark = markType && ($p.marks().find((m) => m.type === markType) || $p.nodeAfter?.marks.find((m) => m.type === markType));
      if (mark) {
        const r = getMarkRangeAt(state.doc, sel.from, markType) || getMarkRangeAt(state.doc, sel.from + 1, markType);
        if (r) return { kind: 'md', from: r.from, to: r.to, url: mark.attrs.href, text: state.doc.textBetween(r.from, r.to) };
      }
      return null;
    },
    linkAtElement(el) {
      const w = el.closest?.('.wikilink');
      if (w && parent.contains(w)) return { kind: 'wiki', target: w.dataset.target ?? w.dataset.open ?? '', heading: w.dataset.heading || null };
      const a = el.closest?.('a[href]');
      if (a && parent.contains(a)) return linkFromAnchor(a);
      return null;
    },
    /** Replace [from, to) with a link. spec: {kind:'wiki', target, heading, label} or {kind:'md', url, text}. */
    setLink(from, to, spec) {
      const { state } = editor;
      let tr;
      if (spec.kind === 'wiki') {
        tr = state.tr.replaceWith(from, to, state.schema.nodes.wikiLink.create({ target: spec.target, heading: spec.heading || null, label: spec.label || null, embed: !!spec.embed }));
      } else {
        const text = spec.text || spec.url;
        const marks = state.doc.resolve(from).marks().filter((m) => m.type.name !== 'link');
        tr = state.tr.replaceWith(from, to, state.schema.text(text, [...marks, state.schema.marks.link.create({ href: spec.url })]));
      }
      editor.view.dispatch(tr.scrollIntoView());
      editor.commands.focus();
    },
    /** Turn a link back into plain text. */
    unlink(l) {
      const { state } = editor;
      if (l.kind === 'wiki') editor.view.dispatch(state.tr.insertText(l.label || l.target || l.heading || '', l.from, l.to));
      else editor.view.dispatch(state.tr.removeMark(l.from, l.to, state.schema.marks.link));
      editor.commands.focus();
    },
    /** Which occurrence (0-based) of this kind of thing is at `pos`, for mapping to the Markdown. */
    occurrence(pos, kind, key) {
      let n = 0, found = -1;
      editor.state.doc.descendants((node, p) => {
        if (found >= 0) return false;
        const match = kind === 'wiki' ? node.type.name === 'wikiLink' && node.attrs.target === key.target && (node.attrs.heading || null) === (key.heading || null)
          : kind === 'heading' ? node.type.name === 'heading' && node.textContent.trim() === key
          : false;
        if (match) { if (pos >= p && pos <= p + node.nodeSize) found = n; else n++; }
        return true;
      });
      return found;
    },
    headingAt(pos) {
      const $p = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
      for (let d = $p.depth; d > 0; d--) if ($p.node(d).type.name === 'heading') return { text: $p.node(d).textContent.trim(), level: $p.node(d).attrs.level, pos: $p.before(d) };
      // otherwise the nearest heading above
      let last = null;
      editor.state.doc.forEach((node, offset) => { if (offset <= pos && node.type.name === 'heading') last = { text: node.textContent.trim(), level: node.attrs.level, pos: offset }; });
      return last;
    },
    format(cmd) {
      const c = editor.chain().focus();
      const map = {
        bold: () => c.toggleBold(), italic: () => c.toggleItalic(), strike: () => c.toggleStrike(), code: () => c.toggleCode(), highlight: () => c.toggleHighlight(),
        h1: () => c.toggleHeading({ level: 1 }), h2: () => c.toggleHeading({ level: 2 }), h3: () => c.toggleHeading({ level: 3 }), paragraph: () => c.setParagraph(),
        bullet: () => c.toggleBulletList(), ordered: () => c.toggleOrderedList(), task: () => c.toggleTaskList(), quote: () => c.toggleBlockquote(), codeblock: () => c.toggleCodeBlock(),
        hr: () => c.setHorizontalRule(), table: () => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }), clear: () => c.unsetAllMarks().clearNodes(),
        rowAbove: () => c.addRowBefore(), rowBelow: () => c.addRowAfter(), colLeft: () => c.addColumnBefore(), colRight: () => c.addColumnAfter(),
        delRow: () => c.deleteRow(), delCol: () => c.deleteColumn(), delTable: () => c.deleteTable(), headerRow: () => c.toggleHeaderRow(),
      };
      map[cmd]?.().run();
    },
    isActive: (name, attrs) => editor.isActive(name, attrs),
    can: (cmd) => { try { const c = editor.can().chain(); return ({ rowAbove: () => c.addRowBefore(), delRow: () => c.deleteRow(), delCol: () => c.deleteColumn(), undo: () => c.undo(), redo: () => c.redo() })[cmd]?.().run() ?? true; } catch { return false; } },
    inTable: () => editor.isActive('table'),
    /** {table, row, col} of the cell at pos: table counts tables in the note, row 0 is the header row. */
    tableCellAt(pos) {
      const $p = editor.state.doc.resolve(Math.min(pos, editor.state.doc.content.size));
      let cell = -1, row = -1, tpos = -1;
      for (let d = $p.depth; d > 0; d--) {
        const n = $p.node(d).type.name;
        if ((n === 'tableCell' || n === 'tableHeader') && cell < 0) cell = $p.index(d - 1);
        if (n === 'tableRow' && row < 0) row = $p.index(d - 1);
        if (n === 'table') { tpos = $p.before(d); break; }
      }
      if (tpos < 0 || row < 0) return null;
      let table = 0;
      editor.state.doc.descendants((node, p) => { if (p >= tpos) return false; if (node.type.name === 'table') { table++; return false; } return true; });
      return { table, row, col: Math.max(0, cell) };
    },
    foldAll: (on) => editor.view.dispatch(editor.state.tr.setMeta(foldKey, { all: !!on })),
    foldedCount: () => foldKey.getState(editor.state).size,
    /** Fold the headings saved as foldKeys(); doesn't report back as a change. */
    setFolds(keys) { suppress = true; editor.view.dispatch(editor.state.tr.setMeta(foldKey, { keys: keys || [] }).setMeta('addToHistory', false)); suppress = false; },
    getFolds: () => foldKeys(editor.state.doc, foldKey.getState(editor.state)),
    undo: () => editor.chain().focus().undo().run(),
    redo: () => editor.chain().focus().redo().run(),
    /** Check the writing again now (after settings change or a note loads). */
    recheckWriting: () => editor.view.dispatch(editor.state.tr.setMeta(writingKey, 'run')),
    /** Check now, then replace every hint `pick(hint)` gives text for, in one undo step; the changes are highlighted. */
    fixHints(pick) {
      editor.view.dispatch(editor.state.tr.setMeta(writingKey, 'run'));
      const edits = [];
      let last = -1;
      for (const d of writingKey.getState(editor.state).find().sort((a, b) => a.from - b.from)) {
        if (d.from < last) continue;
        const t = pick({ ...d.spec.hint, word: editor.state.doc.textBetween(d.from, d.to) });
        if (t == null) continue;
        edits.push([d.from, d.to, t]); last = d.to;
      }
      if (!edits.length) return 0;
      const tr = editor.state.tr;
      for (const [a, b, t] of edits.reverse()) tr.insertText(t, a, b);
      tr.setMeta(fixedKey, edits.map(([a, , t]) => { const x = tr.mapping.map(a, -1); return [x, x + t.length]; }));
      editor.view.dispatch(tr);
      setTimeout(() => { if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(fixedKey, null).setMeta('addToHistory', false)); }, 4000);
      return edits.length;
    },
    /** The writing hint at a position, with a replace(text) helper. */
    writingAt(pos) {
      const d = writingKey.getState(editor.state).find(pos, pos).filter((x) => x.from <= pos && pos <= x.to).sort((a, b) => (a.to - a.from) - (b.to - b.from))[0];
      if (!d) return null;
      return { ...d.spec.hint, word: editor.state.doc.textBetween(d.from, d.to), replace: (t) => { const sp = !t && editor.state.doc.textBetween(d.to, Math.min(d.to + 1, editor.state.doc.content.size)) === ' '; editor.view.dispatch(t ? editor.state.tr.insertText(t, d.from, d.to) : editor.state.tr.delete(d.from, d.to + (sp ? 1 : 0))); } };
    },
    findSet(re) { editor.view.dispatch(editor.state.tr.setMeta(findKey, re)); return findKey.getState(editor.state).matches.length; },
    findInfo() { const { matches } = findKey.getState(editor.state); const { from, to } = editor.state.selection; return { count: matches.length, index: matches.findIndex((m) => m.from === from && m.to === to) }; },
    findGo(dir = 1) {
      const { matches } = findKey.getState(editor.state);
      if (!matches.length) return;
      const { from, to } = editor.state.selection;
      let i;
      if (dir >= 0) { i = dir === 0 ? matches.findIndex((m) => m.from >= from) : matches.findIndex((m) => m.from >= to || m.from > from); if (i < 0) i = 0; }
      else { i = -1; for (let k = matches.length - 1; k >= 0; k--) if (matches[k].from < from) { i = k; break; } if (i < 0) i = matches.length - 1; }
      const m = matches[i];
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, m.from, m.to)).scrollIntoView());
      const dom = editor.view.domAtPos(m.from).node;
      (dom.nodeType === 1 ? dom : dom.parentElement)?.scrollIntoView({ block: 'center' });
    },
    findReplace(expand) {
      const { matches } = findKey.getState(editor.state);
      const { from, to } = editor.state.selection;
      const m = matches.find((x) => x.from === from && x.to === to);
      if (m) { const ins = expand(m); const tr = ins ? editor.state.tr.insertText(ins, m.from, m.to) : editor.state.tr.delete(m.from, m.to); editor.view.dispatch(tr); }
      this.findGo(1);
    },
    findReplaceAll(expand) {
      const { matches } = findKey.getState(editor.state);
      if (!matches.length) return 0;
      let tr = editor.state.tr;
      for (const m of [...matches].reverse()) { const ins = expand(m); tr = ins ? tr.insertText(ins, m.from, m.to) : tr.delete(m.from, m.to); }
      editor.view.dispatch(tr);
      return matches.length;
    },
  };
  return api;
}

/** Range of a mark of `type` around `pos`. */
function getMarkRangeAt(doc, pos, type) {
  const $p = doc.resolve(pos);
  const parent = $p.parent, start = $p.start();
  let from = null, to = null, offset = 0;
  const hits = [];
  parent.forEach((child, off) => { hits.push({ child, from: start + off, to: start + off + child.nodeSize }); });
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    if (!(h.from <= pos && pos <= h.to)) continue;
    const mark = h.child.marks.find((m) => m.type === type);
    if (!mark) continue;
    let a = i, b = i;
    while (a > 0 && mark.isInSet(hits[a - 1].child.marks)) a--;
    while (b < hits.length - 1 && mark.isInSet(hits[b + 1].child.marks)) b++;
    from = hits[a].from; to = hits[b].to;
    break;
  }
  void offset;
  return from == null ? null : { from, to };
}

export { TextSelection };
