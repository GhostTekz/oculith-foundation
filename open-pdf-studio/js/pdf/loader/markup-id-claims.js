// The ids the markups of a whole file lay claim to, read from its annotation
// dictionaries before any page's markups are made (durable-markup-id.js).
//
// Two markups in one file may carry the same id (a page copied in another
// program, merged files). Which of them keeps it is a rule: the better
// source first (the editor's own key before a /NM), then the lowest page,
// then the order in the page's /Annots. A page read on its own cannot know
// that rule's answer: the other markup may be on a page not read yet, and
// pages are read in the order the user turns to them. So the claims of every
// page are listed here once, from the same pdf-lib document the page reads
// use (for a set opened by range that is the small document, which holds
// every page's annotation dictionaries and none of the pages' content), and
// every page's uniqueness pass asks that list. The answer is then the same
// whichever page is read first, on every open and on every device.
//
// Only the two sources a dictionary shows by itself are listed: the id key
// (/OPS_MarkupIdV1) and, without it, a /NM that is a valid id. An id that a
// markup's own data names (a measured run saved before every markup carried
// the key) is not seen here and is settled in read order, as before.

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { validDurableMarkupId } from '../../annotations/durable-markup-id.js';

const text = (context, value, max) => {
  const raw = value ? context.lookup(value) : null;
  if (!(raw instanceof PDFString || raw instanceof PDFHexString) || raw.value.length > max) return null;
  try { return raw.decodeText(); } catch { return null; }
};

/**
 * Every page's claims, in page order: `claims[pageIndex]` is a list of
 * [rank, id] pairs in /Annots order (rank 0: the id key; 2: a /NM), one per
 * annotation that names a valid id. Popups name none.
 * @param {import('pdf-lib').PDFDocument} pdfLibDoc
 * @returns {Array<Array<[number, string]>>}
 */
export function markupIdClaims(pdfLibDoc) {
  const context = pdfLibDoc.context;
  const KEY = PDFName.of('OPS_MarkupIdV1');
  const NM = PDFName.of('NM');
  const SUBTYPE = PDFName.of('Subtype');
  const POPUP = PDFName.of('Popup');
  const out = [];
  for (const page of pdfLibDoc.getPages()) {
    const list = [];
    let annots = null;
    try { annots = page.node.lookup(PDFName.of('Annots')); } catch { annots = null; }
    if (annots instanceof PDFArray) {
      for (let i = 0; i < annots.size(); i++) {
        let dict = null;
        try { dict = annots.lookup(i); } catch { dict = null; }
        if (!(dict instanceof PDFDict) || dict.get(SUBTYPE) === POPUP) continue;
        const key = text(context, dict.get(KEY), 128);
        if (validDurableMarkupId(key)) { list.push([0, key]); continue; }
        const nm = text(context, dict.get(NM), 256);
        if (validDurableMarkupId(nm)) list.push([2, nm]);
      }
    }
    out.push(list);
  }
  return out;
}
