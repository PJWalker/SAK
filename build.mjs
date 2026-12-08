// Builds dist/sak.html + dist/sak-models.js: an offline app in two files of similar size.
import fs from 'node:fs';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const run = (cmd) => execSync(cmd, { stdio: 'inherit' });
if (!fs.existsSync('build/model.bin') || !fs.existsSync('build/sparse.bin')) run('node scripts/prepare-model.mjs');
if (!fs.existsSync('build/hf/msmarco/model_quantized.onnx')) run('node scripts/prepare-rerank.mjs');

const common = { loader: { '.dic': 'text', '.aff': 'text' }, bundle: true, minify: !process.env.DEV, sourcemap: process.env.DEV ? 'inline' : false, format: 'iife', target: ['chrome120'], legalComments: 'none', write: false, logLevel: 'warning', logOverride: { 'empty-import-meta': 'silent' }, define: { 'process.env.NODE_ENV': '"production"' } };
const main = await esbuild.build({ ...common, entryPoints: ['src/main.js'] });
// workers, embedded as text and started from blob: URLs
const rerankWorker = await esbuild.build({ ...common, entryPoints: ['src/rerank-worker.js'] });
const pdfWorker = fs.readFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs');
const js = main.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
// Mermaid (diagrams and flowcharts): its own bundle, gzipped, loaded the first time a diagram is drawn
const mermaidJs = (await esbuild.build({ ...common, entryPoints: ['src/mermaid-entry.js'] })).outputFiles[0].text;
// the "Clip to SAK" bookmarklet: a javascript: URL the user drags to the favourites bar
const clip = (await esbuild.build({ ...common, minify: true, sourcemap: false, entryPoints: ['src/clipper.js'] })).outputFiles[0].text.trim();
const bookmarklet = 'javascript:' + encodeURIComponent(clip).replace(/'/g, '%27');
const css = (await esbuild.build({ ...common, entryPoints: ['src/styles.css'], loader: { '.css': 'css', '.svg': 'dataurl', '.png': 'dataurl', '.gif': 'dataurl', '.cur': 'dataurl' }, format: undefined })).outputFiles[0].text;

const b64 = (buf) => Buffer.from(buf).toString('base64').replace(/(.{1,4096})/g, '$1\n');
const payload = (id, buf, gzip) => `<script type="application/octet-stream" id="${id}"${gzip ? ' data-encoding="gzip"' : ''}>\n${b64(gzip ? zlib.gzipSync(buf, { level: 9 }) : buf)}</script>`;
const payloads = [
  payload('sak-model', fs.readFileSync('build/model.bin'), false),
  payload('sak-sparse', fs.readFileSync('build/sparse.bin'), true),
  payload('sak-mermaid', Buffer.from(mermaidJs), true),
  payload('sak-ort-wasm', fs.readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm'), true),
  payload('sak-pdf-worker', pdfWorker, true),
].join('\n') + '\n<script src="sak-models.js"></script>';
// The reranker goes in a second file, sak-models.js, so neither file is too big to copy or
// attach (Paul has no command line to join parts). It is a plain script that adds the same
// payload tags to the page, so it loads from file:// and network folders, fully offline.
// Without it, everything works except search reranking.
const jsPayload = (id, buf, gzip) => `a(${JSON.stringify(id)},${gzip ? 1 : 0},"${Buffer.from(gzip ? zlib.gzipSync(buf, { level: 9 }) : buf).toString('base64')}");`;
const modelsJs = [
  '/* SAK bundled models (search reranker). Keep this file in the same folder as sak.html. */',
  '(function(d){function a(id,gz,b){var s=d.createElement("script");s.type="application/octet-stream";s.id=id;if(gz)s.setAttribute("data-encoding","gzip");s.text=b;d.head.appendChild(s);}',
  jsPayload('sak-rerank', fs.readFileSync('build/hf/msmarco/model_quantized.onnx'), true),
  jsPayload('sak-rerank-vocab', fs.readFileSync('build/hf/msmarco/vocab.txt'), true),
  jsPayload('sak-rerank-worker', Buffer.from(rerankWorker.outputFiles[0].text), true),
  '})(document);',
].join('\n');

let html = fs.readFileSync('src/index.html', 'utf8');
html = html.replace('__CLIPPER__', () => bookmarklet).replace('/*CSS*/', () => css).replace('<!--PAYLOADS-->', () => payloads).replace('/*JS*/', () => js);
fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync('dist/sak.html', html);
fs.writeFileSync('dist/sak-models.js', modelsJs);
console.log(`dist/sak.html ${(html.length / 1e6).toFixed(1)} MB + sak-models.js ${(modelsJs.length / 1e6).toFixed(1)} MB (js ${(js.length / 1e3).toFixed(0)} KB, css ${(css.length / 1e3).toFixed(0)} KB, bookmarklet ${(bookmarklet.length / 1e3).toFixed(0)} KB)`);
