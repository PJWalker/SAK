// CodeMirror 6 markdown editor with wiki-link/tag autocomplete, mention
// highlighting, smart paste (HTML → Markdown, images → attachments) and
// formatting shortcuts.
import { EditorView, keymap, lineNumbers, gutterLineClass, GutterMarker, drawSelection, highlightActiveLine, dropCursor, rectangularSelection, crosshairCursor, highlightSpecialChars, Decoration, ViewPlugin, MatchDecorator, placeholder } from '@codemirror/view';
import { EditorState, Compartment, EditorSelection, StateField, StateEffect, RangeSet } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab, undo as cmUndo } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { syntaxTree, syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, foldGutter, foldKeymap, codeFolding, foldAll, unfoldAll, foldEffect, unfoldEffect, foldedRanges, foldable, ensureSyntaxTree } from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { tags as t } from '@lezer/highlight';
import { findAll } from './findreplace.js';
import { calcMarkdown } from './calc.js';
import { WidgetType } from '@codemirror/view';
import { markdownBlocks } from './writing.js';

/** Brief highlight of text changed by "Fix safe issues". */
const setFixed = StateEffect.define();
const fixedField = StateField.define({
  create: () => Decoration.none,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setFixed)) return e.value ? Decoration.set(e.value.map(([a, b]) => Decoration.mark({ class: 'fixed-hint' }).range(a, b)), true) : Decoration.none;
    return v.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Writing suggestions (retext): checked a moment after typing stops. */
const writingRun = StateEffect.define();
function writingPlugin(getCtx) {
  return ViewPlugin.fromClass(class {
    constructor(v) { this.view = v; this.hints = []; this.decorations = Decoration.none; this.timer = setTimeout(() => this.run(), 50); }
    update(u) {
      if (u.transactions.some((t) => t.effects.some((e) => e.is(writingRun)))) { this.build(u.view); return; }
      if (u.docChanged) {
        this.decorations = this.decorations.map(u.changes);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => this.run(), 600);
      }
    }
    run() { this.view.dispatch({ effects: writingRun.of(null) }); }
    build(view) {
      const { opts, check } = getCtx();
      this.hints = [];
      if (!opts?.enabled || !check) { this.decorations = Decoration.none; return; }
      const doc = view.state.doc.toString();
      for (const b of markdownBlocks(doc)) for (const h of check(b.text, { heading: b.heading, raw: b.raw })) this.hints.push({ ...h, from: b.start + h.from, to: b.start + h.to });
      this.hints.sort((a, b) => a.from - b.from || a.to - b.to);
      this.decorations = Decoration.set(this.hints.map((h) => Decoration.mark({ class: 'write-hint write-' + h.rule, attributes: { title: h.label + ': ' + h.message + (h.expected.length ? ' → ' + h.expected.slice(0, 3).join(', ') : '') }, hint: h }).range(h.from, h.to)), true);
    }
    destroy() { clearTimeout(this.timer); }
  }, { decorations: (v) => v.decorations });
}


