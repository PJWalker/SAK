// SAK — a local Markdown knowledge base. Entry point and UI.
import { Vault, kvGet, kvSet, joinPath, dirOf, baseName, stem, extOf, safeName } from './vault.js';
import { NoteIndex, splitFrontmatter, joinFrontmatter, linkMentions, WIKI_RE, plainText } from './notes.js';
import { createEditor } from './editor.js';
import { createRichEditor } from './rich.js';
import { SearchEngine } from './search.js';
import { Embedder } from './embed.js';
import { SparseEncoder } from './sparse.js';
import { parseValueRef, lookupValue, embedMarkdown, embedCatalog, findSection } from './embeds.js';
import { VOCAB_STARTER, slugTag, normPhrase } from './vocab.js';
import { marked } from 'marked';
import { htmlToMarkdown, distillHtml, isRichHtml } from './htmlmd.js';
import { embedded, embeddedText } from './assets.js';
import { Importer } from './importers/index.js';
import { parseMht } from './importers/mht.js';
import { drawGraph } from './graph.js';
import { merge3 } from './merge.js';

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
    else if (k === 'dataset') Object.assign(e.dataset, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
  return e;
}
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const debounce = (fn, ms) => { let t; const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; d.flush = (...a) => { clearTimeout(t); return fn(...a); }; d.cancel = () => clearTimeout(t); return d; };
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
  chev: '<svg class="chev" viewBox="0 0 20 20"><path d="M8 5l5 5-5 5"/></svg>',
  dir: '<svg class="ico" viewBox="0 0 20 20"><path d="M3 6a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/></svg>',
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

// ---------------------------------------------------------------- state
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
  settings: { dailyFolder: 'Journal', attachments: 'attachments', autolinkOnSave: false, vocabulary: 'Vocabulary.md', template: true },
  usage: {}, // path -> {opens, last, since}, everyone's opens summed
  myUsage: {}, // this person's own counts (.sak/usage.<userId>.json)
  log: [], // search log, everyone's (.sak/search-log.<userId>.json)
  dismissed: { gaps: [], dupes: [], phrasings: [] },
  dupes: [], // [{a, b, score}]
  assetUrls: new Map(),
};
let editor; // CodeMirror (code mode)
let rich; // Tiptap (WYSIWYG mode)

// ---------------------------------------------------------------- active document editor
const isRich = () => state.mode === 'rich';
/** Full text of the open note, from whichever editor is active. */
function docText() { return isRich() ? (state.current?.fm || '') + rich.getMarkdown() : editor.getDoc(); }
/** Load text into the active editor without marking the note dirty. */
function loadDoc(text) {
  if (!state.current) return;
  state.current.fm = splitFrontmatter(text).raw;
  if (isRich()) rich.setMarkdown(text.slice(state.current.fm.length));
  else editor.setDoc(text);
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
  const theme = t || localStorage.getItem('sak.theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
}
applyTheme();

// ---------------------------------------------------------------- boot
async function boot() {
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
      const b = $('#btn-reopen');
      b.hidden = false;
      b.textContent = `Reopen “${rem.vault.name}”`;
      b.onclick = async () => { if (await rem.vault.requestPermission()) openVault(rem.vault); };
      $('#btn-open').classList.remove('primary');
      $('#btn-open').textContent = 'Open a different folder…';
    }
  } catch (e) { console.warn(e); }
}

async function openVault(vault, seed = false) {
  state.vault = vault;
  state.index = new NoteIndex();
  state.files.clear();
  state.dirs.clear();
  state.search = new SearchEngine(state.index);
  if (state.embedder) state.search.setEmbedder(state.embedder);
  $('#welcome').hidden = true;
  $('#app').hidden = false;
  $('#vault-name').textContent = vault.name;
  document.title = `${vault.name} — SAK`;
  if (!editor) initUi();
  await loadSettings();
  await loadMeta();
  setStatus('Reading notes…', true);
  await scan(true);
  if (seed && state.index.notes.size === 0) await seedWelcome();
  renderTree();
  renderTags();
  const last = localStorage.getItem('sak.last.' + vault.name);
  if (last && state.index.notes.has(last)) await openNote(last, { noHistory: true });
  else if (state.index.notes.has('Welcome.md')) await openNote('Welcome.md', { noHistory: true });
  else showEmpty();
  loadSemantic();
}

async function loadSettings() {
  const f = await state.vault.readMeta('settings.json');
  if (f) try { Object.assign(state.settings, JSON.parse(await f.text())); } catch { /* ignore */ }
}
/** Save one setting, merged into the latest shared settings file. */
const saveSetting = (key, value) => state.vault.updateMeta('settings.json', (t) => { let d = {}; try { d = JSON.parse(t || '{}'); } catch { /* corrupt */ } d[key] = value; return JSON.stringify(d, null, 2); });

/** Read the vault, updating the index for changed files. */
async function scan(initial = false) {
  const list = await state.vault.list();
  const seen = new Set();
  const changed = [];
  state.dirs = new Set(list.filter((e) => e.kind === 'dir').map((e) => e.path));
  for (const e of list) {
    if (e.kind !== 'file') continue;
    seen.add(e.path);
    const prev = state.files.get(e.path);
    state.files.set(e.path, { lastModified: e.lastModified, size: e.size });
    if (isNote(e.path) && (!prev || prev.lastModified !== e.lastModified || prev.size !== e.size)) changed.push(e);
  }
  const removed = [...state.files.keys()].filter((p) => !seen.has(p));
  for (const p of removed) { state.files.delete(p); state.index.delete(p); state.search.remove(p); }
  // read changed notes in parallel batches
  for (let i = 0; i < changed.length; i += 32) {
    const batch = changed.slice(i, i + 32);
    const texts = await Promise.all(batch.map((e) => e.handle.getFile().then((f) => f.text()).catch(() => null)));
    batch.forEach((e, j) => {
      if (texts[j] == null) return;
      if (state.current?.path === e.path && state.current.dirty) return; // don't clobber unsaved edits
      state.index.set(e.path, texts[j]);
      state.search.upsertKeyword(e.path);
    });
    if (initial) setStatus(`Reading notes… ${Math.min(i + 32, changed.length)}/${changed.length}`, true);
  }
  if (!initial && (changed.length || removed.length)) {
    renderTree(); renderTags();
    const cur = state.current;
    if (cur && removed.includes(cur.path)) {
      if (cur.dirty) await saveNow(); // writeWithMerge keeps the unsaved text as a recovered copy
      else { toast(`“${stem(cur.path)}” was deleted or moved outside the app`); showEmpty(); }
    } else if (cur && changed.some((c) => c.path === cur.path)) {
      if (cur.dirty) saveNow(); // merges with the other version
      else {
        const text = state.index.text.get(cur.path);
        if (text !== cur.text && text !== cur.base) { cur.text = text; cur.base = text; cur.lastModified = state.files.get(cur.path).lastModified; loadDoc(text); showBanner('This note was just changed by someone else (or another app). Showing the latest version.', [], 6000); }
      }
    }
    renderInspector();
    queueEmbed();
  }
  refreshVocab();
  if (changed.length || removed.length) { embedCache = null; rich?.refreshEmbeds(); }
  setStatus(`${state.index.notes.size} notes`);
  return { changed, removed };
}

