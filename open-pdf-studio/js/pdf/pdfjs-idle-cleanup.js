// Let go of what PDF.js keeps of the pages it was asked about, once it has
// been quiet for a while.
//
// The editor asks PDF.js for a sheet's markups (getAnnotations) and text
// (getTextContent) and then keeps its own copy; it draws with PDFium. PDF.js
// meanwhile keeps every page it parsed: the page objects, the parsed
// annotations with their appearance streams, fonts and images, in the page
// and in its worker. On a large lighting set that was 1.3 GB, held until
// the tab closed. PDFDocumentProxy.cleanup() drops it (the PDF.js viewer
// does the same after a quiet spell); a page asked for later is parsed again.
//
// noteActivity(doc) after each PDF.js read; the cleanup runs QUIET_MS after
// the last one. A cleanup refused while PDF.js is rendering a page (the
// web build, a print) is tried again later.

import { anyPageHeld } from './page-holds.js';
import { onDocumentClosed } from '../core/document-lifecycle.js';

const QUIET_MS = 10_000;

const timers = new WeakMap();
const closed = new WeakSet();

// A scheduled callback is a strong reference even when indexed in a WeakMap.
// Stop it on close. When another tab uses this very same PDF.js instance,
// transfer the pending job without changing its deadline.
onDocumentClosed((doc, { openDocuments }) => {
  if (openDocuments.includes(doc)) return;
  closed.add(doc);
  const pdfDoc = doc.pdfDoc;
  const job = timers.get(pdfDoc);
  if (job?.doc !== doc) return;
  const other = openDocuments.find(d => d.pdfDoc === pdfDoc);
  if (other) {
    job.doc = other;
    return;
  }
  clearTimeout(job.handle);
  timers.delete(pdfDoc);
});

/** A PDF.js read of `doc` just happened: clean up after a quiet spell. */
export function noteActivity(doc, { quietMs = QUIET_MS } = {}) {
  const pdfDoc = doc?.pdfDoc;
  if (!pdfDoc?.cleanup || closed.has(doc)) return;
  clearTimeout(timers.get(pdfDoc)?.handle);
  const job = { doc };
  job.handle = setTimeout(() => {
    timers.delete(pdfDoc);
    const owner = job.doc;
    if (owner.pdfDoc !== pdfDoc || pdfDoc.destroyed || closed.has(owner)) return;
    Promise.resolve()
      .then(() => {
        // The last PDF.js read can be over while another reader still needs
        // its decoded images. Delay document cleanup for that reader too.
        if (owner.pdfDoc !== pdfDoc || pdfDoc.destroyed || closed.has(owner)) return;
        if (anyPageHeld(pdfDoc)) return noteActivity(owner, { quietMs });
        return pdfDoc.cleanup();
      })
      .catch(() => { if (owner.pdfDoc === pdfDoc) noteActivity(owner, { quietMs }); });
  }, quietMs);
  timers.set(pdfDoc, job);
}
