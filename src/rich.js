// WYSIWYG Markdown editor (Tiptap / ProseMirror). The note body round-trips
// through Markdown; front matter is kept outside the editor by the caller.
import { Editor, Node, Extension, mergeAttributes } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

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
  addOptions: () => ({ resolve: () => null, loadAsset: async () => null, onOpen: () => {}, renderEmbed: () => null }),
  addAttributes: () => ({ target: { default: '' }, heading: { default: null }, label: { default: null }, embed: { default: false } }),
  parseHTML: () => [{ tag: 'span[data-wikilink]', getAttrs: (el) => ({ target: el.dataset.target, heading: el.dataset.heading || null, label: el.dataset.label || null, embed: el.dataset.embed === '1' }) }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', mergeAttributes(HTMLAttributes, { 'data-wikilink': '', 'data-target': node.attrs.target, 'data-heading': node.attrs.heading || '', 'data-label': node.attrs.label || '', 'data-embed': node.attrs.embed ? '1' : '' }), node.attrs.label || node.attrs.target],
  renderText: ({ node }) => node.attrs.label || node.attrs.target,
  addNodeView() {
    return ({ node }) => {
      const { resolve, loadAsset, onOpen, renderEmbed } = this.options;
      const a = node.attrs;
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
          if (l) { e.preventDefault(); onOpen(l.dataset.open, null); return; }
          if (e.target.closest('.rt-head')) { e.preventDefault(); onOpen(a.target, a.heading && !a.heading.startsWith('^') ? a.heading : null); }
        });
        return { dom, stopEvent: (e) => !!e.target.closest?.('.rt-body') && e.type !== 'mousedown', ignoreMutation: () => true };
      }
      const dom = document.createElement('span');
      dom.className = 'wikilink';
      const p = resolve(a.target);
      if (!p && a.target) dom.classList.add('broken');
      dom.textContent = a.label || (a.target ? a.target + (a.heading ? ' › ' + a.heading : '') : a.heading || '');
      dom.title = p ? `Open “${a.target}”` : `Create “${a.target}”`;
      dom.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); onOpen(a.target, a.heading); } });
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
      const m = /^\{\{([^{}\n]+?)\}\}/.exec(src);
      if (m && m[1].includes('#')) return { type: 'dataRef', raw: m[0], ref: m[1].trim() };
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
    if (node.marks.some((m) => m.type.name === 'code' || m.type.name === 'link')) return;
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

// ---------------------------------------------------------------- [[ and # autocomplete
function fuzzyScore(q, label) {
  if (!q) return 0;
  const t = label.toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  let score = 0;
  for (const w of words) { const i = t.indexOf(w); if (i < 0) return -1; score += 10 - Math.min(9, i / 10); }
  return score - t.length / 100;
}