async function seedWelcome() {
  const files = {
    'Welcome.md': `---\ntags: [guide]\naliases: [Start here]\n---\nThis is a **plain Markdown** knowledge base. Every note is a \`.md\` file in the folder you opened, so you can use it with any other tool too.\n\n## Try these\n\n- [ ] Press **Ctrl+P** and type *Linking* to jump to a note\n- [ ] Open [[Linking and mentions]] to see automatic cross-links\n- [ ] Search by meaning: press **Ctrl+Shift+F**, choose *Meaning*, and type “how do I connect ideas”\n- [ ] Paste a web page into a note: it becomes clean Markdown\n- [ ] Import a OneNote notebook from **Import** at the bottom left\n\n> [!tip] Keyboard first\n> Press **F1** for every shortcut.\n\n#guide #getting-started\n`,
    'Linking and mentions.md': `---\ntags: [guide]\n---\nType \`[[\` to link to another note, like [[Welcome]].\n\nYou don't even have to: whenever a note's title or alias appears in your text, such as Tags and search, it is underlined automatically. Ctrl+click it to open that note. Press **Alt+Enter** on an underlined mention to turn it into a real link.\n\nThe **Links** panel on the right shows backlinks and *unlinked mentions*, with one-click linking.\n`,
    'Tags and search.md': `---\ntags: [guide, search]\n---\nAdd tags with \`#hashtags\` in the text or a \`tags:\` list in the front matter. Browse them in the **Tags** tab.\n\nSearch has three modes:\n\n| Mode | Finds |\n| --- | --- |\n| Smart | Keywords and meaning together |\n| Exact | Words, with typo tolerance |\n| Meaning | Related ideas even with different wording |\n\nThe semantic model runs entirely on this computer. The **Related** panel uses it to suggest notes similar to the one you're reading.\n`,
  };
  for (const [p, t] of Object.entries(files)) await state.vault.write(p, t);
  await scan();
}

// ---------------------------------------------------------------- semantic index
let embedTimer = null;
async function loadSemantic() {
  try {
    setStatus('Loading semantic model…', true);
    await sleep(30);
    if (!state.embedder) state.embedder = new Embedder(await embedded('sak-model'));
    if (!state.sparse) state.sparse = new SparseEncoder(await embedded('sak-sparse'), state.embedder);
    state.search.setEmbedder(state.embedder);
    state.search.setSparse(state.sparse);
    const cache = (await readUserMeta('semantic')) || (await readAllUserMeta('semantic')).sort((a, b) => b.file.lastModified - a.file.lastModified)[0]?.file || (await state.vault.readMeta('semantic.json'));
    if (cache) state.search.load(await cache.text());
    state.search.prune();
    await embedAll();
  } catch (e) {
    console.error(e);
    setStatus('Semantic search unavailable');
  }
}
async function embedAll() {
  const paths = [...state.index.notes.keys()];
  let n = 0, t0 = performance.now();
  const firstRun = state.search.vec.size === 0;
  const fresh = [];
  for (const p of paths) {
    const isNew = !state.search.vec.has(p);
    if (state.search.upsertVector(p)) { n++; if (isNew && !firstRun) fresh.push(p); }
    if (performance.now() - t0 > 30) { setStatus(`Indexing meaning… ${Math.round((paths.indexOf(p) / paths.length) * 100)}%`, true); await idle(); t0 = performance.now(); }
  }
  if (state.search.dirty) { await writeUserMeta('semantic', state.search.serialize()); state.search.dirty = false; }
  setStatus(`${state.index.notes.size} notes · semantic index ready`);
  if (fresh.length) checkDuplicates(fresh);
  renderRelated();
  if ($('#pane-search').classList.contains('on')) runSearch();
}
function queueEmbed() { clearTimeout(embedTimer); embedTimer = setTimeout(() => state.embedder && embedAll(), 1500); }

function setStatus(msg, busy = false) {
  const s = $('#st-index');
  s.textContent = msg;
  s.classList.toggle('busy', busy);
}

// ---------------------------------------------------------------- UI init
function initUi() {
  editor = createEditor($('#editor'), {
    getIndex: () => state.index,
    getPath: () => state.current?.path,
    getTags: () => state.index.tags(),
    onChange: onEditorChange,
    onOpenLink: (target, heading) => followLink(target, heading),
    onOpenPath: (p) => openNote(p),
    onPaste: handlePaste,
    onDropFiles: handleDropFiles,
  });
  rich = createRichEditor($('#rich'), {
    getIndex: () => state.index,
    getPath: () => state.current?.path,
    onChange: (md) => onEditorChange((state.current?.fm || '') + md),
    onOpenLink: (target, heading) => followLink(target, heading),
    onOpenPath: (p) => openNote(p),
    onTag: (t) => showTag(t),
    onPaste: handlePaste,
    onDropFiles: (files) => handleDropFiles(files),
    loadAsset: (src) => (state.current ? assetUrl(joinPath(dirOf(state.current.path), src)).then((u) => u || assetUrl(findAsset(src))) : Promise.resolve(null)),
    renderEmbed: (t, hd) => renderEmbed(t, hd),
    resolveValue: (ref) => resolveValue(ref),
    onOpenValue: (ref) => { const r = resolveValue(ref); if (r) openNote(r.path); },
    getEmbeds: () => embedCatalogAll(),
  });

  // side tabs
  $$('#side-tabs button').forEach((b) => (b.onclick = () => sideTab(b.dataset.tab)));
  $$('#insp-tabs button').forEach((b) => (b.onclick = () => inspTab(b.dataset.tab)));
  $$('#mode-toggle button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
  $$('#search-modes button').forEach((b) => (b.onclick = () => { state.searchMode = b.dataset.mode; $$('#search-modes button').forEach((x) => x.classList.toggle('on', x === b)); runSearch(); }));
  setMode(state.mode);

  $('#btn-new').onclick = () => newNote();
  $('#empty-new').onclick = () => newNote();
  $('#empty-daily').onclick = () => dailyNote();
  $('#btn-import').onclick = openImport;
  $('#btn-clip').onclick = openClip;
  $('#btn-graph').onclick = openGraph;
  $('#btn-help').onclick = () => $('#help-dialog').showModal();
  $('#btn-palette').onclick = () => openPalette('>');
  $('#btn-theme').onclick = () => { const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; localStorage.setItem('sak.theme', t); applyTheme(t); };
  $('#btn-toggle-side').onclick = () => $('#app').classList.toggle('no-side');
  $('#btn-toggle-right').onclick = () => { $('#app').classList.toggle('no-insp'); $('#app').classList.add('force-insp'); };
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
  ti.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); focusDoc(); } if (e.key === 'Escape') { ti.value = stem(state.current.path); focusDoc(); } });
  ti.addEventListener('change', () => renameCurrent(ti.value));


  // resizers
  makeResizer($('#resizer-left'), '--side-w', 1, 180, 520);
  makeResizer($('#resizer-right'), '--insp-w', -1, 220, 560);

  // shortcuts
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('focus', () => state.vault && scan().catch(() => {}));
  setInterval(() => { if (document.visibilityState === 'visible' && state.vault) scan().catch(() => {}); }, 20000);
  window.addEventListener('beforeunload', (e) => { if (state.current?.dirty) { saveNow(); e.preventDefault(); } });
  document.addEventListener('click', () => ($('#ctx-menu').hidden = true));
  window.addEventListener('blur', () => saveNow());

  initPalette();
  initImport();
  initClip();
}

