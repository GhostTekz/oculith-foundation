// The text of the pages Find has read, kept per open document.
//
// One page's text is one string, with what stands between two text items read
// as PDF.js's find reads it (itemSeparator), plus where each item starts in
// that string and where it lies on the page. The numbers are kept in typed
// arrays: a set of several hundred dense sheets holds millions of items, and
// an object for each would take many times the memory. Items are built again
// only for a hit (PageText.itemsBetween).
//
// Pages are read by the app's PDFium workers where they can read the drawing
// (pdf/native-page-text.js), several at once; PDF.js reads the others. A page
// read once stays, also when the search that asked for it was cancelled: the
// next letter typed does not start the whole set again.

import { getActiveDocument, state } from '../core/state.js';
import { isMobile } from '../core/platform.js';
import { onDocumentClosed } from '../core/document-lifecycle.js';
import { nativePageTextReader } from '../pdf/native-page-text.js';

// Shares of the font size PDF.js's text extraction uses to read the step from
// one glyph to the next (TRACKING_SPACE_FACTOR, NEGATIVE_SPACE_FACTOR in
// getTextContent): a step forward of more than 0.102 is a word space, a step
// back of more than 0.2 starts a new run.
const WORD_GAP_FACTOR = 0.102;
const STEP_BACK_FACTOR = -0.2;
// Two items belong to one word only when the second goes on where the first
// ended, on the same line. Further back than this, or further off the line,
// it is other text (the next cell, a note elsewhere on the sheet): "EACH" and
// an "AC" far to its left are not a hit for "HAC".
const OTHER_TEXT_BACK_FACTOR = -0.5;
const OTHER_LINE_FACTOR = 0.5;

const NONE = 0;
const WORD_GAP = 1;
const LINE_END = 2;
const ELSEWHERE = 3; // other text on the sheet
// A step forward past this many letters' height is another cell or note.
const ELSEWHERE_FACTOR = 4;

// A line end in PDF.js find reads as nothing after these (normalize() in
// pdf_find_controller): a dash after a non-space keeps the dash and joins the
// next line ("LP-" + "7A" is "LP-7A"), and CJK text runs on.
const JOINS_AT_LINE_END = /(?:\S-|\p{Ideographic}|[\u3040-\u30FF])$/u;

/**
 * How `next` follows `prev`, read the way PDF.js itself reads the step
 * between two glyphs. `lineEnd`: PDF.js marked a line end (hasEOL) after
 * `prev`. Without that mark the step is measured from the end of `prev` to
 * the start of `next`: PDF.js only measures it within one content stream, so
 * runs from separate form XObjects (CAD text entities) arrive with neither a
 * space item nor a line end between them.
 */
function stepOf(prev, next, lineEnd, styles) {
  if (lineEnd) return LINE_END;
  const a = prev.transform;
  const b = next.transform;
  if (!Array.isArray(a) || !Array.isArray(b)) return NONE;
  // Vertical writing advances down the column: not measured here.
  if (styles[prev.fontName]?.vertical || styles[next.fontName]?.vertical) return NONE;
  const prevDir = Math.hypot(a[0], a[1]);
  const nextDir = Math.hypot(b[0], b[1]);
  const size = Math.hypot(a[2], a[3]) || prev.height;
  const width = Number(prev.width);
  if (!prevDir || !nextDir || !(size > 0) || !Number.isFinite(width)) return NONE;
  // Text in another direction is other text.
  if ((a[0] * b[0] + a[1] * b[1]) / (prevDir * nextDir) < 0.9) return ELSEWHERE;
  // From the end of prev's baseline to the start of next, in next's direction
  // (along the baseline, and across it).
  const dx = b[4] - (a[4] + (width * a[0]) / prevDir);
  const dy = b[5] - (a[5] + (width * a[1]) / prevDir);
  const along = (dx * b[0] + dy * b[1]) / nextDir;
  const across = Math.abs(dy * b[0] - dx * b[1]) / nextDir;
  if (across > OTHER_LINE_FACTOR * size) return LINE_END;
  if (along < OTHER_TEXT_BACK_FACTOR * size || along > ELSEWHERE_FACTOR * size) return ELSEWHERE;
  if (along < STEP_BACK_FACTOR * size) return NONE;
  return along > WORD_GAP_FACTOR * size ? WORD_GAP : NONE;
}

