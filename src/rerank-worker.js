// Re-scores search results with the ms-marco-MiniLM-L-6-v2 cross-encoder
// (Apache-2.0), run by ONNX Runtime Web (WebAssembly, one thread) in this
// worker so typing never waits for it. Everything it needs arrives from the
// page as bytes: nothing is fetched.
import * as ort from 'onnxruntime-web/wasm';
import { WordPiece } from './wordpiece.js';

let session = null, tok = null;

async function init({ wasm, model, vocab }) {
  const url = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
  ort.env.wasm.wasmPaths = { wasm: url };
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  session = await ort.InferenceSession.create(new Uint8Array(model), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
  tok = new WordPiece(vocab);
}

async function score({ query, docs, maxLen = 160 }) {
  const pairs = docs.map((d) => tok.pair(query, d, maxLen));
  const n = pairs.length, len = Math.max(...pairs.map((p) => p.ids.length));
  const ids = new BigInt64Array(n * len), mask = new BigInt64Array(n * len), types = new BigInt64Array(n * len);
  pairs.forEach((p, i) => p.ids.forEach((id, j) => { ids[i * len + j] = BigInt(id); mask[i * len + j] = 1n; types[i * len + j] = BigInt(p.types[j]); }));
  const feeds = { input_ids: new ort.Tensor('int64', ids, [n, len]), attention_mask: new ort.Tensor('int64', mask, [n, len]) };
  if (session.inputNames.includes('token_type_ids')) feeds.token_type_ids = new ort.Tensor('int64', types, [n, len]);
  const out = await session.run(feeds);
  return Array.from(out[session.outputNames[0]].data, Number);
}

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'init') { await init(data); self.postMessage({ id: data.id, ok: true }); }
    else if (data.type === 'score') self.postMessage({ id: data.id, ok: true, scores: await score(data) });
  } catch (e) {
    self.postMessage({ id: data.id, ok: false, error: String(e?.message || e) });
  }
};
