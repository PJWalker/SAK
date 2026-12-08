// pdf.js's viewer component reads the library from globalThis.pdfjsLib, so this
// module must be imported before pdfjs-dist/web/pdf_viewer.mjs.
import * as pdfjsLib from 'pdfjs-dist';
globalThis.pdfjsLib = pdfjsLib;
export { pdfjsLib };
