// Existing notes whose name matches what's being typed as a new note's title.
import { stem } from './vault.js';

const fold = (s) => String(s).toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/['’]/g, '');
const wordsOf = (s) => fold(s).match(/[\p{L}\p{N}]+/gu) || [];
const cache = new WeakMap(); // parsed note -> [{name, kind, key}]; an edited note is a new object

function namesOf(n) {
  let names = cache.get(n);
  if (!names) {
    const phrasings = n.data?.phrasings;
    const all = [[n.title, 'title'], [stem(n.path), 'title'], ...n.aliases.map((a) => [a, 'alias']), ...(Array.isArray(phrasings) ? phrasings : phrasings ? [phrasings] : []).map((p) => [p, 'phrasing'])];
    names = all.map(([name, kind]) => ({ name: String(name), kind, key: ' ' + wordsOf(name).join(' ') }));
    cache.set(n, names);
  }
  return names;
}

/**
 * Notes with a title, alias or phrasing that has every typed word (or the start of one), in any order.
 * @returns {{path, title, name, kind: 'title'|'alias'|'phrasing', exact: boolean}[]} best first
 */
export function matchNames(notes, typed, { exclude, limit = 8 } = {}) {
  const words = wordsOf(typed);
  if (!words.length) return [];
  const phrase = ' ' + words.join(' '), starts = words.map((w) => ' ' + w);
  const hits = [];
  for (const n of notes) {
    if (n.path === exclude) continue;
    let best = null;
    for (const x of namesOf(n)) {
      if (!starts.every((w) => x.key.includes(w))) continue;
      const exact = x.key === phrase && x.kind !== 'phrasing';
      const score = (exact ? 1000 : x.key.startsWith(phrase) ? 300 : x.key.includes(phrase) ? 200 : 100) - (x.kind === 'title' ? 0 : x.kind === 'alias' ? 20 : 50) - Math.min(x.key.length, 200) / 10;
      if (!best || score > best.score) best = { path: n.path, title: n.title, name: x.name, kind: x.kind, exact, score };
    }
    if (best) hits.push(best);
  }
  hits.sort((a, b) => b.score - a.score || (a.path < b.path ? -1 : 1));
  return hits.slice(0, limit).map(({ score, ...x }) => x);
}

/** `name` split into [{text, hit}] with the typed words marked. */
export function markTyped(name, typed) {
  const words = wordsOf(typed), out = [];
  let at = 0;
  for (const m of name.matchAll(/[\p{L}\p{N}'’]+/gu)) {
    const w = words.filter((x) => fold(m[0]).startsWith(x)).sort((a, b) => b.length - a.length)[0];
    if (!w) continue;
    let len = 0;
    while (len < m[0].length && fold(m[0].slice(0, len)).length < w.length) len++;
    if (m.index > at) out.push({ text: name.slice(at, m.index), hit: false });
    out.push({ text: name.slice(m.index, m.index + len), hit: true });
    at = m.index + len;
  }
  if (at < name.length) out.push({ text: name.slice(at), hit: false });
  return out;
}
