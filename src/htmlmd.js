// HTML → Markdown, with optional "distillation" (main-content extraction via
// Mozilla Readability) for pasted or imported web pages.
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { Readability } from '@mozilla/readability';

function makeTurndown() {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    hr: '---',
  });
  td.use(gfm);
  td.remove(['script', 'style', 'noscript', 'template', 'iframe', 'object', 'embed', 'meta', 'link', 'head', 'button', 'input', 'select', 'textarea']);

  // Inline-styled emphasis (Word, OneNote, Google Docs)
  td.addRule('styledSpan', {
    filter: (n) => n.nodeName === 'SPAN' && n.getAttribute('style') && !n.hasAttribute('data-wikilink'),
    replacement(content, node) {
      if (!content.trim()) return content;
      const st = node.getAttribute('style').toLowerCase();
      let out = content;
      const lead = out.match(/^\s*/)[0], trail = out.match(/\s*$/)[0];
      out = out.trim();
      if (/font-weight:\s*(bold|[6-9]00)/.test(st)) out = `**${out}**`;
      if (/font-style:\s*italic/.test(st)) out = `*${out}*`;
      if (/line-through/.test(st)) out = `~~${out}~~`;
      if (/background(-color)?:\s*(yellow|#ff0|#ffff00|rgb\(255,\s*255,\s*0\))/.test(st)) out = `==${out}==`;
      return lead + out + trail;
    },
  });
  td.addRule('underline', { filter: ['u', 'ins'], replacement: (c) => c });
  td.addRule('mark', { filter: ['mark'], replacement: (c) => (c.trim() ? `==${c}==` : c) });
  td.addRule('svg', { filter: (n) => n.nodeName.toLowerCase() === 'svg', replacement: () => '' });
  // Drop empty links/anchors
  td.addRule('emptyLink', { filter: (n) => n.nodeName === 'A' && !n.textContent.trim() && !n.querySelector('img'), replacement: () => '' });
  // Figures with captions
  td.addRule('figcaption', { filter: ['figcaption'], replacement: (c) => (c.trim() ? `\n\n*${c.trim()}*\n\n` : '') });
  // Wiki links produced by importers
  td.addRule('wikilink', { filter: (n) => n.nodeName === 'SPAN' && n.hasAttribute('data-wikilink'), replacement: (c, n) => `[[${n.getAttribute('data-wikilink')}]]` });
  // Lists: "- item" rather than turndown's "-   item"
  td.addRule('listItem', {
    filter: 'li',
    replacement(content, node, options) {
      content = content.replace(/^\n+/, '').replace(/\n+$/, '\n').replace(/\n/gm, '\n  ');
      const parent = node.parentNode;
      let prefix = options.bulletListMarker + ' ';
      if (parent.nodeName === 'OL') {
        const start = Number(parent.getAttribute('start') || 1);
        prefix = start + Array.prototype.indexOf.call(parent.children, node) + '. ';
        content = content.replace(/\n  /g, '\n   ');
      }
      return prefix + content + (node.nextSibling && !/\n$/.test(content) ? '\n' : '');
    },
  });
  return td;
}

let _td;
const turndown = () => (_td ||= makeTurndown());

/** Clean up markdown output: collapse blank lines, trim trailing spaces, nbsp. */
export function tidy(md) {
  return md
    .replace(/ /g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '') + '\n';
}

/** Convert an HTML string or element to markdown. */
export function htmlToMarkdown(html, { baseUrl } = {}) {
  const doc = typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html') : null;
  const root = doc ? doc.body : html;
  if (baseUrl && doc) absolutize(doc, baseUrl);
  return tidy(turndown().turndown(root));
}

function absolutize(doc, baseUrl) {
  for (const el of doc.querySelectorAll('[href],[src]')) {
    for (const attr of ['href', 'src']) {
      const v = el.getAttribute(attr);
      if (v && !/^(#|data:|blob:|[a-z]+:)/i.test(v)) {
        try { el.setAttribute(attr, new URL(v, baseUrl).href); } catch { /* ignore */ }
      }
    }
  }
}

/**
 * Distill a full web page to its main article and convert to markdown.
 * Falls back to the whole body when Readability finds no article.
 * @returns {{title:string, markdown:string, byline?:string, excerpt?:string, siteName?:string, distilled:boolean}}
 */
export function distillHtml(html, { baseUrl, distill = true } = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (baseUrl) absolutize(doc, baseUrl);
  const pageTitle = doc.querySelector('title')?.textContent?.trim() || doc.querySelector('h1')?.textContent?.trim() || '';
  const sourceUrl = baseUrl || doc.querySelector('link[rel=canonical]')?.href || doc.querySelector('meta[property="og:url"]')?.content;
  if (distill) {
    try {
      const art = new Readability(doc.cloneNode(true), { charThreshold: 200, keepClasses: false }).parse();
      if (art && art.textContent && art.textContent.trim().length > 200) {
        return { title: art.title || pageTitle, markdown: htmlToMarkdown(art.content), byline: art.byline, excerpt: art.excerpt, siteName: art.siteName, sourceUrl, distilled: true };
      }
    } catch { /* fall back */ }
  }
  return { title: pageTitle, markdown: tidy(turndown().turndown(doc.body)), sourceUrl, distilled: false };
}

/** Does clipboard HTML carry meaningful structure worth converting? */
export function isRichHtml(html) {
  return /<(h[1-6]|ul|ol|table|a |img|strong|b>|em|i>|pre|blockquote|code)/i.test(html);
}
