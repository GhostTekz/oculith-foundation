// The page labels a PDF holds, for everything that is written into a
// document or leaves the app: stamps and their fields, the Markups List's
// exports, the punch report, Page Labels, bookmarks made from labels.
//
// They are the PDF's own labels as PDF.js reads them (getPageLabels(), which
// nothing replaces), or the labels the operator applied into the PDF and
// that wait for the next save (doc.pageLabelEdit, sets/sheet-names-state.js;
// the saver writes exactly these). Never a sheet name that is only shown on
// a tablet (found in the bookmarks or the file name, or kept on the tablet:
// sets/sheet-names-app.js): the same file gives the same stamp and the same
// export on a tablet and on a desktop.
//
// No app imports.

/** The page labels in the PDF as it was opened or last saved (PDF.js), or null. */
export async function ownPageLabels(pdfDoc) {
  if (!pdfDoc || typeof pdfDoc.getPageLabels !== 'function') return null;
  try {
    const labels = await pdfDoc.getPageLabels();
    return Array.isArray(labels) ? labels : null;
  } catch {
    return null; // a broken label tree: no labels
  }
}

/** The labels applied into the PDF that wait for the next save, or null. */
export function pendingPageLabels(doc) {
  return Array.isArray(doc?.pageLabelEdit) && doc.pageLabelEdit.length === (doc?.pdfDoc?.numPages || 0) ? doc.pageLabelEdit : null;
}

/**
 * The page labels the PDF holds: those waiting for the next save when sheet
 * names were applied into the PDF, else the PDF's own. One string per page,
 * or null without labels.
 */
export async function filePageLabels(doc) {
  const pending = pendingPageLabels(doc);
  if (pending) return [...pending];
  return ownPageLabels(doc?.pdfDoc);
}

/**
 * A page's label for something written or exported: the PDF's label, else
 * the page number. Resolves to `(page) => string`.
 */
export async function filePageLabeler(doc) {
  const labels = await filePageLabels(doc);
  return (page) => {
    const label = labels?.[Number(page) - 1];
    return typeof label === 'string' && label.trim() ? label : String(page ?? '');
  };
}
