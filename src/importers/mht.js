// Minimal MHTML (RFC 2557) reader: returns the main HTML and its resources.
const latin1 = (b) => new TextDecoder('latin1').decode(b);

function parseHeaders(text) {
  const h = {};
  const unfolded = text.replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const i = line.indexOf(':');
    if (i > 0) h[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return h;
}

function decodeQP(s) {
  const bytes = [];
  const t = s.replace(/=\r?\n/g, '');
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '=' && /^[0-9A-F]{2}$/i.test(t.substr(i + 1, 2))) { bytes.push(parseInt(t.substr(i + 1, 2), 16)); i += 2; }
    else bytes.push(t.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(bytes);
}
function decodeB64(s) {
  const bin = atob(s.replace(/[^A-Za-z0-9+/=]/g, ''));
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}

/** @param {Uint8Array} bytes */
export function parseMht(bytes) {
  const text = latin1(bytes); // byte-preserving
  const headEnd = text.search(/\r?\n\r?\n/);
  const top = parseHeaders(text.slice(0, headEnd));
  const boundary = (top['content-type'] || '').match(/boundary="?([^";]+)"?/i)?.[1];
  const parts = [];
  if (boundary) {
    const chunks = text.split('--' + boundary);
    for (const c of chunks.slice(1)) {
      if (c.startsWith('--')) break;
      const body = c.replace(/^\r?\n/, '');
      const i = body.search(/\r?\n\r?\n/);
      if (i < 0) continue;
      const headers = parseHeaders(body.slice(0, i));
      const raw = body.slice(i).replace(/^\r?\n\r?\n/, '').replace(/\r?\n$/, '');
      parts.push({ headers, raw });
    }
  } else {
    parts.push({ headers: top, raw: text.slice(headEnd).replace(/^\r?\n\r?\n/, '') });
  }
  const resources = new Map();
  let html = null, url = top['snapshot-content-location'] || null;
  for (const p of parts) {
    const enc = (p.headers['content-transfer-encoding'] || '').toLowerCase();
    const data = enc === 'base64' ? decodeB64(p.raw) : enc === 'quoted-printable' ? decodeQP(p.raw) : Uint8Array.from(p.raw, (ch) => ch.charCodeAt(0) & 0xff);
    const type = (p.headers['content-type'] || 'application/octet-stream').split(';')[0].trim().toLowerCase();
    const charset = (p.headers['content-type'] || '').match(/charset="?([\w-]+)/i)?.[1];
    const loc = p.headers['content-location'];
    const cid = p.headers['content-id']?.replace(/^<|>$/g, '');
    if (!html && type === 'text/html') {
      let dec;
      try { dec = new TextDecoder(charset || 'utf-8'); } catch { dec = new TextDecoder(); }
      html = dec.decode(data);
      url ||= loc || null;
      continue;
    }
    const name = (loc || cid || 'file').split(/[\/\\]/).pop().split(/[?#]/)[0] || 'file';
    const r = { bytes: data, type, name };
    if (loc) { resources.set(loc, r); resources.set(loc.split(/[\/\\]/).pop(), r); }
    if (cid) { resources.set('cid:' + cid, r); resources.set(cid, r); }
  }
  if (html == null) throw new Error('No HTML part found in MHT file');
  return { html, resources, url };
}
