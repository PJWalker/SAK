// Edge's built-in on-device language model (the Prompt API, `LanguageModel`).
// Everything here is optional: when the API is missing, blocked by policy or the
// model isn't downloaded, every call quietly returns null and SAK works as before.
// The model never writes answers that are shown as answers: it writes client
// phrasings (stored in the note, visible and removable), search rewordings, and
// picks *which numbered passage* of a note answers a question (extractive).

const LANG = { expectedInputs: [{ type: 'text', languages: ['en'] }], expectedOutputs: [{ type: 'text', languages: ['en'] }] };

let status = null; // 'available' | 'unavailable' | other availability() values
/** 'available' only when the model is on this PC and ready; never starts a download. */
export async function aiStatus() {
  if (status) return status;
  const LM = globalThis.LanguageModel;
  if (!LM?.availability) return (status = 'unavailable');
  try { status = await LM.availability(LANG); } catch { try { status = await LM.availability(); } catch { status = 'unavailable'; } }
  return status;
}
export const aiReady = async () => (await aiStatus()) === 'available';
/** Forget the cached status so the next aiStatus() asks Edge again. */
export function aiRecheck() { status = null; }

/**
 * Download Edge's model (must run from a click). `onProgress(0..1)`.
 * Resolves to the new status.
 */
export async function aiDownload(onProgress) {
  const LM = globalThis.LanguageModel;
  if (!LM?.create) return 'unavailable';
  try {
    const s = await LM.create({ ...LANG, monitor(m) { m.addEventListener('downloadprogress', (e) => onProgress?.(e.loaded ?? 0)); } });
    try { s.destroy(); } catch { /* ignore */ }
  } catch { /* reported by the status below */ }
  status = null;
  return aiStatus();
}

// One request at a time: the on-device model is slow and runs on the GPU.
let queue = Promise.resolve();
function serial(fn) { const p = queue.then(fn, fn); queue = p.catch(() => {}); return p; }

/**
 * Ask for JSON matching `schema`. Returns the parsed object or null.
 * `signal` cancels a request that is no longer wanted (e.g. the query changed).
 */
export function aiJson(system, prompt, schema, { signal, timeout = 45000 } = {}) {
  return serial(async () => {
    if (signal?.aborted || !(await aiReady())) return null;
    let session;
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    signal?.addEventListener('abort', stop);
    const timer = setTimeout(stop, timeout);
    try {
      session = await globalThis.LanguageModel.create({ ...LANG, initialPrompts: [{ role: 'system', content: system }], signal: ctl.signal });
      let out;
      try { out = await session.prompt(prompt, { responseConstraint: schema, signal: ctl.signal }); }
      catch (e) { if (ctl.signal.aborted) throw e; out = await session.prompt(prompt + '\n\nReply with JSON only.', { signal: ctl.signal }); }
      return parseJsonLoose(out);
    } catch { return null; } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      try { session?.destroy(); } catch { /* ignore */ }
    }
  });
}

