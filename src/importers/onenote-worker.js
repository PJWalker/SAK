// Runs the OneNote converter (Rust → WASM) in a worker so a crash in one file
// can't take down the app. Protocol:
//   in:  {wasm: ArrayBuffer, files: [{path, bytes}], input: string}
//   out: {ok: true, files: [{path, bytes}]} | {ok: false, error: string, files}
import { initSync, oneNoteConverter } from '../../build/onenote/renderer.js';

let ready = false;
self.onmessage = (e) => {
  const { wasm, files, input } = e.data;
  try {
    if (!ready) { initSync({ module: wasm }); ready = true; }
    globalThis.__sakOneFs = new Map();
    globalThis.__sakOneDirs = new Set(['/']);
    for (const f of files) {
      const p = '/in/' + f.path;
      globalThis.__sakOneFs.set(p, new Uint8Array(f.bytes));
      const parts = p.split('/');
      for (let i = 2; i < parts.length; i++) globalThis.__sakOneDirs.add(parts.slice(0, i).join('/'));
    }
    let error = null;
    try { oneNoteConverter('/in/' + input, '/out', '/in'); } catch (err) { error = String(err?.message || err); }
    const out = [];
    for (const [p, bytes] of globalThis.__sakOneFs) if (p.startsWith('/out/')) out.push({ path: p.slice(5), bytes });
    self.postMessage({ ok: !error, error, files: out });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err?.message || err), files: [] });
  }
};
