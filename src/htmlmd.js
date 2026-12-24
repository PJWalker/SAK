// HTML → Markdown, with optional "distillation" (main-content extraction via
// Mozilla Readability) for pasted or imported web pages.
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import { Readability } from '@mozilla/readability';
import { bulletsToMarkdown, markWordLists } from './bullets.js';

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

  // Inline-styled emphasis (Word, Google Docs)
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

/** Clean up markdown output: collapse blank lines, trim trailing spaces, nbsp; • lines become lists. */
export function tidy(md) {
  return bulletsToMarkdown(md
    .replace(/ /g, ' ')
    .replace(/[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '')) + '\n';
}

/** Convert an HTML string or element to markdown. */
export function htmlToMarkdown(html, { baseUrl } = {}) {
  const doc = typeof html === 'string' ? new DOMParser().parseFromString(html, 'text/html') : null;
  const root = doc ? doc.body : html;
  if (doc) markWordLists(doc);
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
  markWordLists(doc);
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
  return /mso-list:|<(h[1-6]|ul|ol|table|a |img|strong|b>|em|i>|pre|blockquote|code)/i.test(html);
}

// ---------------------------------------------------------------- clipping: aggressive clean-up
const JUNK = /(^|[\s_-])(share|sharing|social|cookie|consent|gdpr|newsletter|subscribe|signup|promo|advert|advertisement|ads|ad-slot|adslot|sponsor|banner|breadcrumbs?|related|recommend(ed|ations)?|comments?|sidebar|popup|modal|toolbar|skip-link|skip|sr-only|visually-hidden|screen-reader|print-only|no-print|byline-share|author-bio|tags-list|pagination|pager|feedback|rating|survey|back-to-top|site-header|site-footer|masthead|menu|navbar|nav)($|[\s_-])/i;
const DROP = 'script,style,noscript,template,iframe,object,embed,svg,canvas,video,audio,picture source,form,button,input,select,textarea,nav,aside,footer,dialog,link,meta,[role=navigation],[role=banner],[role=contentinfo],[role=complementary],[role=search],[role=dialog],[aria-hidden=true],[hidden]';
const UNWRAP = 'span,font,u,ins,small,big,abbr,acronym,mark,section,article,main,center,label,time,cite,dfn,bdi,bdo,data,var,figure,o\\:p,header';
const KEEP_ATTRS = { A: ['href'], IMG: ['src', 'alt'], TD: ['colspan', 'rowspan'], TH: ['colspan', 'rowspan'], OL: ['start'], PRE: [], CODE: ['class'] };
const TRACKING = /^(utm_\w+|fbclid|gclid|mc_cid|mc_eid|ref|ref_src|igshid|si|spm)$/i;

function unwrap(el) { el.replaceWith(...el.childNodes); }

/** Strip a document down to plain structure: headings, paragraphs, lists, links, tables, emphasis, code. */
export function cleanClipDoc(doc, { title } = {}) {
  const root = doc.body;
  // comments (incl. Word's conditional comments)
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_COMMENT);
  const comments = []; while (walker.nextNode()) comments.push(walker.currentNode);
  comments.forEach((c) => c.remove());
  root.querySelectorAll(DROP).forEach((e) => e.remove());
  for (const e of [...root.querySelectorAll('[class],[id]')]) {
    if (!e.isConnected || /^(BODY|HTML|MAIN|ARTICLE|H[1-6]|P|LI|TD|TH|TR|TABLE|PRE|CODE)$/.test(e.tagName)) continue;
    const key = `${e.getAttribute('class') || ''} ${e.id || ''}`;
    if (JUNK.test(key) && e.textContent.length < 2000) e.remove();
  }
  root.querySelectorAll('header').forEach((e) => { if (e.querySelector('nav, ul') || !e.querySelector('h1,h2,h3')) e.remove(); });
  // remote images can't be shown offline: drop them; keep embedded (data:) ones
  root.querySelectorAll('img').forEach((img) => { if (!/^data:image\//i.test(img.getAttribute('src') || '')) img.remove(); });
  // links: drop in-page anchors and script links, strip tracking parameters
  root.querySelectorAll('a').forEach((a) => {
    const href = a.getAttribute('href') || '';
    if (!href || href.startsWith('#') || /^\s*javascript:/i.test(href)) return unwrap(a);
    if (!a.textContent.trim() && !a.querySelector('img')) return a.remove();
    try {
      const u = new URL(href);
      for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
      a.setAttribute('href', u.href);
    } catch { /* relative link: leave */ }
  });
  // layout tables (nested, single column, or full of blocks) become plain blocks
  for (const t of [...root.querySelectorAll('table')].reverse()) {
    const rows = [...t.rows];
    const cols = Math.max(0, ...rows.map((r) => r.cells.length));
    if (t.querySelector('table') || cols <= 1 || t.querySelector('td h1, td h2, td h3, td ul, td ol, td p + p, td div div')) {
      const frag = doc.createElement('div');
      for (const r of rows) for (const c of r.cells) { const d = doc.createElement('div'); d.append(...c.childNodes); frag.append(d); }
      t.replaceWith(frag);
    }
  }
  root.querySelectorAll(UNWRAP).forEach((e) => e.isConnected && unwrap(e));
  // emphasis inside headings and links-as-buttons is noise
  root.querySelectorAll('h1 b, h1 strong, h2 b, h2 strong, h3 b, h3 strong, h4 b, h4 strong, h1 em, h2 em, h3 em').forEach(unwrap);
  // attributes
  for (const e of root.querySelectorAll('*')) {
    const keep = KEEP_ATTRS[e.tagName] || [];
    for (const a of [...e.attributes]) if (!keep.includes(a.name)) e.removeAttribute(a.name);
    if (e.tagName === 'CODE' && !/^language-/.test(e.getAttribute('class') || '')) e.removeAttribute('class');
  }
  // the page title is the note title: drop a matching first heading, start sections at ##
  const h1s = root.querySelectorAll('h1');
  if (title && h1s[0] && h1s[0].textContent.trim().toLowerCase() === title.trim().toLowerCase()) h1s[0].remove();
  if (root.querySelector('h1')) {
    for (const hd of [...root.querySelectorAll('h1,h2,h3,h4,h5')]) {
      const n = doc.createElement('h' + Math.min(6, Number(hd.tagName[1]) + 1));
      n.append(...hd.childNodes);
      hd.replaceWith(n);
    }
  }
  // empty blocks and runs of <br>
  for (const e of [...root.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,b,strong,i,em,blockquote')].reverse()) {
    if (!e.textContent.replace(/[\s ​]+/g, '') && !e.querySelector('img,br,hr,table')) e.remove();
  }
  root.querySelectorAll('br + br').forEach((br) => br.remove());
  return doc;
}

/** Tidy clipped Markdown: drop noise turndown leaves behind. */
export function cleanClipMarkdown(md) {
  return tidy(md
    .replace(/[​-‍﻿­]/g, '')
    .replace(/ /g, ' ')
    .replace(/\[\s*\]\([^)]*\)/g, '') // empty links
    .replace(/(^|\s)(\*\*|__)\s*\2(?=\s|$)/gm, '$1') // empty bold
    .replace(/(^|\s)([*_])\s+\2(?=\s|$)/gm, '$1') // empty italics
    .replace(/(\w)\\_(?=\w)/g, '$1_') // snake\_case → snake_case
    .replace(/^[ \t]*([-*+|>]|\d+\.)[ \t]*$/gm, '') // lines with only a marker
    .replace(/^(#{1,6}) +(.*?) *#* *$/gm, (all, h, t) => (t.trim() ? `${h} ${t.trim()}` : ''))
    .replace(/^(\s*[-*+] .*\n)\n(?=\s*[-*+] )/gm, '$1')); // loose lists → tight
}

/**
 * Clip an HTML page or fragment to clean Markdown.
 * @returns {{title, markdown, sourceUrl, distilled}}
 */
export function clipToMarkdown(html, { distill = true, baseUrl } = {}) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  markWordLists(doc);
  if (baseUrl) absolutize(doc, baseUrl);
  const pageTitle = doc.querySelector('title')?.textContent?.trim() || doc.querySelector('h1')?.textContent?.trim() || '';
  const sourceUrl = baseUrl || doc.querySelector('link[rel=canonical]')?.href || doc.querySelector('meta[property="og:url"]')?.content;
  let body = doc, title = pageTitle, distilled = false;
  if (distill) {
    try {
      const art = new Readability(doc.cloneNode(true), { charThreshold: 200, keepClasses: false }).parse();
      if (art?.textContent && art.textContent.trim().length > 200) {
        body = new DOMParser().parseFromString(art.content, 'text/html');
        title = art.title || pageTitle;
        distilled = true;
      }
    } catch { /* fall back to the whole page */ }
  }
  cleanClipDoc(body, { title });
  return { title, markdown: cleanClipMarkdown(turndown().turndown(body.body)), sourceUrl, distilled };
}