/** Remove invisible characters (the model's text watermark, zero-widths, tag characters). */
export function cleanText(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .replace(/[\u00AD\u034F\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\uFE00-\uFE0F]/g, '')
    .replace(/[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Remove only the invisible characters (watermark U+200B U+034F U+2060 U+200B and the like), keeping line breaks and spacing. */
export function stripMarks(s) {
  return String(s ?? '').replace(/[\u00AD\u034F\u180E\u200B-\u200F\u2060-\u2064\uFEFF]/g, '').replace(/[\u{E0000}-\u{E007F}]/gu, '');
}

/** Parse JSON from a model reply, tolerating code fences or text around it. */
export function parseJsonLoose(s) {
  if (s == null) return null;
  const t = String(s).replace(/^﻿/, '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const m = t.match(/[[{][\s\S]*[\]}]/);
  if (m) { try { return JSON.parse(m[0]); } catch { /* ignore */ } }
  return null;
}

// ---------------------------------------------------------------- 1. client phrasings

export const PHRASING_SCHEMA = { type: 'object', properties: { phrasings: { type: 'array', items: { type: 'string' }, maxItems: 10 } }, required: ['phrasings'] };
export const PHRASING_SYSTEM = 'You help an Australian Government service desk agent find their own notes. Given one note, list the different ways a member of the public might ask about it on the phone or in a search box: everyday words, lay terms, common misspellings or acronyms, and the problem as the caller experiences it (for example "my payment stopped", "why didn\'t I get paid"). Each is 2 to 8 words, lower case, no names, numbers or personal details, no quotes. Do not repeat the title. Reply as JSON: {"phrasings": [...]}.';

export function phrasingPrompt(title, body, max = 5000) {
  return `Title: ${title}\n\nNote:\n${body.length > max ? body.slice(0, max) + '\n…' : body}`;
}

/** Tidy and filter model phrasings: short, distinct, not already known, not rejected before. */
export const phraseKey = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export function tidyPhrasings(list, { known = new Set(), rejected = new Set(), max = 8, key = phraseKey } = {}) {
  const out = [], seen = new Set();
  for (let p of Array.isArray(list) ? list : []) {
    p = cleanText(p).replace(/^["'“‘\-•*\d.)\s]+|["'”’.?!\s]+$/g, '').toLowerCase();
    const k = key(p);
    const words = phraseKey(p).split(' ').filter(Boolean).length;
    if (!k || words < 2 || words > 10 || p.length > 80 || /\d{4,}|@/.test(p)) continue;
    if (seen.has(k) || known.has(k) || rejected.has(k)) continue;
    seen.add(k);
    out.push(p);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * New phrasings list for a note: keep what the person wrote, drop the model's
 * earlier ones that are being replaced, add the new ones.
 * Returns { phrasings, added } — `added` is what the model now owns.
 */
export function mergePhrasings(current, previousAi, fresh) {
  const prev = new Set(previousAi);
  const kept = current.filter((p) => !prev.has(p));
  const keptSet = new Set(kept.map((p) => p.toLowerCase()));
  const added = fresh.filter((p) => !keptSet.has(p.toLowerCase()));
  return { phrasings: [...kept, ...added], added };
}

// ---------------------------------------------------------------- 2. query rewrite

export const REWRITE_SCHEMA = { type: 'object', properties: { queries: { type: 'array', items: { type: 'string' }, maxItems: 3 } }, required: ['queries'] };
export const REWRITE_SYSTEM = 'You rewrite search queries for an Australian Government (Services Australia, Centrelink, Medicare, Child Support) service desk agent\'s personal notes. The query is how a caller described their problem. Give up to 3 short alternative searches (2 to 6 words each) using the official policy or payment terms the notes probably use. Prefer the note titles and terms listed if one fits. Do not answer the question. Reply as JSON: {"queries": [...]}.';

export function rewritePrompt(query, titles = [], max = 3500) {
  let list = '';
  for (const t of titles) { if (list.length + t.length > max) break; list += `- ${t}\n`; }
  return `${list ? `Some note titles and terms:\n${list}\n` : ''}Query: ${query}`;
}

export function tidyRewrites(list, query) {
  const q = query.trim().toLowerCase();
  const out = [];
  for (let s of Array.isArray(list) ? list : []) {
    s = cleanText(s).replace(/^["'“‘\-•*\d.)\s]+|["'”’.?!\s]+$/g, '');
    if (!s || s.length > 80 || s.toLowerCase() === q || out.some((x) => x.toLowerCase() === s.toLowerCase())) continue;
    out.push(s);
  }
  return out.slice(0, 3);
}

// ---------------------------------------------------------------- 3. point to the answer

/**
 * Split a note body into passages the model can point at: paragraphs, list
 * items, table rows, callout lines. Each has its offset in `body`.
 */
export function passages(body) {
  const out = [];
  let para = null, inFence = false, pos = 0;
  const flush = () => { if (para && para.text.trim()) out.push(para); para = null; };
  for (const line of body.split('\n')) {
    const m = { index: pos };
    pos += line.length + 1;
    if (/^\s*(```|~~~)/.test(line)) { flush(); inFence = !inFence; continue; }
    if (inFence) continue;
    if (/^\s*$/.test(line)) { flush(); continue; }
    const isItem = /^\s*([-*+]|\d+[.)]|\|)\s?/.test(line) || /^\s*>/.test(line) || /^#{1,6}\s/.test(line);
    if (/^\s*\|?\s*:?-{3,}/.test(line)) continue; // table divider
    if (isItem) { flush(); if (!/^#{1,6}\s/.test(line)) out.push({ start: m.index, text: line }); continue; }
    if (!para) para = { start: m.index, text: line };
    else para.text += '\n' + line;
  }
  flush();
  return out.filter((p) => /[\p{L}\p{N}]{2}/u.test(p.text));
}

export const ANSWER_SCHEMA = { type: 'object', properties: { passage: { type: 'integer' } }, required: ['passage'] };
export const ANSWER_SYSTEM = 'You find where a note answers a question. You get a question and numbered passages from one note. Reply with the number of the single passage that best answers the question, or 0 if none does. Do not write an answer. Reply as JSON: {"passage": n}.';

export function answerPrompt(query, list) {
  return `Question: ${query}\n\nPassages:\n${list.map((p, i) => `[${i + 1}] ${p.text.replace(/\s+/g, ' ').slice(0, 400)}`).join('\n')}`;
}

// ---------------------------------------------------------------- rewrite the selection (Edge's Rewriter API)

export const REWRITE_STYLES = {
  plain: { label: 'Rewrite', opts: {} },
  shorter: { label: 'Rewrite shorter', opts: { length: 'shorter' } },
  formal: { label: 'Rewrite more formally', opts: { tone: 'more-formal' } },
  casual: { label: 'Rewrite more casually', opts: { tone: 'more-casual' } },
};

let rwStatus = null;
export async function rewriterStatus(recheck = false) {
  if (recheck) rwStatus = null;
  if (rwStatus) return rwStatus;
  const R = globalThis.Rewriter;
  if (!R?.availability) return (rwStatus = 'unavailable');
  try { rwStatus = await R.availability({ expectedInputLanguages: ['en'], outputLanguage: 'en' }); } catch { try { rwStatus = await R.availability(); } catch { rwStatus = 'unavailable'; } }
  return rwStatus;
}

/**
 * Rewrite `text` with Edge's Rewriter. Must be called from a click or key press
 * when the model still needs downloading. Returns the new text, or null.
 */
export async function rewriteText(text, style = 'plain', { markdown = false, context = '', signal, onProgress } = {}) {
  const R = globalThis.Rewriter;
  if (!R?.create) return null;
  let rw;
  try {
    rw = await R.create({
      ...REWRITE_STYLES[style]?.opts, format: markdown ? 'markdown' : 'plain-text',
      sharedContext: 'Notes by an Australian Government service desk agent. Use Australian English. Keep every fact, figure, name and link exactly.',
      expectedInputLanguages: ['en'], outputLanguage: 'en', signal,
      monitor(m) { m.addEventListener('downloadprogress', (e) => onProgress?.(e.total ? e.loaded / e.total : e.loaded)); },
    });
    rwStatus = 'available';
    const out = await rw.rewrite(text, { context, signal });
    let clean = stripMarks(out).replace(/\r\n/g, '\n');
    if (!markdown) clean = clean.trim();
    else clean = clean.replace(/^\s+|\s+$/g, '');
    return clean || null;
  } catch { return null; } finally { try { rw?.destroy(); } catch { /* ignore */ } }
}

/** Fallback when only the Prompt API is on: same styles, plain reply. */
export function rewriteWithPrompt(text, style = 'plain', { markdown = false } = {}) {
  const how = { plain: 'Rewrite it more clearly', shorter: 'Rewrite it shorter', formal: 'Rewrite it more formally', casual: 'Rewrite it more casually' }[style] || 'Rewrite it more clearly';
  const system = `You edit notes by an Australian Government service desk agent. ${how}, in Australian English. Keep every fact, figure, name and link exactly. ${markdown ? 'Keep the Markdown structure.' : 'Plain text, no Markdown.'} Reply with only the rewritten text.`;
  return serial(async () => {
    if (!(await aiReady())) return null;
    let session;
    try {
      session = await globalThis.LanguageModel.create({ ...LANG, initialPrompts: [{ role: 'system', content: system }] });
      const out = stripMarks(await session.prompt(text)).replace(/\r\n/g, '\n').replace(/^```\w*\n|\n```$/g, '').trim();
      return out || null;
    } catch { return null; } finally { try { session?.destroy(); } catch { /* ignore */ } }
  });
}
