// Three-way merge for notes edited by two people at once (line based).
import { diff3Merge, diffComm } from 'node-diff3';

/**
 * @param {string} base  text both sides started from
 * @param {string} mine  our edited text
 * @param {string} theirs text now on disk
 * @returns {{text: string} | {conflict: true}}
 */
export function merge3(base, mine, theirs) {
  if (mine === theirs || theirs === base) return { text: mine };
  if (mine === base) return { text: theirs };
  const r = diff3Merge(mine.split('\n'), base.split('\n'), theirs.split('\n'), { excludeFalseConflicts: true });
  if (r.some((x) => x.conflict)) return { conflict: true };
  return { text: r.flatMap((x) => x.ok).join('\n') };
}

/**
 * Line-by-line comparison of two notes, as blocks:
 * {same: [lines]} for text both share, {a: [lines], b: [lines]} where they differ.
 */
export function compareBlocks(a, b) {
  return diffComm(a.split('\n'), b.split('\n')).map((c) => (c.common ? { same: c.common } : { a: c.buffer1, b: c.buffer2 }));
}

/**
 * Text from compareBlocks with the chosen side(s) of each differing block.
 * picks[i] = {a: bool, b: bool} for block i (default both). With both, `first` ('a'|'b') goes first.
 */
export function mergeBlocks(blocks, picks = [], first = 'a') {
  const out = [];
  blocks.forEach((bl, i) => {
    if (bl.same) { out.push(...bl.same); return; }
    const p = picks[i] || { a: true, b: true };
    for (const side of first === 'a' ? ['a', 'b'] : ['b', 'a']) if (p[side]) out.push(...bl[side]);
  });
  return out.join('\n');
}
