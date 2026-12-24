// Per-computer cache of a folder's index, in the browser's IndexedDB, so a big folder
// opens at once instead of being read and indexed from scratch every time.
//
//   notes   [vaultKey, path] -> {lm, size, h, text, parsed}   one record per note
//   derived [vaultKey, path] -> {h, sp, vec}                  search codes for that text (h = text hash)
//   vaults  vaultKey -> {handle, dirs, files, saved}          folder list, other files
//           vaultKey|keyword -> {mini, ids}                   keyword index (MiniSearch)
//
// Everything here can be rebuilt from the files: a record that doesn't match the file on
// disk (time and size), or the text hash, is simply ignored and recomputed.

const DB = 'sak-cache';
const VERSION = 1;
let dbp = null;
function db() {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        for (const s of ['notes', 'derived']) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s);
        if (!d.objectStoreNames.contains('vaults')) d.createObjectStore('vaults');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.onblocked = () => rej(new Error('cache blocked'));
    }).catch((e) => { dbp = null; throw e; });
  }
  return dbp;
}
const done = (t) => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const range = (key) => IDBKeyRange.bound([key, ''], [key, '￿']);
const PAGE = 300;
/**
 * All records of a folder in one store, read a page at a time: one big read is turned
 * into objects in a single long task (over half a second for a 6,000-note folder).
 */
async function readAll(store, key, between) {
  const d = await db();
  const out = [];
  let after = null;
  for (;;) {
    const r = after == null ? range(key) : IDBKeyRange.bound([key, after], [key, '\uffff'], true, false);
    const st = d.transaction(store).objectStore(store);
    const [keys, vals] = await Promise.all([req(st.getAllKeys(r, PAGE)), req(st.getAll(r, PAGE))]);
    for (let i = 0; i < keys.length; i++) out.push([keys[i][1], vals[i]]);
    if (keys.length < PAGE) return out;
    after = keys[keys.length - 1][1];
    await between?.();
  }
}

/** A key for the folder: its kind and name. The stored handle tells same-named folders apart. */
export const vaultKey = (vault) => `${vault.kind}:${vault.name}`;

export class IndexCache {
  constructor(vault) {
    this.vault = vault;
    this.key = vaultKey(vault);
    this.ok = typeof indexedDB !== 'undefined';
    this.pendingNotes = new Map(); // path -> record | null (delete)
    this.pendingDerived = new Map();
    this.timer = null;
  }

  /** The cached folder state, or null if there is none for this folder. */
  async load(between) {
    if (!this.ok) return null;
    try {
      const d = await db();
      const meta = await req(d.transaction('vaults').objectStore('vaults').get(this.key));
      const notes = await readAll('notes', this.key, between);
      if (!meta && !notes.length) return null;
      // a different folder with the same name: start again
      if (meta?.handle && this.vault.root && meta.handle.isSameEntry && !(await meta.handle.isSameEntry(this.vault.root).catch(() => false))) {
        await this.clear();
        return null;
      }
      return { meta: meta || {}, notes };
    } catch (e) { console.warn('index cache unavailable', e); this.ok = false; return null; }
  }

  /** Search codes for notes, by path: Map path -> {h, sp, vec}. */
  async loadDerived(between) {
    if (!this.ok) return new Map();
    try { return new Map(await readAll('derived', this.key, between)); } catch { return new Map(); }
  }

  /** Cached codes for some notes: Map path -> {h, sp, vec}. */
  async getDerived(paths) {
    const out = new Map();
    if (!this.ok || !paths.length) return out;
    try {
      const d = await db();
      const st = d.transaction('derived').objectStore('derived');
      const vals = await Promise.all(paths.map((p) => req(st.get([this.key, p]))));
      paths.forEach((p, i) => vals[i] && out.set(p, vals[i]));
    } catch { /* ignore */ }
    return out;
  }

  putNote(path, rec) { this.pendingNotes.set(path, rec); this._soon(); }
  dropNote(path) { this.pendingNotes.set(path, null); this.pendingDerived.set(path, null); this._soon(); }
  putDerived(path, rec) { this.pendingDerived.set(path, rec); this._soon(); }
  _soon(ms = 1500) { if (!this.timer) this.timer = setTimeout(() => { this.timer = null; this.flush(); }, ms); }

  /** Write queued records in small transactions (a big one would hold up the page). */
  async flush() {
    if (!this.ok) { this.pendingNotes.clear(); this.pendingDerived.clear(); return; }
    clearTimeout(this.timer); this.timer = null;
    const take = (m, n) => { const out = []; for (const e of m) { out.push(e); m.delete(e[0]); if (out.length >= n) break; } return out; };
    try {
      const d = await db();
      while (this.pendingNotes.size || this.pendingDerived.size) {
        const notes = take(this.pendingNotes, 200), derived = take(this.pendingDerived, 200);
        const t = d.transaction(['notes', 'derived'], 'readwrite');
        for (const [p, r] of notes) r ? t.objectStore('notes').put(r, [this.key, p]) : t.objectStore('notes').delete([this.key, p]);
        for (const [p, r] of derived) r ? t.objectStore('derived').put(r, [this.key, p]) : t.objectStore('derived').delete([this.key, p]);
        await done(t);
        await new Promise((r) => setTimeout(r, 0));
      }
    } catch (e) { console.warn('index cache write failed', e); }
  }

  /** Save the folder list and other files' details. */
  async putMeta(meta) {
    if (!this.ok) return;
    try {
      const d = await db();
      const t = d.transaction('vaults', 'readwrite');
      t.objectStore('vaults').put({ ...meta, handle: this.vault.kind === 'folder' ? this.vault.root : null, saved: Date.now() }, this.key);
      await done(t);
    } catch (e) { console.warn('index cache write failed', e); }
  }
  /** The keyword index: its term list split over several records, so no single read holds up the page. */
  async putKeyword(kw, between) {
    if (!this.ok) return;
    try {
      const { index, ...head } = kw.mini;
      const parts = [];
      for (let i = 0; i < index.length; i += 4000) parts.push(index.slice(i, i + 4000));
      const d = await db();
      const t = d.transaction('vaults', 'readwrite');
      t.objectStore('vaults').put({ head, ids: kw.ids, parts: parts.length }, this.key + '|keyword');
      await done(t);
      for (let i = 0; i < parts.length; i++) {
        await between?.();
        const tp = d.transaction('vaults', 'readwrite');
        tp.objectStore('vaults').put(parts[i], this.key + '|keyword|' + i);
        await done(tp);
      }
    } catch (e) { console.warn('index cache write failed', e); }
  }
  async loadKeyword(between) {
    if (!this.ok) return null;
    try {
      const d = await db();
      const rec = await req(d.transaction('vaults').objectStore('vaults').get(this.key + '|keyword'));
      if (!rec?.head) return null;
      const index = [];
      for (let i = 0; i < rec.parts; i++) {
        await between?.();
        const part = await req(d.transaction('vaults').objectStore('vaults').get(this.key + '|keyword|' + i));
        if (!part) return null;
        for (const x of part) index.push(x);
      }
      return { mini: { ...rec.head, index }, ids: rec.ids };
    } catch { return null; }
  }

  async clear() {
    try {
      const d = await db();
      const t = d.transaction(['vaults', 'notes', 'derived'], 'readwrite');
      t.objectStore('vaults').delete(this.key);
      t.objectStore('vaults').delete(IDBKeyRange.bound(this.key + '|keyword', this.key + '|keyword|\uffff'));
      t.objectStore('notes').delete(range(this.key));
      t.objectStore('derived').delete(range(this.key));
      await done(t);
    } catch { /* ignore */ }
  }
}
