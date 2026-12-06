// After a save by range (saver/range-save.js) the document's file is a new
// version: the staged copy the save wrote, the old one plus the appended
// update. The open document moves to it as a whole, so that every reader
// sees the same version and the next save appends to the file as it is:
// its range source, its PDF.js document, the PDFium worker (which opens
// the new source at its next render) and the pdf-lib reads (which start
// again from the new source when next asked).
//
// The version before stays readable for a moment: a page render or a reader
// started on it finishes there. Then its PDF.js document and staged copy go.

import { StagedRangeSource } from './staged-range.js';

/** How long the version before a save stays open for reads under way on it. */
export const RETIRE_MS = 10_000;

/**
 * @param {object} doc  the open document (filePath, pdfDoc, _rangeSource)
 * @param {object} previous  the range source the save read (doc._rangeSource)
 * @param {{ file: string, size: number, token: string, end: () => Promise<void> }} generation
 *   the saved file as a staged read (platform.js mobileDocumentAppend)
 * @param {object} io
 * @param {(source: StagedRangeSource) => Promise<object>} io.openPdfjs  a PDF.js document over a source
 * @param {(doc: object) => void} io.forgetReads  drops the pdf-lib reads of the version before
 * @param {(doc: object, source: object) => void} io.register  makes `source` the file's range source
 * @param {(source: object) => void} io.closePdfium  closes the worker's copy of the version before
 * @param {(doc: object) => void} [io.protect]  re-attaches the page-request recovery to doc.pdfDoc
 * @param {() => boolean} [io.stillOpen]
 * @param {(fn: () => void, ms: number) => unknown} [io.later]
 * @param {typeof fetch} [io.fetchImpl]
 * @returns {Promise<StagedRangeSource>} the new source
 */
export async function moveToSavedGeneration(doc, previous, generation, io) {
  const next = new StagedRangeSource({
    path: doc.filePath, file: generation.file, size: generation.size, token: generation.token,
    end: generation.end, again: generation.again || null, onLost: previous?._onLost || null,
    ...(io.fetchImpl ? { fetchImpl: io.fetchImpl } : {}),
  });
  let fresh;
  try {
    fresh = await io.openPdfjs(next);
  } catch (e) {
    await next.close();
    throw e;
  }
  const old = doc.pdfDoc;
  const stillOpen = io.stillOpen ? io.stillOpen() : true;
  if (!stillOpen || doc._rangeSource !== previous || fresh.numPages !== old?.numPages) {
    try { await (fresh.loadingTask || fresh).destroy(); } catch { /* gone */ }
    await next.close();
    throw new Error('the document changed while it moved to the saved file');
  }
  io.forgetReads(doc);
  doc._rangeSource = next;
  io.register(doc, next);
  doc.pdfDoc = fresh;
  io.protect?.(doc);
  io.closePdfium(previous);
  const later = io.later || ((fn, ms) => setTimeout(fn, ms));
  later(() => {
    try { void Promise.resolve((old?.loadingTask || old)?.destroy?.()).catch(() => {}); } catch { /* gone */ }
    void previous.close();
  }, RETIRE_MS);
  return next;
}
