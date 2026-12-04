// CodeMirror 6 markdown editor with wiki-link/tag autocomplete, mention
// highlighting, smart paste (HTML → Markdown, images → attachments) and
// formatting shortcuts.
import { EditorView, keymap, drawSelection, highlightActiveLine, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars, Decoration, ViewPlugin, MatchDecorator, placeholder } from '@codemirror/view';
import { EditorState, Compartment, EditorSelection } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';

const hl = HighlightStyle.define([
  { tag: t.heading1, class: 'cm-h1' },
  { tag: t.heading2, class: 'cm-h2' },
  { tag: t.heading3, class: 'cm-h3' },
  { tag: [t.heading4, t.heading5, t.heading6], class: 'cm-h4' },
  { tag: t.strong, class: 'cm-strong' },
  { tag: t.emphasis, class: 'cm-em' },
  { tag: t.strikethrough, class: 'cm-strike' },
  { tag: t.link, class: 'cm-link' },
  { tag: t.url, class: 'cm-url' },
  { tag: t.monospace, class: 'cm-code' },
  { tag: t.quote, class: 'cm-quote' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], class: 'cm-meta' },
  { tag: t.list, class: 'cm-list' },
  { tag: t.comment, class: 'cm-comment' },
  { tag: [t.keyword, t.atom, t.bool], class: 'cm-kw' },
  { tag: [t.string], class: 'cm-str' },
]);

const wikiDeco = new MatchDecorator({
  regexp: /!?\[\[[^\[\]\n]+\]\]/g,
  decoration: () => Decoration.mark({ class: 'cm-wikilink' }),
});
const tagDeco = new MatchDecorator({
  regexp: /(?<=^|[\s(,;])#[\p{L}\p{N}_][\p{L}\p{N}_\-/]*/gu,
  decoration: (m) => (/\p{L}/u.test(m[0]) ? Decoration.mark({ class: 'cm-hashtag' }) : null),
});
const mkPlugin = (deco) => ViewPlugin.fromClass(class {
  constructor(v) { this.decorations = deco.createDeco(v); }
  update(u) { this.decorations = deco.updateDeco(u, this.decorations); }
}, { decorations: (v) => v.decorations });

/** Underline plain-text mentions of other notes (visible ranges only). */
function mentionPlugin(getCtx) {
  return ViewPlugin.fromClass(class {
    constructor(v) { this.decorations = this.build(v); }
    update(u) { if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.reconfigured)) this.decorations = this.build(u.view); }
    build(view) {
      const { index, path } = getCtx();
      const re = index?.mentionRegex();
      if (!re) return Decoration.none;
      const ranges = [];
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        const masked = text
          .replace(/(```|~~~)[\s\S]*?(\1|$)/g, (s) => ' '.repeat(s.length))
          .replace(/`[^`\n]*`|!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|^---[\s\S]*?^---|^#{1,6} .*$/gm, (s) => ' '.repeat(s.length));
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(masked))) {
          const target = index.names.get(m[0].toLowerCase().normalize('NFC'));
          if (!target || target === path) continue;
          ranges.push(Decoration.mark({ class: 'cm-mention', attributes: { 'data-path': target, title: `Mention of “${index.notes.get(target)?.title}” — Ctrl+click to open, Alt+Enter to link` } }).range(from + m.index, from + m.index + m[0].length));
        }
      }
      return Decoration.set(ranges, true);
    }
  }, { decorations: (v) => v.decorations });
}

/** Style the YAML front matter block as quiet monospace (lezer parses it as a setext heading). */
const frontmatterPlugin = ViewPlugin.fromClass(class {
  constructor(v) { this.decorations = this.build(v); }
  update(u) { if (u.docChanged || u.viewportChanged) this.decorations = this.build(u.view); }
  build(view) {
    const doc = view.state.doc;
    if (doc.lines < 2 || doc.line(1).text.trim() !== '---') return Decoration.none;
    const ranges = [];
    for (let i = 1; i <= Math.min(doc.lines, 200); i++) {
      const line = doc.line(i);
      ranges.push(Decoration.line({ class: 'cm-frontmatter' }).range(line.from));
      if (i > 1 && line.text.trim() === '---') return Decoration.set(ranges);
    }
    return Decoration.none;
  }
}, { decorations: (v) => v.decorations });

function wrap(view, before, after = before) {
  const changes = view.state.changeByRange((r) => {
    const text = view.state.sliceDoc(r.from, r.to);
    if (text.startsWith(before) && text.endsWith(after) && text.length >= before.length + after.length) {
      const inner = text.slice(before.length, text.length - after.length);
      return { changes: { from: r.from, to: r.to, insert: inner }, range: EditorSelection.range(r.from, r.from + inner.length) };
    }
    return { changes: [{ from: r.from, insert: before }, { from: r.to, insert: after }], range: EditorSelection.range(r.from + before.length, r.to + before.length) };
  });
  view.dispatch(view.state.update(changes, { scrollIntoView: true, userEvent: 'input' }));
  return true;
}

