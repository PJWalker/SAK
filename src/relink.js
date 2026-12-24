// Rewriting links when notes, files and folders are renamed, moved or merged.
//
// Links are compared by the note they reach, not by how they are spelt: a link is only
// touched when it would otherwise stop reaching the same note, so two notes with the
// same name in different folders never get each other's links.
import { NoteIndex, maskCode, decodePath, MD_LINK_RE, titleFor } from './notes.js';
import { dirOf, joinPath, stem } from './vault.js';

/** Path of `to` as written from inside folder `fromDir`: "../B/x.md". */
export function relPath(fromDir, to) {
  const a = fromDir ? fromDir.split('/') : [], b = to.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => '..'), ...b.slice(i)].join('/');
}
const encodeHref = (p, angle) => (angle ? p : encodeURI(p).replace(/[()#?]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()));

/** How to write a [[link]] to `path` from note `from`: its name, else its title, else its path. */
export function linkName(index, path, from = '') {
  for (const t of [stem(path), index.notes.get(path)?.title]) if (t && !/[#[\]|^\n]/.test(t) && index.resolve(t, from) === path) return t;
  return path.replace(/\.md$/i, '');
}

/**
 * Rewrite link targets in Markdown text, outside code. `fn({kind, target, head, label})` gets each
 * [[link]] (kind 'wiki'), {{value}} ('value') or [text](file) and ![image](file) ('md', decoded), and
 * returns null to leave it, or the parts to change: {target?, head?, label?}. For 'md', target is a path.
 */
export function mapLinks(text, fn) {
  const masked = maskCode(text);
  const edits = [];
  for (const m of masked.matchAll(/(!?)\[\[([^\[\]\n|#]*)(#[^\[\]\n|]*)?(?:\|([^\[\]\n]*))?\]\]/g)) {
    const slash = m[4] != null && /\\$/.test(m[3] || m[2]) ? '\\' : ''; // "\|" inside a table
    const target = (m[3] || !slash ? m[2] : m[2].slice(0, -1)).trim();
    const head = m[3] ? (slash ? m[3].slice(1, -1) : m[3].slice(1)) : null;
    if (!target) continue;
    const r = fn({ kind: 'wiki', embed: !!m[1], target, head, label: m[4] ?? null });
    if (!r) continue;
    const x = { target, head, label: m[4] ?? null, ...r };
    const inTable = slash || (x.label != null && /^\s*\|/.test(text.slice(text.lastIndexOf('\n', m.index) + 1, m.index + 1)) ? '\\' : '');
    edits.push([m.index, m[0].length, `${m[1]}[[${x.target}${x.head ? '#' + x.head : ''}${x.label != null ? `${inTable}|${x.label}` : ''}]]`]);
  }
  for (const m of masked.matchAll(/\{\{([^{}#\n=$]+)#([^{}\n]*)\}\}/g)) {
    const r = fn({ kind: 'value', target: m[1].trim(), head: m[2], label: null });
    if (r?.target) edits.push([m.index, m[0].length, `{{${r.target}#${m[2]}}}`]);
  }
  for (const m of masked.matchAll(MD_LINK_RE)) {
    const angle = m[1] != null, href = m[1] ?? m[2];
    if (/^([a-z][a-z0-9+.-]*:|www\.|#|\/)/i.test(href)) continue;
    const hash = href.indexOf('#');
    const file = hash < 0 ? href : href.slice(0, hash);
    const r = fn({ kind: 'md', target: decodePath(file), head: hash < 0 ? null : href.slice(hash + 1), label: null });
    if (r?.target == null) continue;
    const at = m.index + m[0].lastIndexOf(href);
    const head = r.head !== undefined ? r.head : hash < 0 ? null : href.slice(hash + 1);
    edits.push([at, href.length, encodeHref(r.target, angle) + (head ? '#' + head : '')]);
  }
  if (!edits.length) return text;
  edits.sort((a, b) => b[0] - a[0]);
  let out = text;
  for (const [i, len, s] of edits) out = out.slice(0, i) + s + out.slice(i + len);
  return out;
}

/**
 * Plan the link changes for moving `from` (a note, file or folder) to `to`.
 * Call it before the index changes. Returns {affected: [old paths], relink(oldPath, text)}.
 * @param {NoteIndex} index the notes before the move
 * @param {(p: string) => boolean} hasFile whether a file existed before the move
 */
export function planMove(index, from, to, hasFile = () => false) {
  const move = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  const after = new NoteIndex();
  for (const [p, n] of index.notes) { const np = move(p); after.notes.set(np, np === p ? n : { ...n, path: np, title: titleFor(n.data, np) }); }
  const change = (src) => {
    const here = move(src);
    return ({ kind, target }) => {
      if (kind === 'md') {
        const abs = joinPath(dirOf(src), target);
        const known = index.notes.has(abs) || hasFile(abs) ? abs : index.resolve(abs, src);
        if (!known) return null;
        const want = move(known);
        if (joinPath(dirOf(here), target) === want || (known !== abs && after.resolve(joinPath(dirOf(here), target), here) === want)) return null;
        return { target: relPath(dirOf(here), want) };
      }
      const old = index.resolve(target, src);
      if (!old) {
        const abs = joinPath(dirOf(src), target);
        if (!hasFile(abs) || joinPath(dirOf(here), target) === move(abs)) return null;
        return { target: relPath(dirOf(here), move(abs)) };
      }
      const want = move(old);
      // a link spelt as a path keeps being a path, so it never points into a folder that is gone
      const asPath = target.includes('/') && old !== want && target.replace(/\.md$/i, '').toLowerCase() === old.replace(/\.md$/i, '').toLowerCase();
      if (asPath) return { target: want.replace(/\.md$/i, '') };
      if (after.resolve(target, here) === want) return null;
      return { target: linkName(after, want, here) };
    };
  };
  const relink = (src, text) => mapLinks(text, change(src));
  const affected = [];
  const movedFiles = !index.notes.has(from); // a folder or an attachment: files can move too
  for (const [p, n] of index.notes) {
    const text = index.text.get(p) ?? '';
    const maybe = dirOf(move(p)) !== dirOf(p) || (movedFiles && /\]\(|\[\[/.test(text)) || n.links.some((l) => { const o = index.resolve(l.target, p); return o && (move(o) !== o || after.resolve(l.target, p) !== o); });
    if (maybe && relink(p, text) !== text) affected.push(p);
  }
  return { affected, relink, move };
}