function makeResizer(el, cssVar, dir, min, max) {
  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    el.classList.add('drag');
    const start = e.clientX, w0 = parseInt(getComputedStyle(document.documentElement).getPropertyValue(cssVar));
    const move = (ev) => document.documentElement.style.setProperty(cssVar, Math.max(min, Math.min(max, w0 + (ev.clientX - start) * dir)) + 'px');
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', () => { el.removeEventListener('pointermove', move); el.classList.remove('drag'); localStorage.setItem('sak' + cssVar, getComputedStyle(document.documentElement).getPropertyValue(cssVar)); }, { once: true });
  });
  const saved = localStorage.getItem('sak' + cssVar);
  if (saved) document.documentElement.style.setProperty(cssVar, saved);
}

function sideTab(tab) {
  $$('#side-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  $$('.side-body > .pane').forEach((p) => p.classList.toggle('on', p.id === 'pane-' + tab));
  if (tab === 'search') runSearch();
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
  localStorage.setItem('sak.mode', mode);
  $$('#mode-toggle button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  $('#editor').hidden = mode !== 'code';
  $('#rich').hidden = mode !== 'rich';
  if (text != null && prev !== mode) {
    loadDoc(text);
    setTimeout(focusDoc, 0);
  }
}

// ---------------------------------------------------------------- keyboard
function onKey(e) {
  const mod = e.ctrlKey || e.metaKey;
  const k = e.key.toLowerCase();
  if (e.key === 'F1') { e.preventDefault(); $('#help-dialog').showModal(); return; }
  if (!state.vault) return;
  if (mod && !e.shiftKey && k === 'p') { e.preventDefault(); openPalette(''); }
  else if (mod && !e.shiftKey && k === 'k' && !e.target.closest?.('.cm-editor')) { e.preventDefault(); openPalette('>'); }
  else if (mod && e.shiftKey && k === 'p') { e.preventDefault(); openPalette('>'); }
  else if (mod && !e.shiftKey && k === 'n') { e.preventDefault(); newNote(); }
  else if (mod && !e.shiftKey && k === 's') { e.preventDefault(); saveNow().then(() => toast('Saved')); }
  else if (mod && e.shiftKey && k === 'f') { e.preventDefault(); sideTab('search'); $('#app').classList.remove('no-side'); $('#search-input').focus(); $('#search-input').select(); }
  else if (mod && e.shiftKey && k === 'd') { e.preventDefault(); dailyNote(); }
  else if (mod && !e.shiftKey && k === 'e' && !e.target.closest?.('.cm-editor, .ProseMirror')) { e.preventDefault(); cycleMode(); }
  else if (mod && e.shiftKey && k === 'e') { e.preventDefault(); cycleMode(); }
  else if (mod && e.key === '\\') { e.preventDefault(); $('#app').classList.toggle(e.shiftKey ? 'no-insp' : 'no-side'); if (e.shiftKey) $('#app').classList.add('force-insp'); }
  else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); goBack(); }
  else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); goForward(); }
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
function countNotes(node) { let n = node.files.filter(isNote).length; for (const d of node.dirs.values()) n += countNotes(d); return n; }

function renderTree() {
  const tree = $('#tree');
  const scrollTop = tree.parentElement.scrollTop;
  tree.replaceChildren();
  const coll = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const render = (node, parent) => {
    const dirs = [...node.dirs.values()].sort((a, b) => coll.compare(a.name, b.name));
    for (const d of dirs) {
      const open = state.openDirs.has(d.path);
      const item = h('div', { class: 'tree-item dir' + (open ? ' open' : ''), draggable: 'true', dataset: { path: d.path, dir: '1' }, html: ICON.chev + ICON.dir + `<span class="name">${esc(d.name)}</span><span class="count">${countNotes(d) || ''}</span>` });
      const kids = h('div', { class: 'tree-children' + (open ? '' : ' closed') });
      parent.append(item, kids);
      if (open) render(d, kids);
      else item._lazy = () => render(d, kids);
    }
    const files = node.files.slice().sort((a, b) => coll.compare(baseName(a), baseName(b)));
    for (const p of files) {
      const note = isNote(p);
      const icon = note ? ICON.note : /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(p) ? ICON.img : ICON.file;
      const label = note ? stem(p) : baseName(p);
      parent.append(h('div', { class: 'tree-item' + (note ? '' : ' asset') + (state.current?.path === p ? ' active' : ''), draggable: 'true', title: p, dataset: { path: p }, html: `<span style="width:14px;flex:none"></span>${icon}<span class="name">${esc(label)}</span>` }));
    }
  };
  render(buildTree(), tree);
  tree.parentElement.scrollTop = scrollTop;
  if (!tree._wired) wireTree(tree);
}

function wireTree(tree) {
  tree._wired = true;
  tree.addEventListener('click', (e) => {
    const it = e.target.closest('.tree-item');
    if (!it || it.querySelector('input.rename')) return;
    const p = it.dataset.path;
    if (it.dataset.dir) {
      const kids = it.nextElementSibling;
      const open = !it.classList.contains('open');
      it.classList.toggle('open', open);
      kids.classList.toggle('closed', !open);
      if (open && it._lazy) { it._lazy(); it._lazy = null; }
      open ? state.openDirs.add(p) : state.openDirs.delete(p);
      localStorage.setItem('sak.openDirs', JSON.stringify([...state.openDirs]));
    } else if (isNote(p)) openNote(p);
    else openAsset(p);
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
    if (it) items.push(null, ['Rename', () => inlineRename(it)], ['Duplicate', () => duplicate(p)], [isDir ? 'Delete folder' : 'Delete', () => del(p, isDir), 'danger']);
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

function inlineRename(item) {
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
    if (ok && v && v !== (isNote(p) ? stem(p) : baseName(p))) {
      const name = safeName(v) + (isNote(p) && !isDir ? '.' + extOf(p) : '');
      await movePath(p, joinPath(dirOf(p), name));
    } else renderTree();
  };
  input.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); e.stopPropagation(); };
  input.onblur = () => finish(true);
}

function showMenu(e, items) {
  e.preventDefault?.();
  e.stopPropagation?.();
  const m = $('#ctx-menu');
  m.replaceChildren(...items.map((it) => (it ? h('button', { class: it[2] || '', onclick: () => { m.hidden = true; it[1](); } }, it[0]) : h('hr'))));
  m.hidden = false;
  const r = e.currentTarget?.getBoundingClientRect?.();
  const x = e.clientX || r?.left || 0, y = e.clientY || r?.bottom || 0;
  m.style.left = Math.min(x, innerWidth - 220) + 'px';
  m.style.top = Math.min(y, innerHeight - m.offsetHeight - 10) + 'px';
}

async function openAsset(p) {
  const url = await assetUrl(p);
  if (url) window.open(url, '_blank');
}

// ---------------------------------------------------------------- notes: open / save
function showEmpty() {
  state.current = null;
  $('#note-banner').replaceChildren();
  $('#doc').hidden = true;
  $('#empty-state').hidden = false;
  hideBanner();
  $('#crumbs').replaceChildren();
  $('#save-state').textContent = '';
  $('#st-words').textContent = '';
  $('#st-links').textContent = '';
  renderInspector();
  $$('.tree-item.active').forEach((x) => x.classList.remove('active'));
}

