// The ids the markups of a whole file lay claim to, read from its annotation
// dictionaries before any page's markups are made (durable-markup-id.js).
//
// Two markups in one file may carry the same id (a page copied in another
// program, merged files). Which of them keeps it is a rule: the better
// source first (the editor's own key, then an id the markup's own data
// names, then a /NM), then the lowest page, then the order in the page's
// /Annots. A page read on its own cannot know that rule's answer: the other
// markup may be on a page not read yet, and pages are read in the order the
// user turns to them. So the claims of every page are listed here once, from
// the same pdf-lib document the page reads use (for a set opened by range
// that is the small document, which holds every page's annotation
// dictionaries and none of the pages' content), and every page's uniqueness
// pass asks that list. The answer is then the same whichever page is read
// first, on every open and on every device.
//
// All three sources are listed, one claim per markup, the first that holds:
//   0  the id key (/OPS_MarkupIdV1);
//   1  the id the markup's own data names: a measured run saved before
//      every markup carried the key has its id as `rid` in its extras JSON
//      (/OPS_RunV1, else /OPS_MeasureExtra). Only looked for on a /PolyLine
//      that the page read makes a perimeter measurement of, and parsed only
//      when the text holds a "rid"; a file this editor saved since the key
//      never comes here (every markup has the key);
//   2  a /NM that is a valid id.
// A claim this pass does not see is settled as before the claims existed:
// the first of its markups read keeps the id.

import { PDFArray, PDFDict, PDFHexString, PDFName, PDFString } from 'pdf-lib';
import { validDurableMarkupId } from '../../annotations/durable-markup-id.js';
import { MEASURE_EXTRA_KEY, RUN_KEY, runIdFromExtrasJson } from '../../annotations/measure-extras.js';
import { decodePdfTextObject } from '../saver/pdf-text.js';

const text = (context, value, max) => {
  const raw = value ? context.lookup(value) : null;
  if (!(raw instanceof PDFString || raw instanceof PDFHexString) || raw.value.length > max) return null;
  try { return raw.decodeText(); } catch { return null; }
};

// The text of a UTF-16 hex string (the form a text with a character outside
// ASCII is saved in), or null when it is not plain UTF-16BE of whole units
// without surrogates: then pdf-lib decodes it, as the page read does. The
// same text as that decode gives, at a tenth of its cost: a file of ten
// thousand runs without the id key would otherwise spend 200 ms here.
const NIBBLE = new Int8Array(128).fill(-1);
for (let i = 0; i < 16; i++) {
  NIBBLE['0123456789abcdef'.charCodeAt(i)] = i;
  NIBBLE['0123456789ABCDEF'.charCodeAt(i)] = i;
}
export function utf16HexText(hex) {
  if (typeof hex !== 'string' || hex.length < 4 || hex.length % 4 !== 0) return null;
  const units = new Array(hex.length / 4);
  for (let i = 0, u = 0; i < hex.length; i += 4, u++) {
    const a = NIBBLE[hex.charCodeAt(i)], b = NIBBLE[hex.charCodeAt(i + 1)];
    const c = NIBBLE[hex.charCodeAt(i + 2)], d = NIBBLE[hex.charCodeAt(i + 3)];
    // charCodeAt above 127 reads undefined from the table: not hex either.
    if (!(a >= 0 && b >= 0 && c >= 0 && d >= 0)) return null;
    const unit = (a << 12) | (b << 8) | (c << 4) | d;
    if (unit >= 0xD800 && unit <= 0xDFFF) return null;
    units[u] = unit;
  }
  if (units[0] !== 0xFEFF) return null;
  let out = '';
  for (let i = 1; i < units.length; i += 4096) out += String.fromCharCode.apply(null, units.slice(i, i + 4096));
  return out;
}

// The extras JSON of a dictionary, as loader/meet-extra.js reads it: under
// /OPS_RunV1, else /OPS_MeasureExtra.
function extrasJson(context, dict, names) {
  const raw = dict.get(names.RUN) || dict.get(names.EXTRA);
  if (!raw) return null;
  const value = context.lookup(raw) || raw;
  if (value instanceof PDFHexString) return utf16HexText(value.value) ?? value.decodeText();
  return decodePdfTextObject(value) ?? null;
}

// The id a run's own data names, as the page read finds it (annotation-
// converter.js makes a measurePerimeter of a /PolyLine with two points or
// more that is marked as a perimeter measurement, and meet-extra.js gives it
// the `rid` of its extras, which need not be a valid markup id). Null for
// every other dictionary.
function dataId(context, dict, names) {
  if (dict.get(names.SUBTYPE) !== names.POLYLINE) return null;
  if (!dict.has(names.RUN) && !dict.has(names.EXTRA)) return null;
  let vertices = null;
  try { vertices = dict.lookup(names.VERTICES); } catch { vertices = null; }
  if (!(vertices instanceof PDFArray) || vertices.size() < 4) return null;
  const own = dict.get(names.OPS_SUBTYPE);
  const ownRaw = own ? context.lookup(own) : null;
  let subtype = null;
  if (ownRaw instanceof PDFString || ownRaw instanceof PDFHexString || ownRaw instanceof PDFName) {
    try { subtype = ownRaw.decodeText(); } catch { subtype = null; }
  }
  // A text box leader and an angle are read as themselves, before a perimeter.
  if (subtype === 'textboxLeader' || subtype === 'measureAngle') return null;
  const intent = dict.get(names.IT);
  const perimeter = subtype === 'measurePerimeter' || dict.has(names.MEASURE)
    || (intent ? context.lookup(intent) : null) === names.POLYLINE_DIMENSION;
  if (!perimeter) return null;
  let json = null;
  try { json = extrasJson(context, dict, names); } catch { json = null; }
  return runIdFromExtrasJson('measurePerimeter', json);
}

/**
 * Every page's claims, in page order: `claims[pageIndex]` is a list of
 * [rank, id] pairs in /Annots order (rank 0: the id key; 1: the markup's own
 * data; 2: a /NM), one per annotation that names a valid id. Popups name
 * none.
 * @param {import('pdf-lib').PDFDocument} pdfLibDoc
 * @returns {Array<Array<[number, string]>>}
 */
export function markupIdClaims(pdfLibDoc) {
  const context = pdfLibDoc.context;
  const KEY = PDFName.of('OPS_MarkupIdV1');
  const NM = PDFName.of('NM');
  const SUBTYPE = PDFName.of('Subtype');
  const POPUP = PDFName.of('Popup');
  const names = { SUBTYPE, POLYLINE: PDFName.of('PolyLine'), RUN: PDFName.of(RUN_KEY), EXTRA: PDFName.of(MEASURE_EXTRA_KEY),
    VERTICES: PDFName.of('Vertices'), OPS_SUBTYPE: PDFName.of('OPS_Subtype'), IT: PDFName.of('IT'),
    MEASURE: PDFName.of('Measure'), POLYLINE_DIMENSION: PDFName.of('PolyLineDimension') };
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
        // A run that names its id: that is its claim, or none when the id
        // is not a valid one (the page read then makes it a new id; its
        // /NM is not asked).
        const data = dataId(context, dict, names);
        if (data !== null) {
          if (validDurableMarkupId(data)) list.push([1, data]);
          continue;
        }
        const nm = text(context, dict.get(NM), 256);
        if (validDurableMarkupId(nm)) list.push([2, nm]);
      }
    }
    out.push(list);
  }
  return out;
}