class CalcResult extends WidgetType {
  constructor(text, cls, title) { super(); this.text = text; this.cls = cls; this.title = title; }
  eq(o) { return o.text === this.text && o.cls === this.cls; }
  toDOM() { const s = document.createElement('span'); s.className = 'calc-out ' + this.cls; s.textContent = this.text; if (this.title) s.title = this.title; return s; }
  ignoreEvent() { return false; }
}
/** Results of {{= …}} values and ```calc blocks, shown beside the source. */
const calcPlugin = ViewPlugin.fromClass(class {
  constructor(v) { this.decorations = this.build(v); }
  update(u) { if (u.docChanged) this.decorations = this.build(u.view); }
  build(view) {
    const out = [];
    for (const r of calcMarkdown(view.state.doc.toString())) {
      if (r.vkind === 'ask' && r.pending) continue;
      if (r.vkind === 'define' && !r.error) out.push(Decoration.mark({ class: 'cm-calc-def' }).range(r.from, r.to));
      out.push(Decoration.widget({ widget: new CalcResult(r.error ? '⚠ ' + r.error : (r.kind === 'line' ? '' : '= ') + r.text, r.error ? 'calc-err' : r.kind === 'line' ? 'calc-line' : 'calc-editing', r.error), side: 1 }).range(r.to));
    }
    return Decoration.set(out, true);
  }
}, { decorations: (v) => v.decorations });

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
      if (!index) return Decoration.none;
      const ranges = [];
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to);
        const masked = text
          .replace(/(```|~~~)[\s\S]*?(\1|$)/g, (s) => ' '.repeat(s.length))
          .replace(/`[^`\n]*`|!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|^---[\s\S]*?^---|^#{1,6} .*$/gm, (s) => ' '.repeat(s.length));
        for (const m of index.mentions(masked)) {
          const target = m.path;
          if (!target || target === path) continue;
          ranges.push(Decoration.mark({ class: 'cm-mention', attributes: { 'data-path': target, title: `Mention of “${index.notes.get(target)?.title}” — Ctrl+click to open, Alt+Enter to link` } }).range(from + m.index, from + m.index + m.length));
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

/**
 * Link at a document position: [[wiki]], [text](url) or a bare URL.
 * @returns {{kind:'wiki'|'md'|'url', from, to, target?, heading?, label?, embed?, url?, text?}|null}
 */
function linkAt(state, pos) {
  const line = state.doc.lineAt(pos);
  const scan = (re, fn) => { re.lastIndex = 0; let m; while ((m = re.exec(line.text))) { const s = line.from + m.index, e = s + m[0].length; if (pos >= s && pos <= e) return fn(m, s, e); } return null; };
  return scan(/(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/g, (m, from, to) => ({ kind: 'wiki', from, to, embed: !!m[1], target: m[2].trim(), heading: m[3] || null, label: m[4] ?? null }))
    || scan(/(!?)\[([^\]\n]*)\]\(<?([^)\s>]*)>?(?:\s+"[^"]*")?\)/g, (m, from, to) => ({ kind: 'md', from, to, embed: !!m[1], text: m[2], url: m[3] }))
    || scan(/\b(?:https?:\/\/|www\.)[^\s<>()[\]]+[^\s<>()[\].,;:!?'"]/g, (m, from, to) => ({ kind: 'url', from, to, url: m[0], text: m[0] }));
}

/** Toggle a line prefix ("# ", "- ", "> " …) on every selected line. */
function linePrefix(view, prefix, re) {
  const { state } = view;
  const lines = new Set();
  for (const r of state.selection.ranges) for (let l = state.doc.lineAt(r.from).number; l <= state.doc.lineAt(r.to).number; l++) lines.add(l);
  const all = [...lines].map((n) => state.doc.line(n));
  const has = all.every((l) => l.text.startsWith(prefix));
  const changes = all.map((l) => {
    const m = re.exec(l.text);
    const cur = m ? m[0] : '';
    return { from: l.from, to: l.from + cur.length, insert: has ? '' : prefix };
  });
  view.dispatch({ changes, scrollIntoView: true, userEvent: 'input' });
  return true;
}
const BLOCK_PREFIX = /^(#{1,6} |\s*[-*+] \[[ xX]\] |\s*[-*+] |\s*\d+[.)] |> )/;

// ---------------------------------------------------------------- find (used by the app's find bar)
const setFind = StateEffect.define();
const findField = StateField.define({
  create: () => ({ re: null, matches: [], deco: Decoration.none }),
  update(v, tr) {
    let re = v.re, changed = false;
    for (const e of tr.effects) if (e.is(setFind)) { re = e.value; changed = true; }
    if (!changed && !(tr.docChanged && re)) return v;
    if (!re) return { re: null, matches: [], deco: Decoration.none };
    const matches = findAll(tr.state.doc.toString(), re).slice(0, 10000);
    const deco = Decoration.set(matches.map((m) => Decoration.mark({ class: 'find-hit' }).range(m.index, m.index + m.length)));
    return { re, matches, deco };
  },
  provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
});
const curFindDeco = StateField.define({
  create: () => Decoration.none,
  update(v, tr) {
    const f = tr.state.field(findField);
    const sel = tr.state.selection.main;
    const hit = f.matches.find((m) => m.index === sel.from && m.index + m.length === sel.to);
    return hit ? Decoration.set([Decoration.mark({ class: 'find-cur' }).range(hit.index, hit.index + hit.length)]) : Decoration.none;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * @param {HTMLElement} parent
 * @param {{getIndex, getPath, onChange, onOpenLink, onPaste, onDropFiles, onLinkMention, getTags}} ctx
 */

// Line numbers sit on the baseline of their line: heading lines are taller, so their
// gutter cells get a class that gives them the same strut as the heading text.
class HeadingGutterClass extends GutterMarker { constructor(n) { super(); this.elementClass = 'cm-gutter-h' + n; } }
const headingGutterMarks = [1, 2, 3, 4, 5, 6].map((n) => new HeadingGutterClass(n));
const headingGutterField = StateField.define({
  create: (st) => headingGutterSet(st),
  update: (v, tr) => (tr.docChanged || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? headingGutterSet(tr.state) : v),
  provide: (f) => gutterLineClass.from(f),
});
function headingGutterSet(state) {
  const out = [];
  syntaxTree(state).iterate({ enter: (n) => {
    const m = /^(?:ATX|Setext)Heading(\d)$/.exec(n.name);
    if (m) { out.push(headingGutterMarks[m[1] - 1].range(state.doc.lineAt(n.from).from)); return false; }
    if (n.name === 'FencedCode' || n.name === 'CodeBlock' || n.name === 'FrontMatter') return false;
  } });
  return RangeSet.of(out, true);
}

export function createEditor(parent, ctx) {
  let quietFolds = false;
  const lineNums = new Compartment();
  let showLines = false;
  const readOnly = new Compartment();
  const wrapComp = new Compartment();

  const completions = (cx) => {
    const index = ctx.getIndex();
    const hd = cx.matchBefore(/\[\[[^\[\]\n|#]*#[^\[\]\n|#]*$/);
    if (hd) {
      const hash = hd.text.indexOf('#');
      const target = hd.text.slice(2, hash);
      const opts = (ctx.getHeadings?.(target) || []).map((h) => ({ label: h.text, detail: 'H' + h.level, type: 'heading', apply: (view, c, from, to) => {
        const after = view.state.sliceDoc(to, to + 2);
        view.dispatch({ changes: { from, to: after === ']]' ? to + 2 : to, insert: h.text + ']]' }, selection: { anchor: from + h.text.length + 2 } });
      } }));
      return { from: hd.from + hash + 1, options: opts, validFor: /^[^\[\]\n|#]*$/ };
    }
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

  const writing = writingPlugin(() => ({ opts: ctx.getWriting?.(), check: ctx.checkWriting }));
  const mentions = mentionPlugin(() => ({ index: ctx.getIndex(), path: ctx.getPath() }));
  const openLink = (l, opts) => ctx.onOpenLink(l, opts);

  const extensions = [
        highlightSpecialChars(), history(), drawSelection(), dropCursor(), EditorState.allowMultipleSelections.of(true),
        indentOnInput(), bracketMatching(), closeBrackets(), rectangularSelection(), crosshairCursor(), highlightActiveLine(), highlightSelectionMatches(),
        markdown({ base: markdownLanguage, addKeymap: true }),
        lineNums.of(showLines ? lineNumbers() : []), headingGutterField,
        codeFolding({ placeholderText: '…' }),
        foldGutter({ markerDOM: (open) => { const s = document.createElement('span'); s.className = 'cm-fold-marker' + (open ? '' : ' folded'); s.title = open ? 'Fold this section' : 'Show this section'; s.innerHTML = '<svg viewBox="0 0 20 20"><path d="M6 8l4 4 4-4"/></svg>'; return s; } }),
        syntaxHighlighting(hl),
        autocompletion({ override: [completions], icons: false, activateOnTyping: true }),
        mkPlugin(wikiDeco), mkPlugin(tagDeco), mentions, frontmatterPlugin, findField, curFindDeco, calcPlugin, writing, fixedField,
        wrapComp.of(EditorView.lineWrapping),
        readOnly.of(EditorState.readOnly.of(false)),
        placeholder('Start writing…  [[ links a note · # adds a tag · paste web pages to convert them'),
        keymap.of([
          { key: 'Mod-b', run: (v) => wrap(v, '**') },
          { key: 'Mod-i', run: (v) => wrap(v, '*') },
          { key: 'Mod-Shift-x', run: (v) => wrap(v, '~~') },
          { key: 'Mod-e', run: (v) => wrap(v, '`') },
          { key: 'Mod-Shift-h', run: (v) => wrap(v, '==') },
          { key: 'Mod-k', run: () => { ctx.onEditLink?.(); return true; } },
          { key: 'Alt-Enter', run: linkMentionCmd },
          { key: 'Mod-Enter', run: (v) => { const l = linkAt(v.state, v.state.selection.main.head); if (l) { openLink(l); return true; } return false; } },
          ...closeBracketsKeymap, ...foldKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab,
        ]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) ctx.onChange(u.state.doc.toString());
          if (!quietFolds && u.transactions.some((t) => t.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)))) ctx.onFoldChange?.(getFolds(u.state));
        }),
        EditorView.domEventHandlers({
          mousedown(e, v) {
            if (e.button === 1) {
              const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
              const l = pos != null && linkAt(v.state, pos);
              if (l) { e.preventDefault(); ctx.onOpenLink(l, { popup: true }); return true; }
              const m = e.target.closest?.('.cm-mention');
              if (m) { e.preventDefault(); ctx.onOpenPath(m.dataset.path, { popup: true }); return true; }
              return false;
            }
            if (!(e.ctrlKey || e.metaKey)) return false;
            const m = e.target.closest?.('.cm-mention');
            if (m) { e.preventDefault(); ctx.onOpenPath(m.dataset.path); return true; }
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
            const l = pos != null && linkAt(v.state, pos);
            if (l) { e.preventDefault(); openLink(l); return true; }
            return false;
          },
          // A plain click (not a drag, no modifier) on a link opens it.
          click(e, v) {
            if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.detail > 1) return false;
            if (!v.state.selection.main.empty) return false;
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }, false);
            const l = linkAt(v.state, pos);
            if (!l || pos <= l.from || pos >= l.to) return false;
            openLink(l);
            return true;
          },
          auxclick(e) { if (e.button === 1) e.preventDefault(); return false; },
          contextmenu(e, v) {
            const pos = v.posAtCoords({ x: e.clientX, y: e.clientY }) ?? v.state.selection.main.head;
            const sel = v.state.selection.main;
            if (sel.empty || pos < sel.from || pos > sel.to) v.dispatch({ selection: { anchor: pos } });
            const m = e.target.closest?.('.cm-mention');
            ctx.onContextMenu?.(e, { pos, link: linkAt(v.state, pos), mention: m ? { path: m.dataset.path } : null, writing: writingAt(v, pos) });
            return true;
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
  // folded headings as "level:text:n" keys, the same as the rich editor's
  function headingLines(st) {
    const out = [], seen = new Map();
    let fence = false;
    for (let i = 1; i <= st.doc.lines; i++) {
      const l = st.doc.line(i);
      if (/^\s*(```|~~~)/.test(l.text)) fence = !fence;
      const m = !fence && /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(l.text);
      if (!m) continue;
      const k = m[1].length + ':' + m[2];
      const n = seen.get(k) || 0; seen.set(k, n + 1);
      out.push({ line: l, key: k + ':' + n });
    }
    return out;
  }
  function getFolds(st) {
    const starts = new Set();
    foldedRanges(st).between(0, st.doc.length, (from) => { starts.add(st.doc.lineAt(from).number); });
    return headingLines(st).filter((x) => starts.has(x.line.number)).map((x) => x.key);
  }
  function writingAt(v, pos) {
    let hit = null;
    v.plugin(writing)?.decorations.between(pos, pos, (from, to, d) => { if (from <= pos && pos <= to && (!hit || to - from < hit.to - hit.from)) hit = { from, to, d }; });
    if (!hit) return null;
    const { from, to } = hit;
    return { ...hit.d.spec.hint, word: v.state.sliceDoc(from, to), replace: (t) => v.dispatch({ changes: { from, to: to + (!t && v.state.sliceDoc(to, to + 1) === ' ' ? 1 : 0), insert: t } }) };
  }

  return {
    view,
    setDoc(text, ro = false, { keepPlace = false } = {}) {
      let anchor = 0;
      if (keepPlace) {
        // same note with someone else's changes in it: the cursor stays with its text
        const old = view.state.doc.toString(), head = view.state.selection.main.head;
        let a = 0, z = 0;
        while (a < old.length && old[a] === text[a]) a++;
        while (z < old.length - a && z < text.length - a && old[old.length - 1 - z] === text[text.length - 1 - z]) z++;
        anchor = head <= a ? head : head >= old.length - z ? head + text.length - old.length : a;
      }
      view.setState(EditorState.create({ doc: text, extensions, selection: { anchor: Math.min(anchor, text.length) } }));
      if (showLines) view.dispatch({ effects: lineNums.reconfigure(lineNumbers()) });
      if (ro) view.dispatch({ effects: readOnly.reconfigure(EditorState.readOnly.of(true)) });
    },
    getDoc: () => view.state.doc.toString(),
    getFolds: () => getFolds(view.state),
    setLineNumbers(on) { if (on === showLines) return; showLines = on; view.dispatch({ effects: lineNums.reconfigure(on ? lineNumbers() : []) }); },
    setFolds(keys) {
      const want = new Set(keys || []);
      if (!want.size) return;
      ensureSyntaxTree(view.state, view.state.doc.length, 300);
      const effects = [];
      for (const x of headingLines(view.state)) if (want.has(x.key)) { const r = foldable(view.state, x.line.from, x.line.to); if (r) effects.push(foldEffect.of(r)); }
      if (!effects.length) return;
      quietFolds = true; view.dispatch({ effects }); quietFolds = false;
    },
    recheckWriting: () => view.dispatch({ effects: writingRun.of(null) }),
    /** Check now, then replace every hint `pick(hint)` gives text for, in one undo step; the changes are highlighted. */
    fixHints(pick) {
      view.dispatch({ effects: writingRun.of(null) });
      const edits = [];
      let last = -1;
      for (const h of view.plugin(writing)?.hints || []) {
        if (h.from < last) continue;
        const t = pick({ ...h, word: view.state.sliceDoc(h.from, h.to) });
        if (t == null) continue;
        edits.push({ from: h.from, to: h.to, insert: t }); last = h.to;
      }
      if (!edits.length) return 0;
      const changes = view.state.changes(edits);
      view.dispatch({ changes, effects: setFixed.of(edits.map((e) => { const a = changes.mapPos(e.from, -1); return [a, a + e.insert.length]; }).filter(([a, b]) => b > a)), userEvent: 'input.fix' });
      setTimeout(() => view.dispatch({ effects: setFixed.of(null) }), 4000);
      return edits.length;
    },
    undo: () => cmUndo(view),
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
    /** Selection as offsets into the markdown, plus its text. */
    selection() { const r = view.state.selection.main; return { from: r.from, to: r.to, text: view.state.sliceDoc(r.from, r.to) }; },
    /** Link under the cursor (or the one the selection sits in). */
    linkAtCursor() { const r = view.state.selection.main; const l = linkAt(view.state, r.head); return l && r.from >= l.from && r.to <= l.to ? l : null; },
    linkAtCoords(x, y) { const pos = view.posAtCoords({ x, y }, false); if (pos == null) return null; const l = linkAt(view.state, pos); return l && pos > l.from && pos < l.to ? l : null; },
    replaceRange(from, to, text, select = false) { view.dispatch({ changes: { from, to, insert: text }, selection: select ? { anchor: from, head: from + text.length } : { anchor: from + text.length }, scrollIntoView: true, userEvent: 'input' }); view.focus(); },
    cursorOffset: () => view.state.selection.main.head,
    /** Formatting commands for the toolbar / context menu. */
    format(cmd) {
      const v = view;
      const map = {
        bold: () => wrap(v, '**'), italic: () => wrap(v, '*'), strike: () => wrap(v, '~~'), code: () => wrap(v, '`'), highlight: () => wrap(v, '=='),
        h1: () => linePrefix(v, '# ', BLOCK_PREFIX), h2: () => linePrefix(v, '## ', BLOCK_PREFIX), h3: () => linePrefix(v, '### ', BLOCK_PREFIX),
        paragraph: () => linePrefix(v, '', BLOCK_PREFIX),
        bullet: () => linePrefix(v, '- ', BLOCK_PREFIX), ordered: () => linePrefix(v, '1. ', BLOCK_PREFIX), task: () => linePrefix(v, '- [ ] ', BLOCK_PREFIX), quote: () => linePrefix(v, '> ', BLOCK_PREFIX),
        codeblock: () => { const r = v.state.selection.main; const t = v.state.sliceDoc(r.from, r.to); v.dispatch({ changes: { from: r.from, to: r.to, insert: '```\n' + t + '\n```' }, selection: { anchor: r.from + 4 } }); return true; },
        hr: () => { const l = v.state.doc.lineAt(v.state.selection.main.head); v.dispatch({ changes: { from: l.to, insert: '\n\n---\n' } }); return true; },
        table: () => { const l = v.state.doc.lineAt(v.state.selection.main.head); const t = '\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |\n'; v.dispatch({ changes: { from: l.to, insert: t }, selection: { anchor: l.to + 4 } }); return true; },
        clear: () => { const r = v.state.selection.main; const t = v.state.sliceDoc(r.from, r.to).replace(/(\*\*|__|~~|==|`)/g, '').replace(/(^|[^*])\*([^*]+)\*/g, '$1$2'); v.dispatch({ changes: { from: r.from, to: r.to, insert: t } }); return true; },
      };
      map[cmd]?.();
      v.focus();
    },
    /** Find: set the query (RegExp or null); returns the number of matches. */
    foldAll(on) { (on ? foldAll : unfoldAll)(view); },
    findSet(re) { view.dispatch({ effects: setFind.of(re) }); return view.state.field(findField).matches.length; },
    findInfo() { const f = view.state.field(findField); const sel = view.state.selection.main; return { count: f.matches.length, index: f.matches.findIndex((m) => m.index === sel.from && m.index + m.length === sel.to) }; },
    findGo(dir = 1) {
      const f = view.state.field(findField);
      if (!f.matches.length) return;
      const sel = view.state.selection.main;
      let i = dir === 0 ? f.matches.findIndex((m) => m.index >= sel.from) : dir > 0 ? f.matches.findIndex((m) => m.index >= sel.to || (m.index > sel.from)) : -1;
      if (dir >= 0 && i < 0) i = 0;
      if (dir < 0) { for (let k = f.matches.length - 1; k >= 0; k--) if (f.matches[k].index < sel.from) { i = k; break; } if (i < 0) i = f.matches.length - 1; }
      const m = f.matches[i];
      view.dispatch({ selection: { anchor: m.index, head: m.index + m.length }, effects: EditorView.scrollIntoView(m.index, { y: 'center' }) });
    },
    /** Replace the selected match (if it is one) and move to the next. */
    findReplace(expand) {
      const f = view.state.field(findField);
      const sel = view.state.selection.main;
      const m = f.matches.find((x) => x.index === sel.from && x.index + x.length === sel.to);
      if (m) { const ins = expand(m); view.dispatch({ changes: { from: m.index, to: m.index + m.length, insert: ins }, selection: { anchor: m.index + ins.length }, userEvent: 'input' }); }
      this.findGo(1);
    },
    findReplaceAll(expand) {
      const f = view.state.field(findField);
      if (!f.matches.length) return 0;
      view.dispatch({ changes: f.matches.map((m) => ({ from: m.index, to: m.index + m.length, insert: expand(m) })), userEvent: 'input' });
      return f.matches.length;
    },
  };
}
