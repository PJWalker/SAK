// A tiny, valid PDF with one line of text per entry and one page per array.
// Made-up content only.
export function makePdf(pages) {
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  const pageIds = [];
  const kids = [];
  const pagesId = objs.length + 1 + pages.length * 2; // placeholder, fixed below
  for (const lines of pages) {
    const esc = (t) => t.replace(/[\\()]/g, (c) => '\\' + c);
    const stream = 'BT /F1 14 Tf 72 740 Td 18 TL ' + lines.map((l) => `(${esc(l)}) Tj T*`).join(' ') + ' ET';
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    pageIds.push(content);
  }
  const pagesObj = objs.length + 1 + pages.length;
  for (const c of pageIds) kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${c} 0 R >>`));
  const pagesReal = add(`<< /Type /Pages /Kids [${kids.map((k) => k + ' 0 R').join(' ')}] /Count ${kids.length} >>`);
  void pagesId;
  if (pagesReal !== pagesObj) throw new Error('pdf object numbering');
  const catalog = add(`<< /Type /Catalog /Pages ${pagesReal} 0 R >>`);
  let out = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