function suggestPlugin({ getNotes, getTags, getEmbeds = () => [], onOpenChange }) {
  const key = new PluginKey('sakSuggest');
  let menu = null, items = [], sel = 0, active = null, view = null;

  const close = () => { menu?.remove(); menu = null; active = null; onOpenChange?.(false); };
  const choose = (i) => {
    const it = items[i];
    if (!it || !active) return;
    const { state, dispatch } = view;
    let tr;
    if (active.kind === 'value') {
      const m = /^(!?)\[\[([^\]#|]*)(?:#([^\]|]*))?\]\]$/.exec(it.value);
      const node = m ? state.schema.nodes.wikiLink.create({ target: m[2], heading: m[3] || null, embed: true }) : state.schema.nodes.dataRef.create({ ref: it.value.replace(/^\{\{|\}\}$/g, '') });
      tr = state.tr.replaceWith(active.from, active.to, node);
      const after = tr.doc.textBetween(tr.mapping.map(active.to), Math.min(tr.doc.content.size, tr.mapping.map(active.to) + 2));
      if (after === '}}') tr.delete(tr.mapping.map(active.to), tr.mapping.map(active.to) + 2);
    } else if (active.kind === 'link') {
      const node = state.schema.nodes.wikiLink.create({ target: it.value, embed: !!active.embed });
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
    if (m) { const from = $from.pos - m[0].length; if (active?.kind !== 'value' || active.from !== from) sel = 0; active = { kind: 'value', from, to: $from.pos, query: m[1] }; return render(); }
    m = /(!?)\[\[([^\[\]\n|￼]*)$/.exec(before);
    if (m) { const from = $from.pos - m[0].length; if (active?.kind !== 'link' || active.from !== from) sel = 0; active = { kind: 'link', from, to: $from.pos, query: m[2], embed: !!m[1] }; return render(); }
    m = /(?:^|[\s(,;])#([\p{L}\p{N}_\-/]*)$/u.exec(before);
    if (m && m[1].length) { const from = $from.pos - m[1].length - 1; if (active?.kind !== 'tag' || active.from !== from) sel = 0; active = { kind: 'tag', from, to: $from.pos, query: m[1] }; return render(); }
    close();
  }
}

const SakSuggest = Extension.create({
  name: 'sakSuggest',
  addOptions: () => ({ getNotes: () => [], getTags: () => [], getEmbeds: () => [] }),
  addProseMirrorPlugins() { return [suggestPlugin(this.options)]; },
});

/**
 * @param {HTMLElement} parent
 * @param {{getIndex, getPath, onChange(md), onOpenLink(target, heading), onOpenPath(path), onPaste(e, api), onDropFiles(files, api), loadAsset(src)}} ctx
 */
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
      WikiLink.configure({ resolve: (t) => ctx.getIndex().resolve(t, ctx.getPath()), loadAsset: (src) => ctx.loadAsset(src), onOpen: (t, h) => ctx.onOpenLink(t, h), renderEmbed: (t, h) => ctx.renderEmbed?.(t, h) }),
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
        if (a && (e.ctrlKey || e.metaKey || !view.editable)) {
          const href = a.getAttribute('href');
          if (/^[a-z]+:/i.test(href)) window.open(href, '_blank', 'noopener');
          else ctx.onOpenLink(decodeURI(href.split('#')[0]), href.split('#')[1]);
          return true;
        }
        return false;
      },
      handleKeyDown: (view, e) => {
        if (e.altKey && e.key === 'Enter') return linkMentionAtCursor();
        if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
          // Ctrl+K: wrap selection as [[link]]
          const { from, to, empty } = view.state.selection;
          const text = view.state.doc.textBetween(from, to);
          if (!empty && text) { view.dispatch(view.state.tr.replaceWith(from, to, view.state.schema.nodes.wikiLink.create({ target: text }))); return true; }
          view.dispatch(view.state.tr.insertText('[[', from, to));
          return true;
        }
        return false;
      },
    },
    onUpdate: () => { if (!suppress) ctx.onChange(serialize()); },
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
      editor.commands.setContent(md || '', { contentType: 'markdown', emitUpdate: false });
      editor.commands.setTextSelection(1);
      suppress = false;
    },
    getMarkdown: serialize,
    /** Insert markdown at the cursor (or a position). */
    insertMarkdown(md, pos) {
      if (pos != null) editor.commands.setTextSelection(pos);
      editor.chain().focus().insertContent(md, { contentType: 'markdown' }).run();
    },
    focus: () => editor.commands.focus(),
    refreshDecorations: () => editor.view.dispatch(editor.state.tr.setMeta(decoKey, true)),
    refreshEmbeds: () => parent.querySelectorAll('.rich-transclusion, .rich-value').forEach((el) => el.sakRefresh?.()),
    scrollToHeading(text) {
      let target = null;
      editor.state.doc.descendants((n, pos) => { if (target == null && n.type.name === 'heading' && n.textContent.trim().toLowerCase() === text.trim().toLowerCase()) target = pos + 1; return target == null; });
      if (target != null) this.scrollToPos(target);
    },
    scrollToText(needle) { const p = findText(needle); if (p != null) this.scrollToPos(p); },
    scrollToPos(p) {
      editor.chain().focus().setTextSelection(p).run();
      const dom = editor.view.domAtPos(p).node;
      (dom.nodeType === 1 ? dom : dom.parentElement)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    },
    destroy: () => editor.destroy(),
  };
  return api;
}

export { TextSelection };
