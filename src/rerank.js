// Page side of the reranker: starts the worker on first use and asks it to
// score (query, passage) pairs. Higher scores mean more relevant.
import { embedded, embeddedText } from './assets.js';

export class Reranker {
  constructor() { this.worker = null; this.ready = null; this.seq = 0; this.waiting = new Map(); this.failed = false; }

  /** Load the model (about a second, once). Resolves false if it can't run here. */
  start() {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      try {
        const [code, wasm, model, vocab] = await Promise.all([embeddedText('sak-rerank-worker'), embedded('sak-ort-wasm'), embedded('sak-rerank'), embeddedText('sak-rerank-vocab')]);
        this.worker = new Worker(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
        this.worker.onmessage = ({ data }) => { const w = this.waiting.get(data.id); if (w) { this.waiting.delete(data.id); data.ok ? w.resolve(data) : w.reject(new Error(data.error)); } };
        this.worker.onerror = (e) => { for (const w of this.waiting.values()) w.reject(new Error(e.message || 'reranker crashed')); this.waiting.clear(); };
        const w = wasm.slice().buffer, m = model.slice().buffer;
        await this.call({ type: 'init', wasm: w, model: m, vocab }, [w, m]);
        return true;
      } catch (e) {
        console.warn('reranker', e);
        this.failed = true;
        return false;
      }
    })();
    return this.ready;
  }

  call(msg, transfer = []) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => { this.waiting.set(id, { resolve, reject }); this.worker.postMessage({ ...msg, id }, transfer); });
  }

  /** Scores for each passage, or null if the reranker isn't available. */
  async score(query, docs) {
    if (!docs.length || !(await this.start())) return null;
    try { return (await this.call({ type: 'score', query, docs })).scores; } catch (e) { console.warn('rerank', e); return null; }
  }
}