/** Wiki link at a document position, if any. */
function linkAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const re = /!?\[\[([^\[\]\n|#]*)(#[^\[\]\n|]*)?(?:\|[^\[\]\n]*)?\]\]/g;
  let m;
  while ((m = re.exec(line.text))) {
    const s = line.from + m.index, e = s + m[0].length;
    if (pos >= s && pos <= e) return { target: m[1].trim(), heading: m[2]?.slice(1) };
  }
  return null;
}

/**
 * @param {HTMLElement} parent
 * @param {{getIndex, getPath, onChange, onOpenLink, onPaste, onDropFiles, onLinkMention, getTags}} ctx
 */
export function createEditor(parent, ctx) {
  const readOnly = new Compartment();
  const wrapComp = new Compartment();

  const completions = (cx) => {
    const index = ctx.getIndex();
    const wl = cx.matchBefore(/\[\[[^\[\]\n|]*$/);
    if (wl) {
      const q = wl.text.slice(2).toLowerCase();
      const opts = [];
      for (const n of index.notes.values()) {
        if (n.path === ctx.getPath()) continue;
        const names = [n.title, ...n.aliases];
        for (const name of names) {
          if (q && !name.toLowerCase().includes(q)) continue;
          opts.push({ label: name, detail: n.path.replace(/\.md$/, '') !== name ? n.path.replace(/\.md$/, '') : '', type: name === n.title ? 'note' : 'alias', apply: (view, c, from, to) => {
            const after = view.state.sliceDoc(to, to + 2);
            view.dispatch({ changes: { from: from, to: after === ']]' ? to + 2 : to, insert: name + ']]' }, selection: { anchor: from + name.length + 2 } });
          }, boost: name.toLowerCase().startsWith(q) ? 2 : 0 });
        }
      }
      return { from: wl.from + 2, options: opts.slice(0, 200), filter: false };
    }
    const tg = cx.matchBefore(/(?<=^|[\s(,;])#[\p{L}\p{N}_\-/]*$/u);
    if (tg && (tg.text.length > 1 || cx.explicit)) {
      return { from: tg.from + 1, options: ctx.getTags().map(([tag, n]) => ({ label: tag, detail: String(n), type: 'tag' })), validFor: /^[\p{L}\p{N}_\-/]*$/u };
    }
    return null;
  };

  const linkMentionCmd = (view) => {
    const pos = view.state.selection.main.head;
    const deco = view.plugin(mentions)?.decorations;
    let hit = null;
    deco?.between(pos, pos, (from, to, v) => { hit = { from, to, path: v.spec.attributes['data-path'] }; });
    if (!hit) return false;
    const text = view.state.sliceDoc(hit.from, hit.to);
    const title = ctx.getIndex().notes.get(hit.path).title;
    const insert = text.toLowerCase() === title.toLowerCase() ? `[[${text}]]` : `[[${title}|${text}]]`;
    view.dispatch({ changes: { from: hit.from, to: hit.to, insert } });
    return true;
  };

  const mentions = mentionPlugin(() => ({ index: ctx.getIndex(), path: ctx.getPath() }));

  const extensions = [
        highlightSpecialChars(), history(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
        indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
        markdown({ base: markdownLanguage, addKeymap: true }),
        syntaxHighlighting(hl),
        autocompletion({ override: [completions], icons: false, activateOnTyping: true }),
        mkPlugin(wikiDeco), mkPlugin(tagDeco), mentions, frontmatterPlugin,
        wrapComp.of(EditorView.lineWrapping),
        readOnly.of(EditorState.readOnly.of(false)),
        placeholder('Start writing…  [[ links a note · # adds a tag · paste web pages to convert them'),
        keymap.of([
          { key: 'Mod-b', run: (v) => wrap(v, '**') },
          { key: 'Mod-i', run: (v) => wrap(v, '*') },
          { key: 'Mod-Shift-x', run: (v) => wrap(v, '~~') },
          { key: 'Mod-e', run: (v) => wrap(v, '`') },
          { key: 'Mod-Shift-h', run: (v) => wrap(v, '==') },
          { key: 'Mod-k', run: (v) => wrap(v, '[[', ']]') },
          { key: 'Alt-Enter', run: linkMentionCmd },
          { key: 'Mod-Enter', run: (v) => { const l = linkAt(v.state, v.state.selection.main.head); if (l) { ctx.onOpenLink(l.target, l.heading); return true; } return false; } },
          ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of((u) => { if (u.docChanged) ctx.onChange(u.state.doc.toString()); }),
        EditorView.domEventHandlers({
          mousedown(e, v) {
            if (!(e.ctrlKey || e.metaKey)) return false;
            const m = e.target.closest?.('.cm-mention');
            if (m) { e.preventDefault(); ctx.onOpenPath(m.dataset.path); return true; }
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            const l = pos != null && linkAt(v.state, pos);
            if (l) { e.preventDefault(); ctx.onOpenLink(l.target, l.heading); return true; }
            return false;
          },
          paste(e, v) { return ctx.onPaste(e, v); },
          drop(e, v) {
            if (!e.dataTransfer?.files?.length) return false;
            e.preventDefault();
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
            ctx.onDropFiles([...e.dataTransfer.files], v, pos);
            return true;
          },
        }),
      ];
  const view = new EditorView({ parent, state: EditorState.create({ doc: '', extensions }) });

  return {
    view,
    setDoc(text, ro = false) {
      view.setState(EditorState.create({ doc: text, extensions }));
      if (ro) view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) });
    },
    getDoc: () => view.state.doc.toString(),
    insert(text, pos) {
      const at = pos ?? view.state.selection.main.from;
      const to = pos ?? view.state.selection.main.to;
      view.dispatch({ changes: { from: at, to, insert: text }, selection: { anchor: at + text.length }, scrollIntoView: true });
      view.focus();
    },
    focus: () => view.focus(),
    setReadOnly: (ro) => view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(ro)) }),
    refreshDecorations: () => view.dispatch({ effects: wrapComp.reconfigure(EditorView.lineWrapping) }),
    scrollToLine(lineNo) {
      const line = view.state.doc.line(Math.min(Math.max(1, lineNo), view.state.doc.lines));
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 40 }) });
    },
    scrollToOffset(off) {
      const p = Math.min(off, view.state.doc.length);
      view.dispatch({ selection: { anchor: p }, effects: EditorView.scrollIntoView(p, { y: 'center' }) });
    },
  };
}