// What the page text holds for that step: a space for a word gap or a line
// end, nothing inside a word.
function separator(step, prev, next) {
  if (step === NONE || /\s$/.test(prev.str) || /^\s/.test(next.str)) return '';
  return step === LINE_END && JOINS_AT_LINE_END.test(prev.str) ? '' : ' ';
}

const GEOMETRY = 8; // transform (6), width, height

/** One page's text; see the head of this file. */
export class PageText {
  constructor({ pageNum, text, view, runs, charX = null }) {
    const n = runs.length;
    this.pageNum = pageNum;
    this.text = text;
    this.view = view;
    this.count = n;
    this.start = new Uint32Array(n);
    this.end = new Uint32Array(n);
    this.itemIndex = new Int32Array(n);
    this.newLine = new Uint8Array(n); // the item starts a line of its own
    this.placed = new Uint8Array(n); // it has a place on the page
    this.geometry = new Float64Array(n * GEOMETRY);
    this.charX = charX; // where each character of `text` starts in its item
    this.fonts = [];
    this.font = new Uint16Array(n);
    const families = new Map();
    runs.forEach((run, i) => {
      this.start[i] = run.start;
      this.end[i] = run.end;
      this.itemIndex[i] = run.itemIndex;
      this.newLine[i] = run.newLine ? 1 : 0;
      if (Array.isArray(run.transform)) {
        this.placed[i] = 1;
        this.geometry.set(run.transform.slice(0, 6), i * GEOMETRY);
        this.geometry[i * GEOMETRY + 6] = Number(run.width) || 0;
        this.geometry[i * GEOMETRY + 7] = Number(run.height) || 0;
      }
      const name = `${run.fontName || ''}\n${run.fontFamily || ''}`;
      if (!families.has(name)) {
        families.set(name, this.fonts.length);
        this.fonts.push({ fontName: run.fontName || '', fontFamily: run.fontFamily || '' });
      }
      this.font[i] = families.get(name);
    });
  }

  /** The first item that ends after position `pos` of the text. */
  itemAfter(pos) {
    let lo = 0;
    let hi = this.count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.end[mid] > pos) hi = mid; else lo = mid + 1;
    }
    return lo;
  }

  item(i) {
    const g = i * GEOMETRY;
    const startPos = this.start[i];
    const endPos = this.end[i];
    const charX = this.charX && !Number.isNaN(this.charX[startPos]) ? this.charX.subarray(startPos, endPos) : null;
    return {
      str: this.text.slice(startPos, endPos),
      startPos,
      endPos,
      transform: this.placed[i] ? Array.from(this.geometry.subarray(g, g + 6)) : null,
      width: this.geometry[g + 6],
      height: this.geometry[g + 7],
      ...this.fonts[this.font[i]],
      itemIndex: this.itemIndex[i],
      ...(charX ? { charX } : {}),
    };
  }

  /** The text items a hit from `start` to `end` covers. */
  itemsBetween(start, end) {
    const items = [];
    for (let i = this.itemAfter(start); i < this.count && this.start[i] < end; i++) items.push(this.item(i));
    return items;
  }

  /** Where the hit lies, for the reading order: [x, y] in PDF space, or null. */
  anchor(start, end) {
    for (let i = this.itemAfter(start); i < this.count && this.start[i] < end; i++) {
      if (this.placed[i]) return [this.geometry[i * GEOMETRY + 4], this.geometry[i * GEOMETRY + 5]];
    }
    return null;
  }

  /** The words around a hit on its own line: { before, match, after }. */
  around(start, end, { before = 40, after = 80 } = {}) {
    let first = this.itemAfter(start);
    let last = first;
    while (last + 1 < this.count && this.start[last + 1] < end) last++;
    while (first > 0 && !this.newLine[first] && this.start[first] > start - before) first--;
    while (last + 1 < this.count && !this.newLine[last + 1] && this.end[last] < end + after) last++;
    const from = Math.max(this.start[first] ?? start, start - before);
    const to = Math.min(this.end[last] ?? end, end + after);
    return {
      before: (from > (this.start[first] ?? 0) ? '…' : '') + this.text.slice(from, start),
      match: this.text.slice(start, end),
      after: this.text.slice(end, to) + (to < (this.end[last] ?? to) ? '…' : ''),
    };
  }
}

