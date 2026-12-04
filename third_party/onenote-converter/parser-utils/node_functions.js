// SAK patch: browser in-memory filesystem replacing the Node.js fs/path
// functions the upstream converter imports. Paths use "/" separators.
// Files live in globalThis.__sakOneFs (Map<path, Uint8Array>).
const files = () => (globalThis.__sakOneFs ||= new Map());
const dirs = () => (globalThis.__sakOneDirs ||= new Set(['/']));

const norm = (p) => {
	const out = [];
	for (const seg of String(p).replace(/\\/g, '/').split('/')) {
		if (!seg || seg === '.') continue;
		if (seg === '..') out.pop(); else out.push(seg);
	}
	return '/' + out.join('/');
};

export function pathSep() { return '/'; }
export function isWindows() { return false; }
export function basename(p) { const n = norm(p); return n.slice(n.lastIndexOf('/') + 1); }
export function extname(p) {
	const b = basename(p); const i = b.lastIndexOf('.');
	return i <= 0 ? '' : b.slice(i);
}
export function dirname(p) { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); }
export function join(a, b) { return norm(a + '/' + b); }

export function mkdirSyncRecursive(p) {
	let cur = '';
	for (const seg of norm(p).split('/').filter(Boolean)) { cur += '/' + seg; dirs().add(cur); }
}
export function isDirectory(p) { return dirs().has(norm(p)); }
export function existsSync(p) { const n = norm(p); return files().has(n) || dirs().has(n); }
export function readDir(p) {
	const base = norm(p); const pre = base === '/' ? '/' : base + '/';
	const names = new Set();
	for (const k of [...files().keys(), ...dirs()]) {
		if (k.startsWith(pre) && k !== base) names.add(pre + k.slice(pre.length).split('/')[0]);
	}
	return [...names].join('\n');
}
export function removePrefix(basePath, prefix) { return basePath.replace(prefix, ''); }
export function getOutputPath(inputDir, outputDir, filePath) {
	return dirname(join(outputDir, removePrefix(filePath, inputDir)));
}
export function normalizeAndWriteFile(p, data) {
	const n = norm(p); mkdirSyncRecursive(dirname(n)); files().set(n, new Uint8Array(data));
}
export function normalizeAndAppendFile(p, data) {
	const n = norm(p); const prev = files().get(n) || new Uint8Array(0);
	const next = new Uint8Array(prev.length + data.length); next.set(prev); next.set(data, prev.length);
	files().set(n, next);
}
export function readFileSync(p) {
	const d = files().get(norm(p)); if (!d) throw new Error('ENOENT: ' + p); return d;
}
export function fileReader(p) {
	const d = readFileSync(p);
	return {
		read: (pos, len) => { const s = Number(pos); return d.subarray(s, s + Number(len)); },
		size: () => BigInt(d.length),
		close: () => {},
	};
}
