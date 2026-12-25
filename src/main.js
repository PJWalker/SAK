// SAK — a local Markdown knowledge base. Entry point and UI.
import { Vault, kvGet, kvSet, joinPath, dirOf, baseName, stem, extOf, safeName } from './vault.js';
import { NoteIndex, splitFrontmatter, joinFrontmatter, linkMentions, WIKI_RE, plainText, maskCode, decodePath, hash, PARSE_VERSION } from './notes.js';
import { matchNames, markTyped } from './namematch.js';
import { planMove, mapLinks, linkName, relPath } from './relink.js';
import { createEditor } from './editor.js';
import { IndexCache, vaultKey } from './cache.js';
import { Coordinator } from './coord.js';
import { pause, slicer, work, foreground } from './bg.js';
import { createRichEditor, valueLook } from './rich.js';
import { createFollow, isFollowable } from './follow.js';
import { flowchartOf, drawInto, nodeIdAt } from './flowchart.js';
import { SearchEngine } from './search.js';
import { Embedder } from './embed.js';
import { SparseEncoder } from './sparse.js';
import { Reranker } from './rerank.js';
import { rewriterStatus, rewriteText, rewriteWithPrompt, REWRITE_STYLES, aiReady, aiStatus, aiRecheck, aiDownload, aiJson, PHRASING_SYSTEM, PHRASING_SCHEMA, phrasingPrompt, tidyPhrasings, mergePhrasings, REWRITE_SYSTEM, REWRITE_SCHEMA, rewritePrompt, tidyRewrites, passages, ANSWER_SYSTEM, ANSWER_SCHEMA, answerPrompt } from './ai.js';
import { hash as hashText } from './search.js';
import { parseValueRef, lookupValue, embedMarkdown, embedCatalog, findSection, parseTables, valueRefFor } from './embeds.js';
import { VOCAB_STARTER, slugTag, normPhrase } from './vocab.js';
import { marked } from 'marked';
import { htmlToMarkdown, distillHtml, isRichHtml } from './htmlmd.js';
import { bulletsToMarkdown, hasBullets } from './bullets.js';
import { escapeText, escapeLineStarts } from './richmd.js';
import { embedded, embeddedText } from './assets.js';
import { Importer } from './importers/index.js';
import { parseMht } from './importers/mht.js';
import { ratesFromHtml, tablesFromText, buildRatesNote, diffRates, pageTitle, guideSections } from './rates.js';
import { drawGraph } from './graph.js';
import { merge3, compareBlocks, mergeBlocks } from './merge.js';
import { extractSection, mergeLinked, headingsOf } from './refactor.js';
import { buildUrlMap, webLinksToNotes, urlKey } from './urllinks.js';
import { buildRegex, findAll, expandReplacement, applyReplacements, noteMatches, context as matchContext } from './findreplace.js';
import { Calc, isMathLang, setRefResolver, scanValues, codeRanges } from './calc.js';
import { HISTORY_DIR, historyName, addVersion, expand as expandHistory, makeDiff, changeSize } from './history.js';
import { RULES as WRITING_RULES, WRITING_DEFAULTS, cachedChecker, setSpeller, suggest as suggestSpelling, readingAge, markdownBlocks, noteFixes, applyFixes, safeFix, fixKind, fixIds } from './writing.js';
import nspell from 'nspell';
import enAuAff from '../node_modules/dictionary-en-au/index.aff';
import enAuDic from '../node_modules/dictionary-en-au/index.dic';

// ---------------------------------------------------------------- utilities
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'dataset') { for (const [dk, dv] of Object.entries(v)) if (dv != null) e.dataset[dk] = dv; }
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const debounce = (fn, ms) => {
  let t = 0;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => { t = 0; fn(...a); }, ms); };
  d.cancel = () => { clearTimeout(t); t = 0; };
  d.flush = (...a) => { d.cancel(); return fn(...a); };
  d.finish = () => (t ? d.flush() : undefined); // run now, only if a call is waiting
  return d;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idle = () => new Promise((r) => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 100 }) : setTimeout(r, 1)));
const isNote = (p) => /\.(md|markdown)$/i.test(p);
const titleOf = (p) => state.index.notes.get(p)?.title || stem(p);
const relTime = (ms) => {
  const s = (Date.now() - ms) / 1000;
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
};
const ICON = {
  // Tabler Icons "queue-pop-out" (MIT, tabler.io)
  popOut: '<svg viewBox="0 0 24 24" class="ic-tabler"><path d="M11 5h-6a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-6"/><path d="M3 13h6a2 2 0 0 1 2 2v6"/><path d="M16 3h5v5"/><path d="M21 3l-6 6"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 20 20"><path d="M8 5l5 5-5 5"/></svg>',
  dir: '<svg class="ico" viewBox="0 0 20 20"><path d="M3 6a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>',
  dirNote: '<svg class="ico" viewBox="0 0 20 20"><path d="M3 6a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M7 11h6M7 13.5h4"/></svg>',
  back: '<svg viewBox="0 0 20 20"><path d="M12 5l-5 5 5 5"/></svg>',
  fwd: '<svg viewBox="0 0 20 20"><path d="M8 5l5 5-5 5"/></svg>',
  note: '<svg class="ico" viewBox="0 0 20 20"><path d="M6 3h6l4 4v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M12 3v4h4M8 11h5M8 14h4"/></svg>',
  file: '<svg class="ico" viewBox="0 0 20 20"><path d="M6 3h6l4 4v9a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/></svg>',
  img: '<svg class="ico" viewBox="0 0 20 20"><rect x="3" y="4" width="14" height="12" rx="2"/><circle cx="8" cy="8.5" r="1.5"/><path d="M4 15l4-4 3 3 2-2 3 3"/></svg>',
  cmd: '<svg class="ic" viewBox="0 0 20 20"><path d="M7 7l-3 3 3 3M13 7l3 3-3 3"/></svg>',
  plus: '<svg class="ic" viewBox="0 0 20 20"><path d="M10 4v12M4 10h12"/></svg>',
};

function toast(msg, { action, onAction, bad, ms = 3800 } = {}) {
  const t = h('div', { class: 'toast' + (bad ? ' bad' : '') }, h('span', {}, msg));
  if (action) t.append(h('button', { onclick: () => { onAction?.(); close(); } }, action));
  $('#toasts').append(t);
  while ($('#toasts').children.length > 3) $('#toasts').firstElementChild.remove();
  const close = () => { t.classList.add('out'); setTimeout(() => t.remove(), 260); };
  setTimeout(close, ms);
  return close;
}

// ---------------------------------------------------------------- popup windows & personal preferences
const popupParams = (() => { const m = /^#popup=([^&]*)(?:&h=(.*))?$/.exec(location.hash); return m ? { path: decodeURIComponent(m[1]), heading: m[2] ? decodeURIComponent(m[2]) : null } : null; })();
const IS_POPUP = !!popupParams;
/** Settings that belong to this computer (the folder's settings live in .sak/settings.json). */
const PREF_DEFAULTS = { pinsOpen: true, theme: 'system', fontSize: 16, uiFont: '', uiSize: 14, textFont: '', monoFont: '', monoSize: 14, accent: '', lineNumbers: false, keys: {}, rerank: true, ai: true, lineWidth: 'normal', spellcheck: true, hoverPreviews: true, columnWidth: 520, formatBar: true, statusBar: true, popupWidth: 760, popupHeight: 860 };
const prefs = { ...PREF_DEFAULTS, ...(() => { try { return JSON.parse(localStorage.getItem('sak.prefs') || '{}'); } catch { return {}; } })() };
if (!localStorage.getItem('sak.prefs') && localStorage.getItem('sak.theme')) prefs.theme = localStorage.getItem('sak.theme');
prefs.writing = { ...WRITING_DEFAULTS, ...(prefs.writing || {}) };
const checkWriting = cachedChecker(() => prefs.writing);
/** Load the en-AU Hunspell dictionary (about 0.1 s) once the app is up, then check again. */
function loadSpeller() {
  setTimeout(() => {
    try { setSpeller(nspell(enAuAff, enAuDic)); } catch (e) { console.warn('spelling', e); return; }
    editor?.recheckWriting(); rich?.recheckWriting();
  }, 400);
}
/** Change a writing-helper option and check the open note again. */
function setWriting(k, v) {
  setPref('writing', { ...prefs.writing, [k]: v });
  editor?.recheckWriting(); rich?.recheckWriting();
}
/** Make every safe writing fix in this note in one step, highlight the changes, and offer Undo. */
function fixSafe() {
  if (!state.current) return toast('Open a note first');
  const e = ed();
  if (!prefs.writing.enabled) return toast('The writing helper is off (Settings › Writing)');
  const n = e.fixHints(safeFix);
  if (!n) return toast('No safe fixes in this note');
  toast(`Made ${n} fix${n === 1 ? '' : 'es'} (highlighted)`, { action: 'Undo', ms: 10000, onAction: () => e.undo() });
}
function setPref(k, v) { prefs[k] = v; localStorage.setItem('sak.prefs', JSON.stringify(prefs)); if (k === 'keys') keyMap = null; applyPrefs(); }
// ---------------------------------------------------------------- appearance: fonts and accent colour
const SANS = '"Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif';
const MONO = '"Cascadia Code", "Cascadia Mono", Consolas, "SF Mono", Menlo, monospace';
const fontStack = (name, fallback) => (name && name.trim() ? `"${name.trim().replace(/["\\]/g, '')}", ${fallback}` : fallback);
/** macOS-style accent colours; the first is SAK's own. */
const ACCENTS = [['', 'Indigo', '#5b5bd6'], ['#0a6cdc', 'Blue', '#0a6cdc'], ['#8e44c9', 'Purple', '#8e44c9'], ['#d6336c', 'Pink', '#d6336c'], ['#d23f31', 'Red', '#d23f31'], ['#d9730d', 'Orange', '#d9730d'], ['#b8860b', 'Gold', '#b8860b'], ['#2f9e44', 'Green', '#2f9e44'], ['#0f8b8d', 'Teal', '#0f8b8d'], ['#6b7280', 'Graphite', '#6b7280']];
function applyAccent() {
  let st = $('#accent-style');
  if (!prefs.accent) { st?.remove(); return; }
  if (!st) { st = document.createElement('style'); st.id = 'accent-style'; document.head.append(st); }
  const a = prefs.accent.replace(/[^#\w]/g, '');
  st.textContent = `:root { --accent: ${a}; --accent-2: color-mix(in oklab, ${a} 85%, black); --accent-soft: color-mix(in srgb, ${a} 11%, white); --accent-ink: color-mix(in oklab, ${a} 78%, black); --mention: color-mix(in srgb, ${a} 70%, white); }
[data-theme="dark"] { --accent: color-mix(in oklab, ${a} 72%, white); --accent-2: color-mix(in oklab, ${a} 55%, white); --accent-soft: color-mix(in srgb, ${a} 24%, #17171c); --accent-ink: color-mix(in oklab, ${a} 45%, white); --mention: color-mix(in oklab, ${a} 65%, white); }`;
}
function applyPrefs() {
  const r = document.documentElement.style;
  r.setProperty('--doc-font', prefs.fontSize + 'px');
  r.setProperty('--font', fontStack(prefs.uiFont, SANS));
  r.setProperty('--text-font', fontStack(prefs.textFont, SANS));
  r.setProperty('--title-font', prefs.textFont ? fontStack(prefs.textFont, SANS) : 'var(--font-display)');
  r.setProperty('--mono', fontStack(prefs.monoFont, MONO));
  r.setProperty('--mono-size', prefs.monoSize + 'px');
  r.setProperty('--ui-zoom', String((Number(prefs.uiSize) || 14) / 14));
  applyAccent();
  editor?.setLineNumbers?.(!!prefs.lineNumbers);
  r.setProperty('--doc-w', { narrow: '680px', normal: '820px', wide: '1040px', full: '100%' }[prefs.lineWidth] || '820px');
  r.setProperty('--col-w', prefs.columnWidth + 'px');
  // Edge's own spell check only when SAK's Hunspell check is off (two sets of underlines are noise)
  const native = !!prefs.spellcheck && !(prefs.writing?.enabled && prefs.writing?.spell);
  document.querySelectorAll('.ProseMirror, .cm-content').forEach((e) => e.setAttribute('spellcheck', String(native)));
  applyTheme();
}

// ---------------------------------------------------------------- state
const DEFAULT_SETTINGS = { attachments: 'attachments', autolinkOnSave: false, vocabulary: 'Vocabulary.md', template: true, ratesFolder: 'Rates', trashDays: 30 };
const state = {
  vault: null,
  index: new NoteIndex(),
  files: new Map(), // path -> {lastModified, size, kind}
  dirs: new Set(),
  search: null,
  embedder: null,
  current: null, // {path, text, lastModified, dirty}
  mode: localStorage.getItem('sak.mode') === 'code' ? 'code' : 'rich',
  history: [], future: [],
  openDirs: new Set(JSON.parse(localStorage.getItem('sak.openDirs') || '[]')),
  searchMode: 'hybrid',
  selectedTag: null,
  settings: { ...DEFAULT_SETTINGS },
  usage: {}, // path -> {opens, last, since}, everyone's opens summed
  myUsage: {}, // this person's own counts (.sak/usage.<userId>.json)
  pins: [], // this person's pinned notes (same file)
  log: [], // search log, everyone's (.sak/search-log.<userId>.json)
  dismissed: { gaps: [], dupes: [], phrasings: [] },
  ai: { notes: {} }, // this person's record of model-written phrasings (.sak/ai.<userId>.json)
  dupes: [], // [{a, b, score}]
  assetUrls: new Map(),
  popup: IS_POPUP,
  miller: { on: !IS_POPUP && localStorage.getItem('sak.view') === 'columns', cols: [], active: 0 },
  ready: { notes: false, keyword: false, semantic: false }, // background indexing progress
  perf: { t0: performance.now() }, // load timings (ms since the page started), for checking speed
  cache: null, // this computer's IndexedDB cache of the folder's index (cache.js)
  coord: null, // shares folder-wide work with other windows on the same folder (coord.js)
};
let editor; // CodeMirror (code mode)
let rich; // Tiptap (WYSIWYG mode)

// ---------------------------------------------------------------- active document editor
const isRich = () => state.mode === 'rich';
/** Full text of the open note, from whichever editor is active. */
function docText() { return isRich() ? (state.current?.fm || '') + rich.getMarkdown() : editor.getDoc(); }
/** Load text into the active editor without marking the note dirty. */
function loadDoc(text, { keepPlace = false } = {}) {
  if (!state.current) return;
  state.current.fm = splitFrontmatter(text).raw;
  const top = $('#pane-edit').scrollTop;
  if (isRich()) rich.setMarkdown(text.slice(state.current.fm.length), { keepPlace });
  else editor.setDoc(text, false, { keepPlace });
  if (keepPlace) $('#pane-edit').scrollTop = top;
  ed()?.setFolds?.(readFolds()[state.current.path]);
}
// ---------------------------------------------------------------- folded headings, per note, on this computer
const readFolds = () => { try { return JSON.parse(localStorage.getItem('sak.folds')) || {}; } catch { return {}; } };
function saveFolds(keys) {
  const p = state.current?.path;
  if (!p) return;
  const all = readFolds();
  if (keys.length) all[p] = keys; else delete all[p];
  // keep the 300 most recent notes
  const ks = Object.keys(all);
  if (ks.length > 300) for (const k of ks.slice(0, ks.length - 300)) delete all[k];
  if (keys.length) { delete all[p]; all[p] = keys; }
  localStorage.setItem('sak.folds', JSON.stringify(all));
}
function moveFolds(from, to) {
  const all = readFolds();
  if (!all[from]) return;
  all[to] = all[from]; delete all[from];
  localStorage.setItem('sak.folds', JSON.stringify(all));
}
/** Replace the note text (e.g. after a command) and save. */
function replaceDoc(text) { loadDoc(text); onEditorChange(text); }
function insertMd(md, pos) { if (isRich()) rich.insertMarkdown(md); else editor.insert(md, pos); }
function focusDoc() { if (isRich()) rich.focus(); else editor.focus(); }
function scrollToOffset(off) {
  if (!isRich()) return editor.scrollToOffset(off);
  const text = state.current.text;
  const lineEnd = text.indexOf('\n', off);
  const needle = plainText(text.slice(off, lineEnd < 0 ? undefined : lineEnd)).slice(0, 40);
  rich.scrollToText(needle);
}

// ---------------------------------------------------------------- theme
function applyTheme(t) {
  const pick = t || (prefs.theme !== 'system' ? prefs.theme : null) || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = pick;
}
applyPrefs();
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme());

// ---------------------------------------------------------------- boot
async function boot() {
  aiStatus().then((st) => { aiState = st; });
  rewriterStatus().then((st) => { rwState = st; });
  if (IS_POPUP) return bootPopup();
  $('#welcome').hidden = false;
  if (!Vault.supported()) {
    $('#unsupported').hidden = false;
    $('#btn-open').disabled = true;
  }
  $('#btn-open').onclick = async () => { try { await openVault(await Vault.pick()); } catch (e) { if (e.name !== 'AbortError') toast(e.message, { bad: true }); } };
  $('#btn-browser').onclick = async () => { try { await openVault(await Vault.browser(), true); } catch (e) { toast(e.message, { bad: true }); } };
  // Browser storage (OPFS) isn't available to pages opened from file://
  navigator.storage?.getDirectory?.().catch(() => ($('#btn-browser').hidden = true)) ?? ($('#btn-browser').hidden = true);
  try {
    const rem = await Vault.remembered();
    if (rem) {
      if (!rem.needsPermission) return openVault(rem.vault);
      // The browser needs one click (or key press) before it lets us back into the folder.
      // Edge then offers "Allow on every visit", after which the folder opens by itself.
      const b = $('#btn-reopen');
      b.hidden = false;
      b.textContent = `Reopen “${rem.vault.name}”`;
      $('#reopen-hint').hidden = false;
      let asking = false;
      const reopen = async () => {
        if (asking || state.vault) return;
        asking = true;
        try { if (await rem.vault.requestPermission()) { cleanup(); openVault(rem.vault); } } catch (e) { console.warn(e); } finally { asking = false; }
      };
      const onAny = (e) => { if (e.target.closest?.('button:not(#btn-reopen), a, input')) return; if (e.type === 'keydown' && !['Enter', ' '].includes(e.key)) return; reopen(); };
      const cleanup = () => { removeEventListener('pointerdown', onAny, true); removeEventListener('keydown', onAny, true); };
      addEventListener('pointerdown', onAny, true);
      addEventListener('keydown', onAny, true);
      b.onclick = reopen;
      b.focus();
      $('#btn-open').classList.remove('primary');
      $('#btn-open').textContent = 'Open a different folder…';
    }
  } catch (e) { console.warn(e); }
}

/** A popup window showing one note, opened by middle-clicking a link. Uses the main window's folder. */
async function bootPopup() {
  document.documentElement.classList.add('popup');
  let vault = null;
  try {
    const o = window.opener?.__sak?.vault;
    if (o) vault = new Vault(o.root, o.kind);
  } catch { /* opener closed or not ours */ }
  if (!vault) {
    const rem = await Vault.remembered().catch(() => null);
    if (rem && !rem.needsPermission) vault = rem.vault;
    else if (rem) {
      $('#welcome').hidden = false;
      const b = $('#btn-reopen');
      b.hidden = false; b.textContent = `Open “${popupParams.path.replace(/\.md$/i, '')}”`;
      $('#btn-open').hidden = true; $('#btn-browser').hidden = true;
      b.onclick = async () => { if (await rem.vault.requestPermission()) openVault(rem.vault); };
      return;
    }
  }
  if (vault) return openVault(vault);
  $('#welcome').hidden = false;
}

/** Finish everything that belongs to the open folder and forget it, before opening another one. */
async function leaveVault() {
  if (!state.vault) return true;
  await saveNow();
  if (state.current?.dirty) { toast(`“${stem(state.current.path)}” couldn’t be saved, so this folder stays open. Try again in a moment.`, { bad: true, ms: 8000 }); return false; }
  await flushHistory();
  for (const d of [saveMetaSoon, saveLogSoon, saveAiSoon, flushCacheSoon]) await Promise.resolve(d.finish()).catch((e) => console.warn(e));
  for (const d of [flushDerivedSoon, saveIndexMeta, sendOwnSoon, debouncedInspector, debouncedVocab, rerankSoon, rewriteSoon]) d.cancel();
  clearTimeout(semTimer); clearTimeout(embedTimer);
  for (const t of aiPending.values()) clearTimeout(t);
  aiPending.clear();
  if (aiBatch) aiBatch.stop = true;
  await state.cache?.flush().catch(() => {});
  state.coord?.close();
  state.coord = null;
  closePdf(); closeFollow();
  $$('dialog[open]').forEach((d) => d.close());
  showEmpty();
  for (const x of [toCache, derivedOut, ownChanged, ownRemoved, shingleCache, rewrites, state.openDirs]) x.clear();
  for (const { url } of state.assetUrls.values()) URL.revokeObjectURL(url);
  state.assetUrls.clear();
  Object.assign(state, { history: [], future: [], selectedTag: null, settings: { ...DEFAULT_SETTINGS } });
  state.miller.cols = []; state.miller.active = 0;
  vocabHash = null; embedCache = null; reworded = null;
  $('#search-input').value = ''; $('#search-results').replaceChildren();
  delete document.body.dataset.ready;
  return true;
}

async function openVault(vault, seed = false) {
  const t0 = performance.now();
  if (!await leaveVault()) return;
  state.vault = vault;
  state.index = new NoteIndex();
  state.files.clear();
  state.dirs.clear();
  state.search = new SearchEngine(state.index);
  state.ready = { notes: false, keyword: false, semantic: false };
  if (state.embedder) state.search.setEmbedder(state.embedder);
  if (state.sparse) state.search.setSparse(state.sparse);
  $('#welcome').hidden = true;
  $('#app').hidden = false;
  $('#vault-name').textContent = vault.name;
  document.title = `${vault.name} — SAK`;
  if (!editor) { initUi(); loadSpeller(); }
  vault.onSlow = () => { if (state.current?.dirty || saveBusy) { $('#save-state').textContent = 'Saving…'; $('#save-state').classList.add('dirty'); } };
  state.cache = new IndexCache(vault);
  watchIndex(state.index);
  // Which note to show first: the popup's note, or the one open last time
  const wanted = IS_POPUP ? popupParams.path : localStorage.getItem('sak.last.' + vault.name);
  const direct = wanted && /\.md$/i.test(wanted);
  // 1. What we already know about the folder: the opening window's index (popups), or this computer's cache.
  //    Meanwhile the note itself is read straight from disk and shown: it needs nothing else.
  const fromOpener = IS_POPUP && adoptOpenerIndex();
  const restoring = fromOpener ? Promise.resolve(true) : restoreFromCache();
  const settled = Promise.all([loadSettings(), loadMeta()]);
  if (direct && !fromOpener) {
    await settled;
    await openNote(wanted, { noHistory: true, heading: IS_POPUP ? popupParams.heading : undefined, quiet: true });
    state.perf.noteShown = performance.now() - t0;
  }
  const known = await restoring;
  await settled;
  state.perf.restored = performance.now() - t0;
  renderTree();
  renderTags();
  if (state.current) {
    // names and links are known now: underline mentions, fill the side panels
    rich?.refreshDecorations(); editor?.refreshDecorations();
    renderInspector(); updateStatus(); revealInTree(state.current.path); renderNoteMeta();
  } else if (direct) {
    const p = state.index.resolve(wanted) || wanted;
    if (state.index.notes.has(p) || !known) await openNote(p, { noHistory: true, heading: IS_POPUP ? popupParams.heading : undefined, quiet: !state.index.notes.has(p) });
  }
  if (!state.current) {
    if (state.index.notes.has('Welcome.md') && !IS_POPUP) await openNote('Welcome.md', { noHistory: true });
    else showEmpty();
  }
  state.perf.noteShown ??= performance.now() - t0;
  renderHome();
  // 3. Everything else happens in the background, one window doing the folder-wide work.
  state.coord?.close();
  state.coord = new Coordinator(vaultKey(vault), { onLeader: () => onLeader(seed), onMessage: onPeerMessage });
  const leads = await state.coord.start();
  if (!leads) followerStart(known);
}

/** Every change to the index goes to the cache, and (for this window's own edits) to other windows. */
function watchIndex(idx) {
  const set = idx.set.bind(idx), del = idx.delete.bind(idx);
  idx.set = (p, t, parsed) => { set(p, t, parsed); if (!applyingPeer) { cacheNote(p); ownChange(p); } };
  idx.delete = (p) => { const had = idx.notes.has(p); del(p); if (had && !applyingPeer) { cacheNote(p); ownChange(p, true); } };
}
let inScan = 0;
const ownChanged = new Set(), ownRemoved = new Set();
function ownChange(p, gone = false) {
  if (inScan) return; // a scan reports its own changes in one message
  (gone ? ownRemoved : ownChanged).add(p);
  if (gone) ownChanged.delete(p); else ownRemoved.delete(p);
  sendOwnSoon();
}
const sendOwnSoon = debounce(() => { const c = [...ownChanged], r = [...ownRemoved]; ownChanged.clear(); ownRemoved.clear(); broadcast(c, r); }, 300);

/** Popups: take a copy of the opening window's index, so nothing needs reading. */
function adoptOpenerIndex() {
  try {
    const o = window.opener?.__sak;
    if (!o?.index?.notes?.size || o.vault?.name !== state.vault.name) return false;
    state.index.setMany([...o.index.text].map(([p, t]) => [p, t, o.index.notes.get(p), o.index.hashOf?.(p)]));
    for (const [p, f] of o.files) state.files.set(p, { ...f });
    for (const d of o.dirs) state.dirs.add(d);
    state.ready.notes = true;
    return true;
  } catch { return false; }
}

/** Fill the index from this computer's cache. Returns true if there was one. */
async function restoreFromCache() {
  const c = await state.cache.load(() => new Promise((r) => setTimeout(r, 0)));
  if (!c) return false;
  const entries = [], stale = [];
  for (const [p, r] of c.notes) {
    if (r?.text == null || state.index.notes.has(p)) continue; // a note read from disk meanwhile is newer
    state.files.set(p, { lastModified: r.lm, size: r.size });
    const current = r.parsed?.v === PARSE_VERSION; // else read by an older SAK: parse it again
    entries.push([p, r.text, current ? r.parsed : null, r.h]);
    if (!current) stale.push(p);
  }
  state.index.setMany(entries);
  stale.forEach(cacheNote);
  for (const [p, f] of c.meta.files || []) if (!state.files.has(p)) state.files.set(p, { lastModified: f[0], size: f[1] });
  for (const d of c.meta.dirs || []) state.dirs.add(d);
  return true;
}

/** This window watches the folder and builds the indexes. */
let leaderScanned = Promise.resolve();
async function onLeader(seed) {
  const vault = state.vault;
  let scanned;
  leaderScanned = new Promise((r) => (scanned = r));
  try { await scan(true); } finally { scanned(); }
  if (state.vault !== vault) return;
  state.ready.notes = true;
  if (seed && state.index.notes.size === 0) { await seedWelcome(); if (!state.current && state.index.notes.has('Welcome.md')) await openNote('Welcome.md', { noHistory: true }); }
  if (!IS_POPUP) setTimeout(purgeOldTrash, 5000);
  await buildKeyword();
  if (state.vault !== vault) return;
  saveIndexMeta();
  if (!IS_POPUP) loadSemantic();
}

/** Another window leads: use its cache now and its messages later. */
async function followerStart(known) {
  if (!known) { await scan(true); } // nothing cached yet: read what we need ourselves
  else state.coord.post({ type: 'hello' }); // the leader answers with 'reload' once the cache is current
  state.ready.notes = true;
  if (!IS_POPUP) { await buildKeyword(); loadSemantic(); }
}

/** Messages from other windows on the same folder. */
async function onPeerMessage(m) {
  if (!state.vault || !m) return;
  if (m.type === 'scan') { if (state.coord?.leader) scan(); return; }
  if (m.type === 'reload') { await reloadFromCache(); return; }
  if (m.type === 'hello') {
    // a new window: once our own first look at the folder is done, make sure the cache has it all
    if (!state.coord?.leader) return;
    await leaderScanned;
    flushCacheSoon.flush();
    await state.cache.flush();
    state.coord.post({ type: 'reload' });
    return;
  }
  if (m.type === 'changed') {
    const changed = [], removed = [];
    let dirs = false;
    applyingPeer = true;
    try {
      for (const n of m.notes || []) {
        if (n.text == null) {
          if (!state.files.has(n.path)) continue;
          state.files.delete(n.path);
          if (state.index.notes.has(n.path)) { state.index.delete(n.path); state.search.remove(n.path); }
          removed.push(n.path);
        } else {
          state.files.set(n.path, { lastModified: n.lm, size: n.size });
          if (!isNote(n.path)) { changed.push({ path: n.path }); continue; }
          if (state.index.text.get(n.path) === n.text) continue;
          if (state.current?.path === n.path && state.current.dirty) { changed.push({ path: n.path }); continue; }
          state.index.set(n.path, n.text);
          if (state.ready.keyword || state.search.kwIds.size) state.search.upsertKeyword(n.path);
          changed.push({ path: n.path });
        }
      }
      if (m.dirs) { state.dirs = new Set(m.dirs); dirs = true; }
    } finally { applyingPeer = false; }
    if (changed.length || removed.length || dirs) await afterChanges(changed, removed);
    if (m.codes?.length && state.embedder) {
      const recs = await state.cache.getDerived(m.codes);
      for (const [p, r] of recs) state.search.importCodes(p, r);
    }
  }
}

/** Another window changed many notes at once: take them from the cache. */
async function reloadFromCache() {
  const c = await state.cache.load();
  if (!c) return;
  const changed = [], removed = [];
  const have = new Set();
  applyingPeer = true;
  try {
    for (const [p, r] of c.notes) {
      if (r?.text == null) continue;
      have.add(p);
      state.files.set(p, { lastModified: r.lm, size: r.size });
      if (state.index.text.get(p) === r.text || (state.current?.path === p && state.current.dirty)) continue;
      state.index.set(p, r.text, r.parsed?.v === PARSE_VERSION ? r.parsed : null);
      if (state.search.kwIds.size) state.search.upsertKeyword(p);
      changed.push({ path: p });
    }
    for (const p of [...state.index.notes.keys()]) if (!have.has(p)) { state.index.delete(p); state.search.remove(p); state.files.delete(p); removed.push(p); }
    for (const d of c.meta.dirs || []) state.dirs.add(d);
  } finally { applyingPeer = false; }
  if (changed.length || removed.length) await afterChanges(changed, removed);
}

/** Save the keyword index and folder list to the cache (the leader, now and then). */
const saveIndexMeta = debounce(async () => {
  if (!state.vault || !state.coord?.leader || !state.ready.keyword) return;
  await pause();
  const files = [...state.files].filter(([p]) => !isNote(p)).map(([p, f]) => [p, [f.lastModified, f.size]]);
  await state.cache.putMeta({ dirs: [...state.dirs], files });
  await pause();
  await state.cache.putKeyword(state.search.exportKeyword(), pause);
}, 30000);

async function loadSettings() {
  const f = await state.vault.readMeta('settings.json');
  if (f) try { Object.assign(state.settings, JSON.parse(await f.text())); } catch { /* ignore */ }
}
/** Save one setting, merged into the latest shared settings file. */
const saveSetting = (key, value) => state.vault.updateMeta('settings.json', (t) => { let d = {}; try { d = JSON.parse(t || '{}'); } catch { /* corrupt */ } d[key] = value; return JSON.stringify(d, null, 2); });

/**
 * Read the vault, updating the index for changed files. Calls made while a scan is running
 * share the next one, so a burst of changes doesn't list a big folder many times over.
 */
let scanRunning = null, scanQueued = null;
function scan(initial = false) {
  if (!scanQueued) {
    const before = scanRunning || Promise.resolve();
    scanQueued = before.catch(() => {}).then(() => {
      scanQueued = null;
      scanRunning = doScan(initial).finally(() => { scanRunning = null; });
      return scanRunning;
    });
  }
  return scanQueued;
}
let lastScanMs = 0, lastScanAt = 0;
async function doScan(initial) {
  const vault = state.vault;
  const t0 = performance.now();
  const job = initial ? work.start('Checking the folder for changes') : null;
  inScan++;
  try {
    const list = await vault.list();
    if (state.vault !== vault) return { changed: [], removed: [] };
    const seen = new Set();
    const changed = [];
    const dirs = new Set(list.filter((e) => e.kind === 'dir' && !vault.recentlyGone?.(e.path)).map((e) => e.path));
    const dirsChanged = dirs.size !== state.dirs.size || [...dirs].some((d) => !state.dirs.has(d));
    state.dirs = dirs;
    const otherFiles = [];
    for (const e of list) {
      if (vault.recentlyGone?.(e.path)) continue; // a slow listing still shows what we just moved
      if (e.kind !== 'file') continue;
      seen.add(e.path);
      const prev = state.files.get(e.path);
      state.files.set(e.path, { lastModified: e.lastModified, size: e.size });
      const differs = !prev || prev.lastModified !== e.lastModified || prev.size !== e.size;
      if (isNote(e.path) && (differs || !state.index.notes.has(e.path))) changed.push(e);
      else if (differs) otherFiles.push(e);
    }
    const removed = [...state.files.keys()].filter((p) => !seen.has(p));
    for (const p of removed) { state.files.delete(p); state.index.delete(p); state.search.remove(p); }
    // read changed notes in parallel batches, the open note's folder first
    const here = dirOf(state.current?.path || '');
    if (changed.length > 32) changed.sort((a, b) => (dirOf(a.path) === here ? 0 : 1) - (dirOf(b.path) === here ? 0 : 1));
    const read = changed.length > 50 ? work.start('Reading notes', changed.length) : null;
    const slice = slicer();
    const applied = [];
    try {
      for (let i = 0; i < changed.length; i += 32) {
        const batch = changed.slice(i, i + 32);
        const texts = await Promise.all(batch.map((e) => e.handle.getFile().then((f) => f.text()).catch(() => null)));
        if (state.vault !== vault) return { changed: [], removed: [] };
        batch.forEach((e, j) => {
          if (texts[j] == null) return;
          if (state.current?.path === e.path && state.current.dirty) { applied.push(e); return; } // don't clobber unsaved edits
          if (vault.isStale?.(e.path, texts[j])) return; // a slow file system showing an older version of ours
          if (state.index.text.get(e.path) === texts[j]) { cacheNote(e.path); return; } // only the time changed
          state.index.set(e.path, texts[j]);
          if (state.ready.keyword) state.search.upsertKeyword(e.path);
          applied.push(e);
        });
        read?.set(Math.min(i + 32, changed.length));
        if (changed.length > 32) await slice();
      }
    } finally { read?.end(); }
    lastScanMs = performance.now() - t0; lastScanAt = Date.now();
    if (initial) state.perf.scan = lastScanMs;
    const all = applied.concat(otherFiles);
    if (all.length || removed.length || dirsChanged) {
      broadcast(all.map((e) => e.path), removed, dirsChanged);
      await afterChanges(all, removed, initial);
    }
    refreshVocab();
    setStatus(`${state.index.notes.size.toLocaleString()} notes`);
    return { changed: applied, removed };
  } finally { job?.end(); inScan--; }
}

/** Update the screen after notes changed on disk (found by a scan, or sent by another window). */
async function afterChanges(changed, removed, initial = false) {
  renderTree(); renderTags();
  if (state.miller.on) renderColumns();
  const cur = state.current;
  if (cur && removed.includes(cur.path)) {
    if (cur.dirty) await saveNow(); // writeWithMerge keeps the unsaved text as a recovered copy
    else { toast(`“${stem(cur.path)}” was deleted or moved outside the app`); showEmpty(); }
  } else if (cur && changed.some((c) => c.path === cur.path)) {
    if (cur.dirty) saveNow(); // merges with the other version
    else {
      const text = state.index.text.get(cur.path);
      if (text != null && text !== cur.text && text !== cur.base) { cur.text = text; cur.base = text; cur.lastModified = state.files.get(cur.path)?.lastModified; loadDoc(text, { keepPlace: true }); if (!initial) showBanner('This note was just changed by someone else (or another app). Showing the latest version.', [], 6000); }
    }
  }
  if (!initial) renderInspector();
  if (state.ready.keyword) { queueEmbed(); saveIndexMeta(); }
  refreshVocab();
  embedCache = null; rich?.refreshEmbeds();
}

// ---- keeping the cache and other windows up to date
let applyingPeer = false;
const toCache = new Set();
/** Queue a note's current text and file details for the cache. */
function cacheNote(path) { toCache.add(path); flushCacheSoon(); }
const flushCacheSoon = debounce(() => {
  const c = state.cache;
  if (!c) return;
  for (const p of toCache) {
    const t = state.index.text.get(p);
    if (t == null) { c.dropNote(p); continue; }
    const f = state.files.get(p) || {};
    c.putNote(p, { lm: f.lastModified ?? null, size: f.size ?? null, h: state.index.hashOf(p), text: t, parsed: state.index.notes.get(p) });
  }
  toCache.clear();
}, 400);
/** Tell other windows which notes and files changed (texts included for small batches). */
function broadcast(paths, removed = [], dirsChanged = false) {
  if (!state.coord || applyingPeer) return;
  const notes = [];
  for (const p of removed) notes.push({ path: p, text: null });
  for (const p of paths) { const f = state.files.get(p) || {}; notes.push({ path: p, text: isNote(p) ? state.index.text.get(p) ?? null : '', lm: f.lastModified, size: f.size }); }
  if (notes.length > 400) { state.cache.flush().then(() => state.coord?.post({ type: 'reload' })); return; }
  if (notes.length || dirsChanged) state.coord.post({ type: 'changed', notes, dirs: dirsChanged ? [...state.dirs] : null });
}

async function seedWelcome() {
  const files = {
    'Welcome.md': `---\ntags: [guide]\naliases: [Start here]\n---\nThis is a **plain Markdown** knowledge base. Every note is a \`.md\` file in the folder you opened, so you can use it with any other tool too.\n\n## Try these\n\n- [ ] Press **Ctrl+P** and type *Linking* to jump to a note\n- [ ] Open [[Linking and mentions]] to see automatic cross-links\n- [ ] Search by meaning: press **Ctrl+Shift+F**, choose *Meaning*, and type “how do I connect ideas”\n- [ ] Paste a web page into a note: it becomes clean Markdown\n- [ ] Import web pages or Word documents from **Import** at the bottom left\n\n> [!tip] Keyboard first\n> Press **F1** for every shortcut.\n\n#guide #getting-started\n`,
    'Linking and mentions.md': `---\ntags: [guide]\n---\nType \`[[\` to link to another note, like [[Welcome]].\n\nYou don't even have to: whenever a note's title or alias appears in your text, such as Tags and search, it is underlined automatically. Ctrl+click it to open that note. Press **Alt+Enter** on an underlined mention to turn it into a real link.\n\nThe **Links** panel on the right shows backlinks and *unlinked mentions*, with one-click linking.\n`,
    'Tags and search.md': `---\ntags: [guide, search]\n---\nAdd tags with \`#hashtags\` in the text or a \`tags:\` list in the front matter. Browse them in the **Tags** tab.\n\nSearch has three modes:\n\n| Mode | Finds |\n| --- | --- |\n| Smart | Keywords and meaning together |\n| Exact | Words, with typo tolerance |\n| Meaning | Related ideas even with different wording |\n\nThe semantic model runs entirely on this computer. The **Related** panel uses it to suggest notes similar to the one you're reading.\n`,
  };
  for (const [p, t] of Object.entries(files)) await state.vault.write(p, t);
  await scan();
}

// ---------------------------------------------------------------- search indexes (background)
/** Build the keyword index: from the cache if it has one, then only notes that changed. */
async function buildKeyword() {
  const vault = state.vault;
  if (!state.search.kwIds.size || !state.ready.keyword) {
    const kw = await state.cache.loadKeyword(pause);
    if (state.vault !== vault) return;
    if (kw) { await pause(); await state.search.importKeyword(kw); }
    if (state.vault !== vault) return;
  }
  for (const p of [...state.search.kwIds.keys()]) if (!state.index.notes.has(p)) state.search.remove(p);
  let todo, total = 0;
  while ((todo = [...state.index.notes.keys()].filter((p) => state.search.needsKeyword(p))).length) {
    total += todo.length;
    const job = todo.length > 50 ? work.start('Indexing words', todo.length) : null;
    const slice = slicer();
    try {
      for (let i = 0; i < todo.length; i++) {
        if (state.index.notes.has(todo[i])) state.search.upsertKeyword(todo[i]);
        if (i % 20 === 0) job?.set(i);
        if (await slice() && state.vault !== vault) return;
      }
    } finally { job?.end(); }
  }
  state.ready.keyword = true;
  state.perf.keyword = performance.now() - state.perf.t0;
  if (total) saveIndexMeta.flush();
  if ($('#pane-search')?.classList.contains('on')) runSearch();
}

let embedTimer = null;
async function loadSemantic() {
  const vault = state.vault;
  const job = work.start('Loading the search models');
  try {
    await pause();
    if (!state.embedder) state.embedder = new Embedder(await embedded('sak-model'));
    await pause();
    if (!state.sparse) state.sparse = new SparseEncoder(await embedded('sak-sparse'), state.embedder);
    if (state.vault !== vault) return;
    state.search.setEmbedder(state.embedder);
    state.search.setSparse(state.sparse);
    // codes made earlier on this computer
    const derived = await state.cache.loadDerived(pause);
    let slice = slicer();
    for (const [p, r] of derived) { if (state.index.notes.has(p)) state.search.importCodes(p, r); await slice(); }
    // vectors from the folder's shared file, for notes this computer hasn't done yet
    const missing = [...state.index.notes.keys()].filter((p) => !state.search.vec.has(p)).length;
    if (missing > 20) {
      const cache = (await readUserMeta('semantic')) || (await readAllUserMeta('semantic')).sort((a, b) => b.file.lastModified - a.file.lastModified)[0]?.file || (await state.vault.readMeta('semantic.json'));
      if (cache) { await pause(); state.search.load(await cache.text()); state.search.dirty = false; }
    }
    state.search.prune();
  } catch (e) {
    console.error(e);
    setStatus('Semantic search unavailable');
    return;
  } finally { job.end(); }
  if (state.vault !== vault) return;
  state.search.onDerived = (p) => { derivedOut.add(p); flushDerivedSoon(); };
  if (state.coord?.leader) await embedAll();
  else { state.ready.semantic = true; document.body.dataset.ready = 'semantic'; renderRelated(); }
}
const derivedOut = new Set();
const flushDerivedSoon = debounce(() => {
  const paths = [...derivedOut];
  derivedOut.clear();
  for (const p of paths) if (state.index.notes.has(p)) state.cache.putDerived(p, state.search.exportCodes(p));
  state.cache.flush().then(() => { if (paths.length <= 400) state.coord?.post({ type: 'changed', notes: [], codes: paths }); });
}, 2000);

let embedding = null;
async function embedAll() {
  if (embedding) { embedding.again = true; return; }
  embedding = { again: false };
  const vault = state.vault;
  try {
    do {
      embedding.again = false;
      const firstRun = state.search.vec.size === 0;
      // the open note first, then notes linked from it, then the rest
      const cur = state.current?.path;
      const near = new Set(cur ? [cur, ...(state.index.notes.get(cur)?.links || []).map((l) => state.index.resolve(l.target, cur)).filter(Boolean)] : []);
      const paths = [...near, ...[...state.index.notes.keys()].filter((p) => !near.has(p))].filter((p) => state.search.needsCodes(p));
      const job = paths.length > 20 ? work.start('Indexing meaning', paths.length) : null;
      const fresh = [];
      const slice = slicer();
      try {
        for (let i = 0; i < paths.length; i++) {
          const p = paths[i];
          if (!state.index.notes.has(p)) continue;
          const isNew = !state.search.vec.has(p);
          if (state.search.upsertVector(p) && isNew && !firstRun) fresh.push(p);
          job?.set(i + 1);
          if (await slice() && state.vault !== vault) return;
        }
      } finally { job?.end(); }
      if (state.search.dirty) saveSemanticSoon();
      if (fresh.length) checkDuplicates(fresh);
    } while (embedding.again && state.vault === vault);
  } finally {
    const again = embedding.again;
    embedding = null;
    if (again && state.vault !== vault && state.coord?.leader) queueEmbed(); // another folder was opened meanwhile
  }
  state.ready.semantic = true;
  document.body.dataset.ready = 'semantic';
  state.perf.semantic = performance.now() - state.perf.t0;
  setStatus(`${state.index.notes.size.toLocaleString()} notes`);
  renderRelated();
  if ($('#pane-search').classList.contains('on')) runSearch();
}
function queueEmbed() { clearTimeout(embedTimer); embedTimer = setTimeout(() => state.embedder && state.coord?.leader && embedAll(), 1500); }
/** The folder's shared vectors file (.sak/semantic.<id>.json) is big: write it seldom, in the background. */
let semTimer = 0;
function saveSemanticSoon() {
  clearTimeout(semTimer);
  semTimer = setTimeout(saveSemantic, state.search.vec.size > 1500 ? 60000 : 2000);
}
async function saveSemantic() {
  clearTimeout(semTimer);
  await pause();
  if (!state.vault || !state.search?.dirty || !state.coord?.leader) return;
  state.search.dirty = false;
  await writeUserMeta('semantic', state.search.serialize());
}

/** The status bar: the note count, and a small spinner only while background work runs. */
function setStatus(msg, busy = false) {
  $('#st-index').textContent = msg;
  if (busy) { statusJob ||= work.start(msg); statusJob.set(0, 0, msg); } else { statusJob?.end(); statusJob = null; }
}
let statusJob = null;
work.onChange((jobs) => {
  const el = $('#st-work');
  if (!el) return;
  el.hidden = !jobs.length;
  document.body.dataset.busy = jobs.length ? '1' : '';
  if (!jobs.length) return;
  const j = jobs[0];
  const pct = j.total ? Math.min(1, j.done / j.total) : null;
  el.classList.toggle('spin', pct == null);
  el.style.setProperty('--p', pct == null ? 0.25 : pct);
  el.title = jobs.map((x) => x.label + (x.total ? ` · ${x.done.toLocaleString()} of ${x.total.toLocaleString()}` : '')).join('\n');
});

// ---------------------------------------------------------------- UI init
function initUi() {
  editor = createEditor($('#editor'), {
    getIndex: () => state.index,
    getPath: () => state.current?.path,
    getTags: () => state.index.tags(),
    onChange: onEditorChange,
    onOpenLink: (l, o) => openLink(l, o),
    onOpenPath: (p, o) => openPath(p, o),
    onPaste: handlePaste,
    onDropFiles: handleDropFiles,
    onEditLink: () => editLink(),
    onContextMenu: (e, info) => editorMenu(e, info),
    onFoldChange: (keys) => saveFolds(keys),
    getWriting: () => prefs.writing,
    checkWriting,
    getHeadings: (t) => headingsFor(t),
  });
  editor.setLineNumbers(!!prefs.lineNumbers);
  rich = createRichEditor($('#rich'), {
    getIndex: () => state.index,
    getPath: () => state.current?.path,
    onChange: (md) => onEditorChange((state.current?.fm || '') + md),
    onOpenLink: (l, o) => openLink(l, o),
    onOpenPath: (p, o) => openPath(p, o),
    onEditLink: () => editLink(),
    onContextMenu: (e, info) => editorMenu(e, info),
    onFoldChange: (keys) => saveFolds(keys),
    getWriting: () => prefs.writing,
    checkWriting,
    getHeadings: (t) => headingsFor(t),
    onTag: (t) => showTag(t),
    onPaste: handlePaste,
    onDropFiles: (files) => handleDropFiles(files),
    loadAsset: (src) => (state.current ? assetUrl(joinPath(dirOf(state.current.path), src)).then((u) => u || assetUrl(findAsset(src))) : Promise.resolve(null)),
    renderEmbed: (t, hd) => renderEmbed(t, hd),
    renderHtml: (raw) => sanitize(raw),
    renderFileEmbed: (t, hd) => (/\.pdf$/i.test(t) ? renderPdfEmbed(t, hd) : null),
    resolveValue: (ref) => resolveValue(ref),
    onOpenValue: (ref) => { const r = resolveValue(ref); if (r) openNote(r.path); },
    getEmbeds: () => embedCatalogAll(),
    onSelection: () => syncFormatBar(),
  });
  initFormatBar();
  initHelp();
  initPdf();
  $('#pins-head').onclick = () => { setPref('pinsOpen', !prefs.pinsOpen); renderPins(); };

  // side tabs
  $$('#side-tabs button').forEach((b) => (b.onclick = () => sideTab(b.dataset.tab)));
  $$('#insp-tabs button').forEach((b) => (b.onclick = () => inspTab(b.dataset.tab)));
  $$('#mode-toggle button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $$('#search-modes button').forEach((b) => (b.onclick = () => { state.searchMode = b.dataset.mode; $$('#search-modes button').forEach((x) => x.classList.toggle('on', x === b)); runSearch(); }));
  setMode(state.mode);

  $('#btn-new').onclick = () => newNote();
  $('#empty-new').onclick = () => newNote();
  $('#btn-import').onclick = openImport;
  $('#btn-graph').onclick = openGraph;
  $('#btn-help').onclick = () => $('#help-dialog').showModal();
  $('#btn-palette').onclick = () => openPalette('>');
  $('#btn-settings').onclick = () => openSettings();
  $('#btn-back').onclick = () => goBack();
  $('#btn-forward').onclick = () => goForward();
  $('#btn-columns').onclick = () => setColumns(!state.miller.on);
  $('#btn-find').onclick = () => openFind(false);
  updateNavButtons();
  setColumns(state.miller.on, true);
  $('#btn-toggle-side').onclick = () => $('#app').classList.remove('no-side');
  $('#btn-hide-side').onclick = () => $('#app').classList.add('no-side');
  $('#pane-edit').addEventListener('scroll', markOutlineSoon, { passive: true });
  $('#btn-hide-right').onclick = () => { $('#app').classList.add('no-insp', 'force-insp'); };
  $('#btn-toggle-right').onclick = () => { $('#app').classList.remove('no-insp'); $('#app').classList.add('force-insp'); };
  $('#vault-name').onclick = (e) => showMenu(e, [
    ['Open another folder…', async () => { try { await saveNow(); await openVault(await Vault.pick()); } catch (err) { if (err.name !== 'AbortError') toast(err.message, { bad: true }); } }],
    ['Use browser storage', async () => { await saveNow(); openVault(await Vault.browser(), true); }],
    null,
    ['Rescan folder', () => scan().then(() => toast('Folder rescanned'))],
    ['Rebuild semantic index', async () => { state.search.vec.clear(); state.search.dirty = true; await embedAll(); toast('Semantic index rebuilt'); }],
  ]);

  // search box
  const si = $('#search-input');
  si.addEventListener('input', debounce(() => { if (si.value.trim()) sideTab('search'); runSearch(); }, 120));
  si.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('#search-results .result'); first?.click(); }
    if (e.key === 'Escape') { endSearchSession(); si.value = ''; runSearch(); sideTab('files'); focusDoc(); }
    if (e.key === 'ArrowDown') { e.preventDefault(); $('#search-results .result')?.focus(); }
  });

  // title input renames the file
  const ti = $('#title-input');
  ti.addEventListener('keydown', (e) => { if (titleSuggKey(e)) return; if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); focusDoc(); } if (e.key === 'Escape') { ti.value = stem(state.current.path); focusDoc(); } });
  ti.addEventListener('change', () => renameCurrent(ti.value));
  ti.addEventListener('input', showTitleSugg);
  ti.addEventListener('blur', hideTitleSugg);
  $('#pane-edit').addEventListener('scroll', hideTitleSugg, { passive: true });
  window.addEventListener('resize', hideTitleSugg);


  // resizers
  makeResizer($('#resizer-left'), '--side-w', 1, 236, 520);
  makeResizer($('#resizer-right'), '--insp-w', -1, 220, 560);

  // shortcuts
  window.addEventListener('keydown', onKey, true);
  // Outside changes: the leading window looks every 20 s (less often if a look takes long, as on a
  // big network folder) and when a window regains focus; other windows hear about it from the leader.
  const look = () => { if (!state.vault || !state.ready.notes) return; if (state.coord?.leader) scan().catch(() => {}); else state.coord?.post({ type: 'scan' }); };
  window.addEventListener('focus', () => { if (Date.now() - lastScanAt > Math.max(3000, lastScanMs * 3)) look(); });
  setInterval(() => { if (document.visibilityState === 'visible' && Date.now() - lastScanAt > Math.max(20000, lastScanMs * 10)) look(); }, 5000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') saveNow().then(() => flushHistory()).then(() => saveSemantic()); });
  window.addEventListener('beforeunload', (e) => { if (state.current?.dirty) { saveNow(); e.preventDefault(); } });
  document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.menu')) closeMenus(); });
  // A second right-click while SAK's menu is open shows Edge's own menu instead
  let nativeNext = false;
  window.addEventListener('pointerdown', (e) => { nativeNext = e.button === 2 && !$('#ctx-menu').hidden && !e.target.closest('.menu'); }, true);
  window.addEventListener('contextmenu', (e) => { if (nativeNext) { nativeNext = false; closeMenus(); e.stopImmediatePropagation(); } }, true);
  window.addEventListener('blur', () => { saveNow(); closeMenus(); });
  window.addEventListener('resize', () => closeMenus());
  document.addEventListener('scroll', (e) => { if (!e.target.closest?.('.menu')) closeMenus(); }, { capture: true, passive: true });
  // mouse back/forward buttons
  window.addEventListener('mouseup', (e) => { if (e.button === 3) { e.preventDefault(); goBack(); } else if (e.button === 4) { e.preventDefault(); goForward(); } });
  // middle-click on note lists opens a popup window
  document.addEventListener('auxclick', (e) => {
    if (e.button !== 1) return;
    const it = e.target.closest('#tree .tree-item:not(.dir), .result[data-path], .link-card[data-path]');
    if (it?.dataset.path && isNote(it.dataset.path)) { e.preventDefault(); openPopup(it.dataset.path); }
  });
  document.addEventListener('mousedown', (e) => { if (e.button === 1 && e.target.closest('#tree, .results, .link-card, .rich, .cm-content, .col-preview')) e.preventDefault(); });

  initPalette();
  initImport();
  initHoverCards();
  initFind();
  initSettings();
  initRates();
  initLinkEditor();
  initGlobalReplace();
  initFixAll();
  if (IS_POPUP) { $('#app').classList.add('no-side', 'no-insp'); }
}

function makeResizer(el, cssVar, dir, min, max) {
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag'); $('#app').classList.add('resizing');
    const start = e.clientX, w0 = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar));
    const move = (ev) => document.documentElement.style.setProperty(cssVar, Math.max(min, Math.min(max, w0 + (ev.clientX - start) * dir)) + 'px');
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); el.classList.remove('drag'); $('#app').classList.remove('resizing'); localStorage.setItem('sak' + cssVar, getComputedStyle(document.documentElement).getPropertyValue(cssVar)); }, { once: true });
  });
  const saved = localStorage.getItem('sak' + cssVar);
  if (saved) document.documentElement.style.setProperty(cssVar, Math.max(min, Math.min(max, parseInt(saved) || min)) + 'px');
}

function sideTab(tab) {
  $$('#side-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $$('.side-body > .pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + tab));
  if (tab === 'search') runSearch();
}
/** Show the Info tab and put the cursor in one of its boxes. */
function focusInfo(sel) {
  $('#app').classList.remove('no-insp'); $('#app').classList.add('force-insp');
  inspTab('info');
  requestAnimationFrame(() => $('#insp-info ' + sel)?.focus());
}
function inspTab(tab) {
  $$('#insp-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $$('.insp-body > .pane').forEach((p) => p.classList.toggle('on', p.id === 'insp-' + tab));
  localStorage.setItem('sak.insp', tab);
  renderInspector();
}

function setMode(mode) {
  const prev = state.mode;
  const text = state.current && editor && rich ? docText() : null;
  state.mode = mode;
  syncBars();
  if (!IS_POPUP) localStorage.setItem('sak.mode', mode);
  $$('#mode-toggle button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('#editor').hidden = mode !== 'code';
  $('#rich').hidden = mode !== 'rich';
  if (text != null && prev !== mode) {
    loadDoc(text);
    setTimeout(focusDoc, 0);
    if ($('#find-bar') && !$('#find-bar').hidden) setTimeout(refreshFind, 0);
  }
}

// ---------------------------------------------------------------- help: section sidebar follows scrolling
function initHelp() {
  const body = $('#help-body'), links = $$('#help-nav a');
  const mark = () => {
    let cur = links[0];
    for (const a of links) { const sec = $(a.getAttribute('href')); if (sec && sec.offsetTop - body.offsetTop <= body.scrollTop + 40) cur = a; }
    links.forEach((a) => a.classList.toggle('on', a === cur));
  };
  for (const a of links) a.onclick = (e) => { e.preventDefault(); const sec = $(a.getAttribute('href')); body.scrollTo({ top: sec.offsetTop - body.offsetTop, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
  body.addEventListener('scroll', mark, { passive: true });
  $('#help-dialog').addEventListener('toggle', mark);
  mark();
}

// ---------------------------------------------------------------- keyboard
/** "Ctrl+Shift+K" for a key press (by physical key, so it works on any keyboard layout), or null for a lone modifier. */
const CODE_KEYS = { BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=', Backquote: '`', Space: 'Space' };
function comboOf(e) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return null;
  const m = /^Key([A-Z])$/.exec(e.code) || /^Digit(\d)$/.exec(e.code);
  const k = m ? m[1] : CODE_KEYS[e.code] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
  return [e.ctrlKey || e.metaKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', k].filter(Boolean).join('+');
}
/** Shortcuts for a command: yours (Settings › Shortcuts) or SAK's. */
function keysFor(id) {
  const mine = prefs.keys?.[id];
  if (mine !== undefined) return mine ? [mine] : [];
  return KEY_DEFAULTS[id] || [];
}
let keyMap = null;
function shortcutMap() {
  if (keyMap) return keyMap;
  keyMap = new Map();
  for (const [id] of COMMANDS) for (const k of keysFor(id)) if (!keyMap.has(k)) keyMap.set(k, id);
  return keyMap;
}
function setKey(id, combo) {
  const keys = { ...(prefs.keys || {}) };
  if (combo === undefined) delete keys[id]; else keys[id] = combo;
  // a key does one thing: take it off any other command
  if (combo) for (const [other] of COMMANDS) if (other !== id && keysFor(other).includes(combo)) keys[other] = keysFor(other).filter((k) => k !== combo)[0] || '';
  setPref('keys', keys);
  keyMap = null;
}
// when a shortcut only makes sense in some places
const inDialog = (e) => !!e.target.closest?.('dialog');
const KEY_WHEN = {
  find: (e) => (state.current || pdfPath) && !inDialog(e),
  replace: (e) => (state.current || pdfPath) && !inDialog(e),
  link: (e) => !e.target.closest?.('dialog, #link-editor'),
};
let recordingKey = false;
function onKey(e) {
  if (recordingKey) return;
  if (e.key === 'Escape' && following && !e.defaultPrevented && !document.querySelector('dialog[open], .menu:not([hidden])')) { e.preventDefault(); closeFollow(true); return; }
  const combo = comboOf(e);
  if (!combo) return;
  const id = shortcutMap().get(combo);
  if (!state.vault && id !== 'help') return;
  const stop = () => { e.preventDefault(); e.stopPropagation(); };
  if (e.key === 'Escape' && !$('#ctx-menu').hidden) { stop(); closeMenus(); return; }
  if (!id || (KEY_WHEN[id] && !KEY_WHEN[id](e))) return;
  stop();
  COMMANDS.find((c) => c[0] === id)[3]();
}
function cycleMode() { setMode(isRich() ? 'code' : 'rich'); }

// ---------------------------------------------------------------- tree
function buildTree() {
  const root = { name: '', path: '', dirs: new Map(), files: [] };
  const ensure = (p) => {
    let node = root;
    for (const seg of p.split('/').filter(Boolean)) {
      if (!node.dirs.has(seg)) node.dirs.set(seg, { name: seg, path: node.path ? node.path + '/' + seg : seg, dirs: new Map(), files: [] });
      node = node.dirs.get(seg);
    }
    return node;
  };
  for (const d of state.dirs) ensure(d);
  for (const p of state.files.keys()) ensure(dirOf(p)).files.push(p);
  return root;
}
/** "Folder/Folder.md": a note that stands for its folder. */
const isAttachDir = (name) => name.toLowerCase() === 'attachments' || name === state.settings.attachments;
function folderNotePath(dir) { if (!dir) return null; const p = joinPath(dir, baseName(dir) + '.md'); return state.index.notes.has(p) ? p : null; }
const isFolderNote = (p) => !!dirOf(p) && stem(p) === baseName(dirOf(p)) && /\.md$/i.test(p);
function countNotes(node) { let n = node.files.filter(isNote).length; for (const d of node.dirs.values()) n += countNotes(d); return n; }

function renderTree() {
  const tree = $('#tree');
  const scrollTop = tree.scrollTop;
  tree.replaceChildren();
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const render = (node, parent) => {
    const dirs = [...node.dirs.values()].filter((d) => !isAttachDir(d.name)).sort((a, b) => coll.compare(a.name, b.name));
    for (const d of dirs) {
      const open = state.openDirs.has(d.path);
      const fnote = folderNotePath(d.path);
      const item = h('div', { class: 'tree-item dir' + (open ? ' open' : '') + (fnote ? ' has-note' : '') + (fnote && state.current?.path === fnote ? ' active' : ''), draggable: 'true', tabindex: '-1', title: fnote ? `${d.path} · click to open its note` : null, dataset: { path: d.path, dir: '1', note: fnote || null }, html: ICON.chev + (fnote ? ICON.dirNote : ICON.dir) + `<span class="name">${esc(d.name)}</span><span class="count">${countNotes(d) || ''}</span>` });
      const kids = h('div', { class: 'tree-children' + (open ? '' : ' closed') });
      parent.append(item, kids);
      if (open) render(d, kids);
      else item._lazy = () => render(d, kids);
    }
    const files = node.files.filter((p) => !(isFolderNote(p) && state.index.notes.has(p))).sort((a, b) => coll.compare(baseName(a), baseName(b)));
    for (const p of files) {
      const note = isNote(p);
      const icon = note ? ICON.note : /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p) ? ICON.img : ICON.file;
      const label = note ? stem(p) : baseName(p);
      parent.append(h('div', { class: 'tree-item' + (note ? '' : ' asset') + (state.current?.path === p ? ' active' : ''), draggable: 'true', tabindex: '-1', title: p, dataset: { path: p }, html: `<span style="width:14px;flex:none"></span>${icon}<span class="name">${esc(label)}</span>` }));
    }
  };
  render(buildTree(), tree);
  tree.scrollTop = scrollTop;
  renderPins();
  if (!tree._wired) wireTree(tree);
}

function wireTree(tree) {
  tree._wired = true;
  tree.addEventListener('click', (e) => {
    const it = e.target.closest('.tree-item');
    if (!it || it.querySelector('input.rename')) return;
    const p = it.dataset.path;
    if (it.dataset.dir) {
      const toggle = (open) => {
        const kids = it.nextElementSibling;
        it.classList.toggle('open', open);
        kids.classList.toggle('closed', !open);
        if (open && it._lazy) { it._lazy(); it._lazy = null; }
        open ? state.openDirs.add(p) : state.openDirs.delete(p);
        localStorage.setItem('sak.openDirs', JSON.stringify([...state.openDirs]));
      };
      // a folder with a folder note: the name opens the note, the chevron folds
      it.focus({ preventScroll: true });
      if (it.dataset.note && !e.target.closest('.chev')) { if (!it.classList.contains('open')) toggle(true); openNote(it.dataset.note, { keepFocus: true }); return; }
      toggle(!it.classList.contains('open'));
    } else if (isNote(p)) { it.focus({ preventScroll: true }); openNote(p, { keepFocus: true }); }
    else openAsset(p);
  });
  // keyboard, like the Finder: Enter renames, arrows move, Space opens, Escape goes back to the note
  tree.addEventListener('keydown', (e) => {
    const it = e.target.closest?.('.tree-item');
    if (!it || e.target.tagName === 'INPUT' || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = [...tree.querySelectorAll('.tree-item')].filter((x) => x.offsetParent);
    const i = all.indexOf(it);
    const go = (x) => { if (x) { e.preventDefault(); x.focus(); x.scrollIntoView({ block: 'nearest' }); } };
    if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); inlineRename(it); }
    else if (e.key === 'ArrowDown') go(all[i + 1]);
    else if (e.key === 'ArrowUp') go(all[i - 1]);
    else if (e.key === 'Home') go(all[0]);
    else if (e.key === 'End') go(all[all.length - 1]);
    else if (e.key === 'ArrowRight' && it.dataset.dir) { e.preventDefault(); if (!it.classList.contains('open')) it.querySelector('.chev')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); else go(all[i + 1]); }
    else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (it.dataset.dir && it.classList.contains('open')) it.querySelector('.chev')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      else go(it.parentElement.closest('.tree-children')?.previousElementSibling);
    }
    else if (e.key === ' ') { e.preventDefault(); it.click(); it.focus(); }
    else if (e.key === 'Escape') { e.preventDefault(); focusDoc(); }
  });
  tree.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const it = e.target.closest('.tree-item');
    const p = it?.dataset.path || '';
    const isDir = !it || !!it.dataset.dir;
    const folder = isDir ? p : dirOf(p);
    const items = [
      ['New note', () => newNote(folder)],
      ['New folder', () => newFolder(folder)],
      ['Import into here…', () => openImport(folder)],
    ];
    if (it && isDir && it.dataset.note) items.push(null, ['Open folder note', () => openNote(it.dataset.note)], ['Open in a window', () => openPopup(it.dataset.note)], ['Unlink folder note…', () => unlinkFolderNote(it)], ['Delete folder note', () => del(it.dataset.note, false)]);
    else if (it && isDir) items.push(null, ['Add folder note', () => addFolderNote(p)]);
    if (it && !isDir && isNote(p)) items.push(null, [state.pins.includes(p) ? 'Unpin' : 'Pin', () => togglePin(p)], ['Open in a window', () => openPopup(p)], ['Page history…', () => openPageHistory(p)], ['Turn into a folder note', () => makeFolderNote(p)]);
    if (it) items.push(null, ['Rename', () => inlineRename(it)], ['Duplicate', () => duplicate(p)], [isDir ? 'Delete folder' : 'Delete', () => del(p, isDir), 'danger']);
    if (!it) items.push(null, ['Trash…', () => openTrash()]);
    else if (isDir) items.push(null, ['Trash…', () => openTrash()]);
    showMenu(e, items);
  });
  // drag & drop moves
  tree.addEventListener('dragstart', (e) => { const it = e.target.closest('.tree-item'); if (it) { e.dataTransfer.setData('text/x-sak-path', it.dataset.path); e.dataTransfer.effectAllowed = 'move'; } });
  tree.addEventListener('dragover', (e) => {
    if (![...e.dataTransfer.types].includes('text/x-sak-path') && !e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    $$('.drop-target', tree).forEach((x) => x.classList.remove('drop-target'));
    const it = e.target.closest('.tree-item');
    const dirItem = it?.dataset.dir ? it : it ? null : null;
    (dirItem || tree).classList.add('drop-target');
  });
  tree.addEventListener('dragleave', (e) => { if (!tree.contains(e.relatedTarget)) $$('.drop-target').forEach((x) => x.classList.remove('drop-target')); });
  tree.addEventListener('drop', async (e) => {
    e.preventDefault();
    $$('.drop-target').forEach((x) => x.classList.remove('drop-target'));
    const it = e.target.closest('.tree-item');
    const destDir = it ? (it.dataset.dir ? it.dataset.path : dirOf(it.dataset.path)) : '';
    const src = e.dataTransfer.getData('text/x-sak-path');
    if (src) {
      if (destDir === src || destDir.startsWith(src + '/')) return;
      await movePath(src, joinPath(destDir, baseName(src)));
    } else if (e.dataTransfer.items?.length) {
      const entries = await collectDropped(e.dataTransfer);
      openImport(destDir, entries);
    }
  });
}

/** Show a folder's hidden note as a normal file being renamed; renaming it makes it an ordinary note. */
function unlinkFolderNote(dirItem) {
  const note = dirItem.dataset.note;
  const kids = dirItem.nextElementSibling;
  if (!dirItem.classList.contains('open')) {
    dirItem.classList.add('open');
    if (dirItem._lazy) { dirItem._lazy(); dirItem._lazy = null; }
    state.openDirs.add(dirItem.dataset.path);
  }
  const item = h('div', { class: 'tree-item unlinking', title: note, dataset: { path: note }, html: `<span style="width:14px;flex:none"></span>${ICON.note}<span class="name">${esc(stem(note))}</span>` });
  kids.classList.remove('closed');
  kids.prepend(item);
  item.scrollIntoView({ block: 'nearest' });
  inlineRename(item, {
    unchanged: () => {
      toast(`“${stem(note)}.md” is this folder’s note because it has the same name as the folder: clicking “${baseName(dirOf(note))}” opens it, and renaming one renames the other. Give it a different name to make it an ordinary note.`, { ms: 12000 });
      renderTree();
    },
  });
}
function inlineRename(item, { unchanged } = {}) {
  const p = item.dataset.path;
  const nameEl = item.querySelector('.name');
  const isDir = !!item.dataset.dir;
  const input = h('input', { class: 'rename', value: isDir ? baseName(p) : isNote(p) ? stem(p) : baseName(p) });
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (ok) => {
    if (done) return; done = true;
    const v = input.value.trim();
    input.disabled = true;
    try {
      if (ok && v && v !== (isNote(p) ? stem(p) : baseName(p))) {
        if (isDir) await renameFolder(p, safeName(v));
        else await movePath(p, joinPath(dirOf(p), safeName(v) + (isNote(p) ? '.' + extOf(p) : '')));
      } else if (ok && unchanged) unchanged();
    } catch (e) { toast(`Couldn’t rename: ${e.message || e.name}`, { bad: true }); }
    const hadFocus = document.activeElement === input || !document.activeElement || document.activeElement === document.body;
    if (input.isConnected) renderTree();
    // keep the keyboard in Files, on the renamed item
    if (hadFocus) { const np = ok && v ? (isDir ? joinPath(dirOf(p), safeName(v)) : joinPath(dirOf(p), safeName(v) + (isNote(p) ? '.' + extOf(p) : ''))) : p; ($$('#tree .tree-item').find((x) => x.dataset.path === np) || $$('#tree .tree-item').find((x) => x.dataset.path === p))?.focus(); }
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
  input.onblur = () => finish(!unchanged);
}

/**
 * Context menu. Items: [label, fn, cls] or {label, run, key, danger, disabled, sub: [...]}, null = separator.
 * Opened at the pointer, or under the clicked element.
 */
function showMenu(e, items) {
  e.preventDefault?.();
  e.stopPropagation?.();
  closeMenus();
  const m = $('#ctx-menu');
  buildMenu(m, items);
  m.hidden = false;
  const r = e.currentTarget?.getBoundingClientRect?.();
  const x = e.clientX || r?.left || 0, y = e.clientY || r?.bottom || 0;
  placeMenu(m, x, y);
  m.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
}
function placeMenu(m, x, y) {
  m.style.left = Math.max(4, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
  m.style.top = Math.max(4, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
}
function closeSubsOf(m) { for (const x of m.querySelectorAll(':scope > button')) if (x._sub) { closeSubsOf(x._sub); x._sub.remove(); x._sub = null; x.classList.remove('open'); } }
function closeMenus() { $('#ctx-menu').hidden = true; $$('.menu.sub').forEach((x) => x.remove()); }
// Is the pointer heading for the open submenu? (the "safe triangle": from where it was a
// moment ago to the submenu's near corners). Moving diagonally across other items then
// doesn't close the submenu.
function aimingAtSub(m) {
  const open = [...m.querySelectorAll(':scope > button')].find((x) => x._sub?.isConnected);
  const p0 = m._prev, p1 = m._cur;
  if (!open || !p0 || !p1) return false;
  const r = open._sub.getBoundingClientRect();
  const ex = r.left >= open.getBoundingClientRect().left ? r.left : r.right;
  const a = { x: ex, y: r.top - 8 }, c = { x: ex, y: r.bottom + 8 };
  const side = (p, q, s) => (q.x - p.x) * (s.y - p.y) - (q.y - p.y) * (s.x - p.x);
  const d1 = side(p0, a, p1), d2 = side(a, c, p1), d3 = side(c, p0, p1);
  return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
}
function buildMenu(m, items) {
  const norm = (it) => (Array.isArray(it) ? { label: it[0], run: it[1], danger: it[2] === 'danger' } : it);
  const list = items.filter((it, i, a) => it || (i > 0 && a[i - 1] && i < a.length - 1)).map((it) => (it ? norm(it) : null)).filter((it) => it === null || !it.hidden);
  // hovering an item waits a moment while the pointer is on its way to an open submenu
  const hover = (fn) => {
    clearTimeout(m._aimTimer);
    if (!aimingAtSub(m)) return fn();
    m._pending = fn;
    m._aimTimer = setTimeout(() => { m._pending = null; fn(); }, 280);
  };
  m.onpointermove = (e) => {
    const now = { x: e.clientX, y: e.clientY, t: e.timeStamp };
    // compare with a point ~40 ms back, so tiny jitters don't count as direction
    if (!m._cur || now.t - (m._anchorT || 0) > 40) { m._prev = m._cur; m._anchorT = now.t; }
    m._cur = now;
    if (m._pending && !aimingAtSub(m)) { clearTimeout(m._aimTimer); const f = m._pending; m._pending = null; f(); }
  };
  m.replaceChildren(...list.map((it) => {
    if (!it) return h('hr');
    const b = h('button', { class: (it.danger ? 'danger' : '') + (it.sub ? ' has-sub' : ''), disabled: it.disabled || null, type: 'button', 'aria-haspopup': it.sub ? 'menu' : null }, h('span', { class: 'ml' }, it.label), it.key ? h('kbd', {}, it.key) : null, it.sub ? h('span', { class: 'sub-arrow', html: '<svg viewBox="0 0 20 20"><path d="M8 5l5 5-5 5"/></svg>' }) : null);
    b.addEventListener('mousedown', (ev) => ev.preventDefault()); // keep the editor's selection
    const focus = () => b.focus({ preventScroll: true }); // hover and keyboard share one highlight
    if (it.sub) {
      const open = () => {
        if (b._sub?.isConnected) return;
        closeSubsOf(m);
        const sm = h('div', { class: 'menu sub', role: 'menu' });
        buildMenu(sm, it.sub);
        sm._parent = b;
        // reaching the submenu settles it
        sm.addEventListener('pointerenter', () => { clearTimeout(m._aimTimer); m._pending = null; b.classList.add('open'); });
        document.body.append(sm);
        const r = b.getBoundingClientRect();
        const left = r.right + sm.offsetWidth + 4 > innerWidth ? r.left - sm.offsetWidth - 2 : r.right + 2;
        placeMenu(sm, left, r.top - 5);
        b._sub = sm;
        b.classList.add('open');
      };
      b.addEventListener('mouseenter', () => hover(() => { focus(); open(); }));
      b.addEventListener('click', open);
      b.addEventListener('keydown', (ev) => { if (ev.key === 'ArrowRight' || ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); open(); b._sub.querySelector('button:not(:disabled)')?.focus(); } });
    } else {
      b.addEventListener('mouseenter', () => hover(() => { closeSubsOf(m); if (!b.disabled) focus(); }));
      b.addEventListener('click', () => { closeMenus(); it.run?.(); });
    }
    return b;
  }));
  let typed = '', typedAt = 0;
  m.onkeydown = (ev) => {
    const bs = [...m.querySelectorAll(':scope > button:not(:disabled)')];
    const i = bs.indexOf(document.activeElement);
    const go = (b) => { ev.preventDefault(); ev.stopPropagation(); b?.focus(); };
    if (ev.key === 'ArrowDown') go(bs[(i + 1) % bs.length]);
    else if (ev.key === 'ArrowUp') go(bs[(i - 1 + bs.length) % bs.length]);
    else if (ev.key === 'Home' || ev.key === 'PageUp') go(bs[0]);
    else if (ev.key === 'End' || ev.key === 'PageDown') go(bs[bs.length - 1]);
    else if ((ev.key === 'ArrowLeft' || (ev.key === 'Escape' && m._parent)) && m.classList.contains('sub')) { const p = m._parent; go(p); m.remove(); if (p) { p._sub = null; p.classList.remove('open'); } }
    else if (ev.key === 'Escape') { ev.preventDefault(); closeMenus(); focusDoc(); }
    else if (ev.key === 'Tab') { ev.preventDefault(); go(bs[(i + (ev.shiftKey ? -1 : 1) + bs.length) % bs.length]); }
    else if (ev.key.length === 1 && /\S/.test(ev.key) && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      // type-ahead: jump to the next item starting with the letters typed
      typed = ev.timeStamp - typedAt > 700 ? ev.key.toLowerCase() : typed + ev.key.toLowerCase();
      typedAt = ev.timeStamp;
      const order = [...bs.slice(i + (typed.length === 1 ? 1 : 0)), ...bs.slice(0, i + (typed.length === 1 ? 1 : 0))];
      const hit = order.find((b) => b.querySelector('.ml').textContent.trim().toLowerCase().startsWith(typed));
      if (hit) go(hit);
    }
  };
}

async function openAsset(p, opts) {
  if (/\.pdf$/i.test(p)) return openPdf(p, opts);
  const url = await assetUrl(p);
  if (url) window.open(url, '_blank');
}

// ---------------------------------------------------------------- inline PDFs
let pdfApi = null, pdfPath = null, pdfMatches = { current: 0, total: 0 };
async function openPdf(p, { page, find } = {}) {
  const view = $('#pdf-view');
  closePdf();
  pdfPath = p;
  view.hidden = false;
  if (!$('#find-bar').hidden) { syncFindPlaceholder(); updateFind(false); }
  $('#pdf-name').textContent = baseName(p);
  $('#pdf-name').title = p;
  $('#pdf-page').textContent = '';
  $('#crumbs').replaceChildren(h('span', { class: 'cur' }, p));
  try {
    const bytes = new Uint8Array(await (await state.vault.readFile(p)).arrayBuffer());
    const { createPdfViewer } = await import('./pdfview.js');
    if (pdfPath !== p) return;
    pdfApi = await createPdfViewer($('#pdf-scroll'), bytes, {
      onFind: (m) => { pdfMatches = m; if (findInPdf()) updateFindCount(); },
      onPage: (n, total) => { $('#pdf-page').textContent = `Page ${n} of ${total}`; },
    });
    $('#pdf-page').textContent = `Page 1 of ${pdfApi.pages}`;
    if (page) setTimeout(() => pdfApi?.goTo(page), 200);
    if (find) { openFind(false); $('#find-q').value = find; updateFind(true); } else if (!$('#find-bar').hidden) updateFind(true);
    else $('#pdf-scroll').focus();
  } catch (e) {
    console.error(e);
    $('#pdf-scroll').replaceChildren(h('div', { class: 'hint' }, `Couldn’t show this PDF: ${e.message || e}`));
  }
}
function closePdf() {
  pdfApi?.destroy();
  pdfApi = null;
  if (!pdfPath) return;
  pdfPath = null;
  pdfMatches = { current: 0, total: 0 };
  $('#pdf-view').hidden = true;
  $('#find-bar').classList.remove('pdf');
  // the find bar carries on in the note underneath, if there is one
  if (!$('#find-bar').hidden) { if (state.current) { syncFindPlaceholder(); updateFind(false); } else $('#find-bar').hidden = true; }
  renderCrumbs();
}
function initPdf() {
  $('#pdf-in').onclick = () => pdfApi?.zoom(1);
  $('#pdf-out').onclick = () => pdfApi?.zoom(-1);
  $('#pdf-fit').onclick = () => pdfApi?.zoom('width');
  $('#pdf-close').onclick = () => closePdf();
  $('#pdf-edge').onclick = async () => { const u = pdfPath && await assetUrl(pdfPath); if (u) window.open(u, '_blank'); };
  $('#pdf-view').addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); pdfApi?.zoom(1); }
    else if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); pdfApi?.zoom(-1); }
    else if (e.key === 'Escape' && (e.target === document.body || e.target.id === 'pdf-scroll')) closePdf();
  }, true);
}
/** ![[file.pdf]] in a note: a card with the first page; click opens the PDF here. */
function renderPdfEmbed(target, hash) {
  const p = joinPath(dirOf(state.current?.path || ''), target);
  const page = Number(/page=(\d+)/.exec(hash || '')?.[1]) || null;
  const card = h('div', { class: 'pdf-embed', title: `Open ${baseName(target)}`, contenteditable: 'false' }, h('div', { class: 'pe-ph' }, 'PDF'), h('div', {}, h('div', { class: 'pe-t' }, baseName(target)), h('div', { class: 'pe-s' }, state.files.has(p) ? 'Click to open it here' : 'File not found')));
  card.addEventListener('mousedown', (e) => { if (e.button === 0) { e.preventDefault(); if (state.files.has(p)) openPdf(p, { page }); } });
  if (state.files.has(p)) (async () => {
    try {
      const { pdfThumbnail } = await import('./pdfview.js');
      const t = await pdfThumbnail(new Uint8Array(await (await state.vault.readFile(p)).arrayBuffer()), 84);
      card.firstChild.replaceWith(h('img', { src: t.url, alt: '' }));
      card.querySelector('.pe-s').textContent = `${t.pages} page${t.pages === 1 ? '' : 's'}${page ? ` · opens at page ${page}` : ''} · click to open`;
    } catch { /* leave the placeholder */ }
  })();
  return card;
}

// ---------------------------------------------------------------- notes: open / save
function showEmpty() {
  openSeq++;
  state.current = null;
  $('#note-banner').replaceChildren();
  $('#doc').hidden = true;
  $('#empty-state').hidden = false;
  syncBars();
  renderHome();
  hideBanner();
  $('#crumbs').replaceChildren();
  $('#save-state').textContent = '';
  $('#st-words').textContent = '';
  $('#st-links').textContent = '';
  renderInspector();
  $$('.tree-item.active').forEach((x) => x.classList.remove('active'));
}

/** Open a note. Background indexing waits until it is on screen. */
function openNote(path, opts) { return foreground(() => openNoteNow(path, opts)); }
let openSeq = 0;
async function openNoteNow(path, { heading, offset, noHistory, focusTitle, column, highlight, keepFocus, quiet } = {}) {
  closePdf();
  if (!path) return;
  closeFollow();
  // In column view, opening a note from anywhere but a column starts the columns over
  if (state.miller.on && !column) { state.miller.cols = [{ type: 'note', path }]; state.miller.active = 0; }
  if (state.current?.path === path) { openSeq++; if (state.miller.on) renderColumns(); if (heading) scrollToHeading(heading); else if (highlight) flashPassage(highlight, offset); else if (offset != null) scrollToOffset(offset); return; }
  const vault = state.vault;
  const seq = ++openSeq; // a later click wins, even if its note loads first
  await saveNow();
  if (seq !== openSeq) return;
  if (state.current?.dirty && saveNow.lastErr && Date.now() - saveNow.lastErr < 10000) { toast('This note couldn’t be saved yet, so it stays open. Try again in a moment.', { bad: true }); return; }
  let text = state.index.text.get(path);
  let lastModified = state.files.get(path)?.lastModified;
  try {
    const f = await state.vault.readFile(path);
    if (f.lastModified !== lastModified || text == null) {
      const fresh = await f.text();
      if (fresh !== text) { text = fresh; state.index.set(path, text); if (state.ready.keyword) state.search.upsertKeyword(path); }
      lastModified = f.lastModified;
      state.files.set(path, { lastModified, size: f.size });
      cacheNote(path);
    }
  } catch {
    if (!quiet && seq === openSeq) toast(`Couldn't open ${path}`, { bad: true });
    return;
  }
  // keep what was typed in the old note while this one was loading
  for (let i = 0; i < 3 && seq === openSeq && state.current?.dirty; i++) await saveNow();
  if (seq !== openSeq || state.vault !== vault) return;
  if (state.current?.dirty) { toast('This note couldn’t be saved yet, so it stays open. Try again in a moment.', { bad: true }); return; }
  if (!noHistory && state.current) { state.history.push(state.current.path); state.future = []; }
  if (state.current) { flushHistory(state.current.path); aiPhrasingsNow(state.current.path); }
  state.current = { path, text, base: text, lastModified, dirty: false, original: text, openedLM: lastModified };
  if (state.miller.on) renderColumns();
  updateNavButtons();
  renderPins();
  hideBanner();
  if (!IS_POPUP) localStorage.setItem('sak.last.' + state.vault.name, path);
  else document.title = `${stem(path)} — SAK`;
  $('#empty-state').hidden = true;
  $('#doc').hidden = false;
  syncBars();
  loadDoc(text);
  $('#title-input').value = stem(path);
  countOpen(path);
  renderNoteMeta();
  renderCrumbs();
  renderInspector();
  updateStatus();
  revealInTree(path);
  $('#save-state').textContent = '';
  $('#save-state').classList.remove('dirty');
  $('#pane-edit').scrollTop = 0;
  if (heading) setTimeout(() => scrollToHeading(heading), 50);
  else if (offset != null && !highlight) setTimeout(() => scrollToOffset(offset), 50);
  if (focusTitle) { $('#title-input').focus(); $('#title-input').select(); }
  else if (!keepFocus) focusDoc();
  refreshFind();
  if (highlight) setTimeout(() => flashPassage(highlight, offset), 60);
}


function revealInTree(path) {
  let changed = false;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!state.openDirs.has(d)) { state.openDirs.add(d); changed = true; } }
  if (changed) { localStorage.setItem('sak.openDirs', JSON.stringify([...state.openDirs])); renderTree(); }
  $$('.tree-item.active').forEach((x) => x.classList.remove('active'));
  const it = $$('#tree .tree-item').find((x) => x.dataset.path === path || x.dataset.note === path);
  if (it) { it.classList.add('active'); it.scrollIntoView({ block: 'nearest' }); }
}

function renderCrumbs() {
  const c = $('#crumbs');
  c.replaceChildren();
  if (!state.current) return;
  const parts = state.current.path.split('/');
  parts.forEach((p, i) => {
    if (i) c.append(h('span', { class: 'sep' }, '/'));
    if (i === parts.length - 1) { c.append(h('span', { class: 'cur' }, stem(p))); return; }
    const dir = parts.slice(0, i + 1).join('/');
    const fnote = folderNotePath(dir);
    c.append(h('button', { type: 'button', class: 'crumb', title: fnote ? `Open “${titleOf(fnote)}”` : `Show ${dir} in Files`, onclick: () => (fnote ? openNote(fnote) : revealFolder(dir)) }, p));
  });
}
/** Open a folder (and its parents) in Files and put focus on it. */
function revealFolder(dir) {
  $('#app').classList.remove('no-side');
  sideTab('files');
  const parts = dir.split('/');
  for (let i = 1; i <= parts.length; i++) state.openDirs.add(parts.slice(0, i).join('/'));
  localStorage.setItem('sak.openDirs', JSON.stringify([...state.openDirs]));
  renderTree();
  const it = $$('#tree .tree-item').find((x) => x.dataset.path === dir);
  if (it) { it.scrollIntoView({ block: 'nearest' }); it.focus(); it.classList.remove('flash-item'); void it.offsetWidth; it.classList.add('flash-item'); }
}

const debouncedSave = debounce(() => saveNow(), 800);
const debouncedInspector = debounce(() => { renderInspector(); renderTags(); renderNoteMeta(); rich?.refreshDecorations(); }, 900);
const debouncedVocab = debounce(() => refreshVocab(), 600);

function onEditorChange(text) {
  if (flashTimer) clearFlash();
  const cur = state.current;
  if (!cur) return;
  cur.text = text;
  cur.dirty = true;
  state.index.set(cur.path, text);
  embedCache = null;
  if (cur.path === state.settings.vocabulary) debouncedVocab();
  debouncedSave();
  debouncedInspector();
  updateStatus();
}

let saving = Promise.resolve();
let saveBusy = false;
async function saveNow() {
  debouncedSave.cancel();
  const cur = state.current;
  if (!cur?.dirty) return saving;
  saving = saving.then(async () => {
    if (!cur.dirty) return;
    saveBusy = true;
    try {
      let text = cur.text;
      if (state.settings.autolinkOnSave) text = autoLinkText(cur.path, text);
      cur.dirty = false;
      // no indicator while saving goes normally; "Saving…" only if the write is slow
      const slow = setTimeout(() => { if (state.current === cur) { $('#save-state').textContent = 'Saving…'; $('#save-state').classList.add('dirty'); } }, 1500);
      try { await writeWithMerge(cur, text); } finally { clearTimeout(slow); }
      recordHistorySoon(cur);
      aiPhrasingsSoon(cur.path);
      if (state.current === cur && !cur.dirty) { $('#save-state').textContent = ''; $('#save-state').classList.remove('dirty'); }
    } catch (e) {
      // the vault already retried for several seconds; keep the text and try again on the next save
      cur.dirty = true;
      if (state.current === cur) { $('#save-state').textContent = 'Not saved'; $('#save-state').classList.add('dirty'); }
      if (Date.now() - (saveNow.lastErr || 0) > 30000) toast(`Couldn't save “${stem(cur.path)}”: ${e.message}. Your text is kept and SAK keeps trying.`, { bad: true, action: 'Retry now', onAction: () => saveNow(), ms: 8000 });
      saveNow.lastErr = Date.now();
      setTimeout(() => { if (cur.dirty && state.current === cur) debouncedSave(); }, 4000);
    } finally { saveBusy = false; }
  });
  return saving;
}

/**
 * Save `text` for the open note `cur`, safely in a shared folder:
 * - unchanged on disk since we loaded it → plain write
 * - someone else changed other lines → 3-way merge, write, reload editor
 * - overlapping edits → keep ours in the note, save theirs as a conflict copy
 * - deleted/moved by someone else → save ours as a recovered copy
 */
async function writeWithMerge(cur, text) {
  const vault = state.vault;
  let sent = text;
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await vault.writeNote(cur.path, text, cur.base);
    if (!r.conflict) {
      cur.base = text;
      cur.lastModified = r.lastModified;
      state.files.set(cur.path, { lastModified: r.lastModified, size: text.length });
      state.index.set(cur.path, cur.dirty ? cur.text : text);
      state.search.upsertKeyword(cur.path);
      queueEmbed();
      return;
    }
    if (r.theirs == null) {
      // The note was deleted or moved by someone else while we were editing it.
      const p = await vault.createFile(joinPath(dirOf(cur.path), `${stem(cur.path)} (recovered).md`), text);
      cur.dirty = false;
      if (state.current === cur) showEmpty();
      await scan();
      renderTree();
      toast(`“${stem(cur.path)}” was deleted or moved by someone else. Your unsaved text was kept as “${stem(p)}”.`, { action: 'Open', onAction: () => openNote(p), ms: 12000 });
      return;
    }
    const m = merge3(cur.base ?? r.theirs, text, r.theirs);
    if (!m.conflict) {
      // Anything typed since this save began goes on top of the merged text, or the next
      // save would write over their changes.
      const typed = cur.dirty && cur.text !== sent ? merge3(sent, cur.text, m.text) : { text: m.text };
      if (!typed.conflict) {
        // retry the write against what is on disk now, with the merged text
        cur.base = r.theirs;
        text = sent = m.text;
        cur.text = typed.text;
        if (state.current === cur && docText() !== cur.text) {
          loadDoc(cur.text, { keepPlace: true });
          showBanner('Someone else edited this note at the same time. Their changes were merged with yours.', [], 6000);
        }
        continue;
      }
    }
    // Overlapping edits: keep both. Ours stays in the note; theirs goes to a conflict copy.
    const when = new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).replace(/[/:]/g, '.');
    const copy = await vault.createFile(joinPath(dirOf(cur.path), `${stem(cur.path)} (their version ${when}).md`), r.theirs);
    cur.base = r.theirs;
    await scan();
    renderTree();
    if (state.current === cur) showBanner(`Someone else changed the same part of this note. Your version is saved here, and theirs was kept as “${stem(copy)}”.`, [['Open their version', () => openNote(copy)]]);
  }
  throw new Error('the note keeps changing on disk');
}

// ---------------------------------------------------------------- banner above the note
function showBanner(msg, actions = [], ms = 0) {
  const b = $('#doc-banner');
  b.replaceChildren(h('span', {}, msg), ...actions.map(([label, fn]) => h('button', { class: 'btn', onclick: fn }, label)), h('button', { class: 'icon-btn', title: 'Dismiss', onclick: hideBanner, html: '<svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15"/></svg>' }));
  b.hidden = false;
  clearTimeout(b._t);
  if (ms) b._t = setTimeout(hideBanner, ms);
}
function hideBanner() { $('#doc-banner').hidden = true; }

function updateStatus() {
  const n = state.current && state.index.notes.get(state.current.path);
  if (!n) return;
  $('#st-words').textContent = `${n.words.toLocaleString()} words`;
  const bl = state.index.backlinks(n.path).length;
  $('#st-links').textContent = `${n.links.length} links · ${bl} backlinks`;
}

// ---------------------------------------------------------------- assets
function findAsset(name) {
  const b = baseName(name).toLowerCase();
  for (const p of state.files.keys()) if (baseName(p).toLowerCase() === b) return p;
  return null;
}
async function assetUrl(p) {
  if (!p) return null;
  const known = state.assetUrls.get(p);
  const meta = state.files.get(p);
  if (known && known.lm === meta?.lastModified) return known.url;
  try {
    const f = await state.vault.readFile(p);
    const url = URL.createObjectURL(f);
    if (known) URL.revokeObjectURL(known.url);
    state.assetUrls.set(p, { url, lm: f.lastModified });
    return url;
  } catch { return null; }
}

const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
function scrollToHeading(heading) {
  if (!state.current || !heading) return;
  if (heading.startsWith('^')) { const i = docText().search(new RegExp(`\\^${heading.slice(1).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'm')); if (i >= 0) scrollToOffset(i); return; }
  const text = docText();
  const fm = splitFrontmatter(text).raw.length;
  const hs = headingsOf(text.slice(fm));
  const want = heading.trim().toLowerCase();
  const hd = hs.find((x) => x.text.trim().toLowerCase() === want) || hs.find((x) => slug(x.text) === slug(heading));
  if (!hd) return toast(`No heading “${heading}” in this note`);
  if (isRich()) return rich.scrollToHeading(hd.text.trim(), hs.filter((x) => x.text.trim() === hd.text.trim()).indexOf(hd));
  editor.scrollToOffset(hd.start + fm);
}

async function followLink(target, heading) {
  if (!target && heading) return scrollToHeading(heading);
  const p = state.index.resolve(target, state.current?.path);
  if (p) return openNote(p, { heading });
  const asset = joinPath(dirOf(state.current?.path || ''), target);
  if (state.files.has(asset)) return openAsset(asset);
  return createFromLink(target);
}

async function createFromLink(target) {
  const name = safeName(target.split('/').pop());
  const p = await state.vault.createFile(joinPath(target.includes('/') ? dirOf(target) : dirOf(state.current?.path || ''), name + '.md'), '');
  await openNote(p);
  await scan();
  if (state.current?.path === p) revealInTree(p);
  toast(`Created “${name}”`);
}

// ---------------------------------------------------------------- note operations
async function newNote(folder, name = 'Untitled', body = null, says = []) {
  folder = folder ?? (state.current ? dirOf(state.current.path) : '');
  if ($('#doc').contains(document.activeElement)) document.activeElement.blur(); // keys typed from here on aren't meant for the old note
  if (body == null) body = says.length ? `---\nphrasings: [${says.map(yamlStr).join(', ')}]\n---\n` : '';
  const p = await state.vault.uniquePath(joinPath(folder, safeName(name) + '.md'));
  await state.vault.write(p, body);
  await openNote(p, { focusTitle: name === 'Untitled' }); // show it at once; the folder list follows
  await scan();
  if (state.current?.path === p) { revealInTree(p); updateStatus(); }
  return p;
}

/** A note that was just made: still called "Untitled" and with nothing in it. */
const isUnnamedNew = () => !!state.current && /^Untitled( \d+)?$/.test(stem(state.current.path)) && !docText().trim();

// While a new note is being named, existing notes with a matching name are listed under the
// title. Picking one opens it instead, and the blank note goes away.
let titleSugg = { items: [], sel: -1 };
function showTitleSugg() {
  const typed = $('#title-input').value;
  const items = isUnnamedNew() ? matchNames(state.index.notes.values(), typed, { exclude: state.current.path }) : [];
  // a note with exactly this name is picked already: Enter opens it rather than making a second one
  titleSugg = { items, sel: items[0]?.exact ? 0 : -1 };
  renderTitleSugg();
}
function hideTitleSugg() { if (titleSugg.items.length) { titleSugg = { items: [], sel: -1 }; renderTitleSugg(); } }
function renderTitleSugg() {
  const ti = $('#title-input'), box = $('#title-sugg'), { items, sel } = titleSugg;
  box.hidden = !items.length;
  ti.setAttribute('aria-expanded', String(!!items.length));
  if (sel >= 0) ti.setAttribute('aria-activedescendant', 'title-sugg-' + sel); else ti.removeAttribute('aria-activedescendant');
  if (!items.length) { box.replaceChildren(); return; }
  box.replaceChildren(...items.map((it, i) => h('div', {
    class: 'suggest-item' + (i === sel ? ' sel' : ''), id: 'title-sugg-' + i, role: 'option', 'aria-selected': String(i === sel), title: it.path,
    onmousedown: (e) => e.preventDefault(), // keep the title focused, so it isn't renamed first
    onclick: () => openInsteadOfNew(it.path),
  }, h('span', {}, markTyped(it.name, ti.value).map((x) => (x.hit ? h('b', {}, x.text) : x.text))), h('small', {}, it.kind === 'title' ? dirOf(it.path) : '→ ' + it.title))));
  const r = ti.getBoundingClientRect(), pad = parseFloat(getComputedStyle(ti).paddingLeft);
  box.style.left = r.left + pad - 14 + 'px';
  box.style.top = r.bottom + 4 + 'px';
  box.style.width = Math.min(560, r.width - 2 * pad + 28) + 'px';
  box.children[sel]?.scrollIntoView({ block: 'nearest' });
}
/** Keys while the list is open. Returns true if the key was for the list. */
function titleSuggKey(e) {
  const { items, sel } = titleSugg;
  if (!items.length || e.isComposing) return false;
  if (e.key === 'ArrowDown') titleSugg.sel = Math.min(items.length - 1, sel + 1);
  else if (e.key === 'ArrowUp') titleSugg.sel = Math.max(-1, sel - 1);
  else if (e.key === 'Escape') titleSugg = { items: [], sel: -1 };
  else if (e.key === 'Enter' && sel >= 0) { e.preventDefault(); openInsteadOfNew(items[sel].path); return true; }
  else return false;
  e.preventDefault(); e.stopPropagation();
  renderTitleSugg();
  return true;
}
async function openInsteadOfNew(path) {
  const blank = state.current.path;
  $('#title-input').value = stem(blank); // what was typed was a search, not a new name
  hideTitleSugg();
  await openNote(path);
  if (state.current?.path !== path) return;
  // Remove the note only if it's still blank on disk (someone else may have written in it)
  if ((await state.vault.readTextOrNull(blank))?.trim() !== '') return;
  try { await state.vault.discard(blank); } catch { return; }
  for (const list of [state.history, state.future]) for (let i = list.length; i--;) if (list[i] === blank) list.splice(i, 1);
  updateNavButtons();
  await scan();
}

async function newFolder(parent) {
  const p = await state.vault.uniquePath(joinPath(parent, 'New folder'));
  await state.vault.mkdir(p);
  state.openDirs.add(parent);
  await scan();
  renderTree();
  const it = $$('#tree .tree-item').find((x) => x.dataset.path === p);
  if (it) inlineRename(it);
}

async function duplicate(p) {
  const to = await state.vault.uniquePath(joinPath(dirOf(p), stem(p) + ' copy' + (extOf(p) ? '.' + extOf(p) : '')));
  await state.vault.copyTree(p, to);
  await scan();
  if (isNote(to)) openNote(to);
}

async function del(p, isDir) {
  await saveNow();
  const notes = isDir ? [...state.index.notes.keys()].filter((x) => x.startsWith(p + '/')).length : 1;
  const trashed = await state.vault.trash(p);
  if (state.current && (state.current.path === p || state.current.path.startsWith(p + '/'))) showEmpty();
  await scan();
  renderTree();
  toast(isDir ? `Moved folder to Trash (${notes} notes)` : `Moved “${stem(p)}” to Trash`, {
    action: 'Undo',
    onAction: async () => {
      const back = await state.vault.restore(trashItem(p, trashed)); // beside it if someone made it again meanwhile
      await scan(); renderTree();
      if (isNote(back)) openNote(back);
    },
  });
}

/** Move/rename a file or folder, updating [[links]] that point at moved notes. */
async function movePath(from, to) {
  if (from === to) return;
  await saveNow();
  // Windows folders ignore case: "jobseeker" → "JobSeeker" is the same file, not a clash
  const caseOnly = from.toLowerCase() === to.toLowerCase();
  if (!caseOnly && await state.vault.exists(to)) { toast(`“${baseName(to)}” already exists there`, { bad: true }); renderTree(); if (state.current) $('#title-input').value = stem(state.current.path); return; }
  const moved = [...state.index.notes.keys()].filter((p) => p === from || p.startsWith(from + '/'));
  const mapping = new Map(moved.map((p) => [p, to + p.slice(from.length)]));
  await flushHistory();
  const plan = planMove(state.index, from, to, (p) => state.files.has(p));
  try { await state.vault.move(from, to); } catch (e) {
    toast(`Couldn’t rename “${baseName(from)}”: ${e.message || e.name}`, { bad: true });
    renderTree();
    if (state.current) $('#title-input').value = stem(state.current.path);
    return;
  }
  for (const [o, nw] of mapping) { await state.vault.moveMeta(histFile(o), histFile(nw)).catch(() => {}); moveFolds(o, nw); } // history and folds follow the note
  // update links in this and other notes: re-read each and edit the latest version on disk
  let updated = 0;
  for (const src of plan.affected) {
    try { if (await state.vault.editNote(plan.move(src), (text) => plan.relink(src, text)) != null) updated++; } catch (e) { toast(e.message, { bad: true }); }
  }
  for (const list of [state.history, state.future]) list.forEach((p, k) => { list[k] = plan.move(p); });
  for (const c of state.miller.cols) if (c.path) c.path = plan.move(c.path);
  for (const [o, nw] of mapping) if (state.ai.notes[o]) { state.ai.notes[nw] = state.ai.notes[o]; delete state.ai.notes[o]; saveAiSoon(); }
  if (state.dismissed.dupes.length) state.dismissed.dupes = state.dismissed.dupes.map((k) => k.split('|').map(plan.move).sort().join('|'));
  for (const d of [...state.openDirs]) if (d === from || d.startsWith(from + '/')) { state.openDirs.delete(d); state.openDirs.add(to + d.slice(from.length)); }
  const cur = state.current?.path;
  state.current = null;
  for (const [o, nw] of mapping) { state.index.delete(o); state.search.remove(o); state.files.delete(o); if (state.usage[o]) { state.usage[nw] = state.usage[o]; delete state.usage[o]; } if (state.myUsage?.[o]) { state.myUsage[nw] = state.myUsage[o]; delete state.myUsage[o]; saveMetaSoon(); } const pi = state.pins.indexOf(o); if (pi >= 0) { state.pins[pi] = nw; saveMetaSoon(); } }
  await scan();
  renderTree();
  if (cur && mapping.has(cur)) await openNote(mapping.get(cur), { noHistory: true });
  else if (cur) await openNote(cur, { noHistory: true });
  if (updated) toast(`Updated links in ${updated} note${updated > 1 ? 's' : ''}`);
}

async function renameCurrent(name) {
  const cur = state.current;
  if (!cur) return;
  const clean = safeName(name.trim());
  if (!clean || clean === stem(cur.path)) { $('#title-input').value = stem(cur.path); return; }
  if (isFolderNote(cur.path)) return renameFolder(dirOf(cur.path), clean);
  await movePath(cur.path, joinPath(dirOf(cur.path), clean + '.' + (extOf(cur.path) || 'md')));
}

// ---------------------------------------------------------------- folder notes
/** Rename a folder; its folder note (Folder/Folder.md) is renamed with it. */
async function renameFolder(dir, name) {
  const note = folderNotePath(dir);
  const to = joinPath(dirOf(dir), name);
  if (to === dir) return;
  await movePath(dir, to);
  if (note && state.index.notes.has(joinPath(to, baseName(note)))) await movePath(joinPath(to, baseName(note)), joinPath(to, name + '.md'));
}
async function addFolderNote(dir) {
  const p = joinPath(dir, baseName(dir) + '.md');
  if (await state.vault.exists(p)) return openNote(p);
  await state.vault.createFile(p, '');
  await scan();
  renderTree();
  await openNote(p);
  toast(`Added a folder note: clicking “${baseName(dir)}” now opens it`);
}
/** Move Note.md into a new folder Note/Note.md. */
async function makeFolderNote(p) {
  const dir = joinPath(dirOf(p), stem(p));
  if (state.dirs.has(dir) && !(await state.vault.exists(joinPath(dir, baseName(p))))) { await movePath(p, joinPath(dir, baseName(p))); return; }
  if (await state.vault.exists(dir)) return toast(`A folder called “${stem(p)}” already exists here`, { bad: true });
  await movePath(p, joinPath(dir, baseName(p)));
  state.openDirs.add(dir);
  renderTree();
}

// ---------------------------------------------------------------- opening links
const isExternalUrl = (u) => /^[a-z][a-z0-9+.-]*:/i.test(u) || /^www\./i.test(u);
const normUrl = (u) => (/^www\./i.test(u) ? 'https://' + u : u);
/** Open a link from an editor or preview: {kind:'wiki', target, heading} or {kind:'md'|'url', url}. */
async function openLink(l, { popup = false, fromColumn = null } = {}) {
  if (!l) return;
  if (l.kind === 'wiki') {
    const from = fromColumn != null ? colPath(fromColumn) : state.current?.path;
    if (!l.target && l.heading) {
      if (popup && from) return openPopup(from, l.heading);
      if (fromColumn != null && fromColumn !== state.miller.active) return openInColumn(fromColumn, { type: 'note', path: from, heading: l.heading });
      return scrollToHeading(l.heading);
    }
    const p = state.index.resolve(l.target, from);
    if (p) {
      if (popup) return openPopup(p, l.heading);
      if (state.miller.on) return openInColumn(fromColumn ?? state.miller.active, { type: 'note', path: p, heading: l.heading });
      return openNote(p, { heading: l.heading });
    }
    const asset = joinPath(dirOf(from || ''), l.target);
    if (state.files.has(asset)) return openAsset(asset);
    if (popup) return;
    return createFromLink(l.target);
  }
  const url = (l.url || '').trim();
  if (!url) return;
  if (url.startsWith('#')) return openLink({ kind: 'wiki', target: '', heading: decodePath(url.slice(1)) }, { popup, fromColumn });
  if (isExternalUrl(url)) {
    if (/^(javascript|data|vbscript):/i.test(url)) return;
    return openExternal(url);
  }
  // relative link to a file in the folder: [text](Other note.md#Heading)
  const [rel, hash] = url.split('#');
  const target = decodePath(rel);
  const from = fromColumn != null ? colPath(fromColumn) : state.current?.path;
  const p = state.index.resolve(joinPath(dirOf(from || ''), target), from) || state.index.resolve(target, from);
  if (p) return openLink({ kind: 'wiki', target: p, heading: hash ? decodePath(hash) : null }, { popup, fromColumn });
  const asset = joinPath(dirOf(from || ''), target);
  if (state.files.has(asset)) return openAsset(asset);
  toast(`Can't find “${target}”`, { bad: true });
}
function openPath(p, { popup } = {}) { if (popup) return openPopup(p); if (state.miller.on) return openInColumn(state.miller.active, { type: 'note', path: p }); return openNote(p); }
/** External links open in the browser (a new tab, or the default browser if it isn't Edge). */
function openExternal(url) { window.open(normUrl(url), '_blank', 'noopener,noreferrer'); }
/** A note in its own small window, with both sidebars hidden. */
async function openPopup(path, heading = null) {
  await saveNow();
  const url = location.href.split('#')[0] + '#popup=' + encodeURIComponent(path) + (heading ? '&h=' + encodeURIComponent(heading) : '');
  const w = prefs.popupWidth, hgt = prefs.popupHeight;
  const left = Math.max(0, window.screenX + Math.round((window.outerWidth - w) / 2) + 40 * (openPopup.n = ((openPopup.n || 0) + 1) % 6));
  const top = Math.max(0, window.screenY + 60 + 30 * openPopup.n);
  const win = window.open(url, '_blank', `popup=yes,width=${w},height=${hgt},left=${left},top=${top}`);
  if (!win) toast('The popup was blocked. Allow popups for this page in Edge.', { bad: true });
}
/** Headings of a note (for [[Note# autocomplete). Empty target = the open note. */
function headingsFor(target) {
  const p = target ? state.index.resolve(target, state.current?.path) : state.current?.path;
  const text = p && (p === state.current?.path ? docText() : state.index.text.get(p));
  return text ? headingsOf(splitFrontmatter(text).body).map((x) => ({ text: x.text.trim(), level: x.level })) : [];
}

function goBack() {
  while (state.history.length && !state.index.notes.has(state.history[state.history.length - 1])) state.history.pop();
  const p = state.history.pop();
  if (!p) return;
  if (state.current) state.future.push(state.current.path);
  openNote(p, { noHistory: true });
}
function goForward() {
  while (state.future.length && !state.index.notes.has(state.future[state.future.length - 1])) state.future.pop();
  const p = state.future.pop();
  if (!p) return;
  if (state.current) state.history.push(state.current.path);
  openNote(p, { noHistory: true });
}
function updateNavButtons() {
  const b = $('#btn-back'), f = $('#btn-forward');
  if (!b) return;
  b.disabled = !state.history.length;
  f.disabled = !state.future.length;
  b.title = state.history.length ? `Back to “${titleOf(state.history[state.history.length - 1])}” (Ctrl+[)` : 'Back (Ctrl+[)';
  f.title = state.future.length ? `Forward to “${titleOf(state.future[state.future.length - 1])}” (Ctrl+])` : 'Forward (Ctrl+])';
}

/** Convert all plain-text mentions in `text` into [[links]] (used by command + optional on-save). */
function autoLinkText(path, text) {
  const { raw: fm, body } = splitFrontmatter(text);
  const masked = body
    .replace(/(```|~~~)[\s\S]*?(\1|$)|<!--[\s\S]*?(?:-->|$)/g, (s) => ' '.repeat(s.length))
    .replace(/`[^`\n]*`|\{\{[^}\n]*\}\}|(?<![\p{L}\p{N}_&])#[\p{L}\p{N}_][\p{L}\p{N}_\-/]*|!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|<[^>\n]+>|^#{1,6} .*$/gmu, (s) => ' '.repeat(s.length));
  const hits = [];
  const linked = new Set();
  for (const m of state.index.mentions(masked)) {
    const target = m.path;
    if (!target || target === path || linked.has(target)) continue; // link first mention only
    linked.add(target);
    hits.push({ index: m.index, length: m.length, name: linkName(state.index, target, path), text: m.text, table: /^\s*\|/.test(body.slice(body.lastIndexOf('\n', m.index) + 1)) });
  }
  let out = body;
  for (const hh of hits.reverse()) {
    const link = hh.text.toLowerCase() === hh.name.toLowerCase() ? `[[${hh.text}]]` : `[[${hh.name}${hh.table ? '\\' : ''}|${hh.text}]]`;
    out = out.slice(0, hh.index) + link + out.slice(hh.index + hh.length);
  }
  return fm + out;
}

// ---------------------------------------------------------------- web links → note links
// A link to a web page that a note records as its `url:` or `source:` becomes a [[link]] to that note.
const webLinkOpts = (self) => ({
  map: buildUrlMap(state.index.notes),
  self,
  // the title when it finds this note, else the path (titles can be shared)
  linkName: (p) => { const t = titleOf(p); return state.index.resolve(t) === p ? t : p.replace(/\.md$/i, ''); },
  headings: (p) => (state.index.notes.get(p)?.headings || []).map((hd) => hd.text.replace(/\s*\{#[^}]*\}$/, '').trim()),
});
function webLinksText(path, text) { return webLinksToNotes(text, webLinkOpts(path)); }
/** The note a pasted web address is for, or null. */
function noteForUrl(url) {
  const k = urlKey(url);
  const p = k && buildUrlMap(state.index.notes).get(k);
  return p && p !== state.current?.path ? p : null;
}
function webLinksThisNote() {
  const before = docText();
  const { text, count } = webLinksText(state.current.path, before);
  if (!count) return toast('No web links to pages you have as notes');
  replaceDoc(text);
  toast(`Changed ${count} web link${count === 1 ? '' : 's'} to note links`, { action: 'Undo', onAction: () => replaceDoc(before) });
}
async function webLinksAllNotes() {
  await saveNow();
  const opts = webLinkOpts(null);
  if (!opts.map.size) return toast('No notes have a url or source in their front matter');
  const plan = [];
  for (const [p, t] of state.index.text) {
    const r = webLinksToNotes(t, { ...opts, self: p });
    if (r.count) plan.push({ path: p, count: r.count });
  }
  if (!plan.length) return toast('No web links to pages you have as notes');
  const total = plan.reduce((a, x) => a + x.count, 0);
  const d = h('dialog', { class: 'modal wide' });
  const list = h('div', { class: 'rates-preview' }, ...plan.slice(0, 300).map((x) => h('div', { class: 'rp-head' }, h('b', {}, titleOf(x.path)), h('span', { class: 'muted' }, `${x.count} link${x.count === 1 ? '' : 's'} · ${x.path}`))), plan.length > 300 ? h('div', { class: 'muted' }, `…and ${plan.length - 300} more notes`) : '');
  const go = h('button', { type: 'button', class: 'btn primary' }, 'Change links');
  d.append(h('form', { method: 'dialog' },
    h('h2', {}, 'Change web links to note links'),
    h('p', { class: 'muted' }, `${total} link${total === 1 ? '' : 's'} in ${plan.length} note${plan.length === 1 ? '' : 's'} go to web pages you have as notes (their url or source). They will link to those notes instead. Link text that differs from the note's name is kept.`),
    list,
    h('div', { class: 'actions' }, h('span', { class: 'spacer' }), h('button', { class: 'btn', value: 'cancel' }, 'Cancel'), go)));
  document.body.append(d);
  d.onclose = () => d.remove();
  go.onclick = async () => {
    go.disabled = true;
    const done = [];
    let skipped = 0;
    for (const [i, x] of plan.entries()) {
      if (i % 20 === 0) go.textContent = `Changing… ${i} of ${plan.length}`;
      try {
        let before = null;
        // read-modify-write against what is on disk now, so others' edits are kept
        const out = await state.vault.editNote(x.path, (t) => { before = t; return webLinksToNotes(t, { ...opts, self: x.path }).text; });
        if (out == null) { skipped++; continue; }
        if (out !== before) { done.push({ path: x.path, before, after: out }); state.index.set(x.path, out); state.search.upsertKeyword(x.path); }
      } catch { skipped++; }
    }
    d.close();
    await reloadCurrentIf(done);
    const n = done.reduce((a, c) => a + webLinksToNotes(c.before, { ...opts, self: c.path }).count, 0);
    toast(`Changed ${n} link${n === 1 ? '' : 's'} in ${done.length} note${done.length === 1 ? '' : 's'}${skipped ? ` (${skipped} skipped: changed on disk meanwhile)` : ''}`, { action: 'Undo', ms: 15000, onAction: async () => {
      for (const c of done) {
        const out = await state.vault.editNote(c.path, (t) => (t === c.after ? c.before : t)).catch(() => null);
        if (out != null) { state.index.set(c.path, out); state.search.upsertKeyword(c.path); }
      }
      await reloadCurrentIf(done);
      toast('Link changes undone');
    } });
  };
  d.showModal();
}
async function reloadCurrentIf(changed) {
  const cur = state.current;
  if (!cur || !changed.some((c) => c.path === cur.path)) return;
  const t = await state.vault.readTextOrNull(cur.path);
  if (t != null && !cur.dirty) { cur.text = cur.base = t; loadDoc(t); }
}

// ---------------------------------------------------------------- inspector
function renderInspector() {
  const tab = $('#insp-tabs .on')?.dataset.tab || 'links';
  if (tab === 'links') renderLinks();
  else if (tab === 'related') renderRelated();
  else if (tab === 'outline') renderOutline();
  else renderInfo();
}

function card(path, snippetHtml, extra) {
  const c = h('div', { class: 'link-card', dataset: { path }, onclick: () => openNote(path) }, h('div', { class: 't' }, h('span', {}, titleOf(path)), extra || ''));
  if (snippetHtml) c.append(h('div', { class: 's', html: snippetHtml }));
  return c;
}

function renderLinks() {
  const box = $('#insp-links');
  box.replaceChildren();
  const cur = state.current;
  if (!cur) { box.append(h('div', { class: 'hint' }, 'Open a note to see its connections.')); return; }
  const n = state.index.notes.get(cur.path);
  if (!n) return;
  const title = n.title;
  const hl = (s) => esc(s).replace(new RegExp(`(${[title, stem(cur.path), ...n.aliases].map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi'), '<b>$1</b>');

  const bl = state.index.backlinks(cur.path);
  box.append(h('div', { class: 'insp-h' }, 'Backlinks', h('span', { class: 'n' }, bl.length)));
  if (!bl.length) box.append(h('div', { class: 'hint' }, 'No notes link here yet.'));
  for (const b of bl) box.append(card(b.path, hl(b.snippets[0] || '')));

  // Unlinked mentions mean reading every note: done in the background, filled in when ready
  const umBox = h('div', { class: 'um-box' });
  box.append(umBox);
  const token = (renderLinks.token = {});
  const fill = (um) => {
    if (renderLinks.token !== token || !um) return;
    const total = um.reduce((s, x) => s + x.hits.length, 0);
    const linkAll = um.length ? h('button', { class: 'btn ghost', style: 'padding:0 8px;font-size:12px', onclick: async () => { for (const x of um) await linkMentionIn(x.path, x.hits, title, false); toast(`Linked ${total} mention${total > 1 ? 's' : ''}`); renderLinks(); } }, 'Link all') : null;
    umBox.replaceChildren(h('div', { class: 'insp-h' }, 'Unlinked mentions', h('span', { class: 'n' }, total), linkAll));
    if (!um.length) umBox.append(h('div', { class: 'hint' }, 'No plain-text mentions of this note.'));
    for (const x of um) {
      const btn = h('button', { class: 'act', title: 'Turn these mentions into links', onclick: async (e) => { e.stopPropagation(); await linkMentionIn(x.path, x.hits, title); renderLinks(); } }, 'Link');
      umBox.append(card(x.path, hl(x.snippets[0]), btn));
    }
  };
  if (state.index.notes.size < 600) fill(state.index.unlinkedMentions(cur.path));
  else {
    umBox.append(h('div', { class: 'insp-h' }, 'Unlinked mentions', h('span', { class: 'n' }, '…')));
    state.index.unlinkedMentionsAsync(cur.path, async () => { await pause(); return renderLinks.token !== token; }).then(fill);
  }

  const out = [...new Map(n.links.map((l) => [state.index.resolve(l.target, cur.path) || '?' + l.target, l])).entries()];
  box.append(h('div', { class: 'insp-h' }, 'Outgoing', h('span', { class: 'n' }, out.length)));
  for (const [p, l] of out) {
    if (p.startsWith('?')) box.append(h('div', { class: 'link-card', title: 'Click to create', onclick: () => createFromLink(l.target) }, h('div', { class: 't' }, h('span', { style: 'color:var(--ink-3)' }, l.target), h('span', { class: 'badge' }, 'new'))));
    else box.append(card(p));
  }
}

async function linkMentionIn(path, hits, title, notify = true) {
  if (state.current?.path === path) await saveNow();
  const target = state.index.resolve(title);
  // apply to the latest text on disk (hits are recomputed there)
  const out = await state.vault.editNote(path, (text) => linkMentions(text, target ? state.index.mentionHits(text, target) : hits, title));
  if (out == null) return;
  state.index.set(path, out);
  state.search.upsertKeyword(path);
  if (notify) toast(`Linked in “${titleOf(path)}”`, { action: 'Open', onAction: () => openNote(path) });
}

function renderRelated() {
  const box = $('#insp-related');
  if (!box.classList.contains('on')) return;
  box.replaceChildren();
  const cur = state.current;
  if (!cur) { box.append(h('div', { class: 'hint' }, 'Open a note to see related notes.')); return; }
  if (!state.embedder) { box.append(h('div', { class: 'hint' }, 'The semantic model is loading…')); return; }
  state.search.upsertVector(cur.path);
  const rel = state.search.related(cur.path, 12);
  box.append(h('div', { class: 'insp-h' }, 'Similar in meaning'));
  if (!rel.length) box.append(h('div', { class: 'hint' }, 'Nothing similar yet.'));
  for (const r of rel) {
    const c = card(r.path, null, r.linked ? h('span', { class: 'badge' }, 'linked') : h('button', { class: 'act', title: 'Add a link to this note at the end', onclick: async (e) => { e.stopPropagation(); appendLink(r.path); } }, '+ Link'));
    c.append(h('div', { class: 'meter' }, h('div', { style: `width:${Math.max(4, Math.round(Math.max(0, r.score) * 100))}%` })));
    box.append(c);
  }
}

function appendLink(path) {
  const text = docText();
  const t = titleOf(path);
  const add = (text.endsWith('\n') ? '' : '\n') + (/\n## Related\n/.test(text) ? '' : '\n## Related\n\n') + `- [[${t}]]\n`;
  replaceDoc(text + add);
  toast(`Linked to “${t}”`);
}

function renderOutline() {
  const box = $('#insp-outline');
  box.replaceChildren();
  const n = state.current && state.index.notes.get(state.current.path);
  if (!n?.headings.length) { box.append(h('div', { class: 'hint' }, 'No headings in this note.')); return; }
  const min = Math.min(...n.headings.map((x) => x.level));
  for (const hd of n.headings) box.append(h('div', { class: 'outline-item', style: `padding-left:${8 + (hd.level - min) * 14}px`, onclick: () => scrollToHeading(hd.text) }, hd.text));
  markOutline();
}
/** Highlight, in the outline, the section being read (the last heading above the top of the note pane). */
function markOutline() {
  const box = $('#insp-outline');
  if (!box?.classList.contains('on') || !state.current) return;
  const items = box.querySelectorAll('.outline-item');
  if (!items.length) return;
  const pane = $('#pane-edit');
  const top = pane.getBoundingClientRect().top + 72;
  let i = -1;
  if (isRich()) {
    const hs = rich.editor.view.dom.querySelectorAll('h1, h2, h3, h4, h5, h6');
    for (let k = 0; k < hs.length; k++) { if (hs[k].getBoundingClientRect().top <= top) i = k; else break; }
  } else if (editor) {
    const r = editor.view.contentDOM.getBoundingClientRect();
    const pos = editor.view.posAtCoords({ x: r.left + 4, y: Math.max(top, r.top + 1) }, false);
    const n = state.index.notes.get(state.current.path);
    const off = pos - splitFrontmatter(docText()).raw.length;
    n?.headings.forEach((hd, k) => { if (hd.index <= off) i = k; });
  }
  // at the very bottom, the last section is the one being read
  if (pane.scrollTop + pane.clientHeight >= pane.scrollHeight - 4 && pane.scrollTop > 0) i = items.length - 1;
  items.forEach((x, k) => x.classList.toggle('here', k === i));
  items[i]?.scrollIntoView({ block: 'nearest' });
}
let outlineRaf = 0;
function markOutlineSoon() { if (!outlineRaf) outlineRaf = requestAnimationFrame(() => { outlineRaf = 0; markOutline(); }); }

function renderInfo() {
  const box = $('#insp-info');
  box.replaceChildren();
  const cur = state.current;
  const n = cur && state.index.notes.get(cur.path);
  if (!n) return;
  box.append(h('div', { class: 'insp-h' }, 'Tags'));
  const te = h('div', { class: 'tag-editor' });
  const fmTags = Array.isArray(n.data.tags) ? n.data.tags.map(String) : typeof n.data.tags === 'string' ? n.data.tags.split(/[,\s]+/) : [];
  for (const t of n.tags) {
    const inFm = fmTags.map((x) => x.toLowerCase().replace(/^#/, '')).includes(t);
    te.append(h('span', { class: 'chip', onclick: () => showTag(t) }, '#' + t, inFm ? h('span', { class: 'x', title: 'Remove', onclick: (e) => { e.stopPropagation(); setTags(fmTags.filter((x) => x.toLowerCase().replace(/^#/, '') !== t)); } }, '×') : ''));
  }
  const inp = h('input', { placeholder: '+ add tag', list: 'tag-suggest' });
  inp.onkeydown = (e) => { if (e.key === 'Enter' && inp.value.trim()) { setTags([...fmTags, ...inp.value.trim().split(/[,\s]+/).map((x) => x.replace(/^#/, ''))]); } };
  te.append(inp, h('datalist', { id: 'tag-suggest' }, state.index.tags().map(([t]) => h('option', { value: t }))));
  box.append(te);
  const sugg = suggestTags(cur.path);
  if (sugg.length) {
    box.append(h('div', { class: 'tag-editor sugg' }, h('span', { class: 'muted', style: 'font-size:12px' }, 'Suggested:'), ...sugg.map(([t, why]) => h('span', { class: 'chip sugg', title: `Add #${t} (${why})`, onclick: () => setTags([...fmTags, t]) }, '+ #' + t))));
  }
  box.append(h('div', { class: 'insp-h' }, 'Client phrasings', h('span', { class: 'n', title: 'Search finds this note for these words' }, listOf(n.data.phrasings).length)));
  const se = h('div', { class: 'tag-editor says' });
  const byAi = new Set(aiOwned(cur.path, listOf(n.data.phrasings)));
  for (const sp of listOf(n.data.phrasings)) se.append(h('span', { class: 'chip phr' + (byAi.has(sp) ? ' ai' : ''), title: byAi.has(sp) ? 'Written by Edge’s on-device model. Remove it and it won’t come back.' : null }, sp, h('span', { class: 'x', title: 'Remove', onclick: (e) => { e.stopPropagation(); editFrontmatter(cur.path, (d) => { d.phrasings = listOf(d.phrasings).filter((x) => x !== sp); }).then(renderInfo); } }, '×')));
  const sinp = h('input', { placeholder: '+ how a client might say it' });
  sinp.onkeydown = (e) => { if (e.key === 'Enter' && sinp.value.trim()) addPhrasings(cur.path, [sinp.value.trim()]); };
  se.append(sinp);
  box.append(se);
  box.append(h('div', { class: 'insp-h' }, 'Aliases', h('span', { class: 'n', title: 'Other names for this note: links and search use them too' }, listOf(n.data.aliases).length)));
  const ae = h('div', { class: 'tag-editor says aliases' });
  const setAliases = (fn) => editFrontmatter(cur.path, (d) => { const l = fn(listOf(d.aliases)); if (l.length) d.aliases = [...new Set(l)]; else delete d.aliases; }).then(renderInfo);
  for (const al of listOf(n.data.aliases)) ae.append(h('span', { class: 'chip phr' }, al, h('span', { class: 'x', title: 'Remove', onclick: (e) => { e.stopPropagation(); setAliases((l) => l.filter((x) => x !== al)); } }, '×')));
  const ainp = h('input', { placeholder: '+ another name for this note' });
  ainp.onkeydown = (e) => { if (e.key === 'Enter' && ainp.value.trim()) setAliases((l) => [...l, ...ainp.value.split(',').map((x) => x.trim()).filter(Boolean)]); };
  ae.append(ainp);
  box.append(ae);
  box.append(h('div', { class: 'insp-h' }, 'Properties'));
  const dl = h('dl', { class: 'kv' });
  const add = (k, v) => v != null && v !== '' && dl.append(h('dt', {}, k), h('dd', {}, v));
  add('Path', cur.path);
  add('Words', n.words.toLocaleString());
  const age = readingAge(markdownBlocks(splitFrontmatter(docText()).body).filter((b) => !b.heading).map((b) => b.text.trim()).join('\n'));
  if (age) dl.append(h('dt', { title: 'Flesch–Kincaid reading age: the age at which most readers follow the text easily' }, 'Reading age'), h('dd', { class: age > (Number(prefs.writing.age) || 16) ? 'warn' : '' }, `${age}${age > (Number(prefs.writing.age) || 16) ? ` (aim for ${prefs.writing.age || 16} or under)` : ''}`));
  add('Modified', cur.lastModified ? relTime(cur.lastModified) : '');
  // source: where the note came from (a URL or a document name); editable
  const src = h('input', { class: 'kv-input', value: n.data.source == null ? '' : String(n.data.source), placeholder: 'URL or document', spellcheck: 'false' });
  const saveSrc = () => { const v = src.value.trim(); if (v === String(n.data.source ?? '')) return; editFrontmatter(cur.path, (d) => { if (v) d.source = v; else delete d.source; }).then(renderInfo); };
  src.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); saveSrc(); } if (e.key === 'Escape') { src.value = n.data.source ?? ''; src.blur(); } };
  src.onblur = saveSrc;
  const srcLink = /^https?:\/\//.test(String(n.data.source || '')) ? h('a', { class: 'kv-open', href: '#', title: 'Open in Edge', onclick: (e) => { e.preventDefault(); openExternal(String(n.data.source)); } }, '↗') : '';
  dl.append(h('dt', {}, 'Source'), h('dd', { class: 'kv-edit' }, src, srcLink));
  for (const [k, v] of Object.entries(n.data)) {
    if (['tags', 'aliases', 'title', 'phrasings', 'source'].includes(k)) continue;
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    // web addresses (e.g. `url`) open in Edge, like links in the note
    if (/^https?:\/\/\S+$/.test(s.trim())) dl.append(h('dt', {}, k), h('dd', {}, h('a', { class: 'kv-url', href: s.trim(), title: 'Open in Edge', onclick: (e) => { e.preventDefault(); openExternal(s.trim()); } }, s.trim())));
    else add(k, s);
  }
  box.append(dl);
  box.append(h('div', { class: 'insp-h' }, 'Actions'));
  box.append(h('div', { class: 'row', style: 'margin:4px' },
    h('button', { class: 'btn', onclick: () => runCommand('autolink') }, 'Link all mentions'),
    h('button', { class: 'btn', title: 'Links to web pages you have as notes (their url or source) become links to those notes', onclick: () => webLinksThisNote() }, 'Link web pages to notes')));
}

function setTags(tags) {
  const text = docText();
  const { data, body } = splitFrontmatter(text);
  data.tags = [...new Set(tags.map((t) => t.trim()).filter(Boolean))];
  replaceDoc(joinFrontmatter(data, body));
  renderInfo();
}

// ---------------------------------------------------------------- tags pane
function renderTags() {
  const box = $('#tag-list');
  box.replaceChildren();
  const tags = state.index.tags();
  if (!tags.length) { box.append(h('div', { class: 'hint' }, 'No tags yet. Type #something in a note.')); return; }
  for (const [t, n] of tags) box.append(h('span', { class: 'chip' + (state.selectedTag === t ? ' on' : ''), onclick: () => showTag(state.selectedTag === t ? null : t) }, '#' + t, h('small', {}, n)));
  if (state.selectedTag) {
    const list = h('div', { class: 'results tag-notes' });
    for (const n of state.index.notes.values()) if (n.tags.includes(state.selectedTag)) list.append(h('div', { class: 'result', onclick: () => openNote(n.path) }, h('div', { class: 't' }, n.title), h('div', { class: 'p' }, n.path)));
    box.append(list);
  }
}
function showTag(t) {
  state.selectedTag = t;
  $('#app').classList.remove('no-side');
  sideTab('tags');
  renderTags();
}

// ---------------------------------------------------------------- search pane
// ---------------------------------------------------------------- reranking (cross-encoder)
const reranker = new Reranker();
const RERANK_TOP = 20;
let rerankSeq = 0;
/** The text the reranker reads for a result: title, other names, then the passage that matched. */
function rerankPassage(r, idx) {
  const n = state.index.notes.get(r.path);
  const names = n?.aliases?.length ? ` (${n.aliases.join(', ')})` : '';
  return `${titleOf(r.path)}${names}. ${state.index.snippet(r.path, Math.max(0, idx), idx >= 0 ? 220 : 440)}`;
}
const rerankSoon = debounce((q, res, idxs) => {
  const seq = ++rerankSeq;
  const top = res.slice(0, RERANK_TOP);
  reranker.score(q.trim(), top.map((r) => rerankPassage(r, idxs.get(r.path) ?? -1))).then((scores) => {
    if (!scores || seq !== rerankSeq || $('#search-input').value !== q) return;
    $('#search-results').dataset.reranked = q;
    const exact = (r) => titleOf(r.path).toLowerCase() === q.trim().toLowerCase();
    // a note whose title is exactly what was typed stays first
    const order = top.map((r, i) => ({ r, s: scores[i], i })).sort((a, b) => exact(b.r) - exact(a.r) || b.s - a.s || a.i - b.i).map((x) => ({ ...x.r, rerank: x.s }));
    if (order.every((r, i) => r.path === top[i].path)) return;
    const focused = document.activeElement?.closest?.('#search-results .result')?.dataset.path;
    runSearch([...order, ...res.slice(RERANK_TOP)]);
    if (focused) $$('#search-results .result').find((x) => x.dataset.path === focused)?.focus({ preventScroll: true });
  });
}, 220);

/** The reranker lives in sak-models.js next to sak.html; without it search simply isn't re-ranked. */
const hasRerankModel = () => !!document.getElementById('sak-rerank');
function runSearch(reranked, { reworded: fromRewrite } = {}) {
  const q = $('#search-input').value;
  const box = $('#search-results');
  if (!reranked || fromRewrite) { rerankSeq++; delete box.dataset.reranked; }
  if (!reranked) { reworded = null; rewriteCtl?.abort(); }
  box.replaceChildren();
  if (!q.trim()) { box.append(h('div', { class: 'hint' }, state.searchMode === 'semantic' ? 'Describe what you are looking for, in your own words.' : 'Type to search titles, tags and text.')); return; }
  if (state.searchMode !== 'keyword' && !state.embedder) box.append(h('div', { class: 'hint' }, 'Semantic model still loading: showing keyword matches.'));
  const res = reranked || state.search.search(q, state.searchMode);
  if (!reranked) trackQuery(q, res.length);
  box.classList.toggle('reranked', !!reranked);
  const idxs = new Map();
  const aiCanReword = !reranked && prefs.ai && aiState === 'available' && q.trim().length >= 3 && searchMissed(res);
  if (aiCanReword) rewriteSoon(q, res);
  if (reworded?.q === q) box.append(h('div', { class: 'hint ai-also', title: 'Edge’s on-device model suggested these words because your search didn’t match well' }, 'Also searched: ', ...reworded.alts.flatMap((a, i) => [i ? ' · ' : '', h('a', { href: '#', onclick: (e) => { e.preventDefault(); $('#search-input').value = a; runSearch(); } }, a)])));
  if (!res.length) { box.append(h('div', { class: 'hint' }, 'No matches.'), ...(aiCanReword ? [h('div', { class: 'hint ai-wait' }, 'Trying other words…')] : []), h('button', { class: 'btn', style: 'margin:6px 10px', onclick: () => newNote(undefined, q.trim(), null, [q.trim()]) }, `New note for “${q.trim()}”`)); return; }
  const terms = [...new Set(res.flatMap((r) => r.kw?.terms || []))].filter((t) => t.length > 1);
  const termRe = terms.length ? new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi') : null;
  for (const r of res) {
    const text = state.index.text.get(r.path) || '';
    const { body } = splitFrontmatter(text);
    let idx = r.sem && !r.kw ? r.sem.start : -1;
    let hl = null;
    if (termRe) { termRe.lastIndex = 0; const m = termRe.exec(body); if (m) { idx = m.index; hl = new RegExp(`(?<![\\p{L}\\p{N}])[\\p{L}\\p{N}]*(?:${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})[\\p{L}\\p{N}]*`, 'giu'); } }
    if (!hl && idx >= 0) hl = passageRegex(body, idx);
    idxs.set(r.path, idx);
    const snip = state.index.snippet(r.path, Math.max(0, idx), 90);
    const sHtml = termRe ? snip.split(termRe).map((x, k) => (k % 2 ? `<mark>${esc(x)}</mark>` : esc(x))).join('') : esc(snip); // odd parts are the matches
    const badges = [r.alt ? h('span', { class: 'badge alt', title: `Found by searching “${r.alt}”` }, 'reworded') : r.kw ? h('span', { class: 'badge' }, 'text') : r.lex ? h('span', { class: 'badge' }, 'words') : null, r.sem && !r.alt ? h('span', { class: 'badge sem', title: `similarity ${r.sem.score.toFixed(2)}` }, 'meaning') : null];
    const rank = res.indexOf(r);
    box.append(h('div', { class: 'result', tabindex: '0', dataset: { path: r.path }, onclick: () => { searchOpened(r, rank); openNote(r.path, { offset: idx >= 0 ? idx + splitFrontmatter(text).raw.length : undefined, highlight: hl }).then(() => pointToAnswer(r.path, q)); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.click(); if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); (e.target.previousElementSibling || $('#search-input')).focus(); } } },
      h('div', { class: 't' }, titleOf(r.path), ...badges), h('div', { class: 'p' }, r.path), h('div', { class: 's', html: sHtml })));
  }
  if ((!reranked || fromRewrite) && prefs.rerank && hasRerankModel() && res.length > 1 && q.trim().length >= 3) rerankSoon(q, res, idxs);
}

// ---------------------------------------------------------------- palette
const COMMANDS = [
  ['quickopen', 'Go to a note', 'Ctrl+P', () => openPalette('')],
  ['palette', 'Show commands', 'Ctrl+/', () => openPalette('>')],
  ['new', 'New note', 'Ctrl+N', () => newNote()],
  ['newfolder', 'New folder beside this note', 'Ctrl+Shift+N', () => newFolder(state.current ? dirOf(state.current.path) : '')],
  ['save', 'Save now', 'Ctrl+S', () => saveNow().then(() => { if (!state.current?.dirty) toast('Saved'); })],
  ['mode', 'Switch between WYSIWYG and code', 'Ctrl+Shift+E', () => cycleMode()],
  ['sidebar', 'Show or hide the sidebar', 'Ctrl+\\', () => $('#app').classList.toggle('no-side')],
  ['inspector', 'Show or hide the info panel', 'Ctrl+Shift+\\', () => { $('#app').classList.toggle('no-insp'); $('#app').classList.add('force-insp'); }],
  ['search', 'Search notes', 'Ctrl+Shift+F', () => { sideTab('search'); $('#app').classList.remove('no-side'); $('#search-input').focus(); $('#search-input').select(); }],
  ['import', 'Import web pages, Word and Markdown…', '', () => openImport()],
  ['clipper', 'Clip web pages: get the Clip to SAK bookmarklet', '', () => openSettings('clipper')],
  ['rates', 'Update payment rates from saved DSS Guide pages', '', () => openRates()],
  ['graph', 'Open graph view', '', () => openGraph()],
  ['autolink', 'Link all mentions in this note', '', () => runCommand('autolink')],
  ['alias', 'Add an alias to this note', '', () => runCommand('alias')],
  ['phrasing', 'Add a client phrasing to this note', '', () => runCommand('phrasing')],
  ['vocab', 'Edit vocabulary (synonyms, acronyms, lay terms)', '', () => openVocabulary()],
  ...Object.entries(REWRITE_STYLES).map(([k, v]) => ['rewrite-' + k, v.label + ' the selected text (on-device model)', '', () => rewriteSelection(k)]),
  ['aiphrasings', 'Write client phrasings for notes that have none from the on-device model', '', () => aiPhrasingsAll(false)],
  ['aiphrasingsnote', 'Rewrite this note’s client phrasings (on-device model)', '', () => state.current && writeAiPhrasings(state.current.path, { force: true }).then((ok) => !ok && toast(aiState === 'available' ? 'No new phrasings for this note' : aiStatusText(aiState), { ms: 6000 }))],
  ['gaps', 'Search gaps: searches that found nothing', '', () => openGaps()],
  ['review', 'Review queue: notes to re-check', '', () => openReviewQueue()],
  ['formatbar', 'Show or hide the formatting bar', '', () => toggleBar('formatBar', 'Formatting bar')],
  ['statusbar', 'Show or hide the status bar', '', () => toggleBar('statusBar', 'Status bar')],
  ['print', 'Print this note', '', () => window.print()],
  ['pin', 'Pin or unpin this note (Pinned, under Files)', '', () => state.current && togglePin(state.current.path)],
  ['fold', 'Fold all sections', '', () => ed()?.foldAll(true)],
  ['unfold', 'Unfold all sections', '', () => ed()?.foldAll(false)],
  ['orphans', 'Clean up unused attachments', '', () => openOrphans()],
  ['missing', 'Missing pages: links to notes that don’t exist', '', () => openMissingPages()],
  ['history', 'Page history: earlier versions of this note', '', () => openPageHistory()],
  ['trash', 'Trash: restore deleted notes', '', () => openTrash()],
  ['fixsafe', 'Fix safe issues in this note (spelling and deletions are left to you)', '', () => fixSafe()],
  ['fixsafeall', 'Fix safe issues in all notes (shows the changes first)', '', () => openFixAll()],
  ['undofixall', 'Undo the last “Fix safe issues in all notes”', '', () => undoFixAll()],
  ['checked', 'Mark this note as still right', '', () => markChecked()],
  ['follow', 'Follow this note step by step (during a call)', '', () => followNote()],
  ['flowchart', 'Show this workflow as a flowchart', '', () => followNote(undefined, 'chart')],
  ['dupes', 'Find duplicate notes', '', () => findAllDuplicates()],
  ['embed', 'Insert an embed or value from another note', '{{', () => openPalette('{')],
  ['table', 'Insert a data table', '', () => insertDataTable()],
  ['rich', 'Mode: WYSIWYG', '', () => setMode('rich')],
  ['code', 'Mode: code (Markdown source)', '', () => setMode('code')],
  ['theme', 'Toggle dark / light theme', '', () => { setPref('theme', document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); localStorage.removeItem('sak.theme'); }],
  ['weblinks', 'Change web links to note links in this note', '', () => state.current && webLinksThisNote()],
  ['weblinks-all', 'Change web links to note links in all notes…', '', () => webLinksAllNotes()],
  ['autolink-save', 'Toggle: write mention links into files on save', '', async () => { state.settings.autolinkOnSave = !state.settings.autolinkOnSave; await saveSetting('autolinkOnSave', state.settings.autolinkOnSave); toast(`Write mention links on save: ${state.settings.autolinkOnSave ? 'on' : 'off'}`); }],
  ['delete', 'Delete this note', '', () => state.current && del(state.current.path, false)],
  ['reveal', 'Show this note in the file tree', '', () => { $('#app').classList.remove('no-side'); sideTab('files'); state.current && revealInTree(state.current.path); }],
  ['rescan', 'Rescan folder', '', () => scan().then(() => toast('Folder rescanned'))],
  ['reindex', 'Rebuild semantic index', '', async () => { state.search.vec.clear(); await embedAll(); toast('Semantic index rebuilt'); }],
  ['help', 'Keyboard shortcuts', 'F1', () => $('#help-dialog').showModal()],
  ['settings', 'Settings', 'Ctrl+,', () => openSettings()],
  ['find', 'Find in this note', 'Ctrl+F', () => openFind(false)],
  ['replace', 'Find and replace in this note', 'Ctrl+H', () => openFind(true)],
  ['replace-all', 'Find and replace in all notes', '', () => openGlobalReplace()],
  ['link', 'Add or edit a link', 'Ctrl+K', () => editLink()],
  ['columns', 'View: columns (links open to the right)', '', () => setColumns(!state.miller.on)],
  ['window', 'Open this note in a window', '', () => state.current && openPopup(state.current.path)],
  ['back', 'Go back', 'Ctrl+[', () => goBack()],
  ['forward', 'Go forward', 'Ctrl+]', () => goForward()],
  ['extract', 'Extract the section at the cursor to a new note', '', () => state.current && extractSectionHere(isRich() ? rich.editor.state.selection.from : editor.cursorOffset())],
  ['folder-note', 'Turn this note into a folder note', '', () => state.current && makeFolderNote(state.current.path)],
  ['open-folder', 'Open another folder…', '', () => $('#vault-name').click()],
];

/** SAK's own shortcuts: the key shown beside each command, plus a few second keys. */
const KEY_DEFAULTS = Object.fromEntries(COMMANDS.filter((c) => /^(Ctrl|Alt|F\d)/.test(c[2])).map((c) => [c[0], [c[2]]]));
KEY_DEFAULTS.palette.push('Ctrl+Shift+P');

async function runCommand(id) {
  const cur = state.current;
  if (id === 'autolink' && cur) {
    const before = docText();
    const after = autoLinkText(cur.path, before);
    if (after === before) return toast('No unlinked mentions found');
    replaceDoc(after);
    toast(`Linked ${(after.match(/\[\[/g) || []).length - (before.match(/\[\[/g) || []).length} mention(s)`, { action: 'Undo', onAction: () => replaceDoc(before) });
  }
  if (id === 'phrasing' && cur) focusInfo('.says:not(.aliases) input');
  if (id === 'alias' && cur) focusInfo('.aliases input');
}

let palItems = [], palSel = 0;
function initPalette() {
  const input = $('#palette-input');
  input.addEventListener('input', () => { palSel = 0; renderPalette(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); palSel = Math.min(palItems.length - 1, palSel + 1); renderPalette(false); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); palSel = Math.max(0, palSel - 1); renderPalette(false); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      const q = input.value.trim();
      if (e.shiftKey && q && !q.startsWith('>')) { $('#palette').close(); newNote(undefined, q); return; }
      palItems[palSel]?.run();
    }
  });
  $('#palette').addEventListener('click', (e) => { if (e.target === $('#palette')) $('#palette').close(); });
}
function openPalette(prefix) {
  const d = $('#palette');
  if (!d.open) d.showModal();
  const input = $('#palette-input');
  input.value = prefix;
  palSel = 0;
  renderPalette();
  input.focus();
}
function fuzzy(q, s) {
  q = q.toLowerCase(); const t = s.toLowerCase();
  const i = t.indexOf(q);
  if (i >= 0) return { score: 100 - i - s.length * 0.05 + (i === 0 ? 50 : 0), idx: [...Array(q.length).keys()].map((k) => k + i) };
  let pos = 0, score = 0; const idx = [];
  for (const ch of q) { const j = t.indexOf(ch, pos); if (j < 0) return null; score += j === pos ? 3 : 1; idx.push(j); pos = j + 1; }
  return { score: score - s.length * 0.05, idx };
}
const markIdx = (s, idx) => [...s].map((c, i) => (idx?.includes(i) ? `<b>${esc(c)}</b>` : esc(c))).join('');
function renderPalette(rebuild = true) {
  const q = $('#palette-input').value;
  const list = $('#palette-list');
  if (rebuild) {
    palItems = [];
    if (q.startsWith('{')) {
      const cq = q.replace(/^\{+/, '').trim().toLowerCase();
      for (const it of embedCatalogAll()) {
        const label = it.label + (it.detail ? ` = ${it.detail}` : '');
        const f = cq ? fuzzy(cq, label) : { score: 0 };
        if (f) palItems.push({ html: `${ICON.cmd}<span>${markIdx(it.label, f.idx)}</span><span class="d">${esc(it.detail ? it.detail.slice(0, 40) : it.kind)}</span>`, score: f.score, run: () => { $('#palette').close(); if (state.current) { insertMd(it.insert); focusDoc(); } } });
      }
    } else if (q.startsWith('>')) {
      const cq = q.slice(1).trim();
      for (const [id, label, , fn] of COMMANDS) {
        const key = keysFor(id)[0] || (id === 'embed' ? '{{' : '');
        const f = cq ? fuzzy(cq, label) : { score: 0 };
        if (f) palItems.push({ html: `${ICON.cmd}<span>${markIdx(label, f.idx)}</span>${key ? `<span class="d"><kbd>${esc(key)}</kbd></span>` : ''}`, score: f.score, run: () => { $('#palette').close(); fn(); } });
        void id;
      }
    } else {
      const recent = [...new Set([...state.history].reverse())];
      for (const n of state.index.notes.values()) {
        const names = [n.title, ...n.aliases, n.path];
        let best = null, bestName = n.title;
        for (const nm of names) { const f = q ? fuzzy(q, nm) : { score: -recent.indexOf(n.path) - (recent.includes(n.path) ? 0 : 1000) }; if (f && (!best || f.score > best.score)) { best = f; bestName = nm; } }
        if (best) palItems.push({ html: `${ICON.note.replace('class="ico"', 'class="ic"')}<span>${markIdx(bestName === n.path ? n.title : bestName, bestName === n.path ? null : best.idx)}</span><span class="d">${esc(dirOf(n.path))}</span>`, score: best.score, run: () => { $('#palette').close(); openNote(n.path); } });
      }
      if (q.trim()) palItems.push({ html: `${ICON.plus}<span>Create “${esc(q.trim())}”</span><span class="d"><kbd>Shift+Enter</kbd></span>`, score: -1e9, run: () => { $('#palette').close(); newNote(undefined, q.trim()); } });
    }
    palItems.sort((a, b) => b.score - a.score);
    palItems = palItems.slice(0, 80);
  }
  list.replaceChildren(...palItems.map((it, i) => h('div', { class: 'pal-item' + (i === palSel ? ' sel' : ''), html: it.html, onclick: it.run, onmousemove: () => { if (palSel !== i) { palSel = i; renderPalette(false); } } })));
  list.children[palSel]?.scrollIntoView({ block: 'nearest' });
}

// ---------------------------------------------------------------- paste & drop
/** Paste handler shared by both editors. `target` is the CodeMirror view or the rich editor API. */
function handlePaste(e, target) {
  const dt = e.clipboardData;
  if (!dt || !state.current) return false;
  const files = [...dt.files];
  if (files.length && files.every((f) => f.type.startsWith('image/'))) {
    e.preventDefault();
    handleDropFiles(files, isRich() ? null : target, isRich() ? undefined : target.state.selection.main.from);
    return true;
  }
  const html = dt.getData('text/html');
  const plain = dt.getData('text/plain');
  if (isRich() && /data-pm-slice/.test(html)) return false; // copy/paste inside the editor
  if (!html && isClip(plain)) {
    e.preventDefault();
    pasteClip(plain, isRich() ? undefined : target.state.selection.main.from);
    return true;
  }
  if (!html && isRich() && looksLikeMarkdown(plain)) {
    e.preventDefault();
    insertWithImages(bulletsToMarkdown(plain.replace(/\r\n/g, '\n')));
    return true;
  }
  if (html && isRichHtml(html)) {
    e.preventDefault();
    const isPage = /<html[\s>]/i.test(html) && html.length > 5000;
    let md = (isPage ? distillHtml(html, {}).markdown : htmlToMarkdown(html)).trim() || plain;
    md = webLinksText(state.current.path, md).text;
    const pos = isRich() ? undefined : target.state.selection.main.from;
    insertWithImages(md, pos).then(() => {
      toast('Pasted as Markdown', { action: 'Paste plain text instead', onAction: () => {
        if (isRich()) { rich.editor.chain().focus().undo().insertContent(plain).run(); return; }
        const t = editor.getDoc(); const i = t.lastIndexOf(md); if (i >= 0) editor.view.dispatch({ changes: { from: i, to: i + md.length, insert: plain } });
      } });
    });
    return true;
  }
  // text with • bullets becomes a list (not inside a code block)
  if (hasBullets(plain) && !(isRich() ? rich.editor.isActive('codeBlock') : /^\s*(```|~~~)/m.test(plain) || inFence(target.state.doc.sliceString(0, target.state.selection.main.from)))) {
    e.preventDefault();
    pasteBullets(plain, isRich() ? null : target);
    return true;
  }
  const urlNote = !html && /^https?:\/\/\S+$/.test(plain.trim()) ? noteForUrl(plain.trim()) : null;
  if (urlNote) {
    // a web page you have as a note: link the note instead
    e.preventDefault();
    const name = webLinkOpts(state.current.path).linkName(urlNote);
    const sel = isRich() ? null : target.state.selection.main;
    if (sel && !sel.empty) target.dispatch({ changes: { from: sel.from, to: sel.to, insert: `[[${name}|${target.state.sliceDoc(sel.from, sel.to)}]]` } });
    else insertMd(`[[${name}]]`, sel ? sel.from : undefined);
    toast(`Linked the note “${titleOf(urlNote)}”`, { action: 'Paste the web address instead', onAction: () => {
      if (isRich()) { rich.editor.chain().focus().undo().insertContent(plain.trim()).run(); return; }
      const t = editor.getDoc(); const i = t.lastIndexOf(`[[${name}`); if (i >= 0) { const j = t.indexOf(']]', i) + 2; editor.view.dispatch({ changes: { from: i, to: j, insert: plain.trim() } }); }
    } });
    return true;
  }
  if (!isRich() && /^https?:\/\/\S+$/.test(plain.trim()) && !target.state.selection.main.empty) {
    e.preventDefault();
    const sel = target.state.selection.main;
    const t = target.state.sliceDoc(sel.from, sel.to);
    target.dispatch({ changes: { from: sel.from, to: sel.to, insert: `[${t}](${plain.trim()})` } });
    return true;
  }
  return false;
}

const inFence = (before) => (before.match(/^\s*(```|~~~)/gm) || []).length % 2 === 1;
function pasteBullets(plain, view) {
  if (!view) { rich.insertMarkdown(looksLikeMarkdown(plain) ? bulletsToMarkdown(plain) : bulletsToMarkdown(plain, { plain: (s) => escapeLineStarts(escapeText(s)) })); return; }
  const { from, to } = view.state.selection.main;
  const insert = bulletsToMarkdown(plain).trimEnd();
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: 'input.paste' });
}

/** Save data: images in markdown as attachments next to `notePath`; returns rewritten markdown. */
async function saveDataImages(md, notePath) {
  const dir = dirOf(notePath);
  const re = /!\[([^\]]*)\]\((data:image\/([a-z+]+);base64,[^)]+)\)/g;
  let out = md, n = 0;
  for (const m of [...md.matchAll(re)]) {
    const ext = m[3].replace('svg+xml', 'svg').replace('jpeg', 'jpg');
    const name = `${safeName(stem(notePath))}-${Date.now().toString(36)}-${++n}.${ext}`;
    const p = await state.vault.uniquePath(joinPath(dir, state.settings.attachments, name));
    const bytes = Uint8Array.from(atob(m[2].split(',')[1]), (c) => c.charCodeAt(0));
    await state.vault.write(p, bytes);
    out = out.replace(m[2], encodeURI(p.slice(dir ? dir.length + 1 : 0)));
  }
  if (n) scan();
  return out;
}

/** Insert markdown, saving any data: images as attachments first. */
async function insertWithImages(md, pos) {
  insertMd(await saveDataImages(md, state.current.path), pos);
}

async function handleDropFiles(files, view, pos) {
  const cur = state.current;
  if (!cur) return;
  const dir = dirOf(cur.path);
  const notesLike = files.filter((f) => /\.(mht|mhtml|html?|docx)$/i.test(f.name));
  if (notesLike.length) { openImport(dir, notesLike.map((f) => ({ path: f.name, file: f }))); return; }
  const parts = [];
  for (const f of files) {
    if (/\.(md|markdown|txt)$/i.test(f.name)) { parts.push(bulletsToMarkdown(await f.text())); continue; }
    const name = f.name && f.name !== 'image.png' ? safeName(f.name) : `${safeName(stem(cur.path))}-${Date.now().toString(36)}.${(f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    const p = await state.vault.uniquePath(joinPath(dir, state.settings.attachments, name));
    await state.vault.write(p, f);
    const rel = encodeURI(p.slice(dir ? dir.length + 1 : 0));
    parts.push(f.type.startsWith('image/') ? `![${stem(name)}](${rel})` : `[${baseName(p)}](${rel})`);
  }
  await scan();
  renderTree();
  insertMd(parts.join('\n\n'), pos);
}

// ---------------------------------------------------------------- import
let importEntries = [];
function initImport() {
  const drop = $('#import-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); addImportEntries(await collectDropped(e.dataTransfer)); });
  $('#import-files').onclick = async () => {
    try {
      const hs = await showOpenFilePicker({ multiple: true, id: 'sak-import' });
      addImportEntries(await Promise.all(hs.map(async (fh) => ({ path: fh.name, file: await fh.getFile() }))));
    } catch { /* cancelled */ }
  };
  $('#import-folder').onclick = async () => {
    try {
      const d = await showDirectoryPicker({ id: 'sak-import-dir' });
      const out = [];
      const walk = async (dir, prefix) => { for await (const [n, hh] of dir.entries()) { const p = prefix + '/' + n; if (hh.kind === 'directory') await walk(hh, p); else out.push({ path: p, file: await hh.getFile() }); } };
      await walk(d, d.name);
      addImportEntries(out);
    } catch { /* cancelled */ }
  };
  $('#import-go').onclick = runImport;
}
function openImport(dest, entries) {
  importEntries = [];
  $('#import-queue').replaceChildren();
  $('#import-progress').hidden = true;
  $('#import-go').disabled = true;
  if (typeof dest === 'string') $('#import-dest').value = dest || 'Imported';
  $('#import-dialog').showModal();
  if (entries?.length) addImportEntries(entries);
}
function addImportEntries(list) {
  importEntries.push(...list);
  const q = $('#import-queue');
  q.replaceChildren(...importEntries.slice(0, 200).map((e) => h('div', {}, h('span', {}, e.path), h('span', {}, ((e.file?.size || e.bytes?.length || 0) / 1024).toFixed(0) + ' KB'))));
  if (importEntries.length > 200) q.append(h('div', {}, `…and ${importEntries.length - 200} more`));
  $('#import-go').disabled = !importEntries.length;
}
async function collectDropped(dt) {
  const out = [];
  const items = [...(dt.items || [])].filter((i) => i.kind === 'file');
  const walkEntry = async (entry, prefix) => {
    if (entry.isFile) await new Promise((res) => entry.file((f) => { out.push({ path: prefix + entry.name, file: f }); res(); }, res));
    else if (entry.isDirectory) {
      const reader = entry.createReader();
      let batch;
      do { batch = await new Promise((res) => reader.readEntries(res, () => res([]))); for (const c of batch) await walkEntry(c, prefix + entry.name + '/'); } while (batch.length);
    }
  };
  const entries = items.map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  if (entries.length) for (const en of entries) await walkEntry(en, '');
  else for (const f of dt.files) out.push({ path: f.name, file: f });
  return out;
}

async function runImport() {
  const dest = $('#import-dest').value.split(/[\\/]/).map((x) => safeName(x, '')).filter(Boolean).join('/') || 'Imported';
  const prog = $('#import-progress');
  prog.hidden = false;
  $('#import-go').disabled = true;
  const bar = prog.firstElementChild, label = prog.lastElementChild;
  const importer = new Importer(state.vault);
  try {
    const report = await importer.run(importEntries, { dest, distill: $('#import-distill').checked, onProgress: (msg, f) => { bar.style.width = Math.round(f * 100) + '%'; label.textContent = msg; } });
    bar.style.width = '100%';
    label.textContent = `Imported ${report.notes.length} notes, ${report.assets} attachments${report.warnings.length ? ` · ${report.warnings.length} warning(s)` : ''}`;
    if (report.warnings.length) {
      console.warn('Import warnings', report.warnings);
      $('#import-queue').replaceChildren(...report.warnings.map((w) => h('div', { style: 'color:var(--warn)' }, w)));
    }
    state.openDirs.add(dest);
    await scan();
    renderTree();
    queueEmbed();
    if (report.notes.length) {
      toast(`Imported ${report.notes.length} notes into “${dest}”`, { action: 'Open', onAction: () => openNote(report.notes[0]) });
      if (!report.warnings.length) { await sleep(700); $('#import-dialog').close(); openNote(report.notes[0]); }
    }
  } catch (e) {
    console.error(e);
    label.textContent = 'Import failed: ' + e.message;
  }
  importEntries = [];
}

// ---------------------------------------------------------------- pasted clips (from the Clip to SAK bookmarklet)
const CLIP_RE = /^---\r?\n(?=[\s\S]*?^imported:)[\s\S]*?\r?\n---\r?\n/m;
const isClip = (t) => CLIP_RE.test(t) && t.startsWith('---');
/** Looks like Markdown someone copied (so WYSIWYG should format it rather than paste the symbols). */
const looksLikeMarkdown = (t) => (t.match(/^(#{1,6} |\s*[-*+] |\s*\d+\. |> |\|.*\|\s*$|```)/gm) || []).length >= 2 || /\[[^\]\n]+\]\([^)\s]+\)|\*\*[^*\n]+\*\*|^#{1,6} \S/m.test(t);
/** Paste a clip: into an empty note it becomes the note (title, source, tags); elsewhere it's inserted as a section. */
async function pasteClip(text, pos) {
  const cur = state.current;
  const { data: clipData, body: clipBody } = splitFrontmatter(text.replace(/\r\n/g, '\n'));
  const m = clipBody.match(/^\s*# (.+)\n+/);
  const title = m ? m[1].trim() : '';
  let body = m ? clipBody.slice(m[0].length) : clipBody;
  const { data, body: curBody } = splitFrontmatter(docText());
  const emptyNote = curBody.split('\n').every((l) => !l.trim() || /^#{1,6}\s/.test(l));
  if (emptyNote) {
    for (const [k, v] of Object.entries(clipData)) {
      if (k === 'tags') data.tags = [...new Set([...listOf(data.tags), ...listOf(v)])];
      else if (data[k] == null) data[k] = v;
    }
    body = await saveDataImages(body.trim(), cur.path);
    replaceDoc(joinFrontmatter(data, `${body}\n`));
    await saveNow();
    if (title && /^Untitled( \d+)?$/i.test(stem(cur.path))) await renameCurrent(title);
    toast('Clip pasted as a new note');
  } else {
    const src = clipData.source ? `Source: [${(() => { try { return new URL(clipData.source).host.replace(/^www\./, ''); } catch { return 'web page'; } })()}](${clipData.source})${clipData.imported ? `, clipped ${clipData.imported}` : ''}\n\n` : '';
    const demoted = body.replace(/^(#{1,5}) /gm, '#$1 ');
    await insertWithImages(`${title ? `## ${title}\n\n` : ''}${src}${demoted.trim()}\n`, pos);
  }
}

// ---------------------------------------------------------------- graph
let graphStop = null;
function openGraph() {
  const d = $('#graph-dialog');
  d.showModal();
  const draw = () => { graphStop?.(); graphStop = drawGraph($('#graph-canvas'), state.index, { focus: $('#graph-local').checked ? state.current?.path : null, onOpen: (p) => { d.close(); openNote(p); } }); };
  $('#graph-local').onchange = draw;
  $('#graph-close').onclick = () => d.close();
  d.onclose = () => { graphStop?.(); graphStop = null; };
  requestAnimationFrame(draw);
}

// ================================================================ retrieval & upkeep features
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const listOf = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
const yamlStr = (s) => JSON.stringify(String(s));

// ---------------------------------------------------------------- per-user data in .sak/
// Shared folders: each person writes only .sak/<base>.<userId>.json and reads everyone's.
// Uses the vault's user-meta API when present, else the same file layout directly.
function userId() {
  if (state.vault?.userId) return state.vault.userId;
  let id = localStorage.getItem('sak.userId');
  if (!id) { id = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4); localStorage.setItem('sak.userId', id); }
  return id;
}
async function readUserMeta(base) {
  if (state.vault.readUserMeta) return state.vault.readUserMeta(base);
  return state.vault.readMeta(`${base}.${userId()}.json`);
}
async function writeUserMeta(base, data) {
  if (state.vault.writeUserMeta) return state.vault.writeUserMeta(base, data);
  return state.vault.writeMeta(`${base}.${userId()}.json`, data);
}
async function readAllUserMeta(base) {
  if (state.vault.readAllUserMeta) return state.vault.readAllUserMeta(base);
  const out = [];
  try {
    const d = await state.vault.dir('.sak');
    const re = new RegExp(`^${base}\\.([\\w-]+)\\.json$`);
    for await (const [name, hd] of d.entries()) { const m = name.match(re); if (m && hd.kind === 'file') out.push({ userId: m[1], file: await hd.getFile() }); }
  } catch { /* no .sak yet */ }
  return out;
}
const createNoteSafe = (path, text) => state.vault.createFile(path, text);

async function loadMeta() {
  state.usage = {}; state.myUsage = {}; state.pins = []; state.log = []; state.dismissed = { gaps: [], dupes: [], phrasings: [] }; state.dupes = [];
  const me = userId();
  for (const { userId: u, file } of await readAllUserMeta('usage')) {
    try {
      const d = JSON.parse(await file.text());
      for (const [p, x] of Object.entries(d.usage || {})) {
        const t = (state.usage[p] ||= { opens: 0, since: 0, last: 0 });
        t.opens += x.opens || 0; t.last = Math.max(t.last, x.last || 0);
        if (u === me) { t.since = x.since || 0; state.myUsage[p] = x; }
      }
      if (u === me) { Object.assign(state.dismissed, d.dismissed || {}); state.pins = Array.isArray(d.pins) ? d.pins : []; }
    } catch { /* ignore a damaged file */ }
  }
  for (const { file } of await readAllUserMeta('search-log')) { try { state.log.push(...(JSON.parse(await file.text()) || []).map((x) => ({ ...x, mine: false }))); } catch { /* ignore */ } }
  try { const f = await readUserMeta('ai'); state.ai = { notes: {}, ...(f ? JSON.parse(await f.text()) : {}) }; } catch { state.ai = { notes: {} }; }
  try { const f = await readUserMeta('search-log'); if (f) { const mine = JSON.parse(await f.text()) || []; const keys = new Set(mine.map((x) => x.t + x.q)); state.log = state.log.filter((x) => !keys.has(x.t + x.q)).concat(mine.map((x) => ({ ...x, mine: true }))); } } catch { /* ignore */ }
}
const saveMetaSoon = debounce(async () => state.vault && writeUserMeta('usage', JSON.stringify({ usage: state.myUsage, dismissed: state.dismissed, pins: state.pins })), 1500);
const saveLogSoon = debounce(async () => {
  if (!state.vault) return;
  const mine = state.log.filter((x) => x.mine !== false).slice(-3000).map(({ mine, ...x }) => x);
  await writeUserMeta('search-log', JSON.stringify(mine));
}, 2000);

/** Rewrite the open note's (or another note's) front matter with `fn(data)`. */
async function editFrontmatter(path, fn) {
  if (state.current?.path === path) {
    const { data, body } = splitFrontmatter(docText());
    fn(data);
    replaceDoc(joinFrontmatter(data, body));
    await saveNow();
  } else {
    const out = await state.vault.editNote(path, (text) => { const { data, body } = splitFrontmatter(text); fn(data); return joinFrontmatter(data, body); });
    if (out == null) return toast(`Couldn't update “${titleOf(path)}”: it changed on disk meanwhile. Try again.`, { bad: true });
    state.index.set(path, out);
    state.search.upsertKeyword(path);
    queueEmbed();
  }
}

// ---------------------------------------------------------------- vocabulary
let vocabHash = null;
function refreshVocab() {
  const p = state.settings.vocabulary;
  const text = (state.current?.path === p ? state.current.text : state.index.text.get(p)) || '';
  const hsh = hash(text);
  if (hsh === vocabHash) return;
  vocabHash = hsh;
  state.search.setVocabulary(text);
  if (state.search.vocab.size && $('#pane-search')?.classList.contains('on')) runSearch();
}
async function openVocabulary() {
  const p = state.settings.vocabulary;
  if (!state.index.notes.has(p)) { await createNoteSafe(p, VOCAB_STARTER); await scan(); toast('Created the vocabulary note with a starter list: check and edit it'); }
  openNote(p);
}


// ---------------------------------------------------------------- client phrasings (front matter `phrasings`)
async function addPhrasings(path, phrases) {
  await editFrontmatter(path, (data) => { data.phrasings = [...new Set([...listOf(data.phrasings), ...phrases])]; });
  toast(phrases.length > 1 ? `Added ${phrases.length} phrasings` : `Added “${phrases[0]}”: search will find this note for it`);
  renderInspector();
}
function knownNames(path) {
  const n = state.index.notes.get(path);
  return new Set([n?.title, stem(path), ...(n?.aliases || []), ...listOf(n?.data.phrasings)].filter(Boolean).map(normPhrase));
}

// ---------------------------------------------------------------- on-device AI (Edge's built-in model, see ai.js)
// All optional: when Edge's model isn't on this PC, nothing below runs or shows.
let aiState = 'unavailable'; // Edge's model, checked once at start
const aiOn = async () => prefs.ai && (await aiReady());
const saveAiSoon = debounce(() => state.vault && writeUserMeta('ai', JSON.stringify(state.ai)), 2000);

// 1. Client phrasings, written a minute after you stop editing a note (or when you leave it).
const AI_PAUSE = 60000;
const aiPending = new Map(); // path -> timer
function aiPhrasingsSoon(path, ms = AI_PAUSE) {
  if (!prefs.ai || !path?.endsWith('.md') || path === state.settings.vocabulary) return;
  clearTimeout(aiPending.get(path));
  aiPending.set(path, setTimeout(() => { aiPending.delete(path); writeAiPhrasings(path); }, ms));
}
/** Leaving a note with phrasings pending: write them now (once it's no longer open). */
function aiPhrasingsNow(path) { if (aiPending.has(path)) aiPhrasingsSoon(path, 1500); }

/** Phrasings the model wrote earlier that are still in the note. */
const aiOwned = (path, current) => (state.ai.notes[path]?.added || []).filter((p) => current.includes(p));

/**
 * Ask the model how a client might ask about this note and store the answers in
 * its `phrasings` front matter, replacing the model's earlier ones. Phrasings the
 * person typed are kept; ones they removed are never suggested again.
 */
async function writeAiPhrasings(path, { force = false } = {}) {
  if (!(await aiOn())) return false;
  await pause(); // wait while the person types or a note opens
  const text = state.index.text.get(path);
  const n = state.index.notes.get(path);
  if (text == null || !n) return false;
  const { body } = splitFrontmatter(text);
  const h = hashText(body.trim());
  const rec = state.ai.notes[path] || {};
  if (!force && rec.h === h) return false;
  const plain = plainText(maskCode(body)).trim();
  if (plain.length < 80) return false;
  const busy = () => state.current?.path === path && (state.current.dirty || !isRich());
  if (busy()) { aiPhrasingsSoon(path); return false; } // code mode: wait until the note is closed
  const res = await aiJson(PHRASING_SYSTEM, phrasingPrompt(n.title, plain), PHRASING_SCHEMA);
  if (!res) return false;
  const now = state.index.notes.get(path);
  if (!now || hashText(splitFrontmatter(state.index.text.get(path) || '').body.trim()) !== h) { aiPhrasingsSoon(path); return false; }
  const current = listOf(now.data.phrasings);
  const mine = aiOwned(path, current);
  const rejected = new Set([...(rec.rejected || []), ...(rec.added || []).filter((p) => !current.includes(p))].map(normPhrase));
  const known = new Set([now.title, stem(path), ...now.aliases, ...current.filter((p) => !mine.includes(p))].map(normPhrase));
  const fresh = tidyPhrasings(res.phrasings, { known, rejected, key: normPhrase });
  let added = mine;
  const same = fresh.length === mine.length && fresh.every((p) => mine.includes(p));
  if (fresh.length && !same) {
    if (busy()) { aiPhrasingsSoon(path); return false; }
    const edit = (d) => { const m = mergePhrasings(listOf(d.phrasings), mine, fresh); added = m.added; d.phrasings = m.phrasings; };
    if (state.current?.path === path) {
      // WYSIWYG keeps front matter outside the editor: change it without touching the text being read
      const { data, body: b } = splitFrontmatter(docText());
      edit(data);
      const out = joinFrontmatter(data, b);
      state.current.fm = splitFrontmatter(out).raw;
      onEditorChange(out);
    } else await editFrontmatter(path, edit);
  }
  state.ai.notes[path] = { h, added, rejected: [...rejected].slice(-60), t: Date.now() };
  saveAiSoon();
  if (state.current?.path === path) renderInspector();
  return true;
}

let aiBatch = null;
/** Palette: write client phrasings for every note the model hasn't read yet (or all, with `force`). */
async function aiPhrasingsAll(force = false) {
  const st = await aiStatus();
  if (!prefs.ai) return toast('On-device AI is turned off in Settings › General');
  if (st !== 'available') return toast(aiStatusText(st), { ms: 8000 });
  if (aiBatch) return toast(`Already writing client phrasings: ${aiBatch.done} of ${aiBatch.total} notes`);
  const paths = [...state.index.notes.keys()].filter((p) => p.endsWith('.md') && p !== state.settings.vocabulary && (force || !state.ai.notes[p]));
  if (!paths.length) return toast('Every note already has client phrasings from the model');
  aiBatch = { done: 0, total: paths.length, stop: false };
  toast(`Writing client phrasings for ${paths.length} notes in the background…`, { action: 'Stop', onAction: () => { if (aiBatch) aiBatch.stop = true; } });
  let wrote = 0;
  const job = work.start('Writing client phrasings', paths.length);
  try {
    for (const p of paths) {
      if (aiBatch.stop || !prefs.ai) break;
      if (await writeAiPhrasings(p, { force })) wrote++;
      job.set(++aiBatch.done);
    }
  } finally { aiBatch = null; job.end(); }
  toast(`Client phrasings written for ${wrote} ${wrote === 1 ? 'note' : 'notes'}`);
}

function aiStatusText(st) {
  if (st === 'available') return 'Model ready on this PC.';
  if (st === 'downloadable') return 'Model not downloaded yet (Settings › General).';
  if (st === 'downloading') return 'Model downloading…';
  return 'Model not available: turn on the Prompt API in edge://flags (may be blocked on managed PCs).';
}
/** Settings › General: model status, Download and Check again. */
async function renderAiStatus(recheck = false) {
  if (recheck) { aiRecheck(); $('#ai-status').textContent = 'Checking…'; }
  aiState = await aiStatus();
  rwState = await rewriterStatus(recheck);
  $('#ai-status').textContent = aiStatusText(aiState).replace(' (Settings › General)', '') + (rwState === 'unavailable' ? (aiState === 'available' ? ' Rewriting: uses the model above.' : ' Rewriting: not available (Rewriter API flag).') : rwState === 'available' ? ' Rewriting: ready.' : ' Rewriting: downloads on first use.');
  $('#ai-download').hidden = aiState !== 'downloadable' && aiState !== 'downloading';
  $('#ai-download').disabled = aiDownloading;
  $('#set-ai').disabled = aiState !== 'available' && rwState === 'unavailable'; // usable only once the model is on this PC
}
let aiDownloading = false;
async function downloadAiModel() {
  if (aiDownloading) return;
  aiDownloading = true;
  const btn = $('#ai-download');
  btn.disabled = true;
  $('#ai-status').textContent = 'Downloading… 0%';
  try {
    aiState = await aiDownload((f) => { $('#ai-status').textContent = `Downloading… ${Math.round(f * 100)}%`; });
  } finally { aiDownloading = false; }
  await renderAiStatus();
  toast(aiState === 'available' ? 'On-device model ready' : 'The model didn’t finish downloading. Try again later.', { bad: aiState !== 'available' });
}

// 2. Reword a search that missed: ask the model for the policy terms, search those too.
const rewrites = new Map(); // query -> [alternative queries]
let rewriteCtl = null;
let reworded = null; // {q, alts} shown above the results
/** A search "missed" when nothing matched, or nothing matched all the words typed. */
const searchMissed = (res) => !res.length || !res.some((r) => r.kw && !r.kw.loose);
function rewriteHints() {
  const opens = (p) => state.usage[p]?.opens || 0;
  const titles = [...state.index.notes.keys()].filter((p) => p !== state.settings.vocabulary).sort((a, b) => opens(b) - opens(a)).map((p) => state.index.notes.get(p).title);
  return [...new Set(titles)];
}
const rewriteSoon = debounce(async (q, res) => {
  rewriteCtl?.abort();
  const ctl = (rewriteCtl = new AbortController());
  if ($('#search-input').value !== q || !(await aiOn())) return;
  let alts = rewrites.get(q);
  if (!alts) {
    const r = await aiJson(REWRITE_SYSTEM, rewritePrompt(q.trim(), rewriteHints()), REWRITE_SCHEMA, { signal: ctl.signal, timeout: 20000 });
    if (!r) { if (!res.length && $('#search-input').value === q) $('#search-results .ai-wait')?.remove(); return; }
    alts = tidyRewrites(r.queries, q);
    rewrites.set(q, alts);
  }
  if (ctl.signal.aborted || $('#search-input').value !== q) return;
  $('#search-results .ai-wait')?.remove();
  if (!alts.length) return;
  // fuse: the original results first, then each rewording's (reciprocal rank)
  const K = 60, fused = new Map();
  const add = (list, w, alt) => list.forEach((r, i) => {
    const f = fused.get(r.path) || { ...r, score: 0 };
    f.score += w / (K + i);
    if (alt && !fused.has(r.path)) f.alt = alt;
    fused.set(r.path, f);
  });
  add(res, 1);
  for (const a of alts) add(state.search.search(a, state.searchMode), 0.8, a);
  const merged = [...fused.values()].sort((a, b) => b.score - a.score).slice(0, 40);
  if (!merged.length) return;
  reworded = { q, alts };
  runSearch(merged, { reworded: true });
}, 500);

// 3. Point to the answer: after opening a search result, highlight the passage that answers the query.
let answerSeq = 0;
const ANSWER_MAX = 30;
async function pointToAnswer(path, q) {
  q = q.trim();
  const seq = ++answerSeq, t0 = Date.now();
  if (q.length < 3 || !(await aiOn())) return;
  const text = state.index.text.get(path);
  if (text == null) return;
  const { body, raw } = splitFrontmatter(text);
  let list = passages(body);
  if (list.length < 2) return;
  if (list.length > ANSWER_MAX) {
    // keep the passages most like the query (by meaning, else shared words), in note order
    const qv = state.embedder?.embed(q);
    const qw = new Set((q.toLowerCase().match(/\p{L}{3,}/gu) || []));
    const score = (p) => qv ? dotVec(qv, state.embedder.embed(p.text)) : (p.text.toLowerCase().match(/\p{L}{3,}/gu) || []).filter((w) => qw.has(w)).length;
    list = list.map((p, i) => ({ p, i, s: score(p) })).sort((a, b) => b.s - a.s).slice(0, ANSWER_MAX).sort((a, b) => a.i - b.i).map((x) => x.p);
  }
  const r = await aiJson(ANSWER_SYSTEM, answerPrompt(q, list), ANSWER_SCHEMA, { timeout: 30000 });
  const i = Number(r?.passage);
  if (!Number.isInteger(i) || i < 1 || i > list.length) return;
  if (Date.now() - t0 < 250) await new Promise((res) => setTimeout(res, 250 - (Date.now() - t0))); // after openNote's own highlight
  const cur = state.current;
  // only if the person is still looking at the note and hasn't started editing
  if (seq !== answerSeq || cur?.path !== path || cur.dirty || cur.text !== text) return;
  const p = list[i - 1];
  const re = passageRegex(body, p.start);
  if (!re) return;
  flashPassage(re, raw.length + p.start);
  $('#pane-edit').classList.add('answer-flash');
}
// 4. Rewrite the selected text (Edge's Rewriter API). Replaces the selection; Ctrl+Z undoes it.
let rwState = 'unavailable';
let rewriting = false;
async function rewriteSelection(style = 'plain') {
  if (!state.current) return;
  if (!prefs.ai) return toast('On-device AI is turned off in Settings › General');
  if (rewriting) return toast('Already rewriting…');
  rwState = await rewriterStatus();
  const viaPrompt = rwState === 'unavailable' && aiState === 'available'; // Rewriter API preferred; Prompt API as fallback
  if (rwState === 'unavailable' && !viaPrompt) return toast('Rewriting isn’t available: turn on the Rewriter API (or Prompt API) in edge://flags; may be blocked on managed PCs.', { ms: 7000 });
  let sel;
  if (isRich()) sel = rich.selectionForRewrite();
  else { const s = editor.selection(); sel = s.from === s.to ? null : { ...s, markdown: /\n/.test(s.text) }; }
  if (!sel || !sel.text.trim()) return toast('Select some text to rewrite');
  if (sel.text.length > 6000) return toast('That’s too much to rewrite at once: select a paragraph or two');
  const before = docText();
  rewriting = true;
  const slow = setTimeout(() => { if (rewriting) $('#save-state').textContent = rwState === 'available' ? 'Rewriting…' : 'Downloading the model…'; }, 600);
  let out;
  try {
    out = viaPrompt ? await rewriteWithPrompt(sel.text, style, { markdown: sel.markdown }) : await rewriteText(sel.text, style, { markdown: sel.markdown, context: `From the note “${titleOf(state.current.path)}”.`, onProgress: (f) => { $('#save-state').textContent = `Downloading the model… ${Math.round(f * 100)}%`; } });
  } finally { rewriting = false; clearTimeout(slow); $('#save-state').textContent = ''; }
  if (!out) return toast('Couldn’t rewrite that. Try again, or select less text.', { bad: true });
  if (docText() !== before) return toast('The note changed while rewriting, so nothing was replaced');
  if (out === sel.text.trim()) return toast('No changes suggested');
  if (isRich()) rich.replaceRewrite(sel, out);
  else editor.replaceRange(sel.from, sel.to, out, true);
  toast('Rewritten: Ctrl+Z to undo');
}

function dotVec(a, b) { if (!a || !b) return 0; let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; }

// ---------------------------------------------------------------- learning search
const session = { queries: [], timer: null, last: 0 };
let commitTimer = null;
function trackQuery(q, n) {
  q = q.trim();
  clearTimeout(commitTimer);
  if (!q) return;
  commitTimer = setTimeout(() => commitQuery(q, n), 1500);
}
function commitQuery(q, n) {
  const now = Date.now();
  if (session.last && now - session.last > 180000) endSearchSession();
  const prev = session.queries[session.queries.length - 1];
  if (prev && now - prev.t < 8000 && (q.startsWith(prev.q) || prev.q.startsWith(q))) { prev.q = q; prev.n = n; prev.t = now; }
  else if (!prev || prev.q !== q) session.queries.push({ q, n, t: now });
  session.last = now;
  clearTimeout(session.timer);
  session.timer = setTimeout(endSearchSession, 180000);
}
/** No result was opened: log the session's queries as unanswered. */
function endSearchSession() {
  clearTimeout(session.timer);
  clearTimeout(commitTimer);
  const q = $('#search-input').value.trim();
  if (q && !session.queries.some((x) => x.q === q)) session.queries.push({ q, n: state.search.search(q, state.searchMode).length, t: Date.now() });
  for (const x of session.queries) state.log.push({ q: x.q, t: x.t, n: x.n, opened: null, mine: true });
  if (session.queries.length) saveLogSoon();
  session.queries = []; session.last = 0;
}
function searchOpened(r, rank) {
  clearTimeout(commitTimer);
  const q = $('#search-input').value.trim();
  if (!q) return;
  const now = Date.now();
  const earlier = session.queries.filter((x) => x.q !== q && now - x.t < 180000);
  for (const x of earlier) state.log.push({ q: x.q, t: x.t, n: x.n, opened: null, then: q, mine: true });
  state.log.push({ q, t: now, n: null, opened: r.path, rank, via: r.kw ? 'text' : r.lex ? 'words' : 'meaning', mine: true });
  saveLogSoon();
  session.queries = []; session.last = 0; clearTimeout(session.timer);
  // Offer to teach the note the words that didn't find it straight away.
  const known = knownNames(r.path);
  const dismissed = new Set(state.dismissed.phrasings.filter((d) => d.path === r.path).map((d) => d.q));
  const cands = [];
  for (const x of earlier) cands.push(x.q);
  if (rank >= 2 || !r.kw || r.alt) cands.push(q);
  const offer = [...new Set(cands.map((c) => c.trim()))].filter((c) => c.length >= 3 && c.length <= 80 && !known.has(normPhrase(c)) && !dismissed.has(normPhrase(c))).slice(0, 4);
  if (offer.length) setTimeout(() => showPhrasingBanner(r.path, offer), 250);
}

function banner(kind, content, actions) {
  const box = $('#note-banner');
  box.querySelector(`[data-kind="${kind}"]`)?.remove();
  const b = h('div', { class: 'banner ' + kind, dataset: { kind } }, h('div', { class: 'b-text' }, content), h('div', { class: 'b-act' }, ...actions.map(([label, fn, primary]) => h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: async () => { b.remove(); await fn?.(); } }, label))));
  box.append(b);
  return b;
}
function showPhrasingBanner(path, phrases) {
  if (state.current?.path !== path) return;
  const picked = new Set(phrases);
  const chips = phrases.map((p) => {
    const c = h('label', { class: 'pick on' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { e.target.checked ? picked.add(p) : picked.delete(p); c.classList.toggle('on', e.target.checked); } }), `“${p}”`);
    return c;
  });
  banner('phrasing', [h('b', {}, 'Find this faster next time? '), 'Add how you searched as client phrasings: ', ...chips], [
    ['Add', () => picked.size && addPhrasings(path, [...picked]), true],
    ['Not now', () => { for (const p of phrases) state.dismissed.phrasings.push({ path, q: normPhrase(p) }); saveMetaSoon(); }],
  ]);
}

// ---------------------------------------------------------------- gaps
function gapList() {
  const answered = new Set(state.log.filter((x) => x.opened).map((x) => normPhrase(x.q)));
  const dismissed = new Set(state.dismissed.gaps);
  const m = new Map();
  for (const x of state.log) {
    if (x.opened) continue;
    const k = normPhrase(x.q);
    if (!k || answered.has(k) || dismissed.has(k)) continue;
    const g = m.get(k) || { q: x.q, count: 0, last: 0, zero: false, then: null };
    g.count++; g.last = Math.max(g.last, x.t); g.zero ||= x.n === 0; g.then ||= x.then;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => b.count - a.count || b.last - a.last);
}
function listDialog(title, intro, rows) {
  const d = $('#list-dialog');
  $('#list-title').textContent = title;
  $('#list-intro').textContent = intro;
  $('#list-body').replaceChildren(...(rows.length ? rows.filter(Boolean) : [h('div', { class: 'hint' }, 'Nothing here right now.')]));
  if (!d.open) d.showModal();
}
function openGaps() {
  const rows = gapList().slice(0, 100).map((g) => {
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main' }, h('div', { class: 't' }, g.q), h('div', { class: 'p' }, `${g.count}× · ${relTime(g.last)}${g.zero ? ' · no results' : ' · nothing opened'}${g.then ? ` · then searched “${g.then}”` : ''}`)),
      h('div', { class: 'l-act' },
        h('button', { class: 'btn', onclick: () => { $('#list-dialog').close(); $('#app').classList.remove('no-side'); $('#search-input').value = g.q; sideTab('search'); $('#search-input').focus(); } }, 'Search'),
        h('button', { class: 'btn', onclick: () => { $('#list-dialog').close(); newNote(undefined, g.q, null, [g.q]); } }, 'New note'),
        h('button', { class: 'btn ghost', title: 'Hide from this list', onclick: () => { state.dismissed.gaps.push(normPhrase(g.q)); saveMetaSoon(); row.remove(); } }, 'Dismiss')));
    return row;
  });
  listDialog('Search gaps', 'Searches that found nothing, or where you didn’t open a result. Write the missing note, or search again and SAK will offer to remember the words.', rows);
}

// ---------------------------------------------------------------- suggested tags
function suggestTags(path) {
  const n = state.index.notes.get(path);
  if (!n) return [];
  const have = new Set(n.tags);
  const known = new Map(state.index.tags());
  const out = new Map();
  for (const c of state.search.vocab.mentions(plainText(splitFrontmatter(state.index.text.get(path) || '').body) + ' ' + n.title)) {
    const t = slugTag(c);
    if (t && !have.has(t)) out.set(t, `mentions ${c}`);
  }
  const counts = new Map();
  for (const r of state.search.related(path, 6)) {
    if (r.score < 0.45) continue;
    for (const t of state.index.notes.get(r.path)?.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
  }
  for (const [t, c] of counts) if (c >= 2 && !have.has(t) && t !== 'needs-review') out.set(t, `on ${c} similar notes`);
  return [...out.entries()].sort((a, b) => (known.has(b[0]) - known.has(a[0]))).slice(0, 6);
}

// ---------------------------------------------------------------- use-based review
const DAY = 86400000;
function checkedAge(path) {
  const n = state.index.notes.get(path);
  const c = n?.data.checked;
  const d = c instanceof Date ? c : c ? new Date(String(c)) : null;
  return d && !isNaN(d) ? Math.max(0, (Date.now() - d.getTime()) / DAY) : null;
}
const ageLabel = (days) => (days == null ? 'Not checked yet' : days < 1 ? 'Checked today' : days < 45 ? `Checked ${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'} ago` : days < 600 ? `Checked ${Math.round(days / 30.4)} months ago` : `Checked ${(days / 365).toFixed(1)} years ago`);
const ageClass = (days) => (days == null ? 'unknown' : days < 183 ? 'fresh' : days < 365 ? 'aging' : 'stale');
const VISIT_GAP = 30 * 60e3;
function countOpen(path) {
  if (state.current?.path !== path || (state.current.openedAt && state.usage[path]?.lastOpen === state.current.openedAt)) return;
  state.current.openedAt = Date.now();
  const u = (state.usage[path] ||= { opens: 0, since: 0 });
  // visits within 30 minutes of the last one count once
  if (u.last && Date.now() - u.last < VISIT_GAP) { u.last = Date.now(); u.lastOpen = state.current.openedAt; if (state.myUsage[path]) state.myUsage[path].last = u.last; saveMetaSoon(); return; }
  const m = (state.myUsage[path] ||= { opens: 0, since: 0 });
  u.opens++; u.since = (u.since || 0) + 1; u.last = Date.now(); u.lastOpen = state.current.openedAt;
  m.opens++; m.since = u.since; m.last = u.last;
  saveMetaSoon();
}
/** The "Checked … · Still right · Needs update · Opened n×" row, live (editor) or static (column previews). */
// ---------------------------------------------------------------- Follow mode (see follow.js)
let following = null;
function followRender(md, from, ctx) {
  const src = md.replace(/^(\s*[-*+]\s+)\[( |x|X)\]\s+/gm, (a, p, x) => `${p}<span class="sak-task" data-done="${x.trim() ? 1 : 0}"></span> `);
  const frag = embedHtml(src, from, 1, ctx);
  frag.querySelectorAll('span.sak-task').forEach((t) => { const li = t.closest('li'); li?.classList.add('task'); const lab = h('label', { class: 'follow-task' }); t.replaceWith(lab); lab.append(ctx.task(t.dataset.done === '1')); while (lab.nextSibling && !(lab.nextSibling.nodeType === 1 && /^(UL|OL)$/.test(lab.nextSibling.tagName))) lab.append(lab.nextSibling); });
  frag.querySelectorAll('blockquote').forEach((bq) => {
    const p = bq.querySelector('p');
    const tn = p?.firstChild;
    const m = tn?.nodeType === 3 && /^\s*\[!(\w+)\][+-]?[ \t]*/.exec(tn.textContent);
    if (!m) return;
    bq.classList.add('callout', 'callout-' + m[1].toLowerCase());
    const rest = tn.textContent.slice(m[0].length);
    const nl = rest.indexOf('\n');
    const title = h('div', { class: 'callout-title' }, (nl < 0 ? rest : rest.slice(0, nl)).trim() || m[1][0].toUpperCase() + m[1].slice(1));
    tn.textContent = nl < 0 ? '' : rest.slice(nl + 1);
    if (nl < 0) { while (p.firstChild && p.firstChild.nodeName !== 'BR') title.append(p.firstChild); if (p.firstChild?.nodeName === 'BR') p.firstChild.remove(); }
    bq.insertBefore(title, bq.firstChild);
    if (!p.textContent.trim() && !p.children.length) p.remove();
  });
  return frag;
}
function followNote(path = state.current?.path, view = 'steps') {
  if (!path) return;
  closeFollow();
  const box = $('#follow');
  $('#pane-edit').hidden = true;
  box.hidden = false;
  document.body.classList.add('following');
  following = createFollow(box, path, {
    getText: (p) => (p === state.current?.path ? state.current.text : state.index.text.get(p)),
    resolve: (t, from) => state.index.resolve(t, from),
    titleOf,
    render: followRender,
    setRefs: (from) => setRefResolver((ref) => resolveValue(ref, from)?.value ?? null),
    resetRefs: () => setRefResolver((ref) => resolveValue(ref)?.value ?? null),
    onClose: () => closeFollow(true),
    copy: copyText,
    chart: (el, p, trail, pick) => {
      const text = p === state.current?.path ? state.current.text : state.index.text.get(p) || '';
      const { code, nodes } = flowchartOf(text, titleOf(p), trail);
      el.onclick = (e) => { const id = nodeIdAt(e.target); if (id && nodes.has(id)) pick(nodes.get(id)); };
      drawInto(el, code);
    },
  }, { view });
  box.onclick = (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    if (a.dataset.open != null) { const p = state.index.resolve(a.dataset.open, path); if (p) openNote(p); }
    else if (a.getAttribute('href')) openLink({ kind: 'md', url: a.getAttribute('href') });
  };
}
function closeFollow(focus) {
  if (!following) return;
  following = null;
  $('#follow').hidden = true;
  $('#follow').replaceChildren();
  $('#pane-edit').hidden = false;
  document.body.classList.remove('following');
  if (focus) (isRich() ? rich : editor)?.focus?.();
}

function metaItems(path, live) {
  const n = state.index.notes.get(path);
  if (!n || path === state.settings.vocabulary) return [];
  const age = checkedAge(path);
  const u = state.usage[path];
  const flagged = n.tags.includes('needs-review');
  const btn = (label, title, fn) => (live ? h('button', { class: 'linkish', title, onclick: fn }, label) : h('span', { class: 'linkish' }, label));
  return [
    h('span', { class: 'age ' + (flagged ? 'stale' : ageClass(age)), title: 'When this note was last confirmed as correct' }, flagged ? 'Needs update' : ageLabel(age)),
    u?.opens ? h('span', { class: 'muted' }, `Opened ${u.opens}×`) : null,
    btn('History', 'Earlier versions of this note', () => openPageHistory(path)),
    live && isFollowable(state.index.text.get(path) || '') ? btn('Follow', 'Step through this note during a call', () => followNote(path)) : null,
    live && /^>\s*\[!question\]/mi.test(state.index.text.get(path) || '') ? btn('Flowchart', 'See this workflow as a flowchart', () => followNote(path, 'chart')) : null,
  ].filter(Boolean);
}
const THUMB_UP = 'M7 11v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3a4 4 0 0 0 4-4V6a2 2 0 0 1 4 0v5h3a2 2 0 0 1 2 2l-1 5a2 3 0 0 1-2 2h-7a3 3 0 0 1-3-3';
const THUMB_DOWN = 'M7 13V5a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h3a4 4 0 0 1 4 4v1a2 2 0 0 0 4 0v-5h3a2 2 0 0 0 2-2l-1-5a2 3 0 0 0-2-2h-7a3 3 0 0 0-3 3';
const thumb = (d) => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic-tabler'); s.innerHTML = `<path d="${d}"/>`; return s; };
/** "Is this note still right?" with thumbs up / down, at the end of the note. */
function renderFeedback(path, age, flagged) {
  const box = $('#note-feedback');
  if (!box) return;
  if (!path || path === state.settings.vocabulary || !state.index.notes.has(path)) { box.replaceChildren(); box.hidden = true; return; }
  box.hidden = false;
  const up = !flagged && age != null && age < 1;
  box.replaceChildren(
    h('span', { class: 'nf-q' }, 'Is this note still right?'),
    h('button', { type: 'button', class: 'nf-btn' + (up ? ' on' : ''), title: 'Still right: sets checked to today', 'aria-pressed': String(up), onclick: () => markChecked() }, thumb(THUMB_UP)),
    h('button', { type: 'button', class: 'nf-btn down' + (flagged ? ' on' : ''), title: flagged ? 'Flagged as needing an update' : 'Needs update: adds #needs-review so it shows in the review queue', 'aria-pressed': String(flagged), onclick: () => (flagged ? null : flagNeedsUpdate()) }, thumb(THUMB_DOWN)),
    h('span', { class: 'nf-age muted' }, flagged ? 'Flagged for an update' : ageLabel(age)),
  );
}
function renderNoteMeta() {
  const box = $('#note-meta');
  if (!box) return;
  const cur = state.current;
  const n = cur && state.index.notes.get(cur.path);
  if (!n || cur.path === state.settings.vocabulary) { box.replaceChildren(); return; }
  const age = checkedAge(cur.path);
  const u = state.usage[cur.path];
  const flagged = n.tags.includes('needs-review');
  box.replaceChildren(...metaItems(cur.path, true));
  renderFeedback(cur.path, age, flagged);
  void u;
  const banners = $('#note-banner');
  const dupe = state.dupes.find((d) => (d.a === cur.path || d.b === cur.path) && state.index.notes.has(d.a) && state.index.notes.has(d.b) && !isDupeDismissed(d));
  banners.querySelector('[data-kind="dupe"]')?.remove();
  if (dupe) {
    const other = dupe.a === cur.path ? dupe.b : dupe.a;
    banner('dupe', ['Potential duplicate of ', h('a', { class: 'b-link', href: '#', title: `${Math.round(dupe.score * 100)}% of the wording overlaps`, onclick: (e) => { e.preventDefault(); openNote(other); } }, titleOf(other)), ' –'], [
      ['Compare', () => openCompare(cur.path, other), true], ['Not a duplicate', () => dismissDupe(cur.path, other)],
    ]);
  }
}
async function markChecked(path = state.current?.path) {
  if (!path) return;
  await editFrontmatter(path, (data) => {
    data.checked = today();
    if (data.tags) data.tags = listOf(data.tags).filter((t) => t.replace(/^#/, '').toLowerCase() !== 'needs-review');
  });
  if (state.usage[path]) { state.usage[path].since = 0; if (state.myUsage[path]) state.myUsage[path].since = 0; saveMetaSoon(); }
  $('#note-banner [data-kind="review"]')?.remove();
  renderNoteMeta();
  toast('Marked as still right');
}
async function flagNeedsUpdate(path = state.current?.path) {
  if (!path) return;
  await editFrontmatter(path, (data) => { data.tags = [...new Set([...listOf(data.tags), 'needs-review'])]; });
  if (state.usage[path]) { state.usage[path].since = 0; if (state.myUsage[path]) state.myUsage[path].since = 0; saveMetaSoon(); }
  renderNoteMeta(); renderTags();
  toast('Flagged #needs-review: it’s at the top of the review queue');
}
function openReviewQueue() {
  const rows = [];
  for (const n of state.index.notes.values()) {
    if (n.path === state.settings.vocabulary) continue;
    const age = checkedAge(n.path) ?? (Date.now() - (state.files.get(n.path)?.lastModified || Date.now())) / DAY;
    const opens = state.usage[n.path]?.opens || 0;
    const flagged = n.tags.includes('needs-review');
    const score = (flagged ? 1e9 : 0) + (opens + 1) * Math.max(0.5, age / 30.4);
    rows.push({ n, age, opens, flagged, score, checked: checkedAge(n.path) });
  }
  rows.sort((a, b) => b.score - a.score);
  listDialog('Review queue', 'Notes you rely on most and haven’t confirmed for longest come first. Flagged notes are at the top.', rows.slice(0, 60).map((r) => {
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main', onclick: () => { $('#list-dialog').close(); openNote(r.n.path); } }, h('div', { class: 't' }, r.n.title), h('div', { class: 'p' }, h('span', { class: 'age ' + (r.flagged ? 'stale' : ageClass(r.checked)) }, r.flagged ? 'Needs update' : ageLabel(r.checked)), ` · opened ${r.opens}× · ${dirOf(r.n.path) || 'top level'}`)),
      h('div', { class: 'l-act' }, h('button', { class: 'btn', onclick: async () => { await markChecked(r.n.path); row.remove(); } }, 'Still right')));
    return row;
  }));
}

// ---------------------------------------------------------------- unused attachments
/** Files in attachments folders that no note mentions (by file name, plain or URL-encoded). */
function orphanAttachments() {
  const texts = [...state.index.text.values()].join('\n').toLowerCase();
  const out = [];
  for (const [p, f] of state.files) {
    if (isNote(p) || p.startsWith('.') || !dirOf(p).split('/').some(isAttachDir)) continue;
    const name = baseName(p).toLowerCase();
    if (texts.includes(name) || texts.includes(encodeURI(name)) || texts.includes(encodeURIComponent(name))) continue;
    out.push({ path: p, size: f.size || 0 });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
function openOrphans() {
  const list = orphanAttachments();
  const kb = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1e3))} KB`);
  const total = list.reduce((a, b) => a + b.size, 0);
  const rows = list.map((o) => h('div', { class: 'lrow' }, h('label', { class: 'l-main check' }, h('input', { type: 'checkbox', checked: true, dataset: { path: o.path } }), h('div', {}, h('div', { class: 't' }, baseName(o.path)), h('div', { class: 'p' }, `${dirOf(o.path)} · ${kb(o.size)}`)))));
  if (list.length) rows.push(h('div', { class: 'lrow' }, h('div', { class: 'l-main' }), h('div', { class: 'l-act' }, h('button', { class: 'btn primary', id: 'orphans-go', onclick: async () => {
    const picked = [...document.querySelectorAll('#list-body input[type=checkbox]:checked')].map((x) => x.dataset.path);
    $('#list-dialog').close();
    const moved = [];
    for (const p of picked) { try { moved.push([p, await state.vault.trash(p)]); } catch (e) { toast(`${baseName(p)}: ${e.message}`, { bad: true }); } }
    await scan(); renderTree();
    toast(`Moved ${moved.length} unused attachment${moved.length === 1 ? '' : 's'} to Trash`, { action: 'Undo', ms: 12000, onAction: async () => {
      for (const [p, t] of moved) await state.vault.restore(trashItem(p, t)).catch(() => {});
      await scan(); renderTree(); toast('Attachments restored');
    } });
  } }, 'Move to Trash'))));
  listDialog(`Unused attachments (${list.length}${list.length ? `, ${kb(total)}` : ''})`, 'Files in attachments folders that no note refers to any more. They go to the Trash, and Undo brings them back.', rows);
}

// ---------------------------------------------------------------- missing pages
/** Links to notes that don't exist: [{target, name, refs: [{path, index}]}], most-linked first. */
function missingPages() {
  const byKey = new Map();
  for (const n of state.index.notes.values()) {
    for (const l of n.links) {
      const t = l.target;
      if (!t || state.index.resolve(t, n.path)) continue;
      if (/\.(?!md$)[a-z0-9]{2,5}$/i.test(t)) continue; // attachments, not notes
      if (state.files.has(joinPath(dirOf(n.path), t)) || state.files.has(t)) continue;
      const name = t.replace(/\.md$/i, '').split('/').pop().trim();
      const key = name.toLowerCase();
      if (!byKey.has(key)) byKey.set(key, { target: t, name, refs: [] });
      byKey.get(key).refs.push({ path: n.path, index: l.index });
    }
  }
  return [...byKey.values()].sort((a, b) => b.refs.length - a.refs.length || a.name.localeCompare(b.name));
}
function openMissingPages() {
  const list = missingPages();
  listDialog(`Missing pages (${list.length})`, 'Links to notes that don’t exist yet. Create one to fill the gap, or open a note that links to it to fix the link.', list.map((m) => {
    const notes = [...new Set(m.refs.map((r) => r.path))];
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main' }, h('div', { class: 't' }, m.name),
        h('div', { class: 'p' }, `${m.refs.length} link${m.refs.length === 1 ? '' : 's'} from `, ...notes.slice(0, 6).flatMap((p, i) => [i ? ', ' : '', h('a', { href: '#', class: 'missing-from', onclick: (e) => { e.preventDefault(); $('#list-dialog').close(); const r = m.refs.find((x) => x.path === p); openNote(p, { offset: r.index + splitFrontmatter(state.index.text.get(p) || '').raw.length }); } }, titleOf(p))]), notes.length > 6 ? ` and ${notes.length - 6} more` : '')),
      h('div', { class: 'l-act' }, h('button', { class: 'btn', onclick: async () => {
        $('#list-dialog').close();
        const from = notes[0];
        const name = safeName(m.name);
        const p = await state.vault.createFile(joinPath(m.target.includes('/') ? dirOf(m.target) : dirOf(from), name + '.md'), '');
        await scan();
        await openNote(p);
        toast(`Created “${name}”`);
      } }, 'Create')));
    return row;
  }));
}

// ---------------------------------------------------------------- duplicates
const DUPE_SCORE = 0.7; // share of word sequences two notes have in common
const isDupeDismissed = (d) => state.dismissed.dupes.includes([d.a, d.b].sort().join('|'));
function addDupe(a, b, score) {
  if (state.dupes.some((d) => (d.a === a && d.b === b) || (d.a === b && d.b === a))) return false;
  const d = { a, b, score };
  if (isDupeDismissed(d)) return false;
  state.dupes.push(d);
  return true;
}
const shingleCache = new Map();
function shingles(p) {
  const text = state.index.text.get(p) || '';
  const c = shingleCache.get(p);
  if (c?.text === text) return c.set;
  const w = plainText(splitFrontmatter(text).body).toLowerCase().match(/[\p{L}\p{N}$]+/gu) || [];
  const set = new Set();
  for (let i = 0; i + 2 < w.length; i++) set.add(w[i] + ' ' + w[i + 1] + ' ' + w[i + 2]);
  shingleCache.set(p, { text, set });
  return set;
}
/** Share of the smaller note's 3-word sequences that also appear in the other. */
function overlap(a, b) {
  const A = shingles(a), B = shingles(b);
  if (A.size < 6 || B.size < 6) return 0;
  const [small, big] = A.size <= B.size ? [A, B] : [B, A];
  let n = 0; for (const x of small) if (big.has(x)) n++;
  return n / small.size;
}
/** Most similar other note, if it repeats most of this one's text. Meaning narrows the field; shared wording decides. */
function bestMatch(p) {
  const e = state.search.vec.get(p);
  if (!e?.note) return null;
  const cands = [];
  for (const [q, o] of state.search.vec) {
    if (q === p || !o.note || q === state.settings.vocabulary) continue;
    let s = 0; for (let i = 0; i < e.note.length; i++) s += e.note[i] * o.note[i];
    if (s > 0.6) cands.push({ path: q, sem: s });
  }
  let best = null;
  for (const c of cands.sort((x, y) => y.sem - x.sem).slice(0, 5)) {
    const score = overlap(p, c.path);
    if (score >= DUPE_SCORE && (!best || score > best.score)) best = { path: c.path, score };
  }
  return best;
}
function checkDuplicates(paths) {
  let found = 0, first = null;
  for (const p of paths) { const m = bestMatch(p); if (m && addDupe(p, m.path, m.score)) { found++; first ||= [p, m.path]; } }
  if (!found) return;
  renderNoteMeta();
  if (found === 1) toast(`“${titleOf(first[0])}” looks like a duplicate of “${titleOf(first[1])}”`, { action: 'Compare', onAction: () => openCompare(first[0], first[1]), ms: 8000 });
  else toast(`${found} new notes look like duplicates of existing ones`, { action: 'Review', onAction: () => openDupes(), ms: 8000 });
}
async function findAllDuplicates() {
  setStatus('Looking for duplicates…', true);
  const paths = [...state.search.vec.keys()];
  let t0 = performance.now();
  for (const p of paths) {
    const m = bestMatch(p);
    if (m) addDupe(p, m.path, m.score);
    if (performance.now() - t0 > 30) { await idle(); t0 = performance.now(); }
  }
  setStatus(`${state.index.notes.size} notes`);
  openDupes();
}
function openDupes() {
  const list = state.dupes.filter((d) => !isDupeDismissed(d) && state.index.notes.has(d.a) && state.index.notes.has(d.b)).sort((x, y) => y.score - x.score);
  listDialog('Possible duplicates', 'Pairs of notes that say almost the same thing. Compare shows the differences and lets you merge them into one note.', list.map((d) => {
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main' }, h('div', { class: 't' }, `${titleOf(d.a)}  ↔  ${titleOf(d.b)}`), h('div', { class: 'p' }, `${Math.round(d.score * 100)}% of the wording overlaps`)),
      h('div', { class: 'l-act' },
        h('button', { class: 'btn', onclick: () => { $('#list-dialog').close(); openNote(d.a); } }, 'Open'),
        h('button', { class: 'btn primary', onclick: () => { $('#list-dialog').close(); openCompare(d.a, d.b); } }, 'Compare'),
        h('button', { class: 'btn ghost', onclick: () => { dismissDupe(d.a, d.b); row.remove(); } }, 'Not a duplicate')));
    return row;
  }));
}
function dismissDupe(a, b) {
  const key = [a, b].sort().join('|');
  if (!state.dismissed.dupes.includes(key)) state.dismissed.dupes.push(key);
  saveMetaSoon();
  if (state.current?.path === a || state.current?.path === b) $('#note-banner [data-kind="dupe"]')?.remove();
}
/** Which of two duplicates to keep by default: the one more notes link to, else `b` (usually the older note). */
const defaultKeep = (a, b) => (state.index.backlinks(a).length > state.index.backlinks(b).length ? a : b);

/** Side-by-side differences between two notes (body text), with an option to merge them. */
async function openCompare(a, b) {
  await saveNow();
  const read = async (p) => (await state.vault.readTextOrNull(p)) ?? state.index.text.get(p) ?? '';
  const [ta, tb] = [await read(a), await read(b)];
  const fa = splitFrontmatter(ta), fb = splitFrontmatter(tb);
  const blocks = compareBlocks(fa.body.replace(/\s*$/, ''), fb.body.replace(/\s*$/, ''));
  const picks = blocks.map(() => ({ a: true, b: true }));
  const name = { a: titleOf(a), b: titleOf(b) };
  const d = $('#compare-dialog'), view = $('#cmp-view');
  let merging = false, keep = defaultKeep(a, b) === a ? 'a' : 'b';
  const diffs = blocks.filter((x) => !x.same).length;
  const line = (cls, text) => h('div', { class: 'hist-line ' + cls }, h('span', { class: 'hist-sign' }, cls === 'cmp-a' ? '1' : cls === 'cmp-b' ? '2' : ''), text || ' ');
  const swatch = (side) => h('span', { class: 'cmp-sw cmp-' + side }, side === 'a' ? '1' : '2');
  const render = () => {
    $('#cmp-title').textContent = merging ? 'Merge notes' : 'Compare notes';
    $('#cmp-intro').textContent = merging
      ? 'Untick any lines you don’t want. Text both notes share is kept once. Tags, aliases and client phrasings from both are combined, links to the other note are changed to point at the kept one, and the other note goes to the Trash (you can undo).'
      : diffs ? `${diffs} place${diffs > 1 ? 's' : ''} where the wording differs. Text both notes share is shown plainly.` : 'The two notes have the same text.';
    const legend = merging
      ? [h('span', {}, 'Keep the name:'), ...['a', 'b'].map((side) => h('label', { class: 'cmp-keep' }, h('input', { type: 'radio', name: 'cmp-keep', checked: keep === side, onchange: () => { keep = side; render(); } }), swatch(side), ` “${name[side]}”`))]
      : ['a', 'b'].map((side) => h('span', { class: 'cmp-name' }, swatch(side), ` Only in “${name[side]}”`));
    $('#cmp-legend').replaceChildren(...legend);
    const rows = [];
    blocks.forEach((bl, i) => {
      if (bl.same) {
        const n = bl.same.length, first = i === 0, last = i === blocks.length - 1, ctx = 2;
        if (merging || n <= ctx * 2 + 1) { for (const t of bl.same) rows.push(line('', t)); return; }
        if (!first) for (const t of bl.same.slice(0, ctx)) rows.push(line('', t));
        rows.push(h('div', { class: 'hist-line gap' }, `${n - (first ? 0 : ctx) - (last ? 0 : ctx)} matching lines`));
        if (!last) for (const t of bl.same.slice(n - ctx)) rows.push(line('', t));
        return;
      }
      const order = merging && keep === 'b' ? ['b', 'a'] : ['a', 'b'];
      if (!merging) { for (const side of order) for (const t of bl[side]) rows.push(line('cmp-' + side, t)); return; }
      const box = h('div', { class: 'cmp-block' });
      for (const side of order) {
        if (!bl[side].length) continue;
        const part = h('div', { class: 'cmp-part' + (picks[i][side] ? '' : ' off') });
        part.append(h('label', { class: 'cmp-pick' }, h('input', { type: 'checkbox', checked: picks[i][side], onchange: (e) => { picks[i][side] = e.target.checked; part.classList.toggle('off', !e.target.checked); } }), swatch(side), ` Keep from “${name[side]}”`), ...bl[side].map((t) => line('cmp-' + side, t)));
        box.append(part);
      }
      rows.push(box);
    });
    view.replaceChildren(...rows);
    $('#cmp-merge').textContent = merging ? `Merge into “${name[keep]}”` : 'Merge…';
    $('#cmp-back').hidden = !merging;
    $('#cmp-notdupe').hidden = merging;
  };
  $('#cmp-back').onclick = () => { merging = false; render(); };
  $('#cmp-notdupe').onclick = () => { dismissDupe(a, b); d.close(); toast('Marked as not a duplicate'); };
  $('#cmp-merge').onclick = async () => {
    if (!merging) { merging = true; render(); view.scrollTop = 0; return; }
    const [kp, gp] = keep === 'a' ? [a, b] : [b, a];
    const body = mergeBlocks(blocks, picks, keep);
    d.close();
    await mergeNotes(gp, kp, { body, expect: { [a]: ta, [b]: tb } });
  };
  render();
  if (!d.open) d.showModal();
}
window.__sakCompare = { openCompare, dismissDupe }; // for tests
/**
 * Merge note `from` into note `into`. Front matter lists are combined and `from`'s title becomes an alias.
 * With `body` (from the compare view) that text replaces `into`'s body; without it `from`'s body is appended.
 * Links to `from` are pointed at `into`, and `from` goes to the Trash. Undo puts everything back.
 */
async function mergeNotes(from, into, { body, expect } = {}) {
  await saveNow();
  const fromText = (await state.vault.readTextOrNull(from)) ?? state.index.text.get(from) ?? '';
  const intoText = (await state.vault.readTextOrNull(into)) ?? state.index.text.get(into) ?? '';
  const fromTitle = titleOf(from), intoTitle = titleOf(into);
  // the compare view showed one version of each; if either changed since, don't merge from stale text
  if (expect && (expect[from] !== fromText || expect[into] !== intoText)) return toast('One of the notes changed since you compared them. Compare again to see the latest text.', { bad: true });
  const a = splitFrontmatter(fromText);
  const wasOpen = state.current && (state.current.path === from || state.current.path === into);
  if (wasOpen) showEmpty();
  let stale = false;
  const out = await state.vault.editNote(into, (text) => {
    if (expect && text !== intoText) { stale = true; return text; }
    const b = splitFrontmatter(text);
    const data = { ...b.data };
    for (const k of ['tags', 'aliases', 'phrasings']) data[k] = [...new Set([...listOf(b.data[k]), ...listOf(a.data[k])])];
    data.aliases = [...new Set([...data.aliases, fromTitle])].filter((x) => x !== intoTitle);
    for (const k of ['tags', 'aliases', 'phrasings']) if (!data[k].length && !(k in b.data)) delete data[k];
    const merged = body != null ? body.replace(/\s*$/, '\n') : b.body.replace(/\s*$/, '\n') + `\n## Merged from “${fromTitle}”\n\n` + a.body.trim() + '\n';
    return joinFrontmatter(data, merged, b.raw);
  });
  if (out == null || stale) { if (wasOpen) await openNote(into); return toast(`Couldn't merge: “${intoTitle}” changed on disk meanwhile. Try again.`, { bad: true }); }
  state.index.set(into, out);
  // [[links]] and {{values}} that pointed at the removed note now point at the kept one
  const reaches = linkFinder();
  const changes = await relinkNotes((t, p) => mapLinks(t, (l) => {
    if (!reaches(l, p, from)) return null;
    return l.kind === 'md' ? { target: relPath(dirOf(p), into) } : { target: linkName(state.index, into, p) };
  }), new Set([from]));
  state.dupes = state.dupes.filter((d) => d.a !== from && d.b !== from);
  const trashed = await state.vault.trash(from);
  await scan(); renderTree();
  await openNote(into);
  const links = changes.filter((c) => c.path !== into).length;
  toast(`Merged “${fromTitle}” into “${intoTitle}”${links ? ` and updated links in ${links} note${links > 1 ? 's' : ''}` : ''}${body == null ? '. Review the “Merged from” section.' : ''}`, {
    action: 'Undo', ms: 12000,
    onAction: async () => {
      if (state.current?.path === into) showEmpty();
      await state.vault.restore(trashItem(from, trashed));
      await undoRelinks(changes);
      await state.vault.editNote(into, (t) => (t === out || changes.some((c) => c.path === into && c.after === t) ? intoText : t)).catch(() => {});
      await scan(); renderTree();
      await openNote(into);
    },
  });
}

// ---------------------------------------------------------------- embeds & values
let embedCache = null;
function embedCatalogAll() {
  if (embedCache) return embedCache;
  embedCache = [];
  for (const n of state.index.notes.values()) if (n.path !== state.settings.vocabulary) embedCache.push(...embedCatalog(n.title, state.index.text.get(n.path) || ''));
  return embedCache;
}
function resolveValue(ref, from = state.current?.path) {
  const r = parseValueRef(ref);
  if (!r) return null;
  const p = r.note ? state.index.resolve(r.note, from) : from;
  if (!p) return null;
  const text = state.current?.path === p ? state.current.text : state.index.text.get(p);
  const v = lookupValue(text || '', r);
  if (!v) return null;
  return { value: plainText(v.value), title: titleOf(p), path: p, where: v.key ? `values › ${v.key}` : `${plainText(v.row)} › ${plainText(v.col)}` };
}
function sanitize(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  t.content.querySelectorAll('script,style,iframe,object,embed,link,meta,form,input,button,textarea,select').forEach((e) => e.remove());
  t.content.querySelectorAll('*').forEach((e) => { for (const a of [...e.attributes]) if (/^on/i.test(a.name) || (/^(href|src|xlink:href)$/i.test(a.name) && /^\s*javascript:/i.test(a.value))) e.removeAttribute(a.name); });
  return t.content;
}
/** Replace each {{…}} outside code with a placeholder span; the values go in `store`. */
function markValues(md, store) {
  const code = codeRanges(md);
  let out = '', pos = 0;
  for (const v of scanValues(md)) {
    if (code.some(([a, b]) => v.from >= a && v.from < b)) continue;
    out += md.slice(pos, v.from) + `<span class="sak-v" data-i="${store.length}"></span>`;
    store.push(v.inner);
    pos = v.to;
  }
  return out + md.slice(pos);
}
/** Show live values in rendered Markdown (previews, columns, embeds), in document order. */
function renderCalcs(root, from, store = [], ctx = null) {
  const calc = ctx?.calc || new Calc();
  const inputs = ctx?.inputs || {};
  setRefResolver((ref) => resolveValue(ref, from)?.value ?? null);
  for (const el of root.querySelectorAll('span.sak-v, pre > code')) {
    if (el.tagName === 'CODE') {
      if (!isMathLang((el.className.match(/language-(\S+)/) || [])[1])) continue;
      const rows = el.textContent.replace(/\n$/, '').split('\n').map((line) => { const r = calc.runLine(line, inputs); const show = r && !(r.kind === 'ask' && r.pending); return h('div', { class: 'calc-row' }, h('span', {}, line || ' '), show ? h('span', { class: 'calc-out ' + (r.error ? 'calc-err' : 'calc-line'), title: r.error || '' }, r.error ? '⚠' : r.text) : null); });
      el.parentElement.replaceWith(h('div', { class: 'calc-block' }, rows));
      continue;
    }
    const inner = store[+el.dataset.i] ?? '';
    const r = calc.value(inner, inputs);
    if (r.kind === 'ask' && ctx?.ask) {
      const prev = el.previousSibling?.nodeType === 3 ? el.previousSibling.textContent.replace(/[:\s]+$/, '').split(/[.!?]\s/).pop().trim() : '';
      el.replaceWith(ctx.ask(r.name, r.choices, prev || r.name.slice(1)));
      continue;
    }
    if (r.kind === 'ref') {
      const v = resolveValue(inner.trim(), from);
      el.replaceWith(v ? h('span', { class: 'rich-value', title: `From ${v.title}` }, v.value) : h('span', { class: 'rich-value broken' }, `{{${inner}}}`));
      continue;
    }
    const look = valueLook(r);
    el.replaceWith(h('span', { class: 'calc-out ' + look.cls, title: look.title || '' }, look.text));
  }
  if (!ctx) setRefResolver((ref) => resolveValue(ref)?.value ?? null);
}
function embedHtml(md, from, depth, ctx = null) {
  const esc2 = (s) => esc(s);
  const store = [];
  md = md
    .replace(/^\s*\^[\w-]+\s*$/gm, '')
    .replace(/\s\^[\w-]+\s*$/gm, '')
    .replace(/(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/g, (all, bang, target, head, label) => {
      if (bang && depth < 1 && !/\.(png|jpe?g|gif|webp|svg)$/i.test(target)) {
        const p = state.index.resolve(target, from);
        const inner = p ? embedMarkdown(state.index.text.get(p) || '', head) : null;
        if (inner != null) {
          const st2 = [];
          const f2 = sanitize(marked.parse(markValues(inner, st2), { gfm: true }));
          renderCalcs(f2, p, st2);
          const d = document.createElement('div'); d.append(f2);
          return `\n\n<div class="rt-nested">${d.innerHTML}</div>\n\n`;
        }
      }
      return `<a class="wikilink" data-open="${esc2(target)}">${esc2(label || target + (head ? ' › ' + head : ''))}</a>`;
    });
  const frag = sanitize(marked.parse(markValues(md, store), { gfm: true }));
  renderCalcs(frag, from, store, ctx);
  frag.querySelectorAll('pre > code.language-mermaid').forEach((c) => { const d = h('div'); c.parentElement.replaceWith(d); drawInto(d, c.textContent); });
  return frag;
}
function renderEmbed(target, heading) {
  const from = state.current?.path;
  const p = state.index.resolve(target, from);
  if (!p) return null;
  const md = embedMarkdown((state.current?.path === p ? state.current.text : state.index.text.get(p)) || '', heading);
  const head = h('div', { class: 'rt-head', title: 'Click to open the source' }, h('span', { class: 'rt-src' }, titleOf(p) + (heading ? ' › ' + heading.replace(/^\^/, '^') : '')), h('span', { class: 'rt-hint' }, 'embedded · edit it in the source note'));
  const body = h('div', { class: 'rt-body' });
  if (md == null) body.append(h('div', { class: 'hint' }, `Can't find “${heading}” in “${titleOf(p)}”`));
  else if (p === from) body.append(h('div', { class: 'hint' }, 'A note can’t embed itself.'));
  else {
    body.append(embedHtml(md, p, 0));
    body.querySelectorAll('img[src]').forEach((img) => { const src = decodePath(img.getAttribute('src')); if (!/^(data|blob):/.test(src)) { img.removeAttribute('src'); assetUrl(joinPath(dirOf(p), src)).then((u) => { if (u) img.src = u; }); } });
  }
  return [head, body];
}
function insertDataTable() {
  if (!state.current) return toast('Open a note first');
  const name = prompt('Name for this table (used to embed it, e.g. jobseeker-rates):', 'rates');
  if (name == null) return;
  const id = name.trim().toLowerCase().replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '') || 'table';
  insertMd(`\n| Item | Value |\n| --- | --- |\n| Example | $0.00 |\n\n^${id}\n`);
  toast(`Embed the whole table with ![[${titleOf(state.current.path)}#^${id}]] or one cell with {{${titleOf(state.current.path)}#Example}}`, { ms: 9000 });
}

// ================================================================ editing tools
/** The active editor's API (same method names in both modes). */
const ed = () => (isRich() ? rich : editor);
async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Couldn’t copy', { bad: true }); } }
const linkMarkdown = (l) => (l.kind === 'wiki' ? `[[${l.target || ''}${l.heading ? '#' + l.heading : ''}${l.label ? '|' + l.label : ''}]]` : l.url);

// ---------------------------------------------------------------- link editor (Ctrl+K)
let linkEd = null; // {l, range, sugg, sel}
function initLinkEditor() {
  const box = $('#link-editor');
  const t = $('#le-target'), lab = $('#le-label');
  t.addEventListener('input', () => { linkEd.sel = -1; renderLinkSugg(); });
  t.addEventListener('keydown', (e) => {
    const n = linkEd?.sugg.length || 0;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); linkEd.sel = (linkEd.sel + 1) % n; renderLinkSugg(false); }
    else if (e.key === 'ArrowUp' && n) { e.preventDefault(); linkEd.sel = (linkEd.sel - 1 + n) % n; renderLinkSugg(false); }
    else if (e.key === 'Enter') { e.preventDefault(); if (linkEd.sel >= 0 && linkEd.sugg[linkEd.sel]) t.value = linkEd.sugg[linkEd.sel].value; applyLink(); }
    else if (e.key === 'Tab' && linkEd.sel >= 0 && linkEd.sugg[linkEd.sel]) { e.preventDefault(); t.value = linkEd.sugg[linkEd.sel].value; linkEd.sel = -1; renderLinkSugg(); }
  });
  lab.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink(); } });
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeLinkEditor(true); } });
  $('#le-apply').onclick = () => applyLink();
  $('#le-cancel').onclick = () => closeLinkEditor(true);
  $('#le-remove').onclick = () => { const l = linkEd?.l; closeLinkEditor(false); if (l) removeLink(l); };
  $('#le-open').onclick = () => { const l = linkEd?.l; closeLinkEditor(false); if (l) openLink(l); };
  document.addEventListener('pointerdown', (e) => { if (linkEd && !e.target.closest('#link-editor')) closeLinkEditor(false); });
}
function editLink() {
  if (!state.current) return;
  const a = ed();
  const l = a.linkAtCursor();
  const sel = a.selection();
  const range = l ? { from: l.from, to: l.to } : { from: sel.from, to: sel.to };
  let target = '', label = '';
  if (l?.kind === 'wiki') { target = (l.target || '') + (l.heading ? '#' + l.heading : ''); label = l.label || ''; }
  else if (l) { target = l.url; label = l.text && l.text !== l.url ? l.text : ''; }
  else if (/^(https?:\/\/|www\.)\S+$/i.test(sel.text.trim()) || state.index.resolve(sel.text.trim(), state.current.path)) target = sel.text.trim();
  else label = sel.text.includes('\n') ? '' : sel.text;
  linkEd = { l, range, selText: sel.text, sugg: [], sel: -1 };
  const box = $('#link-editor');
  $('#le-target').value = target;
  $('#le-label').value = label;
  $('#le-remove').hidden = !l;
  $('#le-open').hidden = !l;
  $('#le-title').textContent = l ? 'Edit link' : 'Add link';
  box.hidden = false;
  const view = isRich() ? rich.editor.view : editor.view;
  let c; try { c = view.coordsAtPos(range.from); } catch { c = view.dom.getBoundingClientRect(); }
  box.style.left = Math.max(8, Math.min(c.left, innerWidth - box.offsetWidth - 12)) + 'px';
  box.style.top = (c.bottom + 8 + box.offsetHeight > innerHeight ? Math.max(8, c.top - box.offsetHeight - 8) : c.bottom + 8) + 'px';
  renderLinkSugg();
  $('#le-target').focus();
  $('#le-target').select();
}
function renderLinkSugg(rebuild = true) {
  const q = $('#le-target').value.trim();
  const list = $('#le-sugg');
  if (rebuild) {
    linkEd.sugg = [];
    if (q && !isExternalUrl(q)) {
      const hash = q.indexOf('#');
      if (hash >= 0) {
        const t = q.slice(0, hash), hq = q.slice(hash + 1).toLowerCase();
        for (const hd of headingsFor(t)) if (!hq || hd.text.toLowerCase().includes(hq)) linkEd.sugg.push({ value: `${t}#${hd.text}`, label: hd.text, detail: (t || 'this note') + ' · H' + hd.level });
      } else {
        const ql = q.toLowerCase();
        for (const n of state.index.notes.values()) {
          const names = [n.title, ...n.aliases];
          const hit = names.find((x) => x.toLowerCase().includes(ql));
          if (hit) linkEd.sugg.push({ value: hit, label: hit, detail: hit === n.title ? dirOf(n.path) : '→ ' + n.title, score: (hit.toLowerCase().startsWith(ql) ? 2 : 0) - hit.length / 100 });
        }
        linkEd.sugg.sort((a, b) => b.score - a.score);
      }
      linkEd.sugg = linkEd.sugg.slice(0, 8);
    }
  }
  list.replaceChildren(...linkEd.sugg.map((s, i) => h('div', { class: 'suggest-item' + (i === linkEd.sel ? ' sel' : ''), onmousedown: (e) => { e.preventDefault(); $('#le-target').value = s.value; linkEd.sel = -1; renderLinkSugg(); $('#le-target').focus(); } }, h('span', {}, s.label), h('small', {}, s.detail || ''))));
  if (linkEd.sel >= 0) list.children[linkEd.sel]?.scrollIntoView({ block: 'nearest' });
  const res = q && !isExternalUrl(q) ? state.index.resolve(q.split('#')[0], state.current?.path) : null;
  $('#le-hint').textContent = !q ? 'A note name, Note#Heading, #Heading in this note, or a web address' : isExternalUrl(q) ? 'Web link: opens in your browser' : q.startsWith('#') ? 'A heading in this note' : res ? `Links to “${titleOf(res)}”` : `New note “${q.split('#')[0]}” (created when you open the link)`;
}
function closeLinkEditor(refocus) { if (!linkEd) return; linkEd = null; $('#link-editor').hidden = true; if (refocus) focusDoc(); }
function applyLink() {
  if (!linkEd) return;
  const { l, range, selText } = linkEd;
  const q = $('#le-target').value.trim();
  let label = $('#le-label').value.trim();
  closeLinkEditor(false);
  if (!q) { if (l) removeLink(l); else focusDoc(); return; }
  let spec;
  if (isExternalUrl(q)) spec = { kind: 'md', url: normUrl(q), text: label || selText || q };
  else {
    const hash = q.indexOf('#');
    const target = (hash >= 0 ? q.slice(0, hash) : q).trim(), heading = hash >= 0 ? q.slice(hash + 1).trim() || null : null;
    if (!label && selText && !l && selText.trim() !== q) label = selText.trim();
    spec = { kind: 'wiki', target, heading, label: label && label !== target ? label : null, embed: l?.embed };
  }
  if (isRich()) rich.setLink(range.from, range.to, spec);
  else {
    const md = spec.kind === 'wiki' ? linkMarkdown(spec) : `[${spec.text.replace(/([[\]])/g, '\\$1')}](${/\s/.test(spec.url) ? `<${spec.url}>` : spec.url})`;
    editor.replaceRange(range.from, range.to, (spec.embed ? '!' : '') + md);
  }
}
function removeLink(l) {
  if (isRich()) return rich.unlink(l);
  const text = l.kind === 'wiki' ? l.label || l.target || l.heading || '' : l.kind === 'md' ? l.text : l.url;
  editor.replaceRange(l.from, l.to, text);
}

// ---------------------------------------------------------------- editor context menu
/** {table, row, col} of the table cell at an editor position (row 0 = header row), or null. */
function tableCellAt(pos) {
  if (isRich()) return rich.tableCellAt(pos);
  const text = docText();
  const { raw, body } = splitFrontmatter(text);
  const off = pos - raw.length;
  if (off < 0) return null;
  const line = body.slice(0, off).split('\n').length - 1;
  const tables = parseTables(body);
  const table = tables.findIndex((t) => t.start <= line && line <= t.end);
  if (table < 0 || line === tables[table].start + 1) return null;
  const lineText = body.split('\n')[line];
  const before = lineText.slice(0, off - body.lastIndexOf('\n', off - 1) - 1);
  const col = (before.match(/(?<!\\)\|/g) || []).length - (/^\s*\|/.test(lineText) ? 1 : 0);
  return { table, row: line === tables[table].start ? 0 : line - tables[table].start - 1, col: Math.max(0, col) };
}
/** "Copy reference" for a figure in a table: {{Note#Row > Column}}. */
function cellReferenceItem(pos) {
  const c = tableCellAt(pos);
  if (!c || c.row === 0) return null;
  const r = valueRefFor(docText(), titleOf(state.current.path), c.table, c.row - 1, c.col);
  if (!r) return null;
  return { label: 'Copy reference', run: () => { copyText(r.ref); toast(r.ambiguous ? `Copied ${r.ref}. Another table has the same row and column: add a ^name under this table to tell them apart.` : `Copied ${r.ref}`); } };
}
function editorMenu(e, info) {
  if (!state.current) return;
  const a = ed();
  const l = info.link;
  const sel = a.selection();
  const hasSel = sel.from !== sel.to;
  const cur = state.current.path;
  const items = [];
  let linked = null;
  const w = info.writing;
  if (w && w.rule === 'spell') {
    const word = w.word.trim();
    const sug = suggestSpelling(word);
    for (const x of sug) items.push({ label: x, run: () => w.replace(x) });
    if (!sug.length) items.push({ label: 'No spelling suggestions', disabled: true });
    items.push(null, { label: `Add “${word}” to the dictionary`, run: () => { setWriting('dictionary', [...new Set([...(prefs.writing.dictionary || []), word])]); toast(`Added “${word}” to your dictionary (Settings › Writing)`); } }, { label: 'Spelling settings…', run: () => openSettings('writing') }, null);
  } else if (w) {
    items.push({ label: w.label + ': ' + w.message, disabled: true });
    for (const x of w.expected.slice(0, 4)) items.push({ label: `Change to “${x}”`, run: () => w.replace(x) });
    if (!w.expected.length && /leave it out/.test(w.message)) items.push({ label: `Remove “${w.word}”`, run: () => w.replace('') });
    if (safeFix(w)) items.push({ label: 'Fix all safe issues in this note', run: () => fixSafe() });
    const word = w.word.trim().toLowerCase();
    if (w.rule !== 'readability' && word.length < 40) items.push({ label: `Ignore “${word}” from now on`, run: () => { setWriting('ignore', [...new Set([...prefs.writing.ignore, word])]); toast(`“${word}” won't be flagged again. Undo in Settings › Writing.`); } });
    items.push({ label: `Turn off “${w.label}”`, run: () => setWriting(w.rule, false) }, { label: 'Writing settings…', run: () => openSettings('writing') }, null);
  }
  if (l) {
    const internal = l.kind === 'wiki' || (l.url && !isExternalUrl(l.url));
    linked = l.kind === 'wiki' && l.target ? state.index.resolve(l.target, cur) : null;
    const exists = !internal || linked || (l.kind === 'wiki' && !l.target) || l.kind === 'md';
    items.push({ label: !internal ? (state.miller.on ? 'Open in a column' : 'Open in browser') : exists ? 'Open link' : `Create “${l.target}”`, run: () => openLink(l) });
    if (!internal && state.miller.on) items.push({ label: 'Open in browser', run: () => openExternal(l.url) });
    if (internal && exists) items.push({ label: 'Open in a window', key: 'Middle-click', run: () => openLink(l, { popup: true }) });
    items.push({ label: 'Edit link…', key: 'Ctrl+K', run: () => editLink() });
    items.push({ label: 'Copy link', run: () => copyText(linkMarkdown(l)) });
    items.push({ label: 'Remove link', run: () => removeLink(l) });
    items.push(null);
  }
  if (info.mention) {
    const mp = info.mention.path;
    items.push({ label: `Open “${titleOf(mp)}”`, key: 'Ctrl+click', run: () => openPath(mp) }, { label: 'Open in a window', run: () => openPopup(mp) }, { label: 'Link this mention', key: 'Alt+Enter', run: () => { if (isRich()) rich.editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })); else editor.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', altKey: true, bubbles: true })); } }, null);
  }
  const refItem = cellReferenceItem(info.pos);
  if (refItem) items.push(refItem, null);
  items.push(
    { label: 'Cut', key: 'Ctrl+X', disabled: !hasSel, run: () => { focusDoc(); document.execCommand('cut'); } },
    { label: 'Copy', key: 'Ctrl+C', disabled: !hasSel, run: () => { focusDoc(); document.execCommand('copy'); } },
    { label: 'Paste', key: 'Ctrl+V', run: () => pasteFromClipboard(false) },
    { label: 'Paste as plain text', key: 'Ctrl+Shift+V', run: () => pasteFromClipboard(true) },
    null,
  );
  const f = (label, cmd, key) => ({ label, key, run: () => a.format(cmd) });
  items.push(
    { label: 'Format', sub: [f('Bold', 'bold', 'Ctrl+B'), f('Italic', 'italic', 'Ctrl+I'), f('Strikethrough', 'strike', 'Ctrl+Shift+X'), f('Inline code', 'code', 'Ctrl+E'), f('Highlight', 'highlight', 'Ctrl+Shift+H'), null, f('Clear formatting', 'clear')] },
    isRich() && rich.inTable() ? { label: 'Table', sub: [f('Add row above', 'rowAbove'), f('Add row below', 'rowBelow'), f('Add column left', 'colLeft'), f('Add column right', 'colRight'), null, f('Delete row', 'delRow'), f('Delete column', 'delCol'), f('Header row on/off', 'headerRow'), null, f('Delete table', 'delTable')] } : null,
    { label: 'Paragraph', sub: [f('Heading 1', 'h1'), f('Heading 2', 'h2'), f('Heading 3', 'h3'), f('Normal text', 'paragraph'), null, f('Bulleted list', 'bullet'), f('Numbered list', 'ordered'), f('Checklist', 'task'), f('Quote', 'quote'), f('Code block', 'codeblock')] },
    { label: 'Insert', sub: [{ label: 'Link…', key: 'Ctrl+K', run: () => editLink() }, f('Table', 'table'), f('Divider', 'hr'), { label: 'Data table…', run: () => insertDataTable() }, { label: 'Embed or value…', key: '{{', run: () => openPalette('{') }] },
  );
  const head = headingContext(info.pos);
  items.push({ label: 'Refactor', sub: [
    { label: head ? `Extract “${head.text}” to a new note` : 'Extract this section to a new note', disabled: !head, run: () => extractSectionHere(info.pos) },
    { label: linked && linked !== cur ? `Merge “${titleOf(linked)}” into this note` : 'Merge a linked note into this one', disabled: !(linked && linked !== cur), run: () => mergeLinkedHere(l, info.pos) },
    null,
    { label: head ? `Copy link to “${head.text}”` : 'Copy link to this section', disabled: !head, run: () => copyText(`[[${titleOf(cur)}#${head.text}]]`) },
    { label: 'Link all mentions in this note', run: () => runCommand('autolink') },
  ] });
  if (prefs.ai && (rwState !== 'unavailable' || aiState === 'available')) items.push({ label: 'Rewrite', disabled: !hasSel, sub: Object.entries(REWRITE_STYLES).map(([k, v]) => ({ label: k === 'plain' ? 'Rewrite' : v.label.replace('Rewrite ', '').replace(/^./, (c) => c.toUpperCase()), run: () => rewriteSelection(k) })) });
  items.push(null, { label: 'Find and replace…', key: 'Ctrl+H', run: () => openFind(true) });
  showMenu(e, items);
}
async function pasteFromClipboard(plain) {
  let html = '', text = '';
  try {
    if (!plain && navigator.clipboard.read) {
      for (const item of await navigator.clipboard.read()) {
        if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
        if (item.types.includes('text/plain')) text = await (await item.getType('text/plain')).text();
      }
    } else text = await navigator.clipboard.readText();
  } catch { return toast('Edge blocked reading the clipboard here. Use Ctrl+V instead.', { bad: true }); }
  const dt = new DataTransfer();
  if (html && !plain) dt.setData('text/html', html);
  if (text) dt.setData('text/plain', text);
  focusDoc();
  const target = isRich() ? rich.editor.view.dom : editor.view.contentDOM;
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}

// ---------------------------------------------------------------- refactoring
/** The heading whose section holds `pos` (editor position): {text, offset} with offset into the Markdown. */
function headingContext(pos) {
  const text = docText();
  const fm = splitFrontmatter(text).raw.length;
  const hs = headingsOf(text.slice(fm));
  if (!hs.length) return null;
  if (!isRich()) {
    let hd = null; for (const x of hs) if (x.start + fm <= pos) hd = x;
    return hd ? { text: plainText(hd.text), offset: hd.start + fm } : null;
  }
  const rh = rich.headingAt(pos);
  if (!rh) return null;
  const n = rich.occurrence(rh.pos + 1, 'heading', rh.text);
  const same = hs.filter((x) => plainText(x.text) === rh.text);
  const hd = same[Math.max(0, n)];
  return hd ? { text: rh.text, offset: hd.start + fm } : null;
}
/** Markdown offsets of the [[link]] `l` (editor link) in the note text. */
function linkOffsets(l, pos, text) {
  if (!isRich()) return { from: l.from, to: l.to };
  const n = Math.max(0, rich.occurrence(l.from ?? pos, 'wiki', { target: l.target, heading: l.heading }));
  const masked = maskCode(text);
  let k = 0;
  for (const m of masked.matchAll(WIKI_RE)) {
    if (m[2].trim() !== (l.target || '').trim() || (m[3] ? m[3].slice(1) : null) !== (l.heading || null)) continue;
    if (k++ === n) return { from: m.index, to: m.index + m[0].length };
  }
  return null;
}
/** Apply fn(text, path) to every other note's text (safely, on the latest version on disk). Returns what changed, for undo. */
async function relinkNotes(fn, skip = new Set()) {
  const changes = [];
  for (const [p, t] of [...state.index.text]) {
    if (skip.has(p) || fn(t, p) === t) continue;
    try {
      const out = await state.vault.editNote(p, (x) => fn(x, p));
      if (out != null) { changes.push({ path: p, before: t, after: out }); state.index.set(p, out); state.search.upsertKeyword(p); }
    } catch (e) { toast(e.message, { bad: true }); }
  }
  return changes;
}
async function undoRelinks(changes) { for (const c of changes) await state.vault.editNote(c.path, (t) => (t === c.after ? c.before : t)).catch(() => {}); }
/** Which note a link reaches, as things stand now: (link, in note, path) => boolean. */
function linkFinder() {
  const snap = new NoteIndex();
  snap.notes = new Map(state.index.notes);
  return (l, src, path) => (snap.resolve(l.kind === 'md' ? joinPath(dirOf(src), l.target) : l.target, src) === path);
}

async function extractSectionHere(pos) {
  const cur = state.current;
  if (!cur) return;
  const head = headingContext(pos);
  if (!head) return toast('Put the cursor in a section that has a heading');
  const text = docText();
  let r = extractSection(text, head.offset);
  if (!r?.title) return toast('That heading has no text to use as a title');
  let newPath = await state.vault.uniquePath(joinPath(dirOf(cur.path), safeName(r.title) + '.md'));
  r = extractSection(text, head.offset, stem(newPath));
  newPath = await state.vault.createFile(newPath, r.newNote);
  replaceDoc(r.text);
  await saveNow();
  // links elsewhere to [[This#Heading]] now point at the new note
  const reaches = linkFinder(), title = r.title.toLowerCase(), subs = new Set(headingsOf(r.newNote).map((x) => plainText(x.text).toLowerCase()));
  const changes = await relinkNotes((t, p) => mapLinks(t, (l) => {
    if (l.kind !== 'wiki' || !l.head || !reaches(l, p, cur.path)) return null;
    const hh = l.head.trim();
    if (hh.toLowerCase() === title) return { target: stem(newPath), head: null };
    return subs.has(hh.toLowerCase()) ? { target: stem(newPath) } : null;
  }), new Set([cur.path, newPath]));
  await scan(); renderTree();
  toast(`Moved “${r.title}” to its own note${changes.length ? `, updated links in ${changes.length} note${changes.length > 1 ? 's' : ''}` : ''}`, {
    action: 'Undo', ms: 10000,
    onAction: async () => { if (state.current?.path === cur.path) { replaceDoc(text); await saveNow(); } else await state.vault.editNote(cur.path, (t) => (t === r.text ? text : t)); await undoRelinks(changes); await state.vault.trash(newPath); await scan(); renderTree(); },
  });
}

async function mergeLinkedHere(l, pos) {
  const cur = state.current;
  const p = l && state.index.resolve(l.target, cur.path);
  if (!p || p === cur.path) return;
  const text = docText();
  const off = linkOffsets(l, pos, text);
  if (!off) return toast('Couldn’t find that link in the note', { bad: true });
  await saveNow();
  const other = (await state.vault.readTextOrNull(p)) ?? state.index.text.get(p) ?? '';
  const otherTitle = titleOf(p), curTitle = titleOf(cur.path);
  const out = mergeLinked(text, off.from, off.to, other, otherTitle, l.label);
  replaceDoc(out);
  await saveNow();
  const reaches = linkFinder();
  const changes = await relinkNotes((t, src) => mapLinks(t, (l) => {
    if (!reaches(l, src, p)) return null;
    if (l.kind === 'md') return { target: relPath(dirOf(src), cur.path) };
    const target = linkName(state.index, cur.path, src);
    return l.kind === 'value' ? { target } : { target, head: l.head || otherTitle, label: l.label ?? (l.head ? null : l.target) };
  }), new Set([cur.path, p]));
  const trashed = await state.vault.trash(p);
  await scan(); renderTree();
  toast(`Merged “${otherTitle}” into this note${changes.length ? ` and updated links in ${changes.length} note${changes.length > 1 ? 's' : ''}` : ''}`, {
    action: 'Undo', ms: 10000,
    onAction: async () => {
      await state.vault.restore(trashItem(p, trashed));
      if (state.current?.path === cur.path) { replaceDoc(text); await saveNow(); } else await state.vault.editNote(cur.path, (t) => (t === out ? text : t));
      await undoRelinks(changes);
      await scan(); renderTree();
    },
  });
}

// ---------------------------------------------------------------- find & replace in the open note
const findOpts = { caseSensitive: false, wholeWord: false, regex: false };
function initFind() {
  const q = $('#find-q'), r = $('#find-r');
  q.addEventListener('input', () => updateFind(true));
  q.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); findGo(e.shiftKey ? -1 : 1); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  r.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (e.ctrlKey || e.metaKey) replaceAllInNote(); else replaceOne(); }
    if (e.key === 'Escape') { e.preventDefault(); closeFind(); }
  });
  $$('#find-bar [data-opt]').forEach((b) => (b.onclick = () => { const k = b.dataset.opt; findOpts[k] = !findOpts[k]; b.classList.toggle('on', findOpts[k]); updateFind(true); q.focus(); }));
  $('#find-next').onclick = () => findGo(1);
  $('#find-prev').onclick = () => findGo(-1);
  $('#find-close').onclick = () => closeFind();
  $('#find-expand').onclick = () => { const row = $('#find-replace-row'); row.hidden = !row.hidden; $('#find-expand').classList.toggle('on', !row.hidden); (row.hidden ? q : r).focus(); };
  $('#find-rep').onclick = () => replaceOne();
  $('#find-all').onclick = () => replaceAllInNote();
  $('#find-global').onclick = () => openGlobalReplace($('#find-q').value, $('#find-r').value);
}
/** True while the find bar is searching an open PDF rather than the note. */
const findInPdf = () => !!pdfPath;
function syncFindPlaceholder() {
  const pdf = findInPdf();
  $('#find-bar').classList.toggle('pdf', pdf);
  $('#find-q').placeholder = pdf ? 'Find in this PDF' : 'Find in this note';
}
function openFind(replace) {
  if (!state.current && !findInPdf()) return;
  const bar = $('#find-bar');
  const sel = findInPdf() ? ($('#pdf-view').contains(getSelection()?.anchorNode) ? String(getSelection()) : '') : ed().selection().text;
  bar.hidden = false;
  syncFindPlaceholder();
  $('#find-replace-row').hidden = !replace && $('#find-replace-row').hidden;
  if (replace) $('#find-replace-row').hidden = false;
  $('#find-expand').classList.toggle('on', !$('#find-replace-row').hidden);
  if (sel && !sel.includes('\n') && sel.length < 200) $('#find-q').value = sel;
  $('#find-q').focus();
  $('#find-q').select();
  updateFind(false);
}
function closeFind() {
  $('#find-bar').hidden = true;
  editor.findSet(null); rich.findSet(null);
  if (findInPdf()) { pdfApi?.find(''); $('#pdf-scroll').focus(); } else focusDoc();
}
function findGo(dir) {
  if (findInPdf()) { const q = $('#find-q').value; if (q) pdfFind(q, dir < 0); return; }
  ed().findGo(dir);
  updateFindCount();
}
/** pdf.js finds plain text only, so the regular-expression option doesn't apply to PDFs. */
const pdfFind = (q, previous = false, move = true) => pdfApi?.find(q, { previous, move, caseSensitive: findOpts.caseSensitive, entireWord: findOpts.wholeWord });
function findRegex() { return buildRegex($('#find-q').value, findOpts); }
function updateFind(go) {
  if ($('#find-bar').hidden) return;
  if (findInPdf()) {
    editor.findSet(null); rich.findSet(null);
    $('#find-count').classList.remove('bad');
    const q = $('#find-q').value;
    if (!q) pdfMatches = { current: 0, total: 0 };
    pdfFind(q, false, false);
    updateFindCount();
    return;
  }
  const re = findRegex();
  if (re?.error) { ed().findSet(null); $('#find-count').textContent = 'Invalid pattern'; $('#find-count').classList.add('bad'); return; }
  $('#find-count').classList.remove('bad');
  const n = ed().findSet(re);
  if (go && n) ed().findGo(0);
  updateFindCount();
}
function updateFindCount() {
  if (findInPdf()) { const { current, total } = pdfMatches; $('#find-count').textContent = !$('#find-q').value ? '' : total ? `${current || '–'} of ${total}` : 'No results'; return; }
  const { count, index } = ed().findInfo();
  $('#find-count').textContent = !$('#find-q').value ? '' : count ? `${index >= 0 ? index + 1 : '–'} of ${count}${count >= 10000 ? '+' : ''}` : 'No results';
}
/** Re-run the search after the note or the mode changes. */
function refreshFind() { if (!$('#find-bar').hidden && !findInPdf()) { (isRich() ? editor : rich).findSet(null); updateFind(false); } }
const expandFor = () => { const rep = $('#find-r').value; return (m) => expandReplacement(m, rep, findOpts.regex); };
function replaceOne() { ed().findReplace(expandFor()); updateFindCount(); }
function replaceAllInNote() { const n = ed().findReplaceAll(expandFor()); toast(n ? `Replaced ${n}` : 'Nothing to replace'); updateFind(false); }

// ---------------------------------------------------------------- start screen: pinned and recent notes
function togglePin(p) {
  const i = state.pins.indexOf(p);
  if (i >= 0) state.pins.splice(i, 1); else state.pins.unshift(p);
  saveMetaSoon();
  toast(i >= 0 ? `Unpinned “${titleOf(p)}”` : `Pinned “${titleOf(p)}”`);
  renderHome();
  renderPins();
}
/** The Pinned pane at the bottom of Files: collapsible, drag to reorder. */
function renderPins() {
  const pane = $('#pins-pane');
  if (!pane) return;
  const pins = state.pins.filter((p) => state.index.notes.has(p));
  pane.hidden = !pins.length;
  pane.classList.toggle('closed', !prefs.pinsOpen);
  $('#pins-count').textContent = pins.length;
  const cur = state.current?.path;
  $('#pins-list').replaceChildren(...pins.map((p) => h('div', { class: 'tree-item pin-item' + (p === cur ? ' active' : ''), title: p, draggable: 'true', dataset: { path: p },
    onclick: (e) => { if (!e.target.closest('.pin-x')) openNote(p); },
    onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); openPopup(p); } },
    oncontextmenu: (e) => showMenu(e, [['Open', () => openNote(p)], ['Open in a window', () => openPopup(p)], null, ['Unpin', () => togglePin(p)]]),
    ondragstart: (e) => { e.dataTransfer.setData('text/x-sak-pin', p); e.dataTransfer.effectAllowed = 'move'; },
    ondragover: (e) => { if (e.dataTransfer.types.includes('text/x-sak-pin')) e.preventDefault(); },
    ondrop: (e) => { const from = e.dataTransfer.getData('text/x-sak-pin'); if (!from || from === p) return; e.preventDefault(); state.pins.splice(state.pins.indexOf(from), 1); state.pins.splice(state.pins.indexOf(p), 0, from); saveMetaSoon(); renderPins(); renderHome(); },
  }, h('span', { style: 'width:14px;flex:none' }), h('span', { html: ICON.note }), h('span', { class: 'name' }, titleOf(p)),
    h('button', { type: 'button', class: 'icon-btn pin-x', title: 'Unpin', onclick: () => togglePin(p), html: '<svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8"/></svg>' }))));
}
function renderHome() {
  if ($('#empty-state').hidden) return;
  const item = (p, pinned) => h('div', { class: 'home-item', tabindex: '0', dataset: { path: p }, onclick: (e) => { if (!e.target.closest('.home-unpin')) openNote(p); }, onkeydown: (e) => { if (e.key === 'Enter') openNote(p); }, onauxclick: (e) => { if (e.button === 1) { e.preventDefault(); openPopup(p); } } },
    h('span', { class: 'home-ic', html: ICON.note }), h('span', { class: 'home-t' }, titleOf(p)), dirOf(p) ? h('span', { class: 'home-p' }, dirOf(p)) : null,
    pinned ? h('button', { class: 'icon-btn home-unpin', title: 'Unpin', onclick: () => togglePin(p), html: '<svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15"/></svg>' }) : null);
  const pins = state.pins.filter((p) => state.index.notes.has(p));
  const recent = Object.entries(state.myUsage).filter(([p, u]) => u.last && state.index.notes.has(p) && !pins.includes(p)).sort((a, b) => b[1].last - a[1].last).slice(0, 8).map(([p]) => p);
  $('#home-pinned').hidden = !pins.length;
  $('#home-recent').hidden = !recent.length;
  $('#home-pinned-list').replaceChildren(...pins.map((p) => item(p, true)));
  $('#home-recent-list').replaceChildren(...recent.map((p) => item(p, false)));
}

// ---------------------------------------------------------------- jump to a search match
/** A regex for the first words of the passage at `idx` (for matches found by meaning). */
function passageRegex(body, idx) {
  let line = body.slice(idx).split('\n').find((l) => plainText(l).trim()) || '';
  const words = plainText(line).match(/[\p{L}\p{N}$']+/gu) || [];
  if (!words.length) return null;
  return new RegExp(words.slice(0, 10).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^\\p{L}\\p{N}$\']+'), 'giu');
}
let flashTimer = 0;
/** Highlight the search matches in the open note and scroll to the first one at or after `offset`. */
function flashPassage(re, offset) {
  if (!state.current || !re || !$('#find-bar').hidden) return offset != null && scrollToOffset(offset);
  const e = ed();
  // start from the matching passage, not the top
  if (offset != null) {
    if (isRich()) {
      const text = state.current.text;
      const before = text.slice(splitFrontmatter(text).raw.length, offset);
      rich.editor.commands.setTextSelection(1);
      e.findSet(re);
      const total = (before.match(new RegExp(re.source, re.flags)) || []).length; // matches before the passage
      for (let i = 0; i <= total; i++) e.findGo(i === 0 ? 0 : 1);
    } else {
      editor.view.dispatch({ selection: { anchor: offset } });
      e.findSet(re);
      e.findGo(0);
    }
  } else { e.findSet(re); e.findGo(0); }
  $('#pane-edit').classList.add('search-flash');
  clearTimeout(flashTimer);
  flashTimer = setTimeout(clearFlash, 8000);
}
function clearFlash() {
  clearTimeout(flashTimer);
  flashTimer = 0;
  $('#pane-edit').classList.remove('search-flash', 'answer-flash');
  if ($('#find-bar').hidden) { rich?.findSet(null); editor?.findSet(null); }
}

// ---------------------------------------------------------------- find & replace in all notes
let grState = null;
function openGlobalReplace(q = '', r = '') {
  const d = $('#replace-dialog');
  if (q) $('#gr-q').value = q;
  if (r) $('#gr-r').value = r;
  const sel = $('#gr-folder');
  const keep = sel.value;
  sel.replaceChildren(h('option', { value: '' }, 'All notes'), ...[...state.dirs].sort().map((x) => h('option', { value: x }, x)));
  sel.value = keep && state.dirs.has(keep) ? keep : '';
  if (!d.open) d.showModal();
  $('#gr-q').focus();
  runGlobalFind();
}
function initGlobalReplace() {
  const run = debounce(runGlobalFind, 200);
  ['#gr-q', '#gr-r'].forEach((s) => $(s).addEventListener('input', run));
  $$('#replace-dialog input[type=checkbox], #gr-folder').forEach((x) => x.addEventListener('change', runGlobalFind));
  $('#gr-go').onclick = () => applyGlobalReplace();
}
async function runGlobalFind() {
  await saveNow();
  const box = $('#gr-results');
  const opts = { caseSensitive: $('#gr-case').checked, wholeWord: $('#gr-word').checked, regex: $('#gr-regex').checked };
  const re = buildRegex($('#gr-q').value, opts);
  const folder = $('#gr-folder').value;
  grState = { re, opts, rep: $('#gr-r').value, notes: [] };
  box.replaceChildren();
  $('#gr-go').disabled = true;
  if (!re) { box.append(h('div', { class: 'hint' }, 'Type what to find. Matches are in the Markdown text of every note.')); $('#gr-summary').textContent = ''; return; }
  if (re.error) { box.append(h('div', { class: 'hint bad' }, 'Invalid pattern: ' + re.error)); return; }
  const coll = new Intl.Collator(undefined, { numeric: true });
  const paths = [...state.index.text.keys()].filter((p) => !folder || p.startsWith(folder + '/')).sort(coll.compare);
  let total = 0;
  for (const p of paths) {
    const text = state.index.text.get(p);
    const ms = noteMatches(text, re, { includeFrontmatter: $('#gr-fm').checked });
    if (!ms.length) continue;
    const note = { path: p, text, matches: ms, picked: new Set(ms.map((_, i) => i)) };
    grState.notes.push(note);
    total += ms.length;
  }
  const rep = $('#gr-r').value;
  for (const note of grState.notes.slice(0, 300)) {
    const head = h('label', { class: 'gr-note' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { note.picked = e.target.checked ? new Set(note.matches.map((_, i) => i)) : new Set(); group.querySelectorAll('.gr-hit input').forEach((c) => (c.checked = e.target.checked)); updateGrSummary(); } }), h('b', {}, titleOf(note.path)), h('span', { class: 'muted' }, ` ${dirOf(note.path)} · ${note.matches.length}`));
    const group = h('div', { class: 'gr-group' }, head);
    note.matches.slice(0, 40).forEach((m, i) => {
      const c = matchContext(note.text, m.index, m.length);
      const after = expandReplacement(m, rep, opts.regex);
      group.append(h('label', { class: 'gr-hit' }, h('input', { type: 'checkbox', checked: true, onchange: (e) => { e.target.checked ? note.picked.add(i) : note.picked.delete(i); updateGrSummary(); } }), h('span', { class: 'ln' }, c.line), h('span', { class: 'ctx' }, c.before, h('del', {}, c.match), rep || opts.regex ? h('ins', {}, after) : null, c.after)));
    });
    if (note.matches.length > 40) group.append(h('div', { class: 'hint' }, `…and ${note.matches.length - 40} more in this note (included)`));
    box.append(group);
  }
  if (!grState.notes.length) box.append(h('div', { class: 'hint' }, 'No matches.'));
  updateGrSummary();
  void total;
}
function updateGrSummary() {
  const notes = grState.notes.filter((n) => n.picked.size);
  const n = notes.reduce((s, x) => s + x.picked.size + (x.matches.length > 40 && x.picked.size ? 0 : 0), 0);
  $('#gr-summary').textContent = grState.notes.length ? `${grState.notes.reduce((s, x) => s + x.matches.length, 0)} matches in ${grState.notes.length} notes` : '';
  $('#gr-go').disabled = !n;
  $('#gr-go').textContent = n ? `Replace ${n} in ${notes.length} note${notes.length > 1 ? 's' : ''}` : 'Replace';
}
async function applyGlobalReplace() {
  const g = grState;
  if (!g?.re || g.re.error) return;
  await saveNow();
  const rep = $('#gr-r').value;
  const changes = [];
  let count = 0;
  for (const note of g.notes) {
    if (!note.picked.size) continue;
    try {
      const out = await state.vault.editNote(note.path, (t) => {
        const ms = noteMatches(t, g.re, { includeFrontmatter: $('#gr-fm').checked }).filter((_, i) => note.picked.has(i));
        return applyReplacements(t, ms, rep, g.opts.regex);
      });
      if (out == null) continue;
      count += note.picked.size;
      changes.push({ path: note.path, before: note.text, after: out });
      state.index.set(note.path, out);
      state.search.upsertKeyword(note.path);
      if (state.current?.path === note.path) { state.current.text = state.current.base = out; loadDoc(out); }
    } catch (e) { toast(e.message, { bad: true }); }
  }
  $('#replace-dialog').close();
  queueEmbed();
  renderInspector();
  toast(`Replaced ${count} in ${changes.length} note${changes.length === 1 ? '' : 's'}`, { action: 'Undo', ms: 12000, onAction: async () => {
    await undoRelinks(changes);
    for (const c of changes) { const t = await state.vault.readTextOrNull(c.path); if (t != null) { state.index.set(c.path, t); if (state.current?.path === c.path) { state.current.text = state.current.base = t; loadDoc(t); } } }
    toast('Replacements undone');
  } });
}

// ---------------------------------------------------------------- fix safe issues in all notes
// The same fixes as "Fix safe issues in this note", across the folder. Shows every
// change first; applies through editNote (re-reads each note, so nothing written
// meanwhile is overwritten); records a page-history version per note; keeps the
// batch in .sak/fix-all.<userId>.json so it can be undone later.
let fixAllState = null;
const FIXALL_META = 'fix-all';
/** Why a note is left out of "Fix safe issues in all notes", or ''. */
function fixAllSkip(path, text) {
  const rates = (state.settings.ratesFolder || 'Rates').replace(/^\/+|\/+$/g, '');
  if (rates && (path.startsWith(rates + '/'))) return 'rates';
  if (text.includes('<!-- sak:rates start')) return 'rates';
  if (path === state.settings.vocabulary) return 'vocabulary';
  return '';
}
async function openFixAll() {
  if (!state.vault) return toast('Open a folder first');
  if (!prefs.writing.enabled) return toast('The writing helper is off (Settings › Writing)');
  await saveNow();
  const d = $('#fixall-dialog');
  const box = $('#fa-results');
  const coll = new Intl.Collator(undefined, { numeric: true });
  const paths = [...state.index.text.keys()].filter(isNote).sort(coll.compare);
  fixAllState = { notes: [], skipped: 0, run: {} };
  const run = fixAllState.run;
  box.replaceChildren(h('div', { class: 'hint' }, 'Checking notes…'));
  $('#fa-summary').textContent = '';
  $('#fa-go').disabled = true;
  if (!d.open) d.showModal();
  let t0 = performance.now();
  for (let i = 0; i < paths.length; i++) {
    if (fixAllState?.run !== run || !d.open) return; // closed or started again
    const p = paths[i];
    const text = state.index.text.get(p);
    if (text == null) continue;
    if (fixAllSkip(p, text)) { fixAllState.skipped++; continue; }
    const fixes = noteFixes(text, checkWriting, safeFix);
    if (fixes.length) { const ids = fixIds(fixes); fixes.forEach((f, k) => { f.id = ids[k]; f.on = true; f.kind = fixKind(f); }); fixAllState.notes.push({ path: p, text, fixes }); }
    if (performance.now() - t0 > 40) { $('#fa-summary').textContent = `Checking ${i + 1} of ${paths.length}…`; await new Promise((r) => setTimeout(r)); t0 = performance.now(); }
  }
  renderFixAll();
}
/** The preview, grouped by kind of fix (each "utilise → use", each Style Manual rule); tick or untick a fix or a whole group. */
function renderFixAll() {
  const g = fixAllState;
  const box = $('#fa-results');
  box.replaceChildren();
  const groups = new Map();
  for (const note of g.notes) for (const f of note.fixes) {
    let gr = groups.get(f.kind.key);
    if (!gr) groups.set(f.kind.key, (gr = { kind: f.kind, items: [] }));
    gr.items.push({ note, f });
  }
  const coll = new Intl.Collator(undefined, { numeric: true });
  const sorted = [...groups.values()].sort((a, b) => b.items.length - a.items.length || coll.compare(a.kind.label, b.kind.label));
  for (const gr of sorted) {
    const all = h('input', { type: 'checkbox' });
    const sync = () => { const on = gr.items.filter((x) => x.f.on).length; all.checked = on === gr.items.length; all.indeterminate = on > 0 && on < gr.items.length; };
    const rows = [];
    all.onchange = () => { for (const x of gr.items) x.f.on = all.checked; rows.forEach((c) => (c.checked = all.checked)); sync(); updateFixAllSummary(); };
    const body = h('div', { class: 'fa-items' });
    const head = h('div', { class: 'gr-note fa-head' },
      h('label', { class: 'fa-pick' }, all, h('b', {}, gr.kind.label)), h('span', { class: 'muted' }, ` ${gr.kind.tag} · ${gr.items.length}`),
      h('button', { type: 'button', class: 'btn ghost fa-toggle', 'aria-expanded': 'false', onclick: (e) => { const open = body.hidden; body.hidden = !open; e.currentTarget.setAttribute('aria-expanded', String(open)); e.currentTarget.textContent = open ? 'Hide' : 'Show'; } }, 'Show'));
    body.hidden = sorted.length > 1 && g.notes.reduce((n, x) => n + x.fixes.length, 0) > 60;
    { const tg = head.querySelector('.fa-toggle'); tg.textContent = body.hidden ? 'Show' : 'Hide'; tg.setAttribute('aria-expanded', String(!body.hidden)); }
    for (const { note, f } of gr.items.slice(0, 200)) {
      const c = matchContext(note.text, f.from, f.to - f.from, 40);
      const cb = h('input', { type: 'checkbox', checked: f.on, onchange: (e) => { f.on = e.target.checked; sync(); updateFixAllSummary(); } });
      rows.push(cb);
      body.append(h('label', { class: 'gr-hit' }, cb, h('span', { class: 'fa-note' }, titleOf(note.path)), h('span', { class: 'ctx' }, c.before, h('del', {}, c.match), h('ins', {}, f.now), c.after)));
    }
    if (gr.items.length > 200) body.append(h('div', { class: 'hint' }, `…and ${gr.items.length - 200} more (they follow the group’s tick)`));
    sync();
    box.append(h('div', { class: 'gr-group' }, head, body));
  }
  if (!g.notes.length) box.append(h('div', { class: 'hint' }, 'No safe fixes in any note.'));
  updateFixAllSummary();
}
function updateFixAllSummary() {
  const g = fixAllState;
  const all = g.notes.flatMap((n) => n.fixes);
  const on = g.notes.filter((n) => n.fixes.some((f) => f.on));
  const n = all.filter((f) => f.on).length;
  $('#fa-summary').textContent = (all.length ? `${all.length} fix${all.length === 1 ? '' : 'es'} in ${g.notes.length} note${g.notes.length === 1 ? '' : 's'}` : '') + (g.skipped ? ` · ${g.skipped} rates or vocabulary note${g.skipped === 1 ? '' : 's'} left out` : '');
  $('#fa-go').disabled = !n;
  $('#fa-go').textContent = n ? `Fix ${n} in ${on.length} note${on.length === 1 ? '' : 's'}` : 'Fix';
}
/** Write a page-history version for a note changed outside the editor. */
async function historyVersion(path, before, after) {
  try { await state.vault.updateMeta(histFile(path), (json) => addVersion(json, { path, text: after, user: state.vault.userId, before })); } catch (e) { console.warn('history', e); }
}
/** Show new text for a note in the index, search and (if open) the editor. */
function noteChanged(path, text) {
  state.index.set(path, text);
  state.search.upsertKeyword(path);
  if (state.current?.path === path) { state.current.text = state.current.base = text; loadDoc(text); }
}
async function applyFixAll() {
  const g = fixAllState;
  if (!g) return;
  fixAllState = null;
  await saveNow();
  const done = [];
  let count = 0;
  $('#fa-go').disabled = true;
  for (const note of g.notes) {
    const chosen = new Set(note.fixes.filter((f) => f.on).map((f) => f.id));
    if (!chosen.size) continue;
    try {
      // fix whatever is on disk now: edits made since the check are kept, and only the ticked fixes are made
      let before = null, made = 0;
      const out = await state.vault.editNote(note.path, (t) => {
        before = t;
        const all = noteFixes(t, checkWriting, safeFix), ids = fixIds(all);
        const f = all.filter((_, k) => chosen.has(ids[k]));
        made = f.length;
        return applyFixes(t, f);
      });
      if (out == null || out === before) continue;
      count += made;
      done.push({ path: note.path, before, after: out });
      noteChanged(note.path, out);
      await historyVersion(note.path, before, out);
    } catch (e) { toast(`${titleOf(note.path)}: ${e.message}`, { bad: true }); }
  }
  $('#fixall-dialog').close();
  if (!done.length) return toast('No fixes made');
  await state.vault.writeUserMeta(FIXALL_META, JSON.stringify({ t: Date.now(), count, notes: done })).catch((e) => console.warn('fix-all', e));
  queueEmbed();
  renderInspector();
  toast(`Made ${count} fix${count === 1 ? '' : 'es'} in ${done.length} note${done.length === 1 ? '' : 's'}`, { action: 'Undo', ms: 15000, onAction: () => undoFixAll() });
}
/**
 * Undo the last batch. A note still as the batch left it gets its old text back;
 * a note edited since has only the fixes taken out (3-way merge), and one where
 * that isn't clear is left alone and named.
 */
async function undoFixAll() {
  if (!state.vault) return toast('Open a folder first');
  await saveNow();
  const f = await state.vault.readUserMeta(FIXALL_META);
  let batch = null;
  try { batch = f ? JSON.parse(await f.text()) : null; } catch { batch = null; }
  if (!batch?.notes?.length) return toast('Nothing to undo: no “Fix safe issues in all notes” on this computer');
  let undone = 0;
  const left = [];
  for (const c of batch.notes) {
    try {
      let before = null;
      const out = await state.vault.editNote(c.path, (t) => {
        before = t;
        if (t === c.after) return c.before;
        const m = merge3(c.after, t, c.before);
        return m.conflict ? t : m.text;
      });
      if (out == null) { left.push(c.path); continue; }
      if (out === before) { if (before !== c.before) left.push(c.path); continue; }
      undone++;
      noteChanged(c.path, out);
      await historyVersion(c.path, before, out);
    } catch { left.push(c.path); }
  }
  await state.vault.removeMeta(`${FIXALL_META}.${state.vault.userId}.json`);
  queueEmbed();
  renderInspector();
  if (!left.length) return toast(`Undid the fixes in ${undone} note${undone === 1 ? '' : 's'}`);
  toast(`Undid the fixes in ${undone} note${undone === 1 ? '' : 's'}. ${left.length} changed too much since, or were moved, and were left as they are: ${left.slice(0, 3).map(titleOf).join(', ')}${left.length > 3 ? '…' : ''}. Page history has their earlier versions.`, { ms: 15000 });
}
function initFixAll() {
  $('#fa-go').onclick = () => applyFixAll();
  $('#fixall-dialog').addEventListener('close', () => { if (fixAllState) fixAllState.run = null; });
}
window.__sakFixAll = { openFixAll, applyFixAll, undoFixAll }; // for tests

// ---------------------------------------------------------------- hover cards for links
function initHoverCards() {
  const card = $('#hover-card');
  let timer = null, curEl = null, curKey = null;
  const hide = () => { clearTimeout(timer); card.hidden = true; curEl = null; curKey = null; };
  const SEL = '.rich .wikilink, .rich a[href], .rich-mention, .cm-mention, .col-preview a, .rt-body .wikilink, #insp-links .link-card[data-path]';
  document.addEventListener('mouseover', (e) => {
    if (!prefs.hoverPreviews || linkEd) return;
    const el = e.target.closest?.(SEL);
    if (el === curEl) return;
    if (!el) { if (!e.target.closest?.('.cm-content, #hover-card')) hide(); return; }
    curEl = el; curKey = null;
    clearTimeout(timer);
    timer = setTimeout(() => { const info = describeLinkEl(el); if (info) showHoverCard(el.getBoundingClientRect(), info); }, 380);
  });
  let last = 0;
  $('#editor').addEventListener('mousemove', (e) => {
    if (!prefs.hoverPreviews || isRich() || linkEd || Date.now() - last < 50) return;
    last = Date.now();
    if (e.target.closest('.cm-mention')) return;
    const l = editor.linkAtCoords(e.clientX, e.clientY);
    const key = l ? `${l.from}:${l.to}` : null;
    if (key === curKey) return;
    curKey = key; curEl = null;
    clearTimeout(timer);
    if (!l) { card.hidden = true; return; }
    const r = { left: e.clientX - 6, right: e.clientX + 6, top: e.clientY - 12, bottom: e.clientY + 10 };
    timer = setTimeout(() => showHoverCard(r, { link: l, from: state.current?.path }), 380);
  });
  addEventListener('pointerdown', hide, true);
  addEventListener('keydown', hide, true);
  addEventListener('wheel', hide, { passive: true, capture: true });
}
function describeLinkEl(el) {
  const colIdx = el.closest('.col')?.dataset.idx;
  const from = colIdx != null ? colPath(Number(colIdx)) : state.current?.path;
  if (el.matches('.link-card')) return { note: el.dataset.path, from };
  if (el.matches('.rich-mention, .cm-mention')) return { note: el.dataset.path, mention: true, from };
  if (el.dataset.open != null) return { link: { kind: 'wiki', target: el.dataset.open, heading: el.dataset.heading || null }, from };
  if (el.matches('.wikilink')) return { link: { kind: 'wiki', target: el.dataset.target || '', heading: el.dataset.heading || null }, from };
  const href = el.getAttribute('href');
  return href ? { link: { kind: 'md', url: href }, from } : null;
}
function showHoverCard(rect, info) {
  const card = $('#hover-card');
  const body = hoverContent(info);
  if (!body) return;
  card.replaceChildren(...body);
  card.hidden = false;
  card.scrollTop = 0;
  const w = card.offsetWidth, hh = card.offsetHeight;
  const below = rect.bottom + 8 + hh < innerHeight;
  card.style.left = Math.max(8, Math.min(rect.left, innerWidth - w - 10)) + 'px';
  card.style.top = (below ? rect.bottom + 8 : Math.max(8, rect.top - hh - 8)) + 'px';
}
function hoverContent({ link, note, mention, from }) {
  if (note) return noteHover(note, null, mention ? 'Ctrl+click to open · Alt+Enter to make it a link' : 'Click to open · middle-click for a window');
  if (link.kind === 'wiki') {
    if (!link.target && link.heading) return noteHover(from, link.heading, 'Click to jump to this heading');
    const p = state.index.resolve(link.target, from);
    if (p) return noteHover(p, link.heading, 'Click to open · middle-click for a window · Ctrl+K to edit');
    return [h('div', { class: 'hc-title' }, link.target), h('div', { class: 'hc-sub' }, 'No note with this name yet'), h('div', { class: 'hc-foot' }, 'Click to create it')];
  }
  const url = link.url || '';
  if (url.startsWith('#')) return noteHover(from, decodePath(url.slice(1)), 'Click to jump to this heading');
  if (!isExternalUrl(url)) {
    const t = decodePath(url.split('#')[0]);
    const p = state.index.resolve(joinPath(dirOf(from || ''), t), from) || state.index.resolve(t, from);
    if (p) return noteHover(p, url.includes('#') ? decodePath(url.split('#')[1]) : null, 'Click to open · middle-click for a window');
    return [h('div', { class: 'hc-title' }, t), h('div', { class: 'hc-sub' }, 'File not found in this folder')];
  }
  let host = url; try { host = new URL(normUrl(url)).host.replace(/^www\./, ''); } catch { /* keep */ }
  const where = 'Click to open in your browser';
  return [h('div', { class: 'hc-title hc-url' }, h('span', { class: 'hc-globe', html: '<svg viewBox="0 0 20 20"><circle cx="10" cy="10" r="7"/><path d="M3 10h14M10 3c2.2 2 2.2 12 0 14M10 3c-2.2 2-2.2 12 0 14"/></svg>' }), host), h('div', { class: 'hc-sub hc-break' }, url), h('div', { class: 'hc-foot' }, where + ' · Ctrl+K to edit')];
}
function noteHover(p, heading, foot) {
  const n = state.index.notes.get(p);
  if (!n) return null;
  const text = (state.current?.path === p ? docText() : state.index.text.get(p)) || '';
  let md = heading ? embedMarkdown(text, heading) : null;
  if (md == null) {
    const body = splitFrontmatter(text).body;
    md = body;
  }
  if (md.length > 1400) md = md.slice(0, 1400).replace(/\n[^\n]*$/, '') + '\n\n…';
  const age = checkedAge(p);
  const meta = h('div', { class: 'hc-meta' }, dirOf(p) ? h('span', {}, dirOf(p)) : null, n.tags.slice(0, 4).map((t) => h('span', { class: 'chip' }, '#' + t)), n.data.checked != null || n.tags.includes('needs-review') ? h('span', { class: 'age ' + (n.tags.includes('needs-review') ? 'stale' : ageClass(age)) }, n.tags.includes('needs-review') ? 'Needs update' : ageLabel(age)) : null);
  const bodyEl = h('div', { class: 'hc-body prose' });
  bodyEl.append(embedHtml(md, p, 1));
  bodyEl.querySelectorAll('img').forEach((img) => { const src = decodePath(img.getAttribute('src') || ''); if (!/^(data|blob):/.test(src)) { img.removeAttribute('src'); assetUrl(joinPath(dirOf(p), src)).then((u) => { if (u) img.src = u; }); } });
  if (!bodyEl.textContent.trim() && !bodyEl.querySelector('img')) bodyEl.append(h('div', { class: 'muted' }, 'Empty note'));
  return [h('div', { class: 'hc-title' }, n.title, heading ? h('span', { class: 'hc-head' }, ' › ' + heading.replace(/^\^/, '^')) : null), meta, bodyEl, h('div', { class: 'hc-foot' }, foot)];
}

// ---------------------------------------------------------------- Miller columns
const colPath = (i) => state.miller.cols[i]?.path ?? state.current?.path;
function setColumns(on, init = false) {
  if (IS_POPUP) on = false;
  state.miller.on = on;
  if (!init) localStorage.setItem('sak.view', on ? 'columns' : 'single');
  $('#btn-columns').classList.toggle('on', on);
  $('#btn-columns').title = on ? 'Back to a single note (column view is on)' : 'Column view: links open in columns to the right';
  $('#doc-wrap').classList.toggle('miller', on);
  if (on) { state.miller.cols = state.current ? [{ type: 'note', path: state.current.path }] : []; state.miller.active = 0; renderColumns(); }
  else { $('#doc').append($('#pane-edit')); $('#columns')?.remove(); if (state.current) $('#doc').hidden = false; }
}
function renderColumns() {
  const m = state.miller;
  if (!m.on) return;
  let box = $('#columns');
  if (!state.current) { box?.remove(); $('#doc').append($('#pane-edit')); return; }
  if (m.cols[m.active]?.path !== state.current.path) { m.cols = [{ type: 'note', path: state.current.path }]; m.active = 0; }
  if (!box) { box = h('div', { id: 'columns', class: 'columns' }); $('#doc-wrap').append(box); wireColumns(box); }
  $('#doc').hidden = true;
  const keyOf = (c, i) => `${i}|${c.type}|${c.path || c.url}|${i === m.active ? 'edit' : 'view'}`;
  const els = [...box.children];
  // park the live editor first, so replacing the column that holds it can't detach it
  const pane = $('#pane-edit');
  const keepPane = els.some((el) => el.contains(pane) && el.dataset.key === keyOf(m.cols[m.active], m.active) && els.indexOf(el) === m.active);
  if (!keepPane) $('#doc').append(pane);
  m.cols.forEach((c, i) => {
    const key = keyOf(c, i);
    let el = els[i];
    if (el && el.dataset.key === key) { if (c.type === 'note' && i !== m.active) refreshPreview(el, c); return; }
    const fresh = buildColumn(c, i, key);
    if (el) el.replaceWith(fresh); else box.append(fresh);
  });
  for (const el of [...box.children].slice(m.cols.length)) el.remove();
  box.querySelectorAll('.col').forEach((el, i) => el.classList.toggle('active', i === m.active));
}
function buildColumn(c, i, key) {
  const m = state.miller;
  const el = h('section', { class: 'col', dataset: { key, idx: String(i) } });
  if (c.width) el.style.width = c.width + 'px';
  el.append(h('div', { class: 'col-resize', title: 'Drag to resize this column · double-click to reset' }));
  const close = i > 0 ? h('button', { class: 'icon-btn', title: 'Close this column', onclick: () => closeColumn(i), html: '<svg viewBox="0 0 20 20"><path d="M5 5l10 10M15 5L5 15"/></svg>' }) : null;
  el.append(h('header', { class: 'col-head' }, h('span', { class: 'col-title' }, titleOf(c.path)),
    h('button', { class: 'icon-btn', title: 'Open in a window', onclick: () => openPopup(c.path), html: ICON.popOut }), close));
  if (i === m.active) {
    el.append($('#pane-edit'));
  } else {
    const pv = h('div', { class: 'col-preview', tabindex: '0', title: 'Click to edit' });
    el.append(pv);
    refreshPreview(el, c);
  }
  return el;
}
function refreshPreview(el, c) {
  const pv = el.querySelector('.col-preview');
  if (!pv) return;
  const text = state.index.text.get(c.path) || '';
  if (pv._text === text) return;
  pv._text = text;
  pv.replaceChildren(h('div', { class: 'title-input col-title-text' }, stem(c.path)), h('div', { class: 'note-meta' }, ...metaItems(c.path, false)), h('div', { class: 'note-banner' }), h('div', { class: 'rich-wrap' }, h('div', { class: 'rich prose' }, embedHtml(splitFrontmatter(text).body, c.path, 0))));
  pv.querySelectorAll('img[src]').forEach((img) => { const src = decodePath(img.getAttribute('src')); if (!/^(data|blob):/.test(src)) { img.removeAttribute('src'); assetUrl(joinPath(dirOf(c.path), src)).then((u) => { if (u) img.src = u; }); } });
  if (c.heading) setTimeout(() => scrollPreviewTo(pv, c.heading), 30);
}
function scrollPreviewTo(pv, heading) {
  const want = heading.trim().toLowerCase();
  const hd = [...pv.querySelectorAll('h1,h2,h3,h4,h5,h6')].find((x) => x.textContent.trim().toLowerCase() === want || slug(x.textContent) === slug(heading));
  if (hd) { hd.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); hd.classList.add('flash'); }
}
function wireColumns(box) {
  box.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.col-resize');
    if (!grip) return;
    e.preventDefault();
    const col = grip.closest('.col');
    const c = state.miller.cols[Number(col.dataset.idx)];
    const x0 = e.clientX, w0 = col.getBoundingClientRect().width;
    grip.setPointerCapture(e.pointerId);
    col.classList.add('resizing');
    const move = (ev) => { const w = Math.max(280, Math.min(1400, w0 + ev.clientX - x0)); col.style.width = w + 'px'; if (c) c.width = w; };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', () => { grip.removeEventListener('pointermove', move); col.classList.remove('resizing'); }, { once: true });
  });
  box.addEventListener('dblclick', (e) => {
    const grip = e.target.closest('.col-resize');
    if (!grip) return;
    const col = grip.closest('.col');
    const c = state.miller.cols[Number(col.dataset.idx)];
    if (c) delete c.width;
    col.style.width = '';
  });
  box.addEventListener('click', (e) => {
    const col = e.target.closest('.col');
    if (!col || !e.target.closest('.col-preview')) return;
    const i = Number(col.dataset.idx);
    const a = e.target.closest('a');
    if (a) { e.preventDefault(); const l = a.dataset.open != null ? { kind: 'wiki', target: a.dataset.open } : { kind: 'md', url: a.getAttribute('href') || '' }; openLink(l, { fromColumn: i }); return; }
    if (!getSelection().isCollapsed) return; // selecting text to copy
    activateColumn(i);
  });
  box.addEventListener('auxclick', (e) => {
    const a = e.target.closest('.col-preview a');
    if (e.button !== 1 || !a) return;
    e.preventDefault();
    const i = Number(a.closest('.col').dataset.idx);
    openLink(a.dataset.open != null ? { kind: 'wiki', target: a.dataset.open } : { kind: 'md', url: a.getAttribute('href') || '' }, { popup: true, fromColumn: i });
  });
  box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.col-preview')) activateColumn(Number(e.target.closest('.col').dataset.idx)); });
}
async function openInColumn(fromIdx, col) {
  const m = state.miller;
  if (col.type === 'url') return openExternal(col.url);
  const next = m.cols[fromIdx + 1];
  if (next && next.type === col.type && (next.path || next.url) === (col.path || col.url)) {
    // already open right there: just show it
    m.cols = m.cols.slice(0, fromIdx + 2);
    if (col.heading) next.heading = col.heading;
  } else { const old = m.cols[fromIdx + 1]; if (old?.width) col.width = old.width; m.cols = m.cols.slice(0, fromIdx + 1).concat(col); }
  if (m.active > fromIdx + 1) { m.active = fromIdx; await openNote(m.cols[fromIdx].path, { column: true, noHistory: true }); }
  renderColumns();
  const box = $('#columns');
  const el = box?.children[fromIdx + 1];
  if (el) {
    el.scrollIntoView({ inline: 'end', block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    el.classList.remove('arrive'); void el.offsetWidth; el.classList.add('arrive');
    if (col.heading && col.type === 'note') { const pv = el.querySelector('.col-preview'); if (pv) scrollPreviewTo(pv, col.heading); else scrollToHeading(col.heading); }
  }
}
async function activateColumn(i) {
  const m = state.miller;
  if (i === m.active || m.cols[i]?.type !== 'note') return;
  await saveNow();
  m.active = i;
  const heading = m.cols[i].heading;
  await openNote(m.cols[i].path, { column: true });
  if (heading) scrollToHeading(heading);
}
async function closeColumn(i) {
  const m = state.miller;
  if (i <= 0) return;
  m.cols = m.cols.slice(0, i);
  if (m.active >= i) { m.active = i - 1; await openNote(m.cols[i - 1].path, { column: true, noHistory: true }); }
  renderColumns();
}

// ---------------------------------------------------------------- settings
function initSettings() {
  const d = $('#settings-dialog');
  d.addEventListener('change', async (e) => {
    const el = e.target;
    const k = el.dataset.pref, v = el.dataset.vault;
    const val = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? Number(el.value) : el.value;
    if (k) {
      setPref(k, val);
      if (k === 'theme') localStorage.removeItem('sak.theme');
      if (k === 'formatBar' || k === 'statusBar') syncBars();
    }
    const wk = el.dataset.writing;
    if (wk) setWriting(wk, wk === 'ignore' || wk === 'dictionary' ? [...new Set(el.value.split(/[,\n]/).map((x) => (wk === 'ignore' ? x.trim().toLowerCase() : x.trim())).filter(Boolean))] : val);
    if (wk === 'spell' || wk === 'enabled' || k === 'spellcheck') applyPrefs();
    if (v) {
      let value = val;
      if (v === 'trashDays') value = Number(val);
      else if (typeof value === 'string') value = value.trim().replace(/^\/+|\/+$/g, '') || el.defaultValue;
      if (v === 'vocabulary' && !/\.md$/i.test(value)) value += '.md';
      state.settings[v] = value;
      await saveSetting(v, value);
      if (v === 'vocabulary') { vocabHash = null; refreshVocab(); }
      if (v === 'trashDays') purgeOldTrash();
    }
    syncSettingsLabels();
  });
  initAppearance();
  initShortcuts();
  d.addEventListener('input', (e) => { if (e.target.type === 'range' && e.target.dataset.pref) { setPref(e.target.dataset.pref, Number(e.target.value)); syncSettingsLabels(); } if (e.target.id === 'set-wr-age') $('#set-wr-age-v').textContent = e.target.value; });
  $('#set-wr-rules').replaceChildren(...WRITING_RULES.filter((r) => r.id !== 'spell').map((r) => h('label', { class: 'check', title: r.help }, h('input', { type: 'checkbox', dataset: { writing: r.id } }), ' ' + r.label, h('span', { class: 'muted' }, ' · ' + r.help))));
  for (const b of d.querySelectorAll('.set-tabs [data-tab]')) b.onclick = () => settingsTab(b.dataset.tab);
  d.querySelector('.set-tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const tabs = [...d.querySelectorAll('.set-tabs [data-tab]')];
    const i = tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true');
    const n = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    settingsTab(n.dataset.tab); n.focus();
  });
  const bm = $('#set-clipper');
  bm.addEventListener('click', (e) => { e.preventDefault(); toast('Drag the button to your favourites bar, then click it on any web page'); });
  $('#set-clipper-copy').onclick = async () => { try { await navigator.clipboard.writeText(bm.getAttribute('href')); toast('Copied. In Edge: Favourites › Add this page to favourites, then edit it and paste into the URL box.'); } catch { toast('Couldn’t copy', { bad: true }); } };
  $('#set-rates-go').onclick = () => { d.close(); openRates(); };
  $('#set-orphans').onclick = () => { d.close(); openOrphans(); };
  $('#set-trash').onclick = () => { d.close(); openTrash(); };
  $('#ai-download').onclick = () => downloadAiModel();
  $('#ai-check').onclick = () => renderAiStatus(true);
}
function openSettings(section) {
  const d = $('#settings-dialog');
  for (const el of d.querySelectorAll('[data-pref]')) { const v = prefs[el.dataset.pref]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; }
  for (const el of d.querySelectorAll('[data-vault]')) { const v = state.settings[el.dataset.vault]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? ''; }
  for (const el of d.querySelectorAll('[data-writing]')) { const v = prefs.writing[el.dataset.writing]; if (el.type === 'checkbox') el.checked = !!v; else el.value = Array.isArray(v) ? v.join(', ') : v; }
  $('#set-wr-age-v').textContent = prefs.writing.age;
  $('#rerank-missing').hidden = hasRerankModel();
  $('#set-rerank').disabled = !hasRerankModel();
  renderAiStatus();
  renderShortcuts();
  $('#set-folder-name').textContent = state.vault?.name || 'this folder';
  syncSettingsLabels();
  const tab = section || localStorage.getItem('sak.settingsTab') || 'general';
  d.style.marginTop = '0px';
  d.showModal();
  // Sit a third of the way down, measured for the tallest tab, so the tab bar
  // stays put when switching tabs (it only moves up if a tab wouldn't fit)
  let tallest = 0;
  for (const sec of d.querySelectorAll('section[data-tab]')) { settingsTab(sec.dataset.tab, false); tallest = Math.max(tallest, d.offsetHeight); }
  d.dataset.top = String(Math.max(16, Math.round((innerHeight - tallest) / 3)));
  settingsTab(tab);
  d.querySelector('.set-tabs [aria-selected="true"]')?.focus({ focusVisible: false });
}
/** Show one settings tab (General, Writing, Clipping, Folder). */
function settingsTab(tab, remember = true) {
  const d = $('#settings-dialog');
  if (!d.querySelector(`section[data-tab="${tab}"]`)) tab = 'general';
  const animate = remember && d.open && !matchMedia('(prefers-reduced-motion: reduce)').matches && d.querySelector(`section[data-tab="${tab}"]`).hidden;
  const h0 = d.offsetHeight, m0 = parseFloat(d.style.marginTop) || 0;
  for (const b of d.querySelectorAll('.set-tabs [data-tab]')) { const on = b.dataset.tab === tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; }
  for (const sec of d.querySelectorAll('section[data-tab]')) sec.hidden = sec.dataset.tab !== tab;
  if (!remember) return;
  localStorage.setItem('sak.settingsTab', tab);
  if (d.open && d.dataset.top) {
    const top = Number(d.dataset.top);
    d.style.marginTop = Math.max(8, Math.min(top, innerHeight - d.offsetHeight - 16)) + 'px';
  }
  // like macOS System Settings: the window glides to the new height and the pane fades in
  if (animate) {
    const h1 = d.offsetHeight, m1 = parseFloat(d.style.marginTop) || 0;
    const opts = { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' };
    d.getAnimations().forEach((a) => a.cancel());
    if (h0 !== h1) d.animate([{ height: h0 + 'px', marginTop: m0 + 'px', overflow: 'hidden' }, { height: h1 + 'px', marginTop: m1 + 'px', overflow: 'hidden' }], opts);
    d.querySelector(`section[data-tab="${tab}"]`).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 60, easing: 'ease-out', fill: 'backwards' });
  }
}
// fonts that ship with Windows 11 (offered until Edge is allowed to list the installed ones)
const WINDOWS_FONTS = ['Segoe UI', 'Segoe UI Variable Text', 'Aptos', 'Calibri', 'Arial', 'Verdana', 'Tahoma', 'Trebuchet MS', 'Bahnschrift', 'Candara', 'Corbel', 'Georgia', 'Cambria', 'Constantia', 'Sitka Text', 'Palatino Linotype', 'Book Antiqua', 'Times New Roman'];
const WINDOWS_MONO = ['Cascadia Code', 'Cascadia Mono', 'Consolas', 'Lucida Console', 'Courier New'];
function fillFontLists(all, mono) {
  $('#font-list').replaceChildren(...all.map((f) => h('option', { value: f })));
  $('#mono-list').replaceChildren(...mono.map((f) => h('option', { value: f })));
}
function initAppearance() {
  fillFontLists(WINDOWS_FONTS, WINDOWS_MONO);
  // accent colours: swatches plus your own colour
  const box = $('#set-accents');
  box.replaceChildren(...ACCENTS.map(([v, name, c]) => h('button', { type: 'button', class: 'accent-sw', role: 'radio', title: name, 'aria-label': name, dataset: { accent: v }, style: `--c:${c}`, onclick: () => { setPref('accent', v); syncSettingsLabels(); } })),
    h('input', { type: 'color', id: 'set-accent-custom', class: 'accent-custom', title: 'Another colour', onchange: (e) => { setPref('accent', e.target.value); syncSettingsLabels(); } }));
  // Edge can list the fonts installed on this computer, after asking once
  $('#set-local-fonts').onclick = async () => {
    if (!window.queryLocalFonts) return toast('This version of Edge can’t list installed fonts. Type a font’s name instead.', { bad: true });
    try {
      const fams = [...new Set((await window.queryLocalFonts()).map((f) => f.family))].sort((a, b) => a.localeCompare(b));
      if (!fams.length) return toast('Edge didn’t list any fonts (permission not given?)', { bad: true });
      fillFontLists(fams, fams.filter((f) => /mono|code|consol|courier|console|fixed|typewriter/i.test(f)).concat(WINDOWS_MONO.filter((f) => fams.includes(f))));
      toast(`${fams.length} installed fonts: pick one from the font boxes`);
    } catch (e) { toast(`Couldn’t list fonts: ${e.message || e.name}`, { bad: true }); }
  };
  $('#set-fonts-reset').onclick = () => {
    for (const k of ['uiFont', 'textFont', 'monoFont', 'uiSize', 'fontSize', 'monoSize']) prefs[k] = PREF_DEFAULTS[k];
    setPref('uiFont', '');
    for (const el of $$('#settings-dialog .font-row input')) el.value = prefs[el.dataset.pref];
    syncSettingsLabels();
  };
}
// ---------------------------------------------------------------- shortcuts settings
function renderShortcuts() {
  const q = ($('#set-keys-filter').value || '').toLowerCase().trim();
  const list = $('#set-keys');
  list.replaceChildren(...COMMANDS.filter(([id, label]) => !q || label.toLowerCase().includes(q) || keysFor(id).join(' ').toLowerCase().includes(q)).map(([id, label]) => {
    const k = keysFor(id);
    const custom = prefs.keys?.[id] !== undefined;
    const btn = h('button', { type: 'button', class: 'key-btn' + (k.length ? '' : ' none'), title: 'Click, then press the new keys' }, k.join('  or  ') || 'None');
    btn.onclick = () => recordKey(id, btn);
    return h('div', { class: 'key-row' + (custom ? ' custom' : ''), role: 'listitem', dataset: { id } }, h('span', { class: 'kl', title: label }, label), btn,
      h('button', { type: 'button', class: 'key-reset', title: 'Back to SAK’s shortcut', onclick: () => { setKey(id, undefined); renderShortcuts(); } }, '↺'));
  }));
}
function recordKey(id, btn) {
  if (recordingKey) return;
  recordingKey = true;
  btn.classList.add('rec'); btn.classList.remove('none');
  btn.textContent = 'Press keys…';
  const done = (combo) => {
    recordingKey = false;
    window.removeEventListener('keydown', onRec, true);
    btn.removeEventListener('blur', onBlur);
    if (combo !== null) {
      const taken = combo && COMMANDS.find(([o]) => o !== id && keysFor(o).includes(combo));
      setKey(id, combo);
      if (taken) toast(`${combo} now does “${COMMANDS.find((c) => c[0] === id)[1]}”, not “${taken[1]}”`);
    }
    renderShortcuts();
    $(`#set-keys .key-row[data-id="${id}"] .key-btn`)?.focus();
  };
  const onRec = (e) => {
    e.preventDefault(); e.stopImmediatePropagation();
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.shiftKey) return done(null);
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey) return done('');
    const c = comboOf(e);
    if (!c) return;
    // a shortcut needs Ctrl or Alt, unless it's a function key
    if (!/^(Ctrl|Alt)\+/.test(c) && !/^(Shift\+)?F\d+$/.test(c)) { btn.textContent = 'Add Ctrl or Alt…'; return; }
    done(c);
  };
  const onBlur = () => done(null);
  window.addEventListener('keydown', onRec, true);
  btn.addEventListener('blur', onBlur);
}
function initShortcuts() {
  $('#set-keys-filter').addEventListener('input', renderShortcuts);
  $('#set-keys-reset').onclick = () => { setPref('keys', {}); keyMap = null; renderShortcuts(); toast('Shortcuts are back to SAK’s'); };
  renderShortcuts();
}
function syncSettingsLabels() {
  $('#set-font-v').textContent = prefs.fontSize + ' px';
  $('#set-ui-size-v').textContent = prefs.uiSize + ' px';
  $('#set-mono-size-v').textContent = prefs.monoSize + ' px';
  for (const b of $$('#set-accents .accent-sw')) b.setAttribute('aria-checked', String(b.dataset.accent === (prefs.accent || '')));
  const custom = $('#set-accent-custom');
  if (custom) custom.value = prefs.accent || '#5b5bd6';
  $('#set-colw-v').textContent = prefs.columnWidth + ' px';
}

// ---------------------------------------------------------------- payment rates import
// Saved DSS Guide pages (or a pasted table) → rates notes made of data tables.
let ratesPlan = [];
function initRates() {
  const paste = $('#rates-paste');
  paste.addEventListener('paste', async (e) => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html'), plain = e.clipboardData.getData('text/plain');
    let page = html ? ratesFromHtml(html) : null;
    if (!page?.tables.length) page = { title: '', url: '', asAt: null, tables: tablesFromText(plain) };
    paste.textContent = page.tables.length ? `Pasted ${page.tables.length} rates table${page.tables.length === 1 ? '' : 's'}` : 'No table with amounts found in what was pasted';
    if (!page.tables.length) return;
    $('#rates-name-row').hidden = false;
    const name = $('#rates-name');
    if (!name.value) name.value = page.title || page.tables[0].heading || 'Payment rates';
    page.pasted = true;
    await planRates([page]);
  });
  paste.addEventListener('input', () => { if (!paste.textContent.trim()) paste.textContent = ''; });
  $('#rates-name').addEventListener('change', () => { const p = ratesPlan.filter((x) => x.page.pasted).map((x) => x.page); if (p.length) planRates(p); });
  $('#rates-file').onclick = async () => {
    let handles;
    try { handles = await showOpenFilePicker({ multiple: true, types: [{ description: 'Guide to Australian Government payments (Word), or saved web pages', accept: { 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'], 'text/html': ['.html', '.htm'], 'multipart/related': ['.mht', '.mhtml'] } }] }); } catch { return; }
    const pages = [];
    setStatus('Reading rates…', true);
    try {
      for (const fh of handles) pages.push(...[].concat(await readRatesFile(await fh.getFile())));
    } catch (e) { toast(`Couldn't read that file: ${e.message}`, { bad: true }); } finally { setStatus(`${state.index.notes.size} notes`); }
    await planRates(pages);
  };
  $('#rates-go').onclick = applyRates;
}
async function readRatesFile(f) {
  if (/\.docx$/i.test(f.name)) {
    // A guide to Australian Government payments: one rates note per payment
    const mammoth = (await import('mammoth/mammoth.browser.js')).default;
    const { value: html } = await mammoth.convertToHtml({ arrayBuffer: await f.arrayBuffer() }, { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) });
    const pages = guideSections(html);
    for (const p of pages) p.file = f.name + ' › ' + p.title;
    return pages.length ? pages : [{ title: stem(f.name), tables: [], file: f.name }];
  }
  let html, url = '';
  if (/\.mht(ml)?$/i.test(f.name)) { const r = parseMht(new Uint8Array(await f.arrayBuffer())); html = r.html || ''; url = r.url || ''; }
  else html = await f.text();
  const page = ratesFromHtml(html);
  // Edge's "saved from url" comment in .html files
  page.url ||= url || (html.match(/<!-- saved from url=\(\d+\)(\S+?) -->/)?.[1] ?? '');
  page.title ||= pageTitle(f.name.replace(/\.(html?|mht(ml)?)$/i, ''));
  page.file = f.name;
  return page;
}
function openRates() {
  if (!state.vault) return toast('Open a folder first');
  ratesPlan = [];
  $('#rates-paste').textContent = '';
  $('#rates-name').value = '';
  $('#rates-name-row').hidden = true;
  $('#rates-preview').replaceChildren();
  $('#rates-summary').textContent = '';
  $('#rates-go').disabled = true;
  $('#rates-dialog').showModal();
}
/** Where a page's rates go: an existing note from the same source URL or title, else a new note in the rates folder. */
function ratesTarget(page) {
  const folder = (state.settings.ratesFolder || 'Rates').replace(/^\/+|\/+$/g, '');
  const title = page.pasted ? $('#rates-name').value.trim() || page.title || 'Payment rates' : page.title || 'Payment rates';
  // the guide's sections share one address and differ by #section
  const norm = (u) => { const [a, frag = ''] = String(u || '').split('#'); return a.replace(/^https?:\/\/(www\.)?/, '').replace(/\?.*$/, '').replace(/\/+$/, '').toLowerCase() + (frag ? '#' + frag.toLowerCase() : ''); };
  if (page.url) for (const [p, n] of state.index.notes) if (n.data?.source && norm(n.data.source) === norm(page.url)) return { path: p, title: n.title };
  const path = joinPath(folder, safeName(title) + '.md');
  return { path, title };
}
async function planRates(pages) {
  const keep = ratesPlan.filter((x) => !pages.some((p) => (p.pasted && x.page.pasted) || (p.file && p.file === x.page.file)));
  const fresh = [];
  for (const page of pages) {
    if (!page.tables.length) { fresh.push({ page, empty: true }); continue; }
    const t = ratesTarget(page);
    const before = await state.vault.readTextOrNull(t.path);
    const after = buildRatesNote({ ...page, title: t.title, today: today() }, before);
    fresh.push({ page, ...t, before, after, diff: before == null ? null : diffRates(before, after) });
  }
  ratesPlan = [...keep, ...fresh];
  renderRatesPlan();
}
function renderRatesPlan() {
  const box = $('#rates-preview');
  box.replaceChildren();
  let notes = 0, changed = 0;
  for (const it of ratesPlan) {
    const src = it.page.file || 'Pasted table';
    if (it.empty) { box.append(h('div', { class: 'rp-page bad' }, h('b', {}, src), h('div', { class: 'muted' }, /\.docx/i.test(src) ? 'No rates tables found in this Word file. Use the Word version of “A guide to Australian Government payments”.' : 'No rates tables found. Save the page itself (Ctrl+S in Edge), not a search result or print preview.'))); continue; }
    notes++;
    const d = it.diff;
    const tables = it.page.tables.length;
    const head = h('div', { class: 'rp-head' }, h('b', {}, it.title), h('span', { class: 'chip' }, it.before == null ? 'New note' : 'Update'), h('span', { class: 'muted' }, `${it.path} · ${tables} table${tables === 1 ? '' : 's'}${it.page.asAt ? ` · rates as at ${it.page.asAt}` : ''}`));
    const body = h('div', { class: 'rp-body' });
    if (d) {
      changed += d.changes.length;
      if (!d.changes.length && !d.added.length && !d.removed.length) body.append(h('div', { class: 'muted' }, 'No figures changed.'));
      for (const c of d.changes.slice(0, 40)) body.append(h('div', { class: 'rp-change' }, h('span', {}, `${c.row} › ${c.col}`), h('span', { class: 'rp-from' }, c.from ?? '(new)'), '→', h('span', { class: 'rp-to' }, c.to)));
      if (d.changes.length > 40) body.append(h('div', { class: 'muted' }, `…and ${d.changes.length - 40} more`));
      if (d.added.length) body.append(h('div', { class: 'muted' }, `New tables: ${d.added.map((x) => '^' + x).join(', ')}`));
      if (d.removed.length) body.append(h('div', { class: 'rp-warn' }, `Tables no longer on the page: ${d.removed.map((x) => '^' + x).join(', ')}. Values quoted from them will show as missing.`));
      if (d.same) body.append(h('div', { class: 'muted' }, `${d.same} figure${d.same === 1 ? '' : 's'} unchanged.`));
    } else {
      body.append(h('div', { class: 'muted' }, it.page.tables.map((t) => t.heading || 'Table').join(' · ')));
    }
    box.append(h('div', { class: 'rp-page' }, head, body));
  }
  $('#rates-summary').textContent = notes ? `${notes} note${notes === 1 ? '' : 's'}${changed ? `, ${changed} figure${changed === 1 ? '' : 's'} changed` : ''}` : '';
  $('#rates-go').disabled = !notes;
}
async function applyRates() {
  const done = [];
  for (const it of ratesPlan) {
    if (it.empty) continue;
    try {
      if (it.before == null && !(await state.vault.exists(it.path))) {
        await state.vault.write(it.path, it.after);
        done.push({ path: it.path, before: null, after: it.after });
      } else {
        // rebuild from whatever is on disk now, so edits made meanwhile are kept
        let before = null;
        const out = await state.vault.editNote(it.path, (t) => { before = t; return buildRatesNote({ ...it.page, title: it.title, today: today() }, t); });
        if (out != null) done.push({ path: it.path, before, after: out });
      }
    } catch (e) { toast(`${it.title}: ${e.message}`, { bad: true }); }
  }
  $('#rates-dialog').close();
  await scan();
  renderTree();
  if (state.current && done.some((c) => c.path === state.current.path)) { const t = await state.vault.readTextOrNull(state.current.path); state.current.text = state.current.base = t; loadDoc(t); }
  toast(`Updated ${done.length} rates note${done.length === 1 ? '' : 's'}`, { action: 'Undo', ms: 12000, onAction: async () => {
    for (const c of done) {
      if (c.before == null) { if ((await state.vault.readTextOrNull(c.path)) === c.after) await state.vault.trash(c.path); }
      else await state.vault.editNote(c.path, (t) => (t === c.after ? c.before : t)).catch(() => {});
    }
    await scan(); renderTree();
    toast('Rates update undone');
  } });
}

// ---------------------------------------------------------------- page history (.sak/history)
// A version is recorded a minute after the last save of a note (a pause in
// editing), when leaving the note, and when the window is hidden.
const HIST_PAUSE = 60000;
const histPending = new Map(); // path -> {timer, cur}
function recordHistorySoon(cur) {
  const p = histPending.get(cur.path);
  clearTimeout(p?.timer);
  histPending.set(cur.path, { cur, timer: setTimeout(() => flushHistory(cur.path), HIST_PAUSE) });
}
async function flushHistory(path) {
  const paths = path ? [path] : [...histPending.keys()];
  for (const p of paths) {
    const e = histPending.get(p);
    if (!e) continue;
    clearTimeout(e.timer);
    histPending.delete(p);
    const cur = e.cur;
    try {
      await state.vault.updateMeta(histFile(cur.path), (json) => addVersion(json, { path: cur.path, text: cur.base, user: state.vault.userId, before: cur.original, beforeT: cur.openedLM }));
      cur.original = null;
    } catch (err) { console.warn('history', err); }
  }
}
const histFile = (path) => `${HISTORY_DIR}/${historyName(path)}`;
async function readHistory(path) {
  await flushHistory(path);
  const f = await state.vault.readMeta(histFile(path));
  if (!f) return [];
  try { return expandHistory(JSON.parse(await f.text())); } catch { return []; }
}
/** Line diff as rows: [{kind: ' '|'+'|'-'|'…', text}] with a little context around changes. */
function diffRows(older, newer, context = 2) {
  const a = older.split('\n');
  const rows = [];
  let at = 0;
  const same = (from, to) => {
    const n = to - from;
    if (n <= context * 2 + 1) { for (let i = from; i < to; i++) rows.push({ kind: ' ', text: a[i] }); return; }
    const first = rows.length === 0, last = to === a.length;
    if (!first) for (let i = from; i < from + context; i++) rows.push({ kind: ' ', text: a[i] });
    rows.push({ kind: '…', text: `${n - (first ? 0 : context) - (last ? 0 : context)} unchanged lines` });
    if (!last) for (let i = to - context; i < to; i++) rows.push({ kind: ' ', text: a[i] });
  };
  for (const [off, del, ins] of makeDiff(older, newer)) {
    same(at, off);
    for (let i = off; i < off + del; i++) rows.push({ kind: '-', text: a[i] });
    for (const l of ins) rows.push({ kind: '+', text: l });
    at = off + del;
  }
  if (at < a.length) same(at, a.length);
  return rows;
}
async function openPageHistory(path = state.current?.path) {
  if (!path) return toast('Open a note first');
  await saveNow();
  const cur = state.current?.path === path ? state.current : null;
  if (cur) { const p = histPending.get(path); if (!p) histPending.set(path, { cur, timer: 0 }); }
  const versions = await readHistory(path);
  const now = cur ? cur.text : (await state.vault.readTextOrNull(path)) ?? '';
  const d = $('#history-dialog');
  $('#hist-title').textContent = `History of “${titleOf(path)}”`;
  const list = $('#hist-list'), view = $('#hist-view');
  let sel = 0, mode = localStorage.getItem('sak.histMode') || 'changes';
  const who = (u) => (!u ? '' : u === state.vault.userId ? 'you' : 'someone else');
  const fmt = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const render = () => {
    for (const [i, el] of [...list.children].entries()) el.classList.toggle('on', i === sel);
    for (const b of $$('#hist-modes button')) b.classList.toggle('on', b.dataset.mode === mode);
    const v = versions[sel];
    if (!v) { view.replaceChildren(h('div', { class: 'hint' }, 'No earlier versions yet. SAK saves one a minute after you stop editing a note.')); $('#hist-restore').disabled = true; return; }
    $('#hist-restore').disabled = v.text === now;
    if (mode === 'text') { view.replaceChildren(h('pre', { class: 'hist-text' }, v.text)); return; }
    const older = mode === 'changes' ? versions[sel + 1]?.text ?? '' : v.text;
    const newer = mode === 'changes' ? v.text : now;
    const rows = diffRows(older, newer);
    view.replaceChildren(...(rows.length ? rows.map((r) => h('div', { class: 'hist-line ' + ({ '+': 'add', '-': 'del', '…': 'gap', ' ': '' })[r.kind] }, h('span', { class: 'hist-sign' }, r.kind === '…' ? '' : r.kind), r.text || ' ')) : [h('div', { class: 'hint' }, mode === 'now' ? 'This version is the same as the note now.' : 'No changes.')]));
  };
  list.replaceChildren(...versions.map((v, i) => {
    const c = changeSize(versions[i + 1]?.text ?? '', v.text);
    return h('button', { type: 'button', class: 'hist-item', onclick: () => { sel = i; render(); } },
      h('div', { class: 't' }, i === 0 && v.text === now ? 'Latest' : relTime(v.t)),
      h('div', { class: 'p' }, fmt(v.t), who(v.user) ? ' · ' + who(v.user) : ''),
      h('div', { class: 'hist-size' }, h('span', { class: 'add' }, '+' + c.add), ' ', h('span', { class: 'del' }, '−' + c.del)));
  }));
  for (const b of $$('#hist-modes button')) b.onclick = () => { mode = b.dataset.mode; localStorage.setItem('sak.histMode', mode); render(); };
  $('#hist-restore').onclick = async () => {
    const v = versions[sel];
    if (!v) return;
    d.close();
    if (state.current?.path !== path) await openNote(path);
    const before = docText();
    replaceDoc(v.text);
    await saveNow();
    toast(`Restored the version from ${fmt(v.t)}`, { action: 'Undo', ms: 10000, onAction: async () => { if (state.current?.path === path) { replaceDoc(before); await saveNow(); } } });
  };
  $('#hist-copy').onclick = () => { const v = versions[sel]; if (v) copyText(v.text); };
  render();
  if (!d.open) d.showModal();
}

// ---------------------------------------------------------------- Trash (.sak/trash)
/** Days deleted notes stay in the Trash (Settings › Folder); 0 = until emptied. */
const trashDays = () => { const n = Number(state.settings.trashDays); return Number.isFinite(n) && n >= 0 ? n : 30; };
/** The Trash item for something just moved there by vault.trash(). */
const trashItem = (path, at) => ({ path, at, root: at.slice(0, at.length - path.length - 1) });
async function openTrash() {
  const items = await state.vault.listTrash();
  const rows = items.map((it) => {
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main' }, h('div', { class: 't' }, (it.kind === 'dir' ? '📁 ' : '') + (isNote(it.path) ? stem(it.path) : baseName(it.path))), h('div', { class: 'p' }, `${dirOf(it.path) || 'Top folder'} · deleted ${relTime(it.t)}${it.user && it.user !== state.vault.userId ? ' by someone else' : ''}`)),
      h('div', { class: 'l-act' },
        isNote(it.path) ? h('button', { type: 'button', class: 'btn ghost', title: 'Show what was in it', onclick: async () => { const t = await state.vault.readTextOrNull(it.at); listDialog(stem(it.path), 'In the Trash. Restore it to edit.', [h('pre', { class: 'hist-text' }, t ?? ''), h('div', { class: 'lrow' }, h('div', { class: 'l-main' }), h('div', { class: 'l-act' }, h('button', { type: 'button', class: 'btn', onclick: () => openTrash() }, 'Back')))]); } }, 'Preview') : null,
        h('button', { type: 'button', class: 'btn', onclick: async () => { const back = await state.vault.restore(it); row.remove(); await scan(); renderTree(); toast(`Restored “${stem(back)}”`, isNote(back) ? { action: 'Open', onAction: () => { $('#list-dialog').close(); openNote(back); } } : {}); } }, 'Restore'),
        h('button', { type: 'button', class: 'btn ghost danger-text', onclick: async () => { await state.vault.purge(it); row.remove(); } }, 'Delete for good')));
    return row;
  });
  if (items.length) rows.push(h('div', { class: 'lrow' }, h('div', { class: 'l-main' }), h('div', { class: 'l-act' }, h('button', { type: 'button', class: 'btn danger-text', id: 'trash-empty', onclick: async (e) => {
    if (e.target.dataset.sure !== '1') { e.target.dataset.sure = '1'; e.target.textContent = `Delete ${items.length} item${items.length > 1 ? 's' : ''} for good?`; return; }
    for (const it of items) await state.vault.purge(it);
    openTrash();
  } }, 'Empty Trash'))));
  listDialog(`Trash (${items.length})`, `Deleted notes, folders and attachments, kept in this folder's .sak folder ${trashDays() ? `for ${trashDays()} days` : 'until you delete them'}. Restore puts them back where they were.`, rows);
}
/** Delete Trash items older than trashDays() (runs quietly after a folder opens). */
async function purgeOldTrash() {
  try {
    const days = trashDays();
    if (!days) return;
    const old = (await state.vault.listTrash()).filter((it) => it.t && Date.now() - it.t > days * 864e5);
    for (const it of old) await state.vault.purge(it);
  } catch (e) { console.warn('trash', e); }
}

// ---------------------------------------------------------------- formatting bar and status bar visibility
function syncBars() {
  $('#fmt-bar').hidden = !(state.mode === 'rich' && prefs.formatBar && state.current);
  $('.statusbar').hidden = !prefs.statusBar;
}
function toggleBar(key, label) {
  setPref(key, !prefs[key]);
  syncBars();
  toast(`${label} ${prefs[key] ? 'shown' : 'hidden'}`);
}

// ---------------------------------------------------------------- formatting toolbar (WYSIWYG)
const MARK_CMDS = { bold: 'bold', italic: 'italic', strike: 'strike', highlight: 'highlight', code: 'code', link: 'link', bullet: 'bulletList', ordered: 'orderedList', task: 'taskList', quote: 'blockquote', codeblock: 'codeBlock' };
function initFormatBar() {
  const bar = $('#fmt-bar');
  bar.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // keep the editor's selection
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-cmd]');
    if (!b || !isRich()) return;
    const cmd = b.dataset.cmd;
    if (cmd === 'link') return editLink();
    rich.format(cmd);
    syncFormatBar();
  });
  $('#fmt-style').addEventListener('change', (e) => { rich.format(e.target.value); syncFormatBar(); });
}
let fmtRaf = 0;
function syncFormatBar() {
  if (fmtRaf) return;
  fmtRaf = requestAnimationFrame(() => {
    fmtRaf = 0;
    const bar = $('#fmt-bar');
    if (!rich || !isRich()) return;
    for (const b of bar.querySelectorAll('button[data-cmd]')) {
      const node = MARK_CMDS[b.dataset.cmd];
      if (node) b.classList.toggle('on', rich.isActive(node));
    }
    const lvl = [1, 2, 3].find((l) => rich.isActive('heading', { level: l }));
    $('#fmt-style').value = lvl ? 'h' + lvl : 'paragraph';
    const inTable = rich.inTable();
    $('#fmt-table').hidden = !inTable;
    if (inTable) for (const c of ['delRow', 'delCol']) bar.querySelector(`[data-cmd="${c}"]`).disabled = !rich.can(c);
  });
}

// ---------------------------------------------------------------- start
setRefResolver((ref) => resolveValue(ref)?.value ?? null);
boot();
window.__sak = state; // for debugging from the console
window.__sakTest = { showTitleSugg, rewriteSelection, renderAiStatus, writeAiPhrasings, aiPhrasingsAll, pointToAnswer, aiPending: () => aiPending, fixSafe, openPdf, closePdf, pdf: () => pdfApi, reranker: () => reranker, runSearch, cellReferenceItem, inspTab, markOutline, readFolds, revealFolder, renderInfo, openPageHistory, flushHistory, readHistory, openTrash, purgeOldTrash, settingsTab, setWriting, toggleBar, syncBars, togglePin, renderHome, showEmpty, flashPassage, orphanAttachments, openOrphans, unlinkFolderNote, missingPages, openMissingPages, pasteClip, openRates, planRates, applyRates, readRatesFile, prefs, setPref, openLink, openPopup, editLink, editorMenu, extractSectionHere, mergeLinkedHere, openFind, closeFind, openGlobalReplace, setColumns, openInColumn, activateColumn, openSettings, goBack, goForward, folderNotePath, addFolderNote, makeFolderNote, renameFolder, ed: () => ed(), headingContext, openImport, openNote, scan, setMode, rich: () => rich, docText, replaceDoc, saveNow, renameCurrent, newNote, openGaps, openReviewQueue, findAllDuplicates, mergeNotes, resolveValue, embedCatalogAll, suggestTags, markChecked, endSearchSession, openPalette, insertMd };
Object.assign(window.__sakTest, { webLinksAllNotes, webLinksThisNote });