async function openNote(path, { heading, offset, noHistory, focusTitle } = {}) {
  if (!path) return;
  if (state.current?.path === path) { if (heading) scrollToHeading(heading); else if (offset != null) scrollToOffset(offset); return; }
  await saveNow();
  let text = state.index.text.get(path);
  let lastModified = state.files.get(path)?.lastModified;
  try {
    const f = await state.vault.readFile(path);
    if (f.lastModified !== lastModified || text == null) { text = await f.text(); lastModified = f.lastModified; state.index.set(path, text); state.search.upsertKeyword(path); }
  } catch {
    toast(`Couldn't open ${path}`, { bad: true });
    return;
  }
  if (!noHistory && state.current) { state.history.push(state.current.path); state.future = []; }
  state.current = { path, text, base: text, lastModified, dirty: false };
  hideBanner();
  localStorage.setItem('sak.last.' + state.vault.name, path);
  $('#empty-state').hidden = true;
  $('#doc').hidden = false;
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
  else if (offset != null) setTimeout(() => scrollToOffset(offset), 50);
  if (focusTitle) { $('#title-input').focus(); $('#title-input').select(); }
  else focusDoc();
}


function revealInTree(path) {
  let changed = false;
  const parts = path.split('/');
  for (let i = 1; i < parts.length; i++) { const d = parts.slice(0, i).join('/'); if (!state.openDirs.has(d)) { state.openDirs.add(d); changed = true; } }
  if (changed) { localStorage.setItem('sak.openDirs', JSON.stringify([...state.openDirs])); renderTree(); }
  $$('.tree-item.active').forEach((x) => x.classList.remove('active'));
  const it = $$('#tree .tree-item').find((x) => x.dataset.path === path);
  if (it) { it.classList.add('active'); it.scrollIntoView({ block: 'nearest' }); }
}

function renderCrumbs() {
  const c = $('#crumbs');
  c.replaceChildren();
  if (!state.current) return;
  const parts = state.current.path.split('/');
  parts.forEach((p, i) => {
    if (i) c.append(h('span', { class: 'sep' }, '/'));
    c.append(h('span', { class: i === parts.length - 1 ? 'cur' : '' }, i === parts.length - 1 ? stem(p) : p));
  });
}

const debouncedSave = debounce(() => saveNow(), 800);
const debouncedInspector = debounce(() => { renderInspector(); renderTags(); renderNoteMeta(); rich?.refreshDecorations(); }, 900);
const debouncedVocab = debounce(() => refreshVocab(), 600);

function onEditorChange(text) {
  const cur = state.current;
  if (!cur) return;
  cur.text = text;
  cur.dirty = true;
  $('#save-state').textContent = 'Editing';
  $('#save-state').classList.add('dirty');
  state.index.set(cur.path, text);
  embedCache = null;
  if (cur.path === state.settings.vocabulary) debouncedVocab();
  debouncedSave();
  debouncedInspector();
  updateStatus();
}

