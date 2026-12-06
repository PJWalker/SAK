// Three-way merge for notes edited by two people at once (line based).
import { diff3Merge } from 'node-diff3';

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
