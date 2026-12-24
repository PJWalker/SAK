// Inline PDF viewer (pdf.js, Apache-2.0): pages with selectable text, find
// (driven by the app's normal find bar) with every match highlighted, zoom, and page numbers. The pdf.js worker is
// embedded in the file and started from a blob: URL, so nothing is fetched.
import { pdfjsLib } from './pdf-global.js';
import { EventBus, PDFViewer, PDFLinkService, PDFFindController } from 'pdfjs-dist/web/pdf_viewer.mjs';
import { embeddedText } from './assets.js';

let workerReady = null;
function ensureWorker() {
  workerReady ||= embeddedText('sak-pdf-worker').then((code) => {
    pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
  });
  return workerReady;
}

/** Close a document (pdf.js 6 closes through its loading task). */
const closeDoc = (doc) => { try { (doc.loadingTask?.destroy ? doc.loadingTask : doc).destroy(); } catch { /* already closed */ } };

/** Open a PDF document from bytes. */
export async function loadPdf(bytes) {
  await ensureWorker();
  return pdfjsLib.getDocument({ data: bytes, isEvalSupported: false, disableFontFace: false, useSystemFonts: true, enableXfa: false, isOffscreenCanvasSupported: true }).promise;
}

/** All the text of a PDF, page by page (for search). */
export async function pdfText(bytes, maxPages = 400) {
  const doc = await loadPdf(bytes);
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, maxPages); i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    pages.push(c.items.map((it) => it.str + (it.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+/g, ' ').trim());
  }
  closeDoc(doc);
  return pages;
}

/** A small picture of page 1, as a data: URL. */
export async function pdfThumbnail(bytes, width = 220) {
  const doc = await loadPdf(bytes);
  const page = await doc.getPage(1);
  const vp0 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: (width * 2) / vp0.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  const url = canvas.toDataURL('image/png');
  const n = doc.numPages;
  closeDoc(doc);
  return { url, pages: n };
}

/**
 * A full viewer inside `container` (which must be position:absolute or fixed with
 * overflow:auto). Returns controls for find, zoom and paging.
 */
export async function createPdfViewer(container, bytes, { onFind = () => {}, onPage = () => {} } = {}) {
  const viewerEl = document.createElement('div');
  viewerEl.className = 'pdfViewer';
  container.replaceChildren(viewerEl);
  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({ container, viewer: viewerEl, eventBus, linkService, findController, textLayerMode: 1, annotationMode: 1, removePageBorders: false });
  linkService.setViewer(viewer);
  const doc = await loadPdf(bytes);
  viewer.setDocument(doc);
  linkService.setDocument(doc, null);
  eventBus.on('pagesinit', () => { viewer.currentScaleValue = 'page-width'; });
  eventBus.on('updatefindmatchescount', ({ matchesCount }) => onFind(matchesCount));
  eventBus.on('updatefindcontrolstate', ({ matchesCount, state }) => onFind(matchesCount || { current: 0, total: 0 }, state));
  eventBus.on('pagechanging', ({ pageNumber }) => onPage(pageNumber, doc.numPages));
  let last = '';
  const api = {
    doc,
    pages: doc.numPages,
    /**
     * Find `query` (plain text; pdf.js has no regular expressions). The same query and
     * options again moves to the next or previous match, unless `move` is false.
     */
    find(query, { previous = false, caseSensitive = false, entireWord = false, move = true } = {}) {
      const key = JSON.stringify([query, caseSensitive, entireWord]);
      const again = key === last && !!query;
      if (again && !move) return;
      last = key;
      eventBus.dispatch('find', { source: api, type: again ? 'again' : '', query, caseSensitive, entireWord, highlightAll: true, findPrevious: previous, matchDiacritics: false });
    },
    zoom(step) {
      if (step === 'width') { viewer.currentScaleValue = 'page-width'; return; }
      viewer.currentScale = Math.min(4, Math.max(0.25, viewer.currentScale * (step > 0 ? 1.15 : 1 / 1.15)));
    },
    goTo(page) { viewer.currentPageNumber = Math.min(doc.numPages, Math.max(1, page)); },
    get page() { return viewer.currentPageNumber; },
    destroy() { try { viewer.setDocument(null); } catch { /* already gone */ } closeDoc(doc); container.replaceChildren(); },
  };
  return api;
}
