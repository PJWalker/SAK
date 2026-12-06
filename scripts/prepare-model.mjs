// Prepares the two MinishLab Model2Vec models (MIT) that SAK inlines:
//   blink-8M  dense static embeddings  -> build/model.bin   (int8)
//   shimmer   sparse lexical encoder   -> build/sparse.bin
// Files are downloaded once from Hugging Face at pinned revisions into build/hf/
// and checked against SHA-256 hashes. The app itself never touches the network.
//
// model.bin:  "SAKM" | u32 version=1 | u32 rows | u32 dims | u32 vocabBytes
//             | vocab (utf-8, "\n" separated) | pad to 4 | f32 scales[rows] | i8 data[rows*dims]
// sparse.bin: "SAKS" | u32 version=1 | u32 rows | u32 nnz | f32 k1 | f32 normCoef | f32 lengthExp
//             | u32 indptr[rows+1] | u16 indices[nnz] | pad to 4 | f32 data[nnz]
//             (same vocabulary as model.bin)
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const MODELS = {
  'blink-8M': {
    rev: '54c84674b9493639220a4762db2ce261a61daa4d',
    files: {
      'model.safetensors': 'e10d60e7e4b2cbaafaf3282f1eec108b597047f8013088f77178aa2ef0055866',
      'tokenizer.json': '37cd76732f3877bd1863b9dbc209984ebd70f8361e4e322f8d06426848e0ced1',
    },
  },
  shimmer: {
    rev: '5340bba846fb05cd1f1b8f027f2659f5fdbf2f06',
    files: {
      'model.safetensors': '19c678d93f5680294327eb08cd33d25c96c8393344e7097d7833cb039a187f5d',
      'tokenizer.json': 'dbe21f216e39951df09e272ebf6627eaea54c9ccc1a3a0ea5c48ba6b6f6c0a35',
      'config.json': null,
    },
  },
};

async function fetchModel(name) {
  const { rev, files } = MODELS[name];
  const dir = path.join('build/hf', name);
  fs.mkdirSync(dir, { recursive: true });
  const out = {};
  for (const [f, sha] of Object.entries(files)) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) {
      const url = `https://huggingface.co/minishlab/${name}/resolve/${rev}/${f}`;
      console.log('download', url);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
      fs.writeFileSync(p, Buffer.from(await res.arrayBuffer()));
    }
    const buf = fs.readFileSync(p);
    const got = crypto.createHash('sha256').update(buf).digest('hex');
    if (sha && got !== sha) throw new Error(`${name}/${f} hash mismatch: ${got}`);
    out[f] = buf;
  }
  return out;
}

function safetensors(raw) {
  const headerLen = Number(raw.readBigUInt64LE(0));
  const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
  const base = 8 + headerLen;
  const tensor = (key, Type) => {
    const { data_offsets } = header[key];
    const bytes = raw.subarray(base + data_offsets[0], base + data_offsets[1]);
    const copy = Buffer.from(bytes); // aligned copy
    return new Type(copy.buffer, copy.byteOffset, copy.byteLength / Type.BYTES_PER_ELEMENT);
  };
  return { header, tensor };
}

function vocabOf(tokJson) {
  const tok = JSON.parse(tokJson.toString('utf8'));
  if (tok.model.type !== 'WordPiece') throw new Error('expected a WordPiece tokenizer');
  const vocab = [];
  for (const [t, i] of Object.entries(tok.model.vocab)) vocab[i] = t;
  return vocab;
}

const blink = await fetchModel('blink-8M');
const shimmer = await fetchModel('shimmer');
const vocab = vocabOf(blink['tokenizer.json']);
const vocab2 = vocabOf(shimmer['tokenizer.json']);
if (vocab.join('\n') !== vocab2.join('\n')) throw new Error('blink-8M and shimmer vocabularies differ');

// ---- dense
{
  const { header, tensor } = safetensors(blink['model.safetensors']);
  const [rows, dims] = header.embeddings.shape;
  if (header.embeddings.dtype !== 'F32' || rows !== vocab.length) throw new Error('unexpected blink-8M tensor');
  const f32 = tensor('embeddings', Float32Array);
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
  fs.writeFileSync('build/model.bin', out);
  console.log(`blink-8M: ${rows}x${dims}, ${(out.length / 1e6).toFixed(2)} MB, mean abs err ${(err / (rows * dims)).toExponential(2)}`);
}

// ---- sparse
{
  const cfg = JSON.parse(shimmer['config.json'].toString('utf8'));
  const { header, tensor } = safetensors(shimmer['model.safetensors']);
  const [rows, cols] = JSON.parse(header.__metadata__['embeddings.shape']);
  if (rows !== vocab.length || cols !== rows) throw new Error('unexpected shimmer shape');
  const indptr64 = tensor('embeddings.indptr', BigInt64Array);
  const indices32 = tensor('embeddings.indices', Int32Array);
  const data = tensor('embeddings.data', Float32Array);
  const nnz = data.length;
  const indptr = Uint32Array.from(indptr64, (x) => Number(x));
  const indices = Uint16Array.from(indices32);
  const head = Buffer.alloc(28);
  head.write('SAKS', 0, 'ascii');
  head.writeUInt32LE(1, 4);
  head.writeUInt32LE(rows, 8);
  head.writeUInt32LE(nnz, 12);
  head.writeFloatLE(cfg.k1, 16);
  head.writeFloatLE(cfg.norm_coefficient, 20);
  head.writeFloatLE(cfg.length_exponent, 24);
  const idxBuf = Buffer.from(indices.buffer);
  const pad = (4 - (idxBuf.length % 4)) % 4;
  const out = Buffer.concat([head, Buffer.from(indptr.buffer), idxBuf, Buffer.alloc(pad), Buffer.from(data.buffer)]);
  fs.writeFileSync('build/sparse.bin', out);
  console.log(`shimmer: ${rows} tokens, ${nnz} weights, ${(out.length / 1e6).toFixed(2)} MB (k1 ${cfg.k1}, norm ${cfg.norm_coefficient}, len ${cfg.length_exponent})`);
}
