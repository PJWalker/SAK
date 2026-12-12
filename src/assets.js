// Embedded binary payloads (the search models) are stored in the
// HTML as base64 <script type="application/octet-stream"> tags, decoded on demand.

export function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

const cache = new Map();
/** Read an embedded payload by element id. Optionally gzip-compressed. */
const parsed = () => (document.readyState === 'loading' ? new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true })) : null);
export async function embedded(id) {
  if (cache.has(id)) return cache.get(id);
  // the payload tags sit after the app's script: wait for the parser to reach them
  if (!document.getElementById(id)) await parsed();
  if (cache.has(id)) return cache.get(id);
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing embedded resource: ${id}`);
  let bytes = base64ToBytes(el.textContent);
  if (el.dataset.encoding === 'gzip') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  cache.set(id, bytes);
  el.textContent = ''; // free the string
  return bytes;
}

export async function embeddedText(id) {
  return new TextDecoder().decode(await embedded(id));
}

export function blobFromDataTag(dataUrl) {
  const m = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const bytes = m[2] ? base64ToBytes(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
  return new Blob([bytes], { type: m[1] || 'application/octet-stream' });
}
