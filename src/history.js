// Page history: earlier versions of a note, kept in .sak/history/ in the folder.
//
// One JSON file per note holds the newest version in full and every older one
// as a line diff from the version after it, so a note with 200 small edits
// costs little more than the note itself. Versions are recorded after a pause
// in typing and thinned as they age: every version for the last hour, one an
// hour for a day, one a day for a month, then one a week. Each file is capped
// at about 1 MB; the oldest versions go first.
import { diffPatch } from 'node-diff3';

export const HISTORY_DIR = 'history';
export const MAX_BYTES = 1_000_000;
const HOUR = 3600e3, DAY = 24 * HOUR;

/** File name for a note's history: short hash of its path, plus a readable stem. */
export function historyName(path) {
  let h = 0x811c9dc5;
  for (const c of path.toLowerCase()) { h ^= c.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  const stem = path.replace(/\.md$/i, '').split('/').pop().replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40);
  return `${stem}.${h.toString(36)}.json`;
}

/** Compact line diff turning `from` into `to`: [[offset, deleteCount, insertLines]]. */
export function makeDiff(from, to) {
  return diffPatch(from.split('\n'), to.split('\n')).map((c) => [c.buffer1.offset, c.buffer1.length, c.buffer2.chunk]);
}
export function applyDiff(text, diff) {
  const a = text.split('\n'), out = [];
  let at = 0;
  for (const [off, del, ins] of diff) { while (at < off) out.push(a[at++]); out.push(...ins); at += del; }
  while (at < a.length) out.push(a[at++]);
  return out.join('\n');
}

/** Every version with its full text, newest first: [{t, user, text}]. */
export function expand(hist) {
  if (!hist?.versions?.length) return [];
  const out = [];
  let text = hist.text;
  for (const v of hist.versions) {
    if (v.diff) text = applyDiff(text, v.diff);
    out.push({ t: v.t, user: v.user, text });
  }
  return out;
}

/** Pack full versions (newest first) back into the stored form. */
export function pack(path, full) {
  const versions = full.map((v, i) => (i === 0 ? { t: v.t, user: v.user } : { t: v.t, user: v.user, diff: makeDiff(full[i - 1].text, v.text) }));
  return { v: 1, path, text: full[0]?.text ?? '', versions };
}

/** Keep the newest version in each age bucket (see top of file). */
export function thin(full, now = Date.now()) {
  const seen = new Set();
  return full.filter((v, i) => {
    if (i === 0) return true;
    const age = now - v.t;
    const bucket = age < HOUR ? 'm' + v.t : age < DAY ? 'h' + Math.floor(v.t / HOUR) : age < 30 * DAY ? 'd' + Math.floor(v.t / DAY) : 'w' + Math.floor(v.t / (7 * DAY));
    if (seen.has(bucket)) return false;
    seen.add(bucket);
    return true;
  });
}

/**
 * Add a version to a note's history (stored JSON text or null). Returns the new
 * JSON text, or null when nothing changed. `before` is the note as it was when
 * opened; it is recorded first unless the history already ends with it.
 */
export function addVersion(json, { path, text, user, t = Date.now(), before, beforeT }) {
  let hist = null;
  try { hist = json ? JSON.parse(json) : null; } catch { hist = null; }
  let full = expand(hist);
  // the note as it was when opened, if the history doesn't already end with it
  // (a new history, or someone changed the file outside SAK since)
  if (before != null && before !== text && full[0]?.text !== before) full.unshift({ t: Math.min(beforeT ?? t - 1, t - 1), user: '', text: before });
  if (full[0]?.text === text) return null;
  full.unshift({ t, user, text });
  full.sort((a, b) => b.t - a.t);
  full = thin(full, t);
  let packed = pack(path, full), s = JSON.stringify(packed);
  while (s.length > MAX_BYTES && full.length > 1) { full.pop(); packed = pack(path, full); s = JSON.stringify(packed); }
  return s;
}

/** Line counts added/removed between two texts, for the version list. */
export function changeSize(older, newer) {
  let add = 0, del = 0;
  for (const [, d, ins] of makeDiff(older, newer)) { del += d; add += ins.length; }
  return { add, del };
}
