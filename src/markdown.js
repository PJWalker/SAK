// Markdown → safe HTML for the preview, with [[wiki links]], #tags, ==highlights==,
// callouts, clickable task lists and automatic linking of note mentions.
import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { splitFrontmatter } from './notes.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const IMG_EXT = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;

export function createRenderer(getIndex) {
  const marked = new Marked({ gfm: true, breaks: false });
  marked.use({
    extensions: [
      {
        name: 'wikilink',
        level: 'inline',
        start: (src) => src.match(/!?\[\[/)?.index,
        tokenizer(src) {
          const m = /^(!?)\[\[([^\[\]\n|#]*)(#[^\[\]\n|]*)?(?:\|([^\[\]\n]*))?\]\]/.exec(src);
          if (m) return { type: 'wikilink', raw: m[0], embed: !!m[1], target: m[2].trim(), heading: m[3]?.slice(1), label: m[4] };
        },
        renderer(t) {
          if (t.embed && IMG_EXT.test(t.target)) return `<img data-src="${esc(t.target)}" alt="${esc(t.label || t.target)}">`;
          const label = t.label || t.target + (t.heading && !t.target ? t.heading : '') || t.heading || '';
          return `<a class="wikilink" href="#" data-target="${esc(t.target)}" data-heading="${esc(t.heading || '')}">${esc(label || t.target)}</a>`;
        },
      },
      {
        name: 'tag',
        level: 'inline',
        start: (src) => { const m = src.match(/(^|\s)#[\p{L}\p{N}_]/u); return m ? m.index + m[1].length : undefined; },
        tokenizer(src) {
          const m = /^#([\p{L}\p{N}_][\p{L}\p{N}_\-/]*)/u.exec(src);
          if (m && /\p{L}/u.test(m[1])) return { type: 'tag', raw: m[0], tag: m[1].toLowerCase() };
        },
        renderer: (t) => `<a class="tag" href="#" data-tag="${esc(t.tag)}">#${esc(t.tag)}</a>`,
      },
      {
        name: 'highlight',
        level: 'inline',
        start: (src) => src.indexOf('=='),
        tokenizer(src) {
          const m = /^==(?=\S)([^=\n]+?)==/.exec(src);
          if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        },
        renderer(t) { return `<mark>${this.parser.parseInline(t.tokens)}</mark>`; },
      },
    ],
    renderer: {
      image({ href, title, text }) {
        const local = href && !/^(https?:|data:|blob:)/i.test(href);
        return local
          ? `<img data-src="${esc(decodeURI(href))}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''}>`
          : /^(data:|blob:)/i.test(href) ? `<img src="${esc(href)}" alt="${esc(text)}">`
          : `<a class="remote-img" href="${esc(href)}" target="_blank" rel="noopener" title="Remote image (not loaded: offline mode)">🖼 ${esc(text || 'remote image')}</a>`;
      },
      link({ href, title, tokens }) {
        const inner = this.parser.parseInline(tokens);
        if (href && !/^[a-z]+:/i.test(href) && !href.startsWith('#')) {
          return `<a class="wikilink" href="#" data-target="${esc(decodeURI(href.split('#')[0]))}" data-file="1">${inner}</a>`;
        }
        return `<a href="${esc(href)}" target="_blank" rel="noopener"${title ? ` title="${esc(title)}"` : ''}>${inner}</a>`;
      },
    },
  });

  function render(text) {
    const { body, data } = splitFrontmatter(text);
    let html = marked.parse(body);
    html = DOMPurify.sanitize(html, { ADD_ATTR: ['target', 'data-target', 'data-heading', 'data-tag', 'data-src', 'data-file'], FORBID_TAGS: ['style', 'form'] });
    return { html, data };
  }

  /** DOM post-processing inside the preview element. */
  function enhance(root, { path, loadAsset, onToggleTask }) {
    const index = getIndex();
    // resolve wiki links
    for (const a of root.querySelectorAll('a.wikilink')) {
      const p = index.resolve(a.dataset.target, path);
      if (p) a.dataset.path = p; else if (!a.dataset.file || /\.md$/i.test(a.dataset.target)) a.classList.add('broken');
      else a.dataset.asset = a.dataset.target;
    }
    // auto-link mentions of other notes in plain text
    const re = index.mentionRegex();
    if (re) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement.closest('a,code,pre,h1,h2,h3,h4,h5,h6,mark.no-auto') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      const nodes = [];
      while (walker.nextNode()) nodes.push(walker.currentNode);
      for (const node of nodes) {
        const text = node.nodeValue;
        re.lastIndex = 0;
        let m, last = 0, frag = null;
        while ((m = re.exec(text))) {
          const target = index.names.get(m[0].toLowerCase().normalize('NFC'));
          if (!target || target === path) continue;
          frag ||= document.createDocumentFragment();
          frag.append(text.slice(last, m.index));
          const a = document.createElement('a');
          a.className = 'wikilink auto';
          a.href = '#';
          a.dataset.path = target;
          a.title = 'Mention of ' + index.notes.get(target).title;
          a.textContent = m[0];
          frag.append(a);
          last = m.index + m[0].length;
        }
        if (frag) { frag.append(text.slice(last)); node.replaceWith(frag); }
      }
    }
    // callouts: > [!note] Title
    for (const bq of root.querySelectorAll('blockquote')) {
      const p = bq.firstElementChild;
      const m = p?.tagName === 'P' && /^\[!(\w+)\][+-]?\s*([^\n]*)/.exec(p.textContent);
      if (!m) continue;
      bq.classList.add('callout', 'callout-' + m[1].toLowerCase());
      const title = document.createElement('div');
      title.className = 'callout-title';
      title.textContent = m[2] || m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
      const first = p.firstChild;
      if (first?.nodeType === 3) {
        const rest = first.nodeValue.replace(/^\[!\w+\][+-]?[^\n]*\n?/, '');
        first.nodeValue = rest;
      }
      if (!p.textContent.trim() && p.children.length === 0) p.remove();
      bq.prepend(title);
    }
    // task checkboxes
    root.querySelectorAll('input[type=checkbox]').forEach((cb, i) => {
      cb.disabled = false;
      cb.addEventListener('change', () => onToggleTask?.(i, cb.checked));
    });
    // local images
    for (const img of root.querySelectorAll('img[data-src]')) {
      loadAsset(img.dataset.src, path).then((url) => { if (url) img.src = url; else img.classList.add('missing'); });
    }
    // heading anchors
    root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => { h.id = slug(h.textContent); });
  }

  return { render, enhance, marked };
}

export const slug = (s) => s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

/** Toggle the n-th task list checkbox in markdown source. */
export function toggleTask(text, n, checked) {
  let i = -1;
  return text.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/gm, (all, a, _x, b) => (++i === n ? a + (checked ? 'x' : ' ') + b : all));
}
