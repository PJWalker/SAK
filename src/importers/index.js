// Importers: OneNote (.one, .onepkg, notebook folders, OneDrive zip downloads),
// MHT/MHTML, HTML (+ local assets), Word .docx, Markdown/text, and zips of any
// of these. Everything runs locally.
import { unzipSync } from 'fflate';
import { distillHtml, htmlToMarkdown, tidy } from '../htmlmd.js';
import { joinFrontmatter } from '../notes.js';
import { safeName, joinPath, dirOf, baseName, stem, extOf } from '../vault.js';
import { parseMht } from './mht.js';
import { blobFromDataTag } from '../assets.js';

const IMG = /^(png|jpe?g|gif|webp|svg|bmp|avif|tiff?|emf|wmf)$/;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };

/** Expand zips; return [{path, bytes:Uint8Array}] with "/" paths. */
async function expand(entries) {
  const out = [];
  for (const e of entries) {
    const bytes = e.bytes || new Uint8Array(await e.file.arrayBuffer());
    const path = e.path.replace(/\\/g, '/').replace(/^\/+/, '');
    if (extOf(path) === 'zip') {
      const files = unzipSync(bytes);
      const names = Object.keys(files).filter((n) => !n.endsWith('/') && !n.startsWith('__MACOSX/')).map(fixZipName);
      // "Notebook.zip" containing "Notebook/…" shouldn't become "Notebook/Notebook/…"
      const selfNamed = names.length && names.every((n) => n.startsWith(stem(path) + '/'));
      const prefix = selfNamed ? dirOf(path) : dirOf(path) ? dirOf(path) + '/' + stem(path) : stem(path);
      const inner = Object.entries(files).filter(([n]) => !n.endsWith('/') && !n.startsWith('__MACOSX/')).map(([n, b]) => ({ path: (prefix ? prefix + '/' : '') + fixZipName(n), bytes: b }));
      out.push(...(await expand(inner)));
    } else out.push({ path, bytes });
  }
  return out;
}
// Zip names are often CP437; if it decoded as mojibake there's not much we can do, keep as is.
const fixZipName = (n) => n.replace(/\\/g, '/');

/** Strip a single shared top-level folder so imports don't nest needlessly. */
function commonRoot(files) {
  const firsts = new Set(files.map((f) => f.path.split('/')[0]));
  if (firsts.size === 1 && files.every((f) => f.path.includes('/'))) return [...firsts][0] + '/';
  return '';
}

export class Importer {
  /**
   * @param {import('../vault.js').Vault} vault
   * @param {{oneNoteWasm: () => Promise<ArrayBuffer>, oneNoteWorkerUrl: () => string}} deps
   */
  constructor(vault, deps) {
    this.vault = vault;
    this.deps = deps;
    this.worker = null;
  }

