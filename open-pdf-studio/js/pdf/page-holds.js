// A PDF.js page may still be in use after a render or operator-list read
// finishes. Readers that share the same PDFDocumentProxy also share its
// decoded objects, even across tabs. The last reader decides whether to
// clean the page, based on what is visible at that moment.
const holds = new WeakMap();

export function pageHeld(pdfDoc, pageNumber) {
  return holds.get(pdfDoc)?.has(Number(pageNumber)) ?? false;
}

export function anyPageHeld(pdfDoc) {
  return !!holds.get(pdfDoc)?.size;
}

/** Return a one-shot release. Only the last reader's release returns true. */
export function holdPage(pdfDoc, pageNumber) {
  const n = Number(pageNumber);
  if (!pdfDoc || !Number.isSafeInteger(n) || n < 1) return () => false;
  let pages = holds.get(pdfDoc);
  if (!pages) holds.set(pdfDoc, pages = new Map());
  pages.set(n, (pages.get(n) || 0) + 1);
  let released = false;
  return () => {
    if (released) return false;
    released = true;
    const left = pages.get(n) - 1;
    if (left) {
      pages.set(n, left);
      return false;
    }
    pages.delete(n);
    if (!pages.size) holds.delete(pdfDoc);
    return true;
  };
}
