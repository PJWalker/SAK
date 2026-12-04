// Converts the potion-base-8M Model2Vec embedding table (MIT, MinishLab) into a
// compact int8 file the app inlines. Output: build/model.bin
//   magic "SAKM" | u32 version | u32 rows | u32 dims | u32 vocabBytes
//   | vocab (utf-8, "\n" separated) | pad to 4 | f32 scales[rows] | i8 data[rows*dims]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SRC = path.resolve('node_modules/counterparts-model-potion');
const EXPECTED_SHA256 = 'f65d0f325faadc1e121c319e2faa41170d3fa07d8c89abd48ca5358d9a223de2';

const raw = fs.readFileSync(path.join(SRC, 'model.safetensors'));
const sha = crypto.createHash('sha256').update(raw).digest('hex');
if (sha !== EXPECTED_SHA256) throw new Error(`model.safetensors hash mismatch: ${sha}`);

const headerLen = Number(raw.readBigUInt64LE(0));
const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
const { shape, data_offsets, dtype } = header.embeddings;
if (dtype !== 'F32') throw new Error('unexpected dtype ' + dtype);
const [rows, dims] = shape;
const start = 8 + headerLen + data_offsets[0];
const f32 = new Float32Array(raw.buffer.slice(raw.byteOffset + start, raw.byteOffset + start + rows * dims * 4));

const vocab = fs.readFileSync(path.join(SRC, 'vocab.txt'), 'utf8').replace(/\r/g, '').split('\n');
while (vocab.length && vocab[vocab.length - 1] === '') vocab.pop();
if (vocab.length !== rows) throw new Error(`vocab ${vocab.length} != rows ${rows}`);

const scales = new Float32Array(rows);
const q = new Int8Array(rows * dims);
let err = 0;
for (let r = 0; r < rows; r++) {
  let max = 0;
  for (let d = 0; d < dims; d++) max = Math.max(max, Math.abs(f32[r * dims + d]));
  const s = max / 127 || 1;
  scales[r] = s;
  for (let d = 0; d < dims; d++) {
    const v = Math.round(f32[r * dims + d] / s);
    q[r * dims + d] = v;
    err += Math.abs(v * s - f32[r * dims + d]);
  }
}

const vocabBuf = Buffer.from(vocab.join('\n'), 'utf8');
const pad = (4 - ((20 + vocabBuf.length) % 4)) % 4;
const head = Buffer.alloc(20);
head.write('SAKM', 0, 'ascii');
head.writeUInt32LE(1, 4);
head.writeUInt32LE(rows, 8);
head.writeUInt32LE(dims, 12);
head.writeUInt32LE(vocabBuf.length, 16);
const out = Buffer.concat([head, vocabBuf, Buffer.alloc(pad), Buffer.from(scales.buffer), Buffer.from(q.buffer)]);
fs.mkdirSync('build', { recursive: true });
fs.writeFileSync('build/model.bin', out);
console.log(`model: ${rows}x${dims}, ${(out.length / 1e6).toFixed(2)} MB, mean abs err ${(err / (rows * dims)).toExponential(2)}`);
