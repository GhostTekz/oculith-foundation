// Runs page operations of the page menu on a PDF file, through the real
// page manager (page-manager-test-hooks.mjs), in a process of its own: the
// tests that open and save the result run the real loader and saver, whose
// load hooks cannot share a process with these.
//
//   node page-operation-run.testhulp.mjs <in.pdf> <out.pdf> <operation>...
//
// Operations: move:<new order, e.g. 1,3,2> (reorderPages) and
// labels:<label|label|...> (Document > Page Labels, applyDocumentLabels).
// Generated PDFs only.

import { register } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';

register('./page-manager-test-hooks.mjs', import.meta.url);
console.log = () => {};
console.info = () => {};
console.warn = () => {};

const [input, output, ...operations] = process.argv.slice(2);
const KEY = 'sheet.pdf';
const cache = new Map([[KEY, new Uint8Array(readFileSync(input))]]);
const numPages = async (bytes) => (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
const doc = {
  id: 'doc-pages', filePath: KEY, pdfDoc: { numPages: await numPages(cache.get(KEY)), destroy() {} },
  annotations: [], pageRotations: {}, currentPage: 1,
  _loadedAnnotationPages: new Set(), _annotationPagesReady: new Set(),
};
globalThis.window = { __TAURI__: {} };
globalThis.__pmTest = {
  documents: [doc],
  impl: {
    getActiveDocument: () => doc,
    getPageRotation: (p) => doc.pageRotations[p] || 0,
    getCachedPdfBytes: (k) => cache.get(k),
    getPdfBytes: async (k) => cache.get(k),
    setCachedPdfBytes: (k, b) => { cache.set(k, b); },
    isTauri: () => true,
    getDocument: ({ data }) => ({ promise: numPages(data).then((n) => ({ numPages: n, destroy() {} })) }),
    cancelAnnotationLoading: (d) => { d._loadedAnnotationPages.clear(); d._annotationPagesReady.clear(); },
    markAnnotationPagesLoaded: (pages, d) => { for (const p of pages) { d._loadedAnnotationPages.add(p); d._annotationPagesReady.add(p); } },
    ensureAnnotationsForPage: async () => {},
    setViewMode: async () => {},
  },
};

const pm = await import('./page-manager.js');
const labelsApp = await import('./page-labels-app.js');
for (const operation of operations) {
  const [name, arg = ''] = operation.split(/:(.*)/su);
  if (name === 'move') await pm.reorderPages(arg.split(',').map(Number));
  else if (name === 'labels') {
    if (await labelsApp.applyDocumentLabels(arg.split('|')) !== true) throw new Error('the labels were not applied');
  } else throw new Error(`unknown operation ${operation}`);
}
writeFileSync(output, cache.get(KEY));