let saving = Promise.resolve();
async function saveNow() {
  debouncedSave.cancel();
  const cur = state.current;
  if (!cur?.dirty) return saving;
  saving = saving.then(async () => {
    if (!cur.dirty) return;
    try {
      let text = cur.text;
      if (state.settings.autolinkOnSave) text = autoLinkText(cur.path, text);
      cur.dirty = false;
      await writeWithMerge(cur, text);
      if (state.current === cur && !cur.dirty) { $('#save-state').textContent = 'Saved'; $('#save-state').classList.remove('dirty'); }
    } catch (e) {
      cur.dirty = true;
      toast(`Couldn't save: ${e.message}`, { bad: true });
    }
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
      const typedMeanwhile = cur.text !== text && cur.dirty;
      // retry the write against what is on disk now, with the merged text
      cur.base = r.theirs;
      text = m.text;
      if (!typedMeanwhile) {
        cur.text = text;
        if (state.current === cur && docText() !== text) {
          loadDoc(text);
          showBanner('Someone else edited this note at the same time. Their changes were merged with yours.', [], 6000);
        }
      }
      continue;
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

function scrollToHeading(heading) {
  if (isRich()) return rich.scrollToHeading(heading);
  const n = state.index.notes.get(state.current.path);
  const hd = n?.headings.find((x) => x.text.trim().toLowerCase() === heading.trim().toLowerCase());
  if (hd) editor.scrollToOffset(hd.index + splitFrontmatter(state.current.text).raw.length);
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
  const p = await state.vault.uniquePath(joinPath(target.includes('/') ? dirOf(target) : dirOf(state.current?.path || ''), name + '.md'));
  await state.vault.write(p, state.settings.template ? noteTemplate() : '');
  await scan();
  await openNote(p);
  toast(`Created “${name}”`);
}

// ---------------------------------------------------------------- note operations
async function newNote(folder, name = 'Untitled', body = null, says = []) {
  folder = folder ?? (state.current ? dirOf(state.current.path) : '');
  if (body == null) body = state.settings.template ? noteTemplate(says) : '';
  const p = await state.vault.uniquePath(joinPath(folder, safeName(name) + '.md'));
  await state.vault.write(p, body);
  await scan();
  await openNote(p, { focusTitle: name === 'Untitled' });
  return p;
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

async function dailyNote() {
  const d = new Date();
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const p = joinPath(state.settings.dailyFolder, iso + '.md');
  if (!(await state.vault.exists(p))) {
    await state.vault.createFile(p, `---\ntags: [journal]\n---\n# ${d.toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}\n\n`);
    await scan();
  }
  await openNote(p);
  if (isRich()) rich.editor.commands.focus('end'); else editor.view.dispatch({ selection: { anchor: editor.view.state.doc.length } });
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
  toast(isDir ? `Moved folder to .trash (${notes} notes)` : `Moved “${stem(p)}” to .trash`, {
    action: 'Undo',
    onAction: async () => {
      const back = await state.vault.uniquePath(p); // someone may have created it again meanwhile
      await state.vault.move(trashed, back);
      await scan(); renderTree();
      if (isNote(back)) openNote(back);
    },
  });
}

/** Move/rename a file or folder, updating [[links]] that point at moved notes. */
async function movePath(from, to) {
  if (from === to) return;
  await saveNow();
  if (await state.vault.exists(to)) { toast(`“${baseName(to)}” already exists there`, { bad: true }); renderTree(); return; }
  const moved = [...state.index.notes.keys()].filter((p) => p === from || p.startsWith(from + '/'));
  const mapping = new Map(moved.map((p) => [p, to + p.slice(from.length)]));
  await state.vault.move(from, to);
  // update links in other notes
  let updated = 0;
  const relink = (text) => {
    let out = text;
    for (const [oldP, newP] of mapping) {
      if (stem(oldP) === stem(newP)) continue; // name unchanged: links still resolve
      const oldNames = [stem(oldP), oldP.replace(/\.md$/i, '')];
      out = out.replace(WIKI_RE, (all, bang, target, head, label) => {
        if (!oldNames.some((n) => n.toLowerCase() === target.trim().toLowerCase())) return all;
        const n = state.index.notes.get(oldP);
        if (n && n.data.title && n.data.title.toLowerCase() === target.trim().toLowerCase()) return all;
        return `${bang}[[${stem(newP)}${head || ''}${label != null ? '|' + label : ''}]]`;
      });
      out = out.replace(/\{\{([^{}#\n]+)#/g, (all, target) => (oldNames.some((n) => n.toLowerCase() === target.trim().toLowerCase()) ? `{{${stem(newP)}#` : all));
    }
    return out;
  };
  for (const [src, text] of [...state.index.text]) {
    if (relink(text) === text) continue;
    // re-read and edit the latest version on disk, so a concurrent edit isn't overwritten
    try { if (await state.vault.editNote(mapping.get(src) || src, relink) != null) updated++; } catch (e) { toast(e.message, { bad: true }); }
  }
  for (const d of [...state.openDirs]) if (d === from || d.startsWith(from + '/')) { state.openDirs.delete(d); state.openDirs.add(to + d.slice(from.length)); }
  const cur = state.current?.path;
  state.current = null;
  for (const [o, nw] of mapping) { state.index.delete(o); state.search.remove(o); state.files.delete(o); if (state.usage[o]) { state.usage[nw] = state.usage[o]; delete state.usage[o]; } if (state.myUsage?.[o]) { state.myUsage[nw] = state.myUsage[o]; delete state.myUsage[o]; saveMetaSoon(); } }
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
  await movePath(cur.path, joinPath(dirOf(cur.path), clean + '.' + (extOf(cur.path) || 'md')));
}

function goBack() { const p = state.history.pop(); if (p && state.current) { state.future.push(state.current.path); openNote(p, { noHistory: true }); } }
function goForward() { const p = state.future.pop(); if (p && state.current) { state.history.push(state.current.path); openNote(p, { noHistory: true }); } }

/** Convert all plain-text mentions in `text` into [[links]] (used by command + optional on-save). */
function autoLinkText(path, text) {
  const { raw: fm, body } = splitFrontmatter(text);
  const re = state.index.mentionRegex();
  if (!re) return text;
  const masked = body
    .replace(/(```|~~~)[\s\S]*?(\1|$)/g, (s) => ' '.repeat(s.length))
    .replace(/`[^`\n]*`|!?\[\[[^\]\n]*\]\]|\[[^\]\n]*\]\([^)\n]*\)|https?:\/\/\S+|<[^>\n]+>|^#{1,6} .*$/gm, (s) => ' '.repeat(s.length));
  const hits = [];
  const linked = new Set();
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(masked))) {
    const target = state.index.names.get(m[0].toLowerCase().normalize('NFC'));
    if (!target || target === path || linked.has(target)) continue; // link first mention only
    linked.add(target);
    hits.push({ index: m.index, length: m[0].length, title: titleOf(target), text: m[0] });
  }
  let out = body;
  for (const hh of hits.reverse()) {
    const link = hh.text.toLowerCase() === hh.title.toLowerCase() ? `[[${hh.text}]]` : `[[${hh.title}|${hh.text}]]`;
    out = out.slice(0, hh.index) + link + out.slice(hh.index + hh.length);
  }
  return fm + out;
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
  const c = h('div', { class: 'link-card', onclick: () => openNote(path) }, h('div', { class: 't' }, h('span', {}, titleOf(path)), extra || ''));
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

  const um = state.index.unlinkedMentions(cur.path);
  const total = um.reduce((s, x) => s + x.hits.length, 0);
  const linkAll = um.length ? h('button', { class: 'btn ghost', style: 'padding:0 8px;font-size:12px', onclick: async () => { for (const x of um) await linkMentionIn(x.path, x.hits, title, false); toast(`Linked ${total} mention${total > 1 ? 's' : ''}`); renderLinks(); } }, 'Link all') : null;
  box.append(h('div', { class: 'insp-h' }, 'Unlinked mentions', h('span', { class: 'n' }, total), linkAll));
  if (!um.length) box.append(h('div', { class: 'hint' }, 'No plain-text mentions of this note.'));
  for (const x of um) {
    const btn = h('button', { class: 'act', title: 'Turn these mentions into links', onclick: async (e) => { e.stopPropagation(); await linkMentionIn(x.path, x.hits, title); renderLinks(); } }, 'Link');
    box.append(card(x.path, hl(x.snippets[0]), btn));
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
}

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
  box.append(h('div', { class: 'insp-h' }, 'Client phrasings', h('span', { class: 'n', title: 'Search finds this note for these words' }, listOf(n.data.says).length)));
  const se = h('div', { class: 'tag-editor says' });
  for (const sp of listOf(n.data.says)) se.append(h('span', { class: 'chip phr' }, sp, h('span', { class: 'x', title: 'Remove', onclick: (e) => { e.stopPropagation(); editFrontmatter(cur.path, (d) => { d.says = listOf(d.says).filter((x) => x !== sp); }).then(renderInfo); } }, '×')));
  const sinp = h('input', { placeholder: '+ how a client might say it' });
  sinp.onkeydown = (e) => { if (e.key === 'Enter' && sinp.value.trim()) addPhrasings(cur.path, [sinp.value.trim()]); };
  se.append(sinp);
  box.append(se);
  box.append(h('div', { class: 'insp-h' }, 'Properties'));
  const dl = h('dl', { class: 'kv' });
  const add = (k, v) => v != null && v !== '' && dl.append(h('dt', {}, k), h('dd', {}, v));
  add('Path', cur.path);
  add('Words', n.words.toLocaleString());
  add('Modified', cur.lastModified ? relTime(cur.lastModified) : '');
  if (n.aliases.length) add('Aliases', n.aliases.join(', '));
  for (const [k, v] of Object.entries(n.data)) if (!['tags', 'tag', 'aliases', 'alias', 'title', 'says'].includes(k)) add(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  box.append(dl);
  box.append(h('div', { class: 'insp-h' }, 'Actions'));
  box.append(h('div', { class: 'row', style: 'margin:4px' },
    h('button', { class: 'btn', onclick: () => runCommand('autolink') }, 'Link all mentions'),
    h('button', { class: 'btn', onclick: () => runCommand('alias') }, 'Add alias')));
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
function runSearch() {
  const q = $('#search-input').value;
  const box = $('#search-results');
  box.replaceChildren();
  if (!q.trim()) { box.append(h('div', { class: 'hint' }, state.searchMode === 'semantic' ? 'Describe what you are looking for, in your own words.' : 'Type to search titles, tags and text.')); return; }
  if (state.searchMode !== 'keyword' && !state.embedder) box.append(h('div', { class: 'hint' }, 'Semantic model still loading: showing keyword matches.'));
  const res = state.search.search(q, state.searchMode);
  trackQuery(q, res.length);
  if (!res.length) { box.append(h('div', { class: 'hint' }, 'No matches.'), h('button', { class: 'btn', style: 'margin:6px 10px', onclick: () => newNote(undefined, q.trim(), null, [q.trim()]) }, `New note for “${q.trim()}”`)); return; }
  const terms = [...new Set(res.flatMap((r) => r.kw?.terms || []))].filter((t) => t.length > 1);
  const termRe = terms.length ? new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi') : null;
  for (const r of res) {
    const text = state.index.text.get(r.path) || '';
    const { body } = splitFrontmatter(text);
    let idx = r.sem && !r.kw ? r.sem.start : -1;
    if (termRe) { termRe.lastIndex = 0; const m = termRe.exec(body); if (m) idx = m.index; }
    const snip = state.index.snippet(r.path, Math.max(0, idx), 90);
    const sHtml = termRe ? esc(snip).replace(termRe, '<mark>$1</mark>') : esc(snip);
    const badges = [r.kw ? h('span', { class: 'badge' }, 'text') : r.lex ? h('span', { class: 'badge' }, 'words') : null, r.sem ? h('span', { class: 'badge sem', title: `similarity ${r.sem.score.toFixed(2)}` }, 'meaning') : null];
    const ans = answerOf(r.path);
    const rank = res.indexOf(r);
    box.append(h('div', { class: 'result', tabindex: '0', onclick: () => { searchOpened(r, rank); openNote(r.path, { offset: idx >= 0 ? idx + splitFrontmatter(text).raw.length : undefined }); }, onkeydown: (e) => { if (e.key === 'Enter') e.target.click(); if (e.key === 'ArrowDown') { e.preventDefault(); e.target.nextElementSibling?.focus(); } if (e.key === 'ArrowUp') { e.preventDefault(); (e.target.previousElementSibling || $('#search-input')).focus(); } } },
      h('div', { class: 't' }, titleOf(r.path), ...badges), h('div', { class: 'p' }, r.path), ans ? h('div', { class: 'ans' }, ans) : null, h('div', { class: 's', html: sHtml })));
  }
}

// ---------------------------------------------------------------- palette
const COMMANDS = [
  ['new', 'New note', 'Ctrl+N', () => newNote()],
  ['daily', "Open today's journal", 'Ctrl+Shift+D', () => dailyNote()],
  ['search', 'Search notes', 'Ctrl+Shift+F', () => { sideTab('search'); $('#search-input').focus(); }],
  ['import', 'Import OneNote, web pages, Word…', '', () => openImport()],
  ['clip', 'Clip a web page (HTML → Markdown)', '', () => openClip()],
  ['graph', 'Open graph view', '', () => openGraph()],
  ['autolink', 'Link all mentions in this note', '', () => runCommand('autolink')],
  ['alias', 'Add an alias to this note', '', () => runCommand('alias')],
  ['phrasing', 'Add a client phrasing to this note', '', () => runCommand('phrasing')],
  ['vocab', 'Edit vocabulary (synonyms, acronyms, lay terms)', '', () => openVocabulary()],
  ['gaps', 'Search gaps: searches that found nothing', '', () => openGaps()],
  ['review', 'Review queue: notes to re-check', '', () => openReviewQueue()],
  ['checked', 'Mark this note as still right', '', () => markChecked()],
  ['dupes', 'Find duplicate notes', '', () => findAllDuplicates()],
  ['embed', 'Insert an embed or value from another note', '{{', () => openPalette('{')],
  ['table', 'Insert a data table', '', () => insertDataTable()],
  ['template', 'Add Question / Context / Cause / Answer sections', '', () => applyTemplate()],
  ['template-toggle', 'Toggle: new notes use the template', '', async () => { state.settings.template = !state.settings.template; await saveSetting('template', state.settings.template); toast(`New notes use the template: ${state.settings.template ? 'on' : 'off'}`); }],
  ['rich', 'Mode: WYSIWYG', 'Ctrl+Shift+E', () => setMode('rich')],
  ['code', 'Mode: code (Markdown source)', 'Ctrl+Shift+E', () => setMode('code')],
  ['theme', 'Toggle dark / light theme', '', () => $('#btn-theme').click()],
  ['autolink-save', 'Toggle: write mention links into files on save', '', async () => { state.settings.autolinkOnSave = !state.settings.autolinkOnSave; await saveSetting('autolinkOnSave', state.settings.autolinkOnSave); toast(`Write mention links on save: ${state.settings.autolinkOnSave ? 'on' : 'off'}`); }],
  ['delete', 'Delete this note', '', () => state.current && del(state.current.path, false)],
  ['reveal', 'Show this note in the file tree', '', () => { $('#app').classList.remove('no-side'); sideTab('files'); state.current && revealInTree(state.current.path); }],
  ['rescan', 'Rescan folder', '', () => scan().then(() => toast('Folder rescanned'))],
  ['reindex', 'Rebuild semantic index', '', async () => { state.search.vec.clear(); await embedAll(); toast('Semantic index rebuilt'); }],
  ['help', 'Keyboard shortcuts', 'F1', () => $('#help-dialog').showModal()],
  ['open-folder', 'Open another folder…', '', () => $('#vault-name').click()],
];

async function runCommand(id) {
  const cur = state.current;
  if (id === 'autolink' && cur) {
    const before = docText();
    const after = autoLinkText(cur.path, before);
    if (after === before) return toast('No unlinked mentions found');
    replaceDoc(after);
    toast(`Linked ${(after.match(/\[\[/g) || []).length - (before.match(/\[\[/g) || []).length} mention(s)`, { action: 'Undo', onAction: () => replaceDoc(before) });
  }
  if (id === 'phrasing' && cur) {
    const a = prompt('How might a client describe this? (Search will find this note for it.)');
    if (a?.trim()) addPhrasings(cur.path, [a.trim()]);
  }
  if (id === 'alias' && cur) {
    const a = prompt('Another name for this note (it will be linked when mentioned):');
    if (!a) return;
    const { data, body } = splitFrontmatter(docText());
    const list = Array.isArray(data.aliases) ? data.aliases : data.aliases ? [data.aliases] : [];
    data.aliases = [...new Set([...list, a.trim()])];
    replaceDoc(joinFrontmatter(data, body));
    renderInspector();
  }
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
      for (const [id, label, key, fn] of COMMANDS) {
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
  if (html && isRichHtml(html)) {
    e.preventDefault();
    const isPage = /<html[\s>]/i.test(html) && html.length > 5000;
    let md = (isPage ? distillHtml(html, {}).markdown : htmlToMarkdown(html)).trim() || plain;
    const pos = isRich() ? undefined : target.state.selection.main.from;
    insertWithImages(md, pos).then(() => {
      toast('Pasted as Markdown', { action: 'Paste plain text instead', onAction: () => {
        if (isRich()) { rich.editor.chain().focus().undo().insertContent(plain).run(); return; }
        const t = editor.getDoc(); const i = t.lastIndexOf(md); if (i >= 0) editor.view.dispatch({ changes: { from: i, to: i + md.length, insert: plain } });
      } });
    });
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
  const notesLike = files.filter((f) => /\.(one|onepkg|zip|mht|mhtml|html?|docx)$/i.test(f.name));
  if (notesLike.length) { openImport(dir, notesLike.map((f) => ({ path: f.name, file: f }))); return; }
  const parts = [];
  for (const f of files) {
    if (/\.(md|markdown|txt)$/i.test(f.name)) { parts.push(await f.text()); continue; }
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
  const dest = safeName($('#import-dest').value.trim() || 'Imported', 'Imported').split('/').map((s) => safeName(s)).join('/');
  const prog = $('#import-progress');
  prog.hidden = false;
  $('#import-go').disabled = true;
  const bar = prog.firstElementChild, label = prog.lastElementChild;
  const importer = new Importer(state.vault, {
    oneNoteWasm: () => embedded('sak-onenote-wasm').then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)),
    oneNoteWorkerUrl: () => workerUrlAsync(),
  });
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

let _workerUrl;
async function workerUrlAsync() {
  if (!_workerUrl) _workerUrl = URL.createObjectURL(new Blob([await embeddedText('sak-onenote-worker')], { type: 'text/javascript' }));
  return _workerUrl;
}

// ---------------------------------------------------------------- clip
function initClip() {
  const inp = $('#clip-in');
  const update = debounce(() => {
    const html = inp.innerHTML;
    if (!inp.textContent.trim() && !inp.querySelector('img')) { $('#clip-out').value = ''; $('#clip-save').disabled = true; return; }
    const r = $('#clip-distill').checked && inp._rawHtml ? distillHtml(inp._rawHtml, { baseUrl: $('#clip-url').value || undefined }) : { markdown: htmlToMarkdown(inp._rawHtml || html, { baseUrl: $('#clip-url').value || undefined }), title: '' };
    $('#clip-out').value = r.markdown;
    if (!$('#clip-title').value && r.title) $('#clip-title').value = r.title;
    if (!$('#clip-url').value && r.sourceUrl) $('#clip-url').value = r.sourceUrl;
    $('#clip-save').disabled = !r.markdown.trim();
  }, 150);
  inp.addEventListener('paste', (e) => {
    const html = e.clipboardData.getData('text/html');
    const plain = e.clipboardData.getData('text/plain');
    e.preventDefault();
    inp._rawHtml = html || `<pre>${esc(plain)}</pre>`;
    const doc = new DOMParser().parseFromString(inp._rawHtml, 'text/html');
    doc.querySelectorAll('script,style,link,meta,iframe').forEach((x) => x.remove());
    doc.querySelectorAll('img').forEach((img) => { if (!/^data:/.test(img.getAttribute('src') || '')) img.removeAttribute('src'); }); // offline: never fetch
    inp.innerHTML = doc.body.innerHTML;
    update();
  });
  inp.addEventListener('input', () => { inp._rawHtml = null; update(); });
  $('#clip-distill').onchange = update;
  $('#clip-file').onclick = async () => {
    try {
      const [fh] = await showOpenFilePicker({ types: [{ description: 'Web pages', accept: { 'text/html': ['.html', '.htm'], 'multipart/related': ['.mht', '.mhtml'] } }] });
      const f = await fh.getFile();
      let html;
      if (/\.mht(ml)?$/i.test(f.name)) { const r = parseMht(new Uint8Array(await f.arrayBuffer())); html = r.html; if (r.url) $('#clip-url').value = r.url; }
      else html = await f.text();
      inp._rawHtml = html;
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('script,style,link,meta,iframe,img').forEach((x) => x.remove());
      inp.innerHTML = doc.body.innerHTML;
      $('#clip-title').value = '';
      update();
    } catch { /* cancelled */ }
  };
  $('#clip-save').onclick = async () => {
    const title = $('#clip-title').value.trim() || 'Clipped page';
    const url = $('#clip-url').value.trim();
    $('#clip-dialog').close();
    const folder = state.current ? dirOf(state.current.path) : '';
    const p = await state.vault.uniquePath(joinPath(folder, safeName(title) + '.md'));
    const md = await saveDataImages($('#clip-out').value.trim(), p);
    await state.vault.write(p, joinFrontmatter({ source: url || undefined, clipped: new Date().toISOString().slice(0, 10), tags: ['clipped'] }, `${md}\n`));
    await scan();
    await openNote(p);
  };
}
function openClip() {
  $('#clip-in').innerHTML = '';
  $('#clip-in')._rawHtml = null;
  $('#clip-out').value = '';
  $('#clip-title').value = '';
  $('#clip-url').value = '';
  $('#clip-save').disabled = true;
  $('#clip-dialog').showModal();
  $('#clip-in').focus();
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
  state.usage = {}; state.myUsage = {}; state.log = []; state.dismissed = { gaps: [], dupes: [], phrasings: [] }; state.dupes = [];
  const me = userId();
  for (const { userId: u, file } of await readAllUserMeta('usage')) {
    try {
      const d = JSON.parse(await file.text());
      for (const [p, x] of Object.entries(d.usage || {})) {
        const t = (state.usage[p] ||= { opens: 0, since: 0, last: 0 });
        t.opens += x.opens || 0; t.last = Math.max(t.last, x.last || 0);
        if (u === me) { t.since = x.since || 0; state.myUsage[p] = x; }
      }
      if (u === me) Object.assign(state.dismissed, d.dismissed || {});
    } catch { /* ignore a damaged file */ }
  }
  for (const { file } of await readAllUserMeta('search-log')) { try { state.log.push(...(JSON.parse(await file.text()) || []).map((x) => ({ ...x, mine: false }))); } catch { /* ignore */ } }
  try { const f = await readUserMeta('search-log'); if (f) { const mine = JSON.parse(await f.text()) || []; const keys = new Set(mine.map((x) => x.t + x.q)); state.log = state.log.filter((x) => !keys.has(x.t + x.q)).concat(mine.map((x) => ({ ...x, mine: true }))); } } catch { /* ignore */ }
}
const saveMetaSoon = debounce(() => state.vault && writeUserMeta('usage', JSON.stringify({ usage: state.myUsage, dismissed: state.dismissed })), 1500);
const saveLogSoon = debounce(() => {
  if (!state.vault) return;
  const mine = state.log.filter((x) => x.mine !== false).slice(-3000).map(({ mine, ...x }) => x);
  writeUserMeta('search-log', JSON.stringify(mine));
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
  const hsh = text.length + ':' + text.slice(0, 64) + text.slice(-64);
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

// ---------------------------------------------------------------- template
function noteTemplate(says = []) {
  return `---\nsays: [${says.map(yamlStr).join(', ')}]\nchecked: ${today()}\n---\n## Question\n\n\n## Context\n\n\n## Cause\n\n\n## Answer\n\n`;
}
const TEMPLATE_SECTIONS = ['Question', 'Context', 'Cause', 'Answer'];
function applyTemplate() {
  if (!state.current) return;
  const text = docText();
  const n = state.index.notes.get(state.current.path);
  const have = new Set((n?.headings || []).map((x) => x.text.trim().toLowerCase()));
  const missing = TEMPLATE_SECTIONS.filter((s) => !have.has(s.toLowerCase()));
  if (!missing.length) return toast('This note already has all four sections');
  replaceDoc(text.replace(/\s*$/, '\n') + missing.map((s) => `\n## ${s}\n\n`).join(''));
  toast(`Added ${missing.join(', ')}`);
}
/** First ~160 characters of a note's Answer section, for result cards. */
function answerOf(path) {
  const text = state.index.text.get(path);
  if (!text) return null;
  const sec = findSection(splitFrontmatter(text).body, 'Answer');
  if (!sec) return null;
  const t = plainText(sec.replace(/\{\{([^{}]+)\}\}/g, (all, ref) => resolveValue(ref, path)?.value ?? all));
  return t ? (t.length > 160 ? t.slice(0, 157).replace(/\s+\S*$/, '') + '…' : t) : null;
}

// ---------------------------------------------------------------- client phrasings ("says")
async function addPhrasings(path, phrases) {
  await editFrontmatter(path, (data) => { data.says = [...new Set([...listOf(data.says), ...phrases])]; });
  toast(phrases.length > 1 ? `Added ${phrases.length} phrasings` : `Added “${phrases[0]}”: search will find this note for it`);
  renderInspector();
}
function knownNames(path) {
  const n = state.index.notes.get(path);
  return new Set([n?.title, stem(path), ...(n?.aliases || []), ...listOf(n?.data.says)].filter(Boolean).map(normPhrase));
}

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
  if (rank >= 2 || !r.kw) cands.push(q);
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
function countOpen(path) {
  if (state.current?.path !== path || state.usage[path]?.lastOpen === state.current.openedAt) return;
  state.current.openedAt = Date.now();
  const u = (state.usage[path] ||= { opens: 0, since: 0 });
  const m = (state.myUsage[path] ||= { opens: 0, since: 0 });
  u.opens++; u.since = (u.since || 0) + 1; u.last = Date.now(); u.lastOpen = state.current.openedAt;
  m.opens++; m.since = u.since; m.last = u.last;
  saveMetaSoon();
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
  box.replaceChildren(...[
    h('span', { class: 'age ' + (flagged ? 'stale' : ageClass(age)), title: 'When this note was last confirmed as correct' }, flagged ? 'Needs update' : ageLabel(age)),
    h('button', { class: 'linkish', title: 'Confirm the note is still correct (sets checked: to today)', onclick: () => markChecked() }, 'Still right'),
    !flagged ? h('button', { class: 'linkish', title: 'Flag this note to fix later (adds #needs-review)', onclick: () => flagNeedsUpdate() }, 'Needs update') : null,
    u?.opens ? h('span', { class: 'muted' }, `Opened ${u.opens}×`) : null,
  ].filter(Boolean));
  const banners = $('#note-banner');
  banners.querySelector('[data-kind="review"]')?.remove();
  if (!flagged && u?.since >= 5 && (age == null || age > 183)) {
    banner('review', [h('b', {}, 'You use this note a lot. '), `Opened ${u.since} times since it was last checked. Is it still right?`], [
      ['Still right', () => markChecked(), true], ['Needs update', () => flagNeedsUpdate()], ['Later', () => { u.since = 0; if (state.myUsage[cur.path]) state.myUsage[cur.path].since = 0; saveMetaSoon(); }],
    ]);
  }
  const dupe = state.dupes.find((d) => (d.a === cur.path || d.b === cur.path) && state.index.notes.has(d.a) && state.index.notes.has(d.b) && !isDupeDismissed(d));
  banners.querySelector('[data-kind="dupe"]')?.remove();
  if (dupe) {
    const other = dupe.a === cur.path ? dupe.b : dupe.a;
    banner('dupe', [h('b', {}, 'Possible duplicate. '), `Most of this note’s wording is also in “${titleOf(other)}” (${Math.round(dupe.score * 100)}% overlap).`], [
      ['Open it', () => openNote(other)], ['Merge into it', () => mergeNotes(cur.path, other), true], ['Not a duplicate', () => { state.dismissed.dupes.push([dupe.a, dupe.b].sort().join('|')); saveMetaSoon(); }],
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
  if (found === 1) toast(`“${titleOf(first[0])}” looks like a duplicate of “${titleOf(first[1])}”`, { action: 'Compare', onAction: () => openNote(first[0]), ms: 8000 });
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
  listDialog('Possible duplicates', 'Pairs of notes that say almost the same thing. Merging keeps both texts in one note and adds the other title as an alias, so old links still work.', list.map((d) => {
    const row = h('div', { class: 'lrow' },
      h('div', { class: 'l-main' }, h('div', { class: 't' }, `${titleOf(d.a)}  ↔  ${titleOf(d.b)}`), h('div', { class: 'p' }, `${Math.round(d.score * 100)}% of the wording overlaps`)),
      h('div', { class: 'l-act' },
        h('button', { class: 'btn', onclick: () => { $('#list-dialog').close(); openNote(d.a); } }, 'Open'),
        h('button', { class: 'btn', onclick: async () => { $('#list-dialog').close(); await mergeNotes(d.a, d.b); } }, 'Merge'),
        h('button', { class: 'btn ghost', onclick: () => { state.dismissed.dupes.push([d.a, d.b].sort().join('|')); saveMetaSoon(); row.remove(); } }, 'Not a duplicate')));
    return row;
  }));
}
/** Merge note `from` into note `into`: body appended, front matter lists combined, `from`'s title becomes an alias, `from` goes to .trash. */
async function mergeNotes(from, into) {
  await saveNow();
  const a = splitFrontmatter((await state.vault.readTextOrNull(from)) ?? state.index.text.get(from) ?? '');
  const fromTitle = titleOf(from), intoTitle = titleOf(into);
  const out = await state.vault.editNote(into, (text) => {
    const b = splitFrontmatter(text);
    const data = { ...b.data };
    for (const k of ['tags', 'aliases', 'says']) data[k] = [...new Set([...listOf(b.data[k]), ...listOf(a.data[k])])];
    data.aliases = [...new Set([...data.aliases, fromTitle])].filter((x) => x !== intoTitle);
    return joinFrontmatter(data, b.body.replace(/\s*$/, '\n') + `\n## Merged from “${fromTitle}”\n\n` + a.body.trim() + '\n');
  });
  if (out == null) return toast(`Couldn't merge: “${intoTitle}” changed on disk meanwhile. Try again.`, { bad: true });
  state.index.set(into, out);
  state.dupes = state.dupes.filter((d) => d.a !== from && d.b !== from);
  await del(from, false);
  await openNote(into);
  toast(`Merged into “${titleOf(into)}”. Review the “Merged from” section.`);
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
function embedHtml(md, from, depth) {
  const esc2 = (s) => esc(s);
  md = md
    .replace(/^\s*\^[\w-]+\s*$/gm, '')
    .replace(/\s\^[\w-]+\s*$/gm, '')
    .replace(/\{\{([^{}\n]+?)\}\}/g, (all, ref) => { const v = resolveValue(ref, from); return v ? `<span class="rich-value" title="From ${esc2(v.title)}">${esc2(v.value)}</span>` : `<span class="rich-value broken">${esc2(all)}</span>`; })
    .replace(/(!?)\[\[([^\[\]\n|#]*)(?:#([^\[\]\n|]*))?(?:\|([^\[\]\n]*))?\]\]/g, (all, bang, target, head, label) => {
      if (bang && depth < 1 && !/\.(png|jpe?g|gif|webp|svg)$/i.test(target)) {
        const p = state.index.resolve(target, from);
        const inner = p ? embedMarkdown(state.index.text.get(p) || '', head) : null;
        if (inner != null) return `\n\n<div class="rt-nested">${marked.parse(inner.replace(/\{\{([^{}\n]+?)\}\}/g, (a2, r2) => resolveValue(r2, p)?.value ?? a2), { gfm: true })}</div>\n\n`;
      }
      return `<a class="wikilink" data-open="${esc2(target)}">${esc2(label || target + (head ? ' › ' + head : ''))}</a>`;
    });
  return sanitize(marked.parse(md, { gfm: true }));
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
    body.querySelectorAll('img[src]').forEach((img) => { const src = decodeURI(img.getAttribute('src')); if (!/^(data|blob):/.test(src)) { img.removeAttribute('src'); assetUrl(joinPath(dirOf(p), src)).then((u) => { if (u) img.src = u; }); } });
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

// ---------------------------------------------------------------- start
boot();
window.__sak = state; // for debugging from the console
window.__sakTest = { openImport, openNote, scan, setMode, rich: () => rich, docText, replaceDoc, saveNow, renameCurrent, newNote, openGaps, openReviewQueue, findAllDuplicates, mergeNotes, resolveValue, embedCatalogAll, suggestTags, markChecked, endSearchSession, openPalette, insertMd };
