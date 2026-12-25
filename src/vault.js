// Vault storage: a folder on disk via the File System Access API (Edge/Chrome),
// with the browser's private file system (OPFS) as a demo/fallback backend.
// All paths are POSIX-style and relative to the vault root, e.g. "Projects/Plan.md".

const IGNORE = new Set(['.git', '.sak', '.trash', '.obsidian', 'node_modules', '.DS_Store']);
export const META_DIR = '.sak';
export const TRASH_DIR = '.sak/trash';
const LEGACY_TRASH = '.trash';

// ---- IndexedDB helpers (persist the folder handle between sessions) ----
function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('sak', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function kvGet(key) {
  const db = await idb();
  return new Promise((res, rej) => {
    const r = db.transaction('kv').objectStore('kv').get(key);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
export async function kvSet(key, val) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction('kv', 'readwrite');
    t.objectStore('kv').put(val, key);
    t.oncomplete = () => res();
    t.onerror = () => rej(t.error);
  });
}

export const split = (p) => p.split('/').filter(Boolean);
export const dirOf = (p) => p.split('/').slice(0, -1).join('/');
export const baseName = (p) => p.split('/').pop();
export const stem = (p) => baseName(p).replace(/\.[^.]+$/, '');
export const extOf = (p) => (baseName(p).match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
export function joinPath(...parts) {
  const out = [];
  for (const seg of parts.join('/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') out.pop(); else out.push(seg);
  }
  return out.join('/');
}
/** Make a name safe for Windows/macOS/Linux file systems, and for [[links]] (no # [ ] ^). */
export function safeName(name, fallback = 'Untitled') {
  let s = String(name).replace(/[\\/:*?"<>|#[\]^\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += '_';
  return s.slice(0, 120) || fallback;
}

// ---- retries for slow or busy file systems (network drives, sync clients) ----
// Errors that usually clear up after a moment: a file locked by a sync client,
// a rename that hasn't settled, a handle that went stale.
const TRANSIENT = new Set(['NoModificationAllowedError', 'InvalidModificationError', 'InvalidStateError', 'NotReadableError', 'AbortError', 'UnknownError', 'QuotaExceededError']);
export const RETRY_MS = 6000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/**
 * Run fn, retrying transient failures with backoff for up to `ms`.
 * `notFound: true` also retries NotFoundError (for a path we just wrote or moved).
 */
export async function retrying(fn, { ms = RETRY_MS, notFound = false, onRetry } = {}) {
  const t0 = Date.now();
  for (let i = 0; ; i++) {
    try { return await fn(); } catch (e) {
      const transient = TRANSIENT.has(e?.name) || (notFound && e?.name === 'NotFoundError');
      if (!transient || Date.now() - t0 > ms) throw e;
      onRetry?.(e, i);
      await wait(Math.min(1200, 120 * 2 ** i));
    }
  }
}

export class Vault {
  /** @param {FileSystemDirectoryHandle} root */
  constructor(root, kind) {
    this.root = root;
    this.kind = kind; // 'folder' | 'browser'
    this.name = kind === 'browser' ? 'Browser storage' : root.name;
    // path -> [{text, t}]: versions this window wrote recently. A slow file system can
    // keep serving one of these for a few seconds; that is not someone else's edit.
    this.recent = new Map();
    this.pending = new Map(); // path -> time it was created or moved here (reads may lag)
    this.gone = new Map(); // path -> time it was moved or trashed away (listings may lag)
    this.onSlow = null; // called when an operation needs retries (UI can show "Saving…")
  }

  /** Remember that we wrote `text` to `path`. */
  noteWritten(path, text) {
    const now = Date.now();
    const list = (this.recent.get(path) || []).filter((x) => now - x.t < 120000 && x.text !== text);
    list.push({ text, t: now });
    this.recent.set(path, list.slice(-6));
  }
  /** Is `text` a version of `path` this window wrote in the last two minutes? */
  isOwnRecent(path, text) { return (this.recent.get(path) || []).some((x) => x.text === text && Date.now() - x.t < 120000); }
  /** Is `text` an older version we wrote, not the newest one? (a stale read) */
  isStale(path, text) { const l = this.recent.get(path) || []; return l.length > 1 && l.slice(0, -1).some((x) => x.text === text) && l[l.length - 1].text !== text; }
  _expect(path) { this.pending.set(path, Date.now()); for (const g of [...this.gone.keys()]) if (path === g || path.startsWith(g + '/') || g.startsWith(path + '/')) this.gone.delete(g); }
  _expected(path) { const t = this.pending.get(path); return t && Date.now() - t < RETRY_MS * 2; }
  _retry(fn, path) { return retrying(fn, { notFound: path != null && this._expected(path), onRetry: () => this.onSlow?.() }); }

  static supported() { return 'showDirectoryPicker' in window; }

  static async pick() {
    const root = await window.showDirectoryPicker({ id: 'sak-vault', mode: 'readwrite' });
    await kvSet('vault', root);
    return new Vault(root, 'folder');
  }

  static async browser() {
    const root = await navigator.storage.getDirectory();
    await kvSet('vault', 'browser');
    return new Vault(root, 'browser');
  }

  /** Previously opened vault, if any. `needsPermission` means a click is required. */
  static async remembered() {
    const h = await kvGet('vault').catch(() => null);
    if (!h) return null;
    if (h === 'browser') return { vault: await Vault.browser(), needsPermission: false };
    const state = await h.queryPermission({ mode: 'readwrite' });
    return { vault: new Vault(h, 'folder'), needsPermission: state !== 'granted' };
  }

  async requestPermission() {
    if (this.kind !== 'folder') return true;
    return (await this.root.requestPermission({ mode: 'readwrite' })) === 'granted';
  }

  async dir(path, create = false) {
    let d = this.root;
    for (const seg of split(path)) d = await d.getDirectoryHandle(seg, { create });
    return d;
  }
  async fileHandle(path, create = false) {
    const d = await this.dir(dirOf(path), create);
    return d.getFileHandle(baseName(path), { create });
  }

  /**
   * Recursively list files. Returns [{path, kind:'file'|'dir', lastModified, size, handle}].
   * Folders and file details are read in parallel (a big folder has thousands of each).
   */
  async list() {
    const out = [];
    const walk = async (dir, prefix) => {
      const files = [], dirs = [];
      for await (const [name, h] of dir.entries()) {
        if (IGNORE.has(name) || name.startsWith('.')) continue;
        const p = prefix ? prefix + '/' + name : name;
        if (h.kind === 'directory') { out.push({ path: p, kind: 'dir' }); dirs.push([h, p]); } else files.push([h, p]);
      }
      await Promise.all([
        ...files.map(async ([h, p]) => {
          try {
            const f = await h.getFile();
            out.push({ path: p, kind: 'file', lastModified: f.lastModified, size: f.size, handle: h });
          } catch { /* unreadable file */ }
        }),
        ...dirs.map(([h, p]) => walk(h, p)),
      ]);
    };
    await walk(this.root, '');
    return out;
  }

  async exists(path) {
    try { await this.fileHandle(path); return true; } catch {
      try { await this.dir(path); return true; } catch { return false; }
    }
  }
  async readFile(path) { return this._retry(async () => (await this.fileHandle(path)).getFile(), path); }
  async readText(path) { return (await this.readFile(path)).text(); }
  async write(path, data) {
    const lm = await this._retry(async () => {
      const h = await this.fileHandle(path, true);
      const w = await h.createWritable();
      try { await w.write(data); await w.close(); } catch (e) { await w.abort?.().catch(() => {}); throw e; }
      return (await h.getFile()).lastModified;
    });
    if (typeof data === 'string') this.noteWritten(path, data);
    this._expect(path);
    return lm;
  }
  async mkdir(path) { await this.dir(path, true); }

  /** Pick a free file name: "Name.md", "Name 2.md", ... */
  async uniquePath(path) {
    if (!(await this.exists(path))) return path;
    const d = dirOf(path), e = extOf(path), s = stem(path);
    for (let i = 2; ; i++) {
      const p = joinPath(d, `${s} ${i}${e ? '.' + e : ''}`);
      if (!(await this.exists(p))) return p;
    }
  }

  async remove(path, recursive = true) {
    await this._retry(async () => {
      const parent = await this.dir(dirOf(path));
      await parent.removeEntry(baseName(path), { recursive });
    });
  }
  /** Remove a blank note for good (nothing in it to keep in the Trash). */
  async discard(path) { await this.remove(path, false); this.gone.set(path, Date.now()); }

  /**
   * Move to the Trash (.sak/trash/<stamp>/<path>) rather than deleting. A small
   * <stamp>.json beside it records where it came from, when and who.
   */
  async trash(path) {
    let isDir = false;
    try { await this.fileHandle(path); } catch { isDir = true; }
    const t = Date.now();
    const stamp = new Date(t).toISOString().replace(/[:.]/g, '-') + '-' + this.userId + '-' + Math.random().toString(36).slice(2, 6);
    const to = `${TRASH_DIR}/${stamp}/${path}`;
    await this.move(path, to);
    await this.write(`${TRASH_DIR}/${stamp}.json`, JSON.stringify({ path, kind: isDir ? 'dir' : 'file', t, user: this.userId })).catch(() => {});
    return to;
  }
  /**
   * Everything in the Trash, newest first: [{id, root, path, kind, t, user, at}]
   * where `at` is where the item is now. Older versions of SAK used .trash/; those
   * items are listed file by file.
   */
  async listTrash() {
    const out = [];
    const entries = async (dirPath) => { const r = []; try { for await (const [name, h] of (await this.dir(dirPath)).entries()) r.push([name, h]); } catch { /* none */ } return r; };
    const files = async (dirPath, prefix = '') => {
      const r = [];
      for (const [name, h] of await entries(dirPath)) {
        if (h.kind === 'directory') r.push(...(await files(dirPath + '/' + name, prefix + name + '/')));
        else r.push(prefix + name);
      }
      return r;
    };
    const stampTime = (s) => { const m = /^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/.exec(s); return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : 0; };
    const ents = await entries(TRASH_DIR);
    const metas = new Map();
    for (const [name, h] of ents) if (h.kind === 'file' && name.endsWith('.json')) { try { metas.set(name.slice(0, -5), JSON.parse(await (await h.getFile()).text())); } catch { /* unreadable */ } }
    for (const [name, h] of ents) {
      if (h.kind !== 'directory') continue;
      const root = `${TRASH_DIR}/${name}`;
      const m = metas.get(name);
      if (m?.path) out.push({ id: name, root, path: m.path, kind: m.kind, t: m.t || stampTime(name), user: m.user || '', at: `${root}/${m.path}` });
      else for (const f of await files(root)) out.push({ id: name + '/' + f, root, path: f, kind: 'file', t: stampTime(name), user: '', at: `${root}/${f}` });
    }
    for (const [name, h] of await entries(LEGACY_TRASH)) {
      if (h.kind !== 'directory') continue;
      const root = `${LEGACY_TRASH}/${name}`;
      for (const f of await files(root)) out.push({ id: 'legacy/' + name + '/' + f, root, path: f, kind: 'file', t: stampTime(name), user: '', at: `${root}/${f}` });
    }
    return out.sort((a, b) => b.t - a.t);
  }
  /** Put a Trash item back where it came from (or beside it, if that name is taken). Returns the new path. */
  async restore(item) {
    const back = await this.uniquePath(item.path);
    await this.move(item.at, back);
    await this._tidyTrash(item);
    return back;
  }
  /** Delete a Trash item for good. */
  async purge(item) {
    await this.remove(item.at, true).catch(() => {});
    await this._tidyTrash(item);
  }
  async _tidyTrash(item) {
    // drop the record and any now-empty folders up to the stamp folder
    if (item.root.startsWith(TRASH_DIR + '/')) await this.remove(item.root + '.json', false).catch(() => {});
    let d = dirOf(item.at);
    while (d.length >= item.root.length) {
      let empty = true;
      try { for await (const _ of (await this.dir(d)).keys()) { empty = false; break; } } catch { break; }
      if (!empty) break;
      await this.remove(d, false).catch(() => {});
      if (d === item.root) break;
      d = dirOf(d);
    }
  }

  async copyTree(from, to) {
    try {
      const h = await this.fileHandle(from);
      await this.write(to, await h.getFile());
      return;
    } catch { /* not a file */ }
    const src = await this.dir(from);
    await this.mkdir(to);
    for await (const [name] of src.entries()) await this.copyTree(joinPath(from, name), joinPath(to, name));
  }

  /**
   * Move/rename a file or folder. Native rename where possible, retried while the
   * file system is busy. Copy+delete is only used when rename isn't supported, and
   * a half-finished copy is rolled back, so a slow rename never leaves two copies.
   */
  async move(from, to) {
    if (from === to) return;
    // A change of case only: go through a temporary name, as Windows sees both as one file
    if (from.toLowerCase() === to.toLowerCase()) {
      const tmp = joinPath(dirOf(to), `.sak-rename-${Date.now().toString(36)}-${baseName(to)}`);
      await this.move(from, tmp);
      await this.move(tmp, to);
      return;
    }
    let fh = null, dh = null;
    try { fh = await this._retry(() => this.fileHandle(from), from); } catch (e) { if (e.name !== 'TypeMismatchError' && e.name !== 'NotFoundError') throw e; }
    if (!fh) dh = await this._retry(() => this.dir(from), from);
    const h = fh || dh;
    // Native rename where Edge supports it. On a real folder Edge may refuse it
    // (it only promises move() inside its own storage), so one failed try is
    // remembered and later moves copy instead.
    if (typeof h.move === 'function' && !this.noNativeMove) {
      try {
        const dest = await this.dir(dirOf(to), true);
        if (dirOf(from) === dirOf(to)) await h.move(baseName(to)); else await h.move(dest, baseName(to));
        this._moved(from, to);
        return;
      } catch (e) {
        // a slow rename may have gone through after all
        if (await this.exists(to) && !(await this.exists(from))) { this._moved(from, to); return; }
        if (await this.exists(to)) throw e; // something is in the way: don't overwrite it
        if (e?.name !== 'NotFoundError') this.noNativeMove = true;
      }
    }
    await this.copyTree(from, to);
    try { await this._retry(() => this.remove(from, true)); } catch (e) {
      await this.remove(to, true).catch(() => {}); // roll back so nothing is duplicated
      throw e;
    }
    this._moved(from, to);
  }
  /** Was `path` moved or deleted by us a moment ago? (a slow listing may still show it) */
  recentlyGone(path) { for (const [p, t] of this.gone) if ((path === p || path.startsWith(p + '/')) && Date.now() - t < RETRY_MS * 2) return true; return false; }
  _moved(from, to) {
    this._expect(to);
    this.gone.set(from, Date.now());
    this.pending.delete(from);
    for (const [p, v] of [...this.recent]) if (p === from || p.startsWith(from + '/')) { this.recent.delete(p); this.recent.set(to + p.slice(from.length), v); }
  }

  // ---- safe writes for shared folders ----

  /** Random per-browser id, used to keep each person's data in separate files. */
  get userId() {
    let id = localStorage.getItem('sak.userId');
    if (!id) { id = crypto.randomUUID().slice(0, 8); localStorage.setItem('sak.userId', id); }
    return id;
  }

  async readTextOrNull(path) { try { return await this.readText(path); } catch (e) { if (e?.name && e.name !== 'NotFoundError' && e.name !== 'TypeMismatchError') throw e; return null; } }

  /**
   * Conflict-checked note write. Writes only if the file on disk still equals
   * `base` (the text we last read). Otherwise writes nothing and returns
   * {conflict: true, theirs} (theirs is null if the file was deleted/moved).
   */
  async writeNote(path, text, base) {
    let disk = await this.readTextOrNull(path);
    // A slow file system may still show a version we wrote earlier, or not show the
    // file yet. Give it a few seconds before calling it someone else's change.
    const t0 = Date.now();
    while (Date.now() - t0 < RETRY_MS && (base != null && disk !== base) && (disk == null ? this._expected(path) : this.isOwnRecent(path, disk))) {
      this.onSlow?.();
      await wait(250);
      disk = await this.readTextOrNull(path);
    }
    // Still an older version of our own: nobody else changed it, so it is safe to write.
    const ours = disk != null && this.isOwnRecent(path, disk);
    if (base != null && disk !== base && !ours) return { conflict: true, theirs: disk };
    if (base == null && disk != null && !ours) return { conflict: true, theirs: disk };
    return { lastModified: await this.write(path, text) };
  }

  /** Create a new file without overwriting anything ("Name 2.md" if taken). Returns the path used. */
  async createFile(path, data) {
    const p = await this.uniquePath(path);
    await this.write(p, data);
    return p;
  }

  /**
   * Apply `fn(text) => newText` to the latest version of a note, retrying if
   * someone else writes in between. Returns the new text, or null if the note is gone.
   */
  async editNote(path, fn, tries = 4) {
    for (let i = 0; i < tries; i++) {
      const cur = await this.readTextOrNull(path);
      if (cur == null) return null;
      const next = fn(cur);
      if (next === cur) return cur;
      const r = await this.writeNote(path, next, cur);
      if (!r.conflict) return next;
    }
    throw new Error(`“${path}” keeps changing; try again`);
  }

  // ---- metadata (.sak/) ----
  /** Per-user metadata: .sak/<base>.<userId>.json */
  readUserMeta(base) { return this.readMeta(`${base}.${this.userId}.json`); }
  writeUserMeta(base, data) { return this.writeMeta(`${base}.${this.userId}.json`, data); }
  /** Every user's copy of a per-user file: [{userId, file}] */
  async readAllUserMeta(base) {
    const out = [];
    try {
      const d = await this.root.getDirectoryHandle(META_DIR);
      const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\.([\\w-]+)\\.json$`);
      for await (const [name, h] of d.entries()) {
        const m = re.exec(name);
        if (m && h.kind === 'file') out.push({ userId: m[1], file: await h.getFile() });
      }
    } catch { /* no .sak yet */ }
    return out;
  }
  /** Read-modify-write a shared metadata file: fn(latestTextOrNull) => newText. */
  async updateMeta(name, fn) {
    const f = await this.readMeta(name);
    const next = fn(f ? await f.text() : null);
    if (next != null) await this.writeMeta(name, next);
    return next;
  }

  /** Read .sak/<name> (name may include folders, e.g. history/x.json). */
  async readMeta(name) {
    try {
      const d = await this.dir(joinPath(META_DIR, dirOf(name)));
      const f = await (await d.getFileHandle(baseName(name))).getFile();
      return f;
    } catch { return null; }
  }
  async removeMeta(name) { await this.remove(joinPath(META_DIR, name), false).catch(() => {}); }
  async moveMeta(from, to) { if (await this.readMeta(from)) await this.move(joinPath(META_DIR, from), joinPath(META_DIR, to)); }
  async writeMeta(name, data) {
    await this._retry(async () => {
      const d = await this.dir(joinPath(META_DIR, dirOf(name)), true);
      const h = await d.getFileHandle(baseName(name), { create: true });
      const w = await h.createWritable();
      try { await w.write(data); await w.close(); } catch (e) { await w.abort?.().catch(() => {}); throw e; }
    });
  }
}
