// Lines that start with a bullet character (• ◦ ▪ …), as copied from Word, Outlook,
// PDFs and web pages, become Markdown lists. Used when pasting and importing.

// \uF0B7 and \uF0A7 are Word's Symbol/Wingdings bullets; \uE200 marks Word list levels (see markWordLists)
const GLYPH = '[•◦▪▫●○■□‣⁃∙\\uF0B7\\uF0A7]';
const LINE = new RegExp(`^([ \\t\\u00a0]*)(?:(\\uE200)(\\d)|(${GLYPH})(?!${GLYPH})|(·)(?=[ \\t\\u00a0]))[ \\t\\u00a0]*(.*)$`);
const ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
const width = (s) => s.replace(/\t/g, '    ').length;

export const hasBullets = (text) => text.split(/\r\n?|\n/).some((l) => LINE.test(l.replace(ITEM, '')));

/**
 * Turn bullet-character lines into "- " lists. Deeper indents, or a different bullet
 * under the first (• then ◦), nest. Front matter and code blocks are left alone.
 * @param {string} text
 * @param {{plain?: (s: string) => string}} opts plain: the text isn't Markdown, so every other
 *   line is its own paragraph, passed through this function (to escape it)
 */
export function bulletsToMarkdown(text, { plain = null } = {}) {
  if (!hasBullets(text)) return text;
  const fm = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text)?.[0] || '';
  const lines = text.slice(fm.length).replace(/\r\n?/g, '\n').split('\n');
  const esc = plain || ((s) => s);
  const out = [];
  let fence = null;
  let levels = []; // open list levels: {indent, glyph}
  let blank = false; // a blank line is waiting to be written
  const push = (l) => { if (blank && out.length) out.push(''); blank = false; out.push(l); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const f = !plain && /^\s*(```|~~~)/.exec(line)?.[1];
    if (f || fence) { if (levels.length) blank = true; levels = []; push(line); if (f) fence = fence ? (f === fence ? null : fence) : f; continue; }
    if (!line.trim()) { blank = true; continue; }
    // "- • text": the list is already there, drop the extra bullet
    const twice = ITEM.exec(line);
    if (twice) { const m = LINE.exec(line.slice(twice[0].length)); if (m) { levels = []; push(twice[0] + m[6]); continue; } }
    let m = LINE.exec(line);
    // Word's second-level bullet is a letter o
    if (!m && levels.length) { const o = /^([ \t\u00a0]*)o[\t\u00a0][ \t\u00a0]*(.+)$/.exec(line); if (o) m = [line, o[1], null, null, 'o', null, o[2]]; }
    if (m) {
      const glyph = m[4] || m[5] || '';
      const indent = m[3] ? Number(m[3]) * 4 : width(m[1]);
      let body = m[6].trim();
      // PDFs often put the bullet on one line and its text on the next
      while (!body && i + 1 < lines.length && !LINE.test(lines[i + 1])) body = lines[++i].trim();
      if (!body) continue;
      const same = levels.findIndex((l) => l.indent === indent && l.glyph === glyph);
      if (same >= 0) levels.length = same + 1;
      else {
        while (levels.length && levels[levels.length - 1].indent > indent) levels.pop();
        const top = levels[levels.length - 1];
        if (top && top.indent === indent && m[3]) levels.pop();
        levels.push({ indent, glyph });
      }
      const first = same < 0 && levels.length === 1;
      if (first && out.length && out[out.length - 1].trim()) blank = true; else if (!first) blank = false;
      push('  '.repeat(levels.length - 1) + '- ' + esc(body));
      continue;
    }
    if (levels.length) {
      // a wrapped line carries on in lower case; anything else is a new paragraph
      if (!blank && /^\s*\p{Ll}/u.test(line)) { out.push('  '.repeat(levels.length) + esc(line.trim())); continue; }
      levels = [];
      blank = true;
    } else if (plain) blank = true;
    push(plain ? esc(line.trim()) : line);
  }
  return fm + out.join('\n') + (/\n$/.test(text) ? '\n' : '');
}

/** Word and Outlook paste lists as paragraphs with a drawn bullet: mark them so bulletsToMarkdown finds them. */
export function markWordLists(doc) {
  for (const p of doc.querySelectorAll('[style*="mso-list"]')) {
    const level = /mso-list:[^;]*\blevel(\d)/i.exec(p.getAttribute('style'))?.[1];
    const mark = level && [...p.querySelectorAll('span')].find((s) => /mso-list:\s*ignore/i.test(s.getAttribute('style') || ''));
    if (!mark || /^\s*\(?(?:\d+|[a-z]{1,4}|[A-Z]{1,4})[.)]/.test(mark.textContent)) continue; // numbered
    mark.remove();
    p.prepend(doc.createTextNode(`\uE200${level}`));
  }
}
