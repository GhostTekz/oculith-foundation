// A page's text read by a PDFium worker process instead of PDF.js, for
// whole-set reads (Smart Review, set scans). The worker builds the items
// with PDF.js's own grouping rules (pdfium-worker/src/text.rs), so a scan
// reads the same items, while the window's process neither parses the page
// nor holds a copy of the file. The native process keeps what it read for
// the next scan of the same file.
//
// Only a drawing that PDF.js itself reads by range from its file on disk
// qualifies: then the file is exactly the open document. A drawing opened
// from bytes (a small file, a reload after page edits) reads through PDF.js,
// unless the caller gives the length of the bytes PDF.js opened
// (`openedLength`): the worker then reads the file only while it has that
// very length, so a drawing whose pages were edited is never read from disk.

import { invoke as platformInvoke, nativeRenderAvailable } from '../core/platform.js';

// PDF.js's text normalization (getTextContent without disableNormalization).
const NORMALIZE = /([ µ;ຳ -  Ωﬀ-ﬄﬆﬠ-זּטּ-לּמּנּסּףּפּצּ-ﮡﮤ-ﮩﮮ-ﮱﯓ-ﯜﯞ-ﯧﯪ-ﯸﯼﯽﰀ-ﱝﱤ-ﳱﳵ-ﴽﶈﷴﷺﷻﹱﹷﹹﹻﹽ]+)|(ﬅ+)/gu;
export const normalizeText = (str) => String(str).replaceAll(NORMALIZE, (_, p1, p2) => (p1 ? p1.normalize('NFKC') : 'ſt'.repeat(p2.length)));

/** Diagnostics only: `globalThis.__ocudrawNativeText = false` reads every page through PDF.js. */
const enabled = () => globalThis.__ocudrawNativeText !== false;

/**
 * Decode the worker's JSON into PDF.js-shaped `{ items }`, or null for a
 * page whose text the worker could not give exactly as PDF.js reads it
 * (text drawn twice, which PDFium reads once; text at an angle): that page
 * is read through PDF.js.
 */
export function decodeNativeText(raw) {
  const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  const parsed = JSON.parse(new TextDecoder().decode(bytes));
  if (!Array.isArray(parsed?.items)) throw new Error('page text without items');
  if (parsed.exact !== true) return null;
  const text = {
    items: parsed.items.map((it) => {
      const str = normalizeText(it.str);
      const item = { str, transform: it.transform, width: it.width, height: it.height, dir: 'ltr', hasEOL: false };
      // Where each character starts along the baseline, for Find's marks.
      // Normalization that changed the length moved the characters.
      if (Array.isArray(it.x) && it.x.length === str.length) item.charX = it.x;
      return item;
    }),
  };
  if (Array.isArray(parsed.view)) text.view = parsed.view;
  return text;
}

// Errors about one page: the worker said it cannot read it, or the worker
// stopped or gave no answer while on it. The next page may read fine.
const ONE_PAGE = /^(?:page text: (?:page \d+:|page text:)|(?:.*\b)?worker \d+\b)/;
// A drawing on which workers keep stopping is read by PDF.js after this many.
const MAX_WORKER_FAILURES = 5;

/**
 * A reader of `doc`'s pages through the workers, or null when the document
 * does not qualify. The reader returns `{ items }` for page `n` (1-based),
 * or null: the caller then reads that page through PDF.js. Once the workers
 * cannot serve the drawing at all (an older worker, a file that changed) it
 * returns null for good.
 */
export function nativePageTextReader(doc, { invoke = platformInvoke, desktop = nativeRenderAvailable(), openedLength = 0 } = {}) {
  const ranged = doc?._rangeSource || null;
  const source = ranged || (openedLength > 0 && doc?.filePath ? { path: doc.filePath, length: openedLength } : null);
  const pdfDoc = doc?.pdfDoc;
  if (!desktop || !enabled() || !source || !pdfDoc || !doc.filePath || source.path !== doc.filePath) return null;
  let failed = false;
  let workerFailures = 0;
  return async (n) => {
    if (failed || !enabled() || doc.pdfDoc !== pdfDoc || (doc._rangeSource || null) !== ranged || doc.filePath !== source.path) return null;
    try {
      return decodeNativeText(await invoke('pdf_page_text_native', { path: source.path, pageIndex: n - 1, expectLen: source.length }));
    } catch (error) {
      const message = String(error?.message || error);
      // The workers cannot serve this drawing at all: stop asking. Any other
      // error (one page PDFium cannot read) falls back for that page alone.
      if (!ONE_PAGE.test(message)) failed = true;
      else if (!message.startsWith('page text:') && ++workerFailures >= MAX_WORKER_FAILURES) failed = true;
      console.warn(`[page-text] page ${n} through PDF.js: ${message}`);
      return null;
    }
  };
}
