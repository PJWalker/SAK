// Vault storage: a folder on disk via the File System Access API (Edge/Chrome),
// with the browser's private file system (OPFS) as a demo/fallback backend.
// All paths are POSIX-style and relative to the vault root, e.g. "Projects/Plan.md".

const IGNORE = new Set(['.git', '.sak', '.trash', '.obsidian', 'node_modules', '.DS_Store']);
export const META_DIR = '.sak';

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
/** Make a name safe for Windows/macOS/Linux file systems. */
export function safeName(name, fallback = 'Untitled') {
  let s = String(name).replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += '_';
  return s.slice(0, 120) || fallback;
}

export class Vault {
  /** @param {FileSystemDirectoryHandle} root */
  constructor(root, kind) {
    this.root = root;
    this.kind = kind; // 'folder' | 'browser'
    this.name = kind === 'browser' ? 'Browser storage' : root.name;
  }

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

  /** Recursively list files. Returns [{path, kind:'file'|'dir', lastModified, size, handle}] */
  async list() {
    const out = [];
    const walk = async (dir, prefix) => {
      for await (const [name, h] of dir.entries()) {
        if (IGNORE.has(name) || (name.startsWith('.') && name !== META_DIR)) continue;
        if (name === META_DIR) continue;
        const p = prefix ? prefix + '/' + name : name;
        if (h.kind === 'directory') {
          out.push({ path: p, kind: 'dir' });
          await walk(h, p);
        } else {
          try {
            const f = await h.getFile();
            out.push({ path: p, kind: 'file', lastModified: f.lastModified, size: f.size, handle: h });
          } catch { /* unreadable file */ }
        }
      }
    };
    await walk(this.root, '');
    return out;
  }

  async exists(path) {
    try { await this.fileHandle(path); return true; } catch {
      try { await this.dir(path); return true; } catch { return false; }
    }
  }
  async readFile(path) { return (await this.fileHandle(path)).getFile(); }
  async readText(path) { return (await this.readFile(path)).text(); }
  async write(path, data) {
    const h = await this.fileHandle(path, true);
    const w = await h.createWritable();
    await w.write(data);
    await w.close();
    return (await h.getFile()).lastModified;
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
    const parent = await this.dir(dirOf(path));
    await parent.removeEntry(baseName(path), { recursive });
  }

  /** Move to .trash/ (recoverable) rather than deleting. */
  async trash(path) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await this.move(path, `.trash/${stamp}/${path}`);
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

  async move(from, to) {
    if (from === to) return;
    // Use native move where available for files (Chromium 110+), else copy+delete.
    try {
      const h = await this.fileHandle(from);
      if (typeof h.move === 'function') {
        const dest = await this.dir(dirOf(to), true);
        await h.move(dest, baseName(to));
        return;
      }
    } catch { /* fall through */ }
    await this.copyTree(from, to);
    await this.remove(from, true);
  }

  // ---- metadata (.sak/) ----
  async readMeta(name) {
    try {
      const d = await this.root.getDirectoryHandle(META_DIR);
      const f = await (await d.getFileHandle(name)).getFile();
      return f;
    } catch { return null; }
  }
  async writeMeta(name, data) {
    const d = await this.root.getDirectoryHandle(META_DIR, { create: true });
    const h = await d.getFileHandle(name, { create: true });
    const w = await h.createWritable();
    await w.write(data);
    await w.close();
  }
}
