// Markdown <-> WYSIWYG fidelity: the parts of Markdown that Tiptap's converter would
// drop or change. Opening a note in WYSIWYG and typing one letter must leave the rest
// of the file meaning the same.
import { Node, Mark, Extension } from '@tiptap/core';
import { Paragraph } from '@tiptap/extension-paragraph';
import { CodeBlock } from '@tiptap/extension-code-block';
import { OrderedList } from '@tiptap/extension-list';

/**
 * Lighter escaping than Tiptap's default: only escape characters where they
 * would really change the meaning, so files stay readable (a & b, snake_case,
 * [!tip] callouts, etc.).
 */
export function escapeText(text) {
  const few = (ch) => (text.split(ch).length - 1) < 2;
  return text
    .replace(/&(?=#?\w+;)/g, '&amp;')
    .replace(/<(?=[a-zA-Z/!?])/g, '&lt;')
    .replace(/\\(?=[!-/:-@[-`{-~\n]|$)/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\*/g, () => (few('*') ? '*' : '\\*'))
    .replace(/(^|[^\p{L}\p{N}])_|_(?=[^\p{L}\p{N}]|$)/gu, (m) => m.replace('_', '\\_'))
    .replace(/~/g, () => (few('~') ? '~' : '\\~'))
    .replace(/==/g, '\\==')
    .replace(/\[\[/g, '\\[\\[')
    .replace(/\[(?=[^\]\n]*\]\()/g, '\\[');
}

/** Escape text at the start of a paragraph's lines that would otherwise become a heading, list, quote or rule. */
export function escapeLineStarts(md) {
  return md.split('\n').map((line, i) => line
    .replace(/^(\s{0,3})(#{1,6}|[-+*])(?=\s|$)/, '$1\\$2')
    .replace(/^(\s{0,3})>/, '$1\\>')
    .replace(/^(\s{0,3})(\d{1,9})([.)])(?=\s|$)/, (all, sp, n, dot) => (i && n !== '1' ? all : `${sp}${n}\\${dot}`))
    .replace(/^(\s{0,3})([-=_~])(?=\2{2,}\s*$|~~)/, (all, sp, c) => (c === '=' && !i ? all : `${sp}\\${c}`))).join('\n');
}

export const SakParagraph = Paragraph.extend({
  renderMarkdown(node, h, ctx) {
    const out = this.parent?.(node, h, ctx) ?? '';
    return out === '&nbsp;' ? out : escapeLineStarts(out.replace(/^ {1,3}(?=\S)/, ''));
  },
});

export const SakCodeBlock = CodeBlock.extend({
  // Tiptap ignores (so deletes) a block whose ``` is indented by a space or more, as in many lists
  parseMarkdown: (token, h) => h.createNode('codeBlock', { language: token.lang || null }, token.text ? [h.createTextNode(token.text)] : []),
  // a block whose own text holds ``` needs a longer fence
  renderMarkdown(node, h) {
    const code = node.content ? h.renderChildren(node.content) : '';
    const longest = Math.max(2, ...[...code.matchAll(/^\s*(`{3,})/gm)].map((m) => m[1].length));
    const fence = '`'.repeat(longest + 1);
    return `${fence}${node.attrs?.language || ''}\n${code}\n${fence}`;
  },
});

// Tiptap's own reader for numbered lists miscounts the indent of code blocks (one more space on
// every save) and drops some nested blocks. Marked's standard reader gets both right.
export const SakOrderedList = OrderedList.extend({
  markdownTokenizer: null,
  parseMarkdown(token, helpers) {
    if (token.type !== 'list' || !token.ordered) return [];
    const items = (token.items || []).map((it) => {
      const tokens = (it.tokens || []).filter((t) => t.type !== 'checkbox').map((t) => (t.type === 'text' && t.tokens ? { ...t, type: 'paragraph' } : t));
      // numbered checklists aren't a thing in WYSIWYG: keep the [ ] as text
      if (it.task) {
        const box = { type: 'text', raw: '', text: it.checked ? '[x] ' : '[ ] ' };
        if (tokens[0]?.type === 'paragraph') tokens[0] = { ...tokens[0], tokens: [box, ...tokens[0].tokens.filter((t) => t.type !== 'checkbox')] };
        else tokens.unshift({ type: 'paragraph', raw: '', text: box.text, tokens: [box] });
      }
      return { ...it, tokens };
    });
    return this.parent({ ...token, items }, helpers);
  },
});

// ---------------------------------------------------------------- &nbsp; &copy; &mdash; …
const decoder = typeof document !== 'undefined' ? document.createElement('textarea') : null;
const ENTITY = /^&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/i;
export const SakEntities = Extension.create({
  name: 'sakEntity',
  markdownTokenizer: {
    name: 'sakEntity',
    level: 'inline',
    start: (src) => src.search(/&(?=#?\w+;)/),
    tokenize(src) {
      const m = ENTITY.exec(src);
      // a paragraph holding only &nbsp; is Tiptap's mark for a blank line
      if (!m || !decoder) return;
      if (src.trim() === '&nbsp;') return { type: 'text', raw: '&nbsp;', text: '\u00A0' };
      decoder.innerHTML = m[0];
      if (decoder.value !== m[0]) return { type: 'escape', raw: m[0], text: decoder.value };
    },
  },
});

// ---------------------------------------------------------------- HTML in notes
const INLINE = 'sub|sup|kbd|small|big|ins|span|abbr|q|cite|dfn|var|samp|tt|time|font|bdo|label';
const SHOW_AS = new Set(['sub', 'sup', 'kbd', 'small', 'big', 'ins', 'abbr', 'q', 'cite', 'dfn', 'var', 'samp', 'time']);
const BLOCK = 'address|article|aside|caption|center|details|dialog|div|dl|dt|dd|fieldset|figcaption|figure|footer|form|header|iframe|legend|main|nav|noscript|object|section|summary|video|audio|script|style';

/** Offset just past the tag that closes the element opening at the start of `src`, or -1. */
function closeOf(src, tag) {
  const re = new RegExp(`<(/?)${tag}\\b[^<>]*>`, 'gi');
  let depth = 0;
  for (const m of src.matchAll(re)) {
    depth += m[1] ? -1 : 1;
    if (!depth) return { start: m.index, end: m.index + m[0].length };
  }
  return null;
}

/** <sub>, <sup>, <kbd>, <span …>: editable text that keeps its tags. */
export const HtmlMark = Mark.create({
  name: 'htmlMark',
  excludes: '',
  addAttributes: () => ({ tag: { default: 'span' }, open: { default: '<span>' } }),
  parseHTML: () => [...SHOW_AS].filter((t) => t !== 'big').map((tag) => ({ tag, getAttrs: () => ({ tag, open: `<${tag}>` }) })),
  renderHTML: ({ mark }) => [SHOW_AS.has(mark.attrs.tag) ? mark.attrs.tag : 'span', { title: mark.attrs.open }, 0],
  renderMarkdown: (node, h) => `${node.attrs.open}${h.renderChildren(node)}</${node.attrs.tag}>`,
  parseMarkdown: (token, h) => h.applyMark('htmlMark', h.parseInline(token.tokens), { tag: token.tag, open: token.open }),
  markdownTokenizer: {
    name: 'htmlMark',
    level: 'inline',
    start: (src) => src.search(new RegExp(`<(?:${INLINE})\\b`, 'i')),
    tokenize(src, _tokens, lexer) {
      const m = new RegExp(`^<(${INLINE})\\b[^<>]*>`, 'i').exec(src);
      const c = m && closeOf(src, m[1]);
      const inner = c && src.slice(m[0].length, c.start);
      if (inner?.trim()) return { type: 'htmlMark', raw: src.slice(0, c.end), tag: m[1].toLowerCase(), open: m[0], tokens: lexer.inlineTokens(inner) };
    },
  },
});

const rawAttrs = () => ({ raw: { default: '' } });
/** Comments and empty tags inside a line: shown faintly, kept as they are. */
export const HtmlInline = Node.create({
  name: 'htmlInline',
  group: 'inline', inline: true, atom: true, selectable: true,
  addAttributes: rawAttrs,
  parseHTML: () => [{ tag: 'span[data-html-inline]', getAttrs: (el) => ({ raw: el.dataset.htmlInline }) }],
  renderHTML: ({ node }) => ['span', { 'data-html-inline': node.attrs.raw, class: 'raw-html', title: 'HTML in this note: edit it in Code mode' }, node.attrs.raw],
  renderMarkdown: (node) => node.attrs.raw,
  parseMarkdown: (token, h) => h.createNode('htmlInline', { raw: token.raw }),
  markdownTokenizer: {
    name: 'htmlInline',
    level: 'inline',
    start: (src) => src.search(new RegExp(`<!--|</?(?:a|wbr|${INLINE})\\b`, 'i')),
    tokenize(src) {
      const m = /^<!--[\s\S]*?-->/.exec(src) || new RegExp(`^(?:<(a|${INLINE})\\b[^<>]*>\\s*</\\1>|</?(?:wbr|${INLINE})\\b[^<>]*>)`, 'i').exec(src);
      if (m) return { type: 'htmlInline', raw: m[0] };
    },
  },
});

/** Comments and HTML blocks on their own lines: kept as they are, drawn when they stand alone. */
export const HtmlBlock = Node.create({
  name: 'htmlBlock',
  group: 'block', atom: true, selectable: true,
  addOptions: () => ({ render: () => null }),
  addAttributes: rawAttrs,
  parseHTML: () => [{ tag: 'div[data-html-block]', getAttrs: (el) => ({ raw: el.dataset.htmlBlock }) }],
  renderHTML: ({ node }) => ['div', { 'data-html-block': node.attrs.raw }, node.attrs.raw],
  addNodeView() {
    return ({ node }) => {
      const { raw } = node.attrs;
      const dom = document.createElement('div');
      dom.contentEditable = 'false';
      dom.title = 'HTML in this note: edit it in Code mode';
      const tag = /^<([a-z][\w-]*)/i.exec(raw)?.[1];
      const shown = tag && closeOf(raw, tag)?.end === raw.length ? this.options.render(raw) : null;
      if (shown?.textContent.trim()) { dom.className = 'raw-html-view'; dom.append(shown); } else { dom.className = 'raw-html raw-html-block'; dom.textContent = raw; }
      return { dom, ignoreMutation: () => true };
    };
  },
  renderMarkdown: (node) => node.attrs.raw,
  parseMarkdown: (token, h) => h.createNode('htmlBlock', { raw: token.text }),
  markdownTokenizer: {
    name: 'htmlBlock',
    level: 'block',
    start: (src) => { const m = new RegExp(`\\n {0,3}(?=<!--|</?(?:${BLOCK})\\b)`, 'i').exec(src); return m ? m.index + 1 : -1; },
    tokenize(src) {
      const m = /^ {0,3}<!--[\s\S]*?-->[ \t]*\n?/.exec(src)
        || new RegExp(`^ {0,3}</?(?:${BLOCK})\\b[\\s\\S]*?(?:\\n(?=[ \\t]*(?:\\n|$))|$)`, 'i').exec(src)
        || (/^ {0,3}<table\b/i.test(src) && /^[\s\S]*?(?:\n(?=[ \t]*(?:\n|$))|$)/.exec(src));
      // a plain HTML table can become a Markdown one; merged cells can't
      if (!m || (/^\s*<table/i.test(m[0]) && !/\b(?:rowspan|colspan)\s*=/i.test(m[0]))) return;
      return { type: 'htmlBlock', raw: m[0], text: m[0].trim() };
    },
  },
});

// ---------------------------------------------------------------- document -> Markdown
const ATOMS = new Set(['wikiLink', 'dataRef', 'htmlInline']);
const BARE_URL = /^https?:\/\/[^\s<>[\]()]*[^\s<>[\]().,:;"'?!*_~]$/i;

/** Let **bold** and other marks apply to [[links]], {{values}} and HTML too. */
export function patchManager(mm) {
  const orig = mm.applyMarkToContent.bind(mm);
  mm.applyMarkToContent = (type, content, attrs) => content.flatMap((n) => (ATOMS.has(n.type)
    ? [{ ...n, marks: [...(n.marks || []), attrs ? { type, attrs } : { type }] }]
    : orig(type, [n], attrs)));
  mm.encodeTextForMarkdown = function (text, node, parentNode) {
    const inCode = (parentNode?.type != null && this.codeTypes.has(parentNode.type)) || (node.marks || []).some((m) => this.codeTypes.has(typeof m === 'string' ? m : m.type));
    return inCode ? text : escapeText(text);
  };
}

/** Serialize editor JSON. Inline atoms travel as placeholder text, so marks run across them. */
export function toMarkdown(mm, json) {
  const store = [];
  let inTable = 0;
  // padded to the real length, so table columns still line up
  const hold = (md, marks) => {
    const s = inTable ? md.replace(/(?<!\\)\|/g, '\\|') : md;
    const id = String(store.push(s) - 1);
    return { type: 'text', text: `\uE100${id}${'\uE102'.repeat(Math.max(0, s.length - id.length - 2))}\uE101`, ...(marks?.length ? { marks } : {}) };
  };
  const link = (m) => {
    const href = m.attrs.href || '';
    const title = m.attrs.title ? m.attrs.title.replace(/"/g, '\\"') : m.attrs.title;
    return { ...m, attrs: { ...m.attrs, title, href: /[\s<>]|\([^)]*$|^[^(]*\)/.test(href) ? `<${href.replace(/[<>]/g, encodeURIComponent)}>` : href } };
  };
  const walk = (n, next, prev) => {
    if (ATOMS.has(n.type)) return hold(mm.renderNodeToMarkdown(n), n.marks);
    if (n.type === 'text' && n.marks) {
      const l = n.marks.find((m) => m.type === 'link');
      if (l) {
        const linked = (x) => x?.marks?.some((m) => m.type === 'link' && m.attrs.href === l.attrs.href);
        const href = l.attrs.href || '';
        const alone = !linked(prev) && !linked(next) && (!next?.text || /^[\s.,;:!?)\]]/.test(next.text)) && (!prev?.text || /[\s(]$/.test(prev.text));
        // a web address written as itself stays that way
        if (alone && !l.attrs.title && ((n.text === href && BARE_URL.test(href)) || href === `mailto:${n.text}`)) return hold(n.text, n.marks.filter((m) => m !== l));
        return { ...n, marks: n.marks.map((m) => (m === l ? link(m) : m)) };
      }
      return n;
    }
    if (!n.content) return n;
    if (n.type === 'table') inTable++;
    const out = { ...n, content: n.content.map((c, i, a) => walk(c, a[i + 1], a[i - 1])) };
    if (n.type === 'table') inTable--;
    return out;
  };
  return mm.serialize(walk(json)).replace(/\uE100(\d+)\uE102*\uE101/g, (_, i) => store[i]);
}