/**
 * The page text of a PDF.js text content (`items`, and `styles` of the
 * fonts). `itemIndex` counts the items as text-layer.js does, so it is the
 * span's data-item-index where PDF.js read the page.
 */
export function buildPageText(pageNum, view, items, styles = {}) {
  const runs = [];
  let text = '';
  let previous = null;
  let lineEnd = false;
  let exact = false;
  items.filter((item) => item.str !== undefined).forEach((item, i) => {
    if (item.str) {
      const step = previous ? stepOf(previous, item, lineEnd, styles) : LINE_END;
      if (previous) text += separator(step, previous, item);
      runs.push({
        start: text.length, end: text.length + item.str.length, itemIndex: i, newLine: step >= LINE_END,
        transform: item.transform, width: item.width, height: item.height, charX: item.charX,
        // Generic family PDF.js assigns to the font; used to estimate the
        // share of a partial match within the run where charX is not known.
        fontName: item.fontName || '', fontFamily: styles[item.fontName]?.fontFamily || '',
      });
      if (item.charX) exact = true;
      text += item.str;
      previous = item;
      lineEnd = false;
    }
    // Also on an empty item: PDF.js marks a line end there when no run was open.
    if (item.hasEOL) lineEnd = true;
  });
  let charX = null;
  if (exact) {
    charX = new Float32Array(text.length).fill(NaN);
    for (const run of runs) if (run.charX) charX.set(run.charX, run.start);
  }
  return new PageText({ pageNum, text, view, runs, charX });
}

/**
 * `page` with the text the user added on it (Add Text) at its end; the page
 * itself when there is none. Added text has no place in the text layer.
 */
export function withAddedText(page, textEdits) {
  const lines = (textEdits || [])
    .filter((e) => e.page === page.pageNum && e.originalText === '' && e.newText)
    .flatMap((e) => e.newText.split('\n')).filter(Boolean);
  if (!lines.length) return page;
  let { text } = page;
  const runs = [];
  for (let i = 0; i < page.count; i++) {
    const item = page.item(i);
    runs.push({ ...item, start: item.startPos, end: item.endPos, newLine: page.newLine[i] });
  }
  for (const line of lines) {
    if (text && !/[ \n]$/.test(text)) text += ' ';
    runs.push({ start: text.length, end: text.length + line.length, itemIndex: -1, newLine: true });
    text += line;
  }
  let { charX } = page;
  if (charX) {
    charX = new Float32Array(text.length).fill(NaN);
    charX.set(page.charX);
  }
  return new PageText({ pageNum: page.pageNum, text, view: page.view, runs, charX });
}

const boxOf = (view) => (Array.isArray(view) && view.length === 4 && view.every((v) => Number.isFinite(v) && Math.abs(v) < 1e7)
  && view[2] > view[0] && view[3] > view[1] ? view : null);

// PDF.js documents opened beside the open one for the pages PDFium's text
// does not serve, each with its own worker, so one hard page does not hold
// up the others and the sheet on screen keeps its own.
const EXTRA_READERS = 2;

/** The pages of one PDF.js document of one tab. */
class DocumentText {
  constructor(doc) {
    this.doc = doc;
    this.pdfDoc = doc.pdfDoc;
    this.pages = new Map();
    this.pending = new Map();
    this.native = null;
    this.extra = null; // Promise<PDF.js documents>
    this.load = new Map(); // PDF.js document -> pages it is reading
  }

