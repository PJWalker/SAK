// Downloads the ms-marco-MiniLM-L-6-v2 cross-encoder (Apache-2.0; ONNX int8
// export by Xenova) at a pinned revision into build/hf/msmarco/ and checks
// SHA-256 hashes. SAK inlines it for reranking; the app never touches the network.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const REV = 'a09144355adeed5f58c8ed011d209bf8ee5a1fec';
const FILES = {
  'onnx/model_quantized.onnx': 'e9d8ebf845c413e981c175bfe49a3bfa9b3dcce2a3ba54875ee5df5a58639fbe',
  'vocab.txt': '07eced375cec144d27c900241f3e339478dec958f92fddbc551f295c992038a3',
};
const dir = 'build/hf/msmarco';
fs.mkdirSync(dir, { recursive: true });
for (const [f, sha] of Object.entries(FILES)) {
  const p = path.join(dir, path.basename(f));
  if (!fs.existsSync(p)) {
    const url = `https://huggingface.co/Xenova/ms-marco-MiniLM-L-6-v2/resolve/${REV}/${f}`;
    console.log('download', url);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    fs.writeFileSync(p, Buffer.from(await res.arrayBuffer()));
  }
  const got = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  if (got !== sha) throw new Error(`${f} hash mismatch: ${got}`);
}
console.log('reranker ready in', dir);