  /**
   * @param {{path:string, file?:File, bytes?:Uint8Array}[]} entries
   * @param {{dest:string, distill?:boolean, onProgress?:(msg:string, frac:number)=>void}} opts
   */
  async run(entries, { dest, distill = true, onProgress = () => {} }) {
    const files = await expand(entries);
    const root = commonRoot(files);
    const byPath = new Map(files.map((f) => [f.path, f]));
    const report = { notes: [], assets: 0, warnings: [], skipped: [] };
    const used = new Set(); // assets referenced from html/mht (don't import twice)

    const oneFiles = files.filter((f) => ['one', 'onepkg'].includes(extOf(f.path)) && !/OneNote_RecycleBin/i.test(f.path));
    const others = files.filter((f) => !['one', 'onepkg', 'onetoc2'].includes(extOf(f.path)));
    const total = oneFiles.length + others.length || 1;
    let done = 0;
    const tick = (msg) => onProgress(msg, ++done / total);

    // Relative destination folder for a source path (keeps notebook/section structure)
    const destDirFor = (p) => joinPath(dest, ...dirOf(p.slice(root.length)).split('/').filter(Boolean).map((s) => safeName(s)));

    for (const f of oneFiles) {
      onProgress(`OneNote: ${baseName(f.path)}`, done / total);
      try {
        await this.importOneNote(f, destDirFor(f.path), report);
      } catch (e) {
        report.warnings.push(`${f.path}: ${e.message || e}`);
      }
      tick(`OneNote: ${baseName(f.path)}`);
    }

    // HTML/MHT first so referenced assets are claimed
    const order = (f) => ({ html: 0, htm: 0, mht: 0, mhtml: 0, docx: 1, md: 2, markdown: 2, txt: 2 })[extOf(f.path)] ?? 3;
    for (const f of [...others].sort((a, b) => order(a) - order(b))) {
      const ext = extOf(f.path);
      const dir = destDirFor(f.path);
      try {
        if (ext === 'html' || ext === 'htm') {
          const html = decodeText(f.bytes);
          const resolveLocal = (src) => {
            const p = joinPath(dirOf(f.path), decodeURIComponent(src.split(/[?#]/)[0]));
            const hit = byPath.get(p);
            if (hit) used.add(p);
            return hit ? { bytes: hit.bytes, name: baseName(p) } : null;
          };
          await this.writeHtmlNote({ html, title: stem(f.path), dir, resolveLocal, distill, report, meta: { source: baseName(f.path) } });
        } else if (ext === 'mht' || ext === 'mhtml') {
          const { html, resources, url } = parseMht(f.bytes);
          const resolveLocal = (src) => {
            const r = resources.get(src) || resources.get(src.replace(/^cid:/, '')) || (url && resources.get(safeUrl(src, url)));
            return r ? { bytes: r.bytes, name: r.name } : null;
          };
          await this.writeHtmlNote({ html, title: stem(f.path), dir, resolveLocal, distill, report, meta: { source: url || baseName(f.path) } });
        } else if (ext === 'docx') {
          await this.importDocx(f, dir, report);
        } else if (ext === 'md' || ext === 'markdown') {
          if (used.has(f.path)) continue;
          const p = await this.vault.uniquePath(joinPath(dir, safeName(stem(f.path)) + '.md'));
          await this.vault.write(p, f.bytes);
          report.notes.push(p);
        } else if (ext === 'txt') {
          const p = await this.vault.uniquePath(joinPath(dir, safeName(stem(f.path)) + '.md'));
          await this.vault.write(p, decodeText(f.bytes));
          report.notes.push(p);
        } else if (!used.has(f.path) && !/^(\.|thumbs\.db|desktop\.ini)/i.test(baseName(f.path))) {
          const p = await this.vault.uniquePath(joinPath(dir, safeName(baseName(f.path))));
          await this.vault.write(p, f.bytes);
          report.assets++;
        }
      } catch (e) {
        report.warnings.push(`${f.path}: ${e.message || e}`);
      }
      tick(baseName(f.path));
    }
    this.worker?.terminate();
    this.worker = null;
    return report;
  }

  /** Save an asset next to the note (in attachments/) and return its relative link. */
  async saveAsset(dir, name, bytes) {
    const p = await this.vault.uniquePath(joinPath(dir, 'attachments', safeName(name, 'file')));
    await this.vault.write(p, bytes);
    return 'attachments/' + encodeURIComponent(baseName(p)).replace(/%2F/g, '/');
  }

  /**
   * Convert HTML (from a file, MHT, OneNote page or docx) to a markdown note.
   * Local images/files are copied into attachments/.
   */
  async writeHtmlNote({ html, title, dir, resolveLocal, distill, report, meta = {}, prepare }) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    prepare?.(doc);
    let assets = 0;
    for (const el of doc.querySelectorAll('img[src], a[href], source[src]')) {
      const attr = el.hasAttribute('src') ? 'src' : 'href';
      const src = el.getAttribute(attr);
      if (!src || /^(mailto:|#)/i.test(src)) continue;
      if (/^https?:/i.test(src)) {
        // MHT archives carry remote resources inline; anything else stays a link (no fetching)
        const hit = resolveLocal?.(src);
        if (hit && el.tagName !== 'A') { el.setAttribute(attr, await this.saveAsset(dir, hit.name, hit.bytes)); report.assets++; }
        continue;
      }
      if (/^data:/i.test(src)) {
        const blob = blobFromDataTag(src);
        if (blob) {
          const ext = (blob.type.split('/')[1] || 'bin').replace('svg+xml', 'svg').replace('jpeg', 'jpg');
          el.setAttribute(attr, await this.saveAsset(dir, `${safeName(title)}-${++assets}.${ext}`, new Uint8Array(await blob.arrayBuffer())));
          report.assets++;
        }
        continue;
      }
      const hit = resolveLocal?.(src);
      if (hit) {
        el.setAttribute(attr, await this.saveAsset(dir, hit.name, hit.bytes));
        report.assets++;
      }
    }
    const out = distillHtml(doc.documentElement.outerHTML, { distill });
    const name = safeName(out.title && out.title.length < 100 && distill ? out.title : title);
    const data = { title: name !== out.title && out.title ? out.title : undefined, ...meta };
    if (out.byline) data.author = out.byline;
    const p = await this.vault.uniquePath(joinPath(dir, name + '.md'));
    await this.vault.write(p, joinFrontmatter(data, out.markdown));
    report.notes.push(p);
    return p;
  }

  async importDocx(f, dir, report) {
    const mammoth = (await import('mammoth/mammoth.browser.js')).default;
    const name = safeName(stem(f.path));
    let n = 0;
    const res = await mammoth.convertToHtml(
      { arrayBuffer: f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) },
      {
        convertImage: mammoth.images.imgElement(async (image) => {
          const bytes = new Uint8Array(await image.read());
          const ext = (image.contentType.split('/')[1] || 'png').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
          const link = await this.saveAsset(dir, `${name}-${++n}.${ext}`, bytes);
          report.assets++;
          return { src: link };
        }),
      },
    );
    const p = await this.vault.uniquePath(joinPath(dir, name + '.md'));
    await this.vault.write(p, joinFrontmatter({ source: baseName(f.path) }, htmlToMarkdown(res.value)));
    report.notes.push(p);
  }

  // ---------------- OneNote ----------------
  async convertOne(files, input) {
    const wasm = await this.deps.oneNoteWasm();
    if (!this.worker) {
      this.worker = new Worker(await this.deps.oneNoteWorkerUrl());
      this.workerFresh = true;
    }
    const w = this.worker;
    return new Promise((resolve) => {
      w.onmessage = (e) => resolve(e.data);
      w.onerror = (e) => { resolve({ ok: false, error: e.message || 'OneNote converter crashed', files: [] }); };
      w.postMessage({ wasm: this.workerFresh ? wasm : null, files, input });
      this.workerFresh = false;
    }).then((r) => {
      if (!r.ok) { w.terminate(); if (this.worker === w) this.worker = null; } // fresh instance after a failure
      return r;
    });
  }

  async importOneNote(f, dir, report) {
    const input = baseName(f.path);
    const r = await this.convertOne([{ path: input, bytes: f.bytes }], input);
    if (r.error) report.warnings.push(`${f.path}: ${r.error.split('\n')[0].slice(0, 300)}`);
    const out = new Map(r.files.map((x) => [x.path, x.bytes]));
    const pages = [];
    for (const [p, bytes] of out) {
      if (extOf(p) !== 'html') continue;
      const html = new TextDecoder().decode(bytes);
      if (!/X-Original-Page-Id/.test(html)) continue; // section index page
      pages.push({ p, html });
    }
    const orderOf = (h) => Number(h.match(/X-OneNote-Order" content="(\d+)/)?.[1] ?? 0);
    pages.sort((a, b) => dirOf(a.p).localeCompare(dirOf(b.p)) || orderOf(a.html) - orderOf(b.html));
    for (const { p, html } of pages) {
      // p is like "<section>/<page>.html" (or deeper for .onepkg notebooks)
      const noteDir = joinPath(dir, ...dirOf(p).split('/').filter(Boolean).map((s) => safeName(s)));
      const meta = (n) => html.match(new RegExp(`name="${n}" content="([^"]*)"`))?.[1];
      const ts = (v) => (v && Number(v) > 0 ? new Date(Number(v) * 1000).toISOString() : undefined);
      const title = decodeEntities(html.match(/<title>([\s\S]*?)<\/title>/)?.[1] || stem(p)).trim() || 'Untitled Page';
      await this.writeHtmlNote({
        html,
        title,
        dir: noteDir,
        distill: false,
        report,
        meta: { title, created: ts(meta('X-Created-Time')), updated: ts(meta('X-Updated-Time')), source: 'onenote', onenote_order: orderOf(html) || undefined },
        resolveLocal: (src) => {
          const key = joinPath(dirOf(p), decodeURIComponent(src));
          const b = out.get(key);
          return b ? { bytes: b, name: baseName(key) } : null;
        },
        prepare: (doc) => prepareOneNoteDoc(doc, title),
      });
    }
    if (!pages.length && !r.error) report.warnings.push(`${f.path}: no pages found`);
  }
}

/** Clean OneNote renderer HTML so it converts to tidy markdown. */
function prepareOneNoteDoc(doc, title) {
  doc.querySelectorAll('script, style').forEach((n) => n.remove());
  doc.querySelector('body > .title')?.remove(); // title + date/time block; title goes to frontmatter
  // Ink drawings: keep them as SVG images
  doc.querySelectorAll('svg').forEach((svg, i) => {
    if (svg.closest('.note-tag-icon')) return;
    if (!svg.getAttribute('xmlns')) svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    const img = doc.createElement('img');
    img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(svg.outerHTML)));
    img.alt = 'ink drawing';
    svg.replaceWith(img);
  });
  // To-do note tags → task list items
  doc.querySelectorAll('[role=checkbox]').forEach((cb) => {
    const el = cb.closest('.outline-element, li') || cb.parentElement;
    const checked = cb.getAttribute('aria-checked') === 'true';
    cb.remove();
    if (el.tagName === 'LI') {
      const input = doc.createElement('input');
      input.type = 'checkbox';
      if (checked) input.setAttribute('checked', '');
      el.prepend(input);
    } else {
      const ul = doc.createElement('ul');
      const li = doc.createElement('li');
      const input = doc.createElement('input');
      input.type = 'checkbox';
      if (checked) input.setAttribute('checked', '');
      li.append(input, ...el.childNodes);
      ul.append(li);
      el.replaceChildren(ul);
    }
  });
  // Other note tags (stars, questions, …): keep the emoji
  doc.querySelectorAll('.note-tag-icon').forEach((t) => t.replaceWith(t.textContent.trim() + ' '));
  // Outline indentation → nested blockquote-free paragraphs; keep simple
  doc.querySelectorAll('.outline-element').forEach((el) => {
    const m = Number((el.getAttribute('style') || '').match(/margin-left:\s*(\d+)/)?.[1] || 0);
    el.removeAttribute('style');
    if (m >= 20 && !el.querySelector('ul,ol,table,img')) el.dataset.indent = String(Math.round(m / 20));
  });
  // Links between OneNote pages (onenote:…) become [[wiki links]] by page title
  doc.querySelectorAll('a[href^="onenote:" i]').forEach((a) => {
    const text = a.textContent.trim();
    if (!text) return a.remove();
    const span = doc.createElement('span');
    span.dataset.wikilink = text.replace(/[\[\]|#]/g, ' ').trim();
    span.textContent = text;
    a.replaceWith(span);
  });
  // Empty paragraphs with &nbsp;
  doc.querySelectorAll('p').forEach((p) => { if (!p.textContent.trim() && !p.querySelector('img,input')) p.remove(); });
  // Absolute-positioned containers become separate blocks
  doc.querySelectorAll('.container-outline').forEach((c) => c.removeAttribute('style'));
  void title;
}

function decodeText(bytes) {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 2048));
  const cs = head.match(/charset=["']?([\w-]+)/i)?.[1];
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try { return new TextDecoder(cs || 'utf-8').decode(bytes); } catch { return new TextDecoder().decode(bytes); }
}
function decodeEntities(s) {
  const t = document.createElement('textarea');
  t.innerHTML = s;
  return t.value;
}
function safeUrl(src, base) { try { return new URL(src, base).href; } catch { return src; } }
export { MIME, IMG, tidy };