  /** Whether the app's PDFium workers read this drawing. */
  nativeReader() {
    this.native ??= (async () => {
      const { doc, pdfDoc } = this;
      let openedLength = 0;
      if (!doc._rangeSource && doc.filePath && typeof pdfDoc.getDownloadInfo === 'function') {
        openedLength = (await pdfDoc.getDownloadInfo().catch(() => null))?.length || 0;
      }
      return nativePageTextReader(doc, { openedLength });
    })().catch(() => null);
    return this.native;
  }

  /** Page `n` (1-based), read once; rejects when nothing can read it. */
  read(n) {
    const known = this.pages.get(n);
    if (known) return Promise.resolve(known);
    let reading = this.pending.get(n);
    if (!reading) {
      reading = this.readPage(n).then((page) => {
        this.pages.set(n, page);
        return page;
      }).finally(() => {
        this.pending.delete(n);
        if (!this.pending.size) this.closeExtra();
      });
      this.pending.set(n, reading);
    }
    return reading;
  }

  async readPage(n) {
    const native = await (await this.nativeReader())?.(n);
    if (native) {
      const view = boxOf(native.view) || [...(await this.pdfDoc.getPage(n)).view];
      const text = buildPageText(n, view, native.items);
      text.viewChecked = false;
      return text;
    }
    const reader = await this.pdfReader();
    this.load.set(reader, (this.load.get(reader) || 0) + 1);
    try {
      const page = await reader.getPage(n);
      const content = await page.getTextContent();
      const text = buildPageText(n, Array.isArray(page.view) ? [...page.view] : null, content.items, content.styles || {});
      if (reader !== this.pdfDoc) page.cleanup?.();
      return text;
    } finally {
      this.load.set(reader, this.load.get(reader) - 1);
    }
  }

  /**
   * Take the page box from PDF.js for a page with hits: PDFium gives only a
   * box set on the page itself, not one its page tree sets for all pages,
   * and the marks are placed in PDF.js's box. Asked only for pages with
   * hits, and not waited for: the page is drawn after its box is known.
   */
  checkView(n) {
    const text = this.pages.get(n);
    if (!text || text.viewChecked !== false) return;
    text.viewChecked = true;
    void this.pdfDoc.getPage(n).then((page) => { if (Array.isArray(page.view)) text.view = [...page.view]; }).catch(() => {});
  }

  // The PDF.js document with the fewest pages in hand.
  async pdfReader() {
    if (!this.doc._rangeSource || isMobile()) return this.pdfDoc;
    this.extra ??= import('../pdf/loader.js')
      .then((m) => m.openPageReaders(this.doc, EXTRA_READERS, { fontFaces: false, images: false })).catch(() => []);
    const readers = await this.extra;
    if (!readers.length) return this.pdfDoc;
    return readers.reduce((a, b) => ((this.load.get(b) || 0) < (this.load.get(a) || 0) ? b : a));
  }

  closeExtra() {
    const { extra } = this;
    this.extra = null;
    if (!extra) return;
    void extra.then(async (readers) => {
      readers.forEach((r) => this.load.delete(r));
      if (readers.length) await (await import('../pdf/page-readers.js')).closePageReaders(readers);
    }).catch(() => {});
  }
}

const documents = new Map(); // document id -> DocumentText
onDocumentClosed((doc) => clearTextCache(doc?.id));

/** The page text of `doc`: { read(n), pages }. New for a reloaded file. */
export function documentText(doc = getActiveDocument()) {
  const known = documents.get(doc.id);
  if (known && known.pdfDoc === doc.pdfDoc) return known;
  const fresh = new DocumentText(doc);
  // Not kept for a document without an id or one that is closed.
  if (doc.id && (state.documents || []).some((d) => d?.id === doc.id)) documents.set(doc.id, fresh);
  return fresh;
}

/** Forget the text of a document (its text was replaced, or it closed). */
export function clearTextCache(docId) {
  const known = docId ? documents.get(docId) : null;
  if (!known) return;
  documents.delete(docId);
  known.closeExtra();
}

/** Whether text of `docId` is kept (for tests). */
export function hasCachedText(docId) {
  return (documents.get(docId)?.pages.size || 0) > 0;
}
