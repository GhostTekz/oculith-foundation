// A range PDF.js was refused stays refused (file-range.js createRangeTransport).
//
// After a request fails, PDF.js keeps its chunks as asked for and never asks
// the transport for them again: a second read of the same sheet (a second
// Find) would wait for ever. Once a range of a set has been refused, the
// reads of a page that draws something in it fail at once with the same
// mark, and so does an attached file whose bytes are in it. The words were
// said with the first refusal (loader.js).
//
// Nothing is wrapped before a first refusal. Then the reads of PDF.js's page
// and document objects are wrapped once; for a document whose set had
// nothing refused each wrapper returns what PDF.js's own method returns.
// Whether a page draws something refused is read by range from the set's
// dictionaries, never from a stream's data (range-document.js
// pageObjectSpans, attachmentSpans), once per page and per refusal.

import { REFUSED_MARK } from './file-range.js';
import { pageObjectSpans, attachmentSpans } from './range-document.js';

/** Is `error` (or its text) a refused range's? */
export function isRefusal(error) {
  return String(error?.message ?? error ?? '').includes(REFUSED_MARK);
}

const sources = new WeakMap(); // PDF.js transport -> range source (rememberRangeSource)
const documents = new WeakMap(); // range source -> the last PDF.js document over it
const states = new WeakMap();  // range source -> { pages, verdicts, files }

/** The PDF.js document `pdfDoc` reads `source` (nothing is wrapped by it). */
export function rememberRangeSource(pdfDoc, source) {
  if (pdfDoc?._transport && source) {
    sources.set(pdfDoc._transport, source);
    documents.set(source, pdfDoc);
  }
  return pdfDoc;
}

/**
 * After a refusal on `source`: wraps PDF.js's reads (installRefusalGuards),
 * through the classes of a PDF.js document over it.
 */
export async function guardAfterRefusal(source) {
  const pdfDoc = documents.get(source);
  if (!pdfDoc) return false;
  const page = await pdfDoc.getPage(1);
  return installRefusalGuards({ pageProto: Object.getPrototypeOf(page), docProto: Object.getPrototypeOf(pdfDoc) });
}

const overlaps = (spans, ranges) => spans.some(([a, b]) => ranges.some(([c, d]) => a < d && c < b));

// The refusal state of the set an object of PDF.js reads, or null when
// nothing of it was refused (then PDF.js's own method runs as it is).
function stateOf(proxy, spansOf, filesOf) {
  const source = proxy?._transport ? sources.get(proxy._transport) : null;
  if (!source?.refusedRanges?.length) return null;
  let s = states.get(source);
  if (!s) {
    s = { source, spansOf, filesOf, pages: new Set(), verdicts: new Map(), files: new Set(), fileSpans: null };
    states.set(source, s);
  }
  return s;
}

function refusedError(what) {
  return new Error(`${REFUSED_MARK}: ${what} needs a part of the set that was too large to read on this device`);
}

// Does page `i` draw something refused? A promise, kept per page until the
// next refusal; `known` holds the answer once it is in.
function verdict(s, i) {
  const count = s.source.refusedRanges.length;
  let v = s.verdicts.get(i);
  if (!v || v.count !== count) {
    v = { count, known: undefined };
    v.value = Promise.resolve()
      .then(() => s.spansOf(s.source, i))
      .then((spans) => !!spans && overlaps(spans, s.source.refusedRanges), () => false)
      .then((hit) => { v.known = hit; return hit; });
    s.verdicts.set(i, v);
  }
  return v;
}

const hitNow = (s, i) => s.pages.has(i) || verdict(s, i).known === true;

// Is the attached file `id` in a refused range? Its span is read once.
async function fileHit(s, id) {
  if (s.files.has(id)) return true;
  s.fileSpans ??= Promise.resolve().then(() => s.filesOf(s.source)).catch(() => null);
  const span = (await s.fileSpans)?.get(id);
  return !!span && overlaps([span], s.source.refusedRanges);
}

function erroredStream(error) {
  return new ReadableStream({ start(controller) { controller.error(error); } });
}

let installed = null;

/**
 * Wraps the reads of PDF.js's page and document objects (the prototypes of
 * its PDFPageProxy and PDFDocumentProxy), once. Called with the first
 * refusal; before it PDF.js's objects are as PDF.js made them. `spansOf`
 * (tests): what a page draws, as pageObjectSpans.
 */
export function installRefusalGuards({ pageProto, docProto }, { spansOf = pageObjectSpans, filesOf = attachmentSpans } = {}) {
  if (!pageProto || installed?.has(pageProto)) return false;
  installed ??= new WeakSet();
  installed.add(pageProto);

  const page = (name, wrap) => {
    const own = pageProto[name];
    if (typeof own !== 'function') return;
    pageProto[name] = function guarded(...args) {
      const s = stateOf(this, spansOf, filesOf);
      return s ? wrap.call(this, own, s, this._pageIndex, args) : own.apply(this, args);
    };
  };
  // A refusal seen in a page's own read marks the page.
  const noting = (s, i) => (error) => {
    if (isRefusal(error)) s.pages.add(i);
    throw error;
  };

  for (const name of ['getTextContent', 'getOperatorList']) {
    page(name, async function (own, s, i, args) {
      if (s.pages.has(i) || await verdict(s, i).value) throw refusedError(`sheet ${i + 1}`);
      return Promise.resolve(own.apply(this, args)).catch(noting(s, i));
    });
  }
  // Answers at once: a known answer, else PDF.js's own (the answer is
  // asked for meanwhile, for the next read).
  page('streamTextContent', function (own, s, i, args) {
    return hitNow(s, i) ? erroredStream(refusedError(`sheet ${i + 1}`)) : own.apply(this, args);
  });
  page('render', function (own, s, i, args) {
    if (hitNow(s, i)) {
      const promise = Promise.reject(refusedError(`sheet ${i + 1}`));
      return { promise, cancel() {}, onContinue: null, separateAnnots: false };
    }
    const task = own.apply(this, args);
    task?.promise?.catch((e) => { if (isRefusal(e)) s.pages.add(i); });
    return task;
  });
  if (docProto && typeof docProto.getAttachmentContent === 'function') {
    const own = docProto.getAttachmentContent;
    docProto.getAttachmentContent = function guarded(id) {
      const s = stateOf(this, spansOf, filesOf);
      if (!s) return own.call(this, id);
      return fileHit(s, id).then((hit) => {
        if (hit) throw refusedError(`the attached file ${id}`);
        return Promise.resolve(own.call(this, id)).catch((e) => { if (isRefusal(e)) s.files.add(id); throw e; });
      });
    };
  }
  return true;
}

/** Tests: forget the wrapped prototypes. */
export function _forgetInstalled() { installed = null; }
