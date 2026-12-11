/**
 * Find Controller - Core search logic for PDF text search.
 * Supports progressive (page-by-page) searching with cancellation
 * and accurate text replacement via the text-edit-tool infrastructure.
 */

import { unwrap } from 'solid-js/store';
import { state, getActiveDocument } from '../core/state.js';
import { BRON_TEKST, zoekInAnnotaties } from './search-sources.js';
import { onDocumentClosed } from '../core/document-lifecycle.js';

// Cache for extracted text content per document id: { pdfDoc, pages }. The
// entry is only used for the same PDF.js document (a reload replaces it) and
// goes when the tab closes, so a closed drawing's text is not kept.
const textCache = new Map();
onDocumentClosed((doc) => clearTextCache(doc?.id));

// Cancellation token for progressive search
let _searchGeneration = 0;

// Shares of the font size PDF.js's text extraction uses to read the step from
// one glyph to the next (TRACKING_SPACE_FACTOR, NEGATIVE_SPACE_FACTOR in
// getTextContent): a step forward of more than 0.102 is a word space, a step
// back of more than 0.2 starts a new run, and a sideways shift of more than
// the font size (half of it after a step back) is a new line.
const WORD_GAP_FACTOR = 0.102;
const STEP_BACK_FACTOR = -0.2;

const NONE = 0;
const WORD_GAP = 1;
const LINE_END = 2;

// A line end in PDF.js find reads as nothing after these (normalize() in
// pdf_find_controller): a dash after a non-space keeps the dash and joins the
// next line ("LP-" + "7A" is "LP-7A"), and CJK text runs on.
const JOINS_AT_LINE_END = /(?:\S-|\p{Ideographic}|[\u3040-\u30FF])$/u;

/**
 * What the page text holds between two PDF.js text items, read the way PDF.js
 * itself reads the step between two glyphs: a space for a word gap or a line
 * end, nothing inside a word. `lineEnd`: PDF.js marked a line end (hasEOL)
 * after `prev`. Without that mark the step is measured from the end of `prev`
 * to the start of `next`: PDF.js only measures it within one content stream,
 * so runs from separate form XObjects (CAD text entities) arrive with neither
 * a space item nor a line end between them.
 */
function itemSeparator(prev, next, lineEnd, styles) {
  if (/\s$/.test(prev.str) || /^\s/.test(next.str)) return '';
  const step = lineEnd ? LINE_END : stepBetween(prev, next, styles);
  if (step === LINE_END) return JOINS_AT_LINE_END.test(prev.str) ? '' : ' ';
  return step === WORD_GAP ? ' ' : '';
}

function stepBetween(prev, next, styles) {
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
  // From the end of prev's baseline to the start of next, in next's direction
  // (along the baseline, and across it).
  const dx = b[4] - (a[4] + (width * a[0]) / prevDir);
  const dy = b[5] - (a[5] + (width * a[1]) / prevDir);
  const along = (dx * b[0] + dy * b[1]) / nextDir;
  const across = Math.abs(dy * b[0] - dx * b[1]) / nextDir;
  if (along < STEP_BACK_FACTOR * size) return across > 0.5 * size ? LINE_END : NONE;
  if (across > size) return LINE_END;
  return along > WORD_GAP_FACTOR * size ? WORD_GAP : NONE;
}

/**
 * Extract text content from a single page.
 *
 * IMPORTANT: itemIndex here uses the same filtering as text-layer.js
 * (textContent.items.filter(item => item.str !== undefined)), so it
 * matches span.dataset.itemIndex in the rendered text layer.
 */
async function extractPageText(pdfDoc, pageNum, doc) {
  const page = await pdfDoc.getPage(pageNum);
  const textContent = await page.getTextContent();

  let pageText = '';
  const items = [];

  // text-layer.js filters: items with str !== undefined, and assigns
  // span.dataset.itemIndex = i (position in the filtered array).
  // We must use the SAME index so our itemIndex matches the DOM.
  const textItems = textContent.items.filter(item => item.str !== undefined);
  const styles = textContent.styles || {};

  // Between two items goes what PDF.js find reads there (itemSeparator): a
  // space for a word gap or a line end, nothing inside a word. The separator
  // belongs to no item, so a match over it covers both items.
  let previous = null;
  let lineEnd = false;
  textItems.forEach((item, i) => {
    if (item.str) {
      if (previous) pageText += itemSeparator(previous, item, lineEnd, styles);
      previous = item;
      lineEnd = false;
      items.push({
        str: item.str,
        startPos: pageText.length,
        endPos: pageText.length + item.str.length,
        transform: item.transform,
        width: item.width,
        height: item.height,
        fontName: item.fontName || '',
        // Generic family pdf.js assigns to the font; used to measure the
        // share of a partial match within the run.
        fontFamily: styles[item.fontName]?.fontFamily || '',
        // This matches span.dataset.itemIndex in text-layer.js line 212
        itemIndex: i
      });
      pageText += item.str;
    }
    // Also on an empty item: PDF.js marks a line end there when no run was open.
    if (item.hasEOL) lineEnd = true;
  });

  // Include text from in-memory "Add Text" edits
  if (doc?.textEdits) {
    const pageEdits = doc.textEdits.filter(e => e.page === pageNum && e.originalText === '');
    for (const edit of pageEdits) {
      if (!edit.newText) continue;
      const lines = edit.newText.split('\n');
      for (const line of lines) {
        if (!line) continue;
        if (pageText.length > 0 && !pageText.endsWith(' ') && !pageText.endsWith('\n')) {
          pageText += ' ';
        }
        items.push({
          str: line,
          startPos: pageText.length,
          endPos: pageText.length + line.length,
          transform: null,
          width: 0,
          height: 0,
          fontName: '',
          itemIndex: -1 // synthetic — no DOM span
        });
        pageText += line;
      }
    }
  }

  // Page box (MediaBox/CropBox in user space). The text layers are laid out
  // in this box, so match highlights are positioned relative to it.
  return { pageNum, text: pageText, items, view: Array.isArray(page.view) ? [...page.view] : null };
}

/**
 * Extract text content from all pages (cached)
 */
async function extractAllText(pdfDoc) {
  const doc = getActiveDocument();
  const docId = doc?.id;
  const hasTextEdits = doc?.textEdits?.length > 0;

  const cached = docId && !hasTextEdits ? textCache.get(docId) : null;
  if (cached && cached.pdfDoc === pdfDoc) return cached.pages;

  const pagesText = [];
  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    pagesText.push(await extractPageText(pdfDoc, pageNum, doc));
  }

  if (docId && !hasTextEdits && documentStillOpen(docId, pdfDoc)) {
    textCache.set(docId, { pdfDoc, pages: pagesText });
  }

  return pagesText;
}

/**
 * Clear text cache for a document
 */
export function clearTextCache(docId) {
  if (docId) {
    textCache.delete(docId);
  }
}

function documentStillOpen(docId, pdfDoc) {
  return (state.documents || []).some((d) => d?.id === docId && d.pdfDoc === pdfDoc);
}

/** Whether text of `docId` is cached (for tests). */
export function hasCachedText(docId) {
  return textCache.has(docId);
}

/**
 * Search a single page's text data and return matches
 */
function searchPage(pageData, pattern, query) {
  const { pageNum, text, items, view } = pageData;
  const results = [];

  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text)) !== null) {
    const startPos = match.index;
    const endPos = startPos + query.length;

    const matchItems = items.filter(item =>
      (item.startPos < endPos && item.endPos > startPos)
    );

    if (matchItems.length > 0) {
      // Visual anchor (PDF space, Y-up) of the first geometric item, used
      // to order results top-to-bottom on the page rather than in
      // content-stream order.
      const anchor = matchItems.find(item => item.transform);
      results.push({
        pageNum,
        bron: BRON_TEKST,
        startPos,
        endPos,
        matchText: text.substring(startPos, endPos),
        items: matchItems,
        pageView: view || null,
        anchorX: anchor ? anchor.transform[4] : null,
        anchorY: anchor ? anchor.transform[5] : null,
        index: 0 // will be re-indexed later
      });
    }
  }

  // Sort visually at discovery time, not just in the final pass: the
  // progressive search picks the initial current match from a page's raw
  // results, and stream order would make "1 of N" land mid-page.
  results.sort(compareResultsVisually);

  return results;
}

/**
 * Order results the way a reader scans the page: by page, then top to
 * bottom (PDF Y is up, so larger anchorY first), then left to right.
 * Content-stream order (startPos) is only the tiebreaker — streams often
 * draw headers/footers/cards out of visual order.
 */
function compareResultsVisually(a, b) {
  if (a.pageNum !== b.pageNum) return a.pageNum - b.pageNum;
  if (a.anchorY != null && b.anchorY != null) {
    if (Math.abs(a.anchorY - b.anchorY) > 2) return b.anchorY - a.anchorY;
    if (a.anchorX != null && b.anchorX != null && a.anchorX !== b.anchorX) {
      return a.anchorX - b.anchorX;
    }
  }
  return a.startPos - b.startPos;
}

/** De aangevinkte zoekbronnen (ontbreekt de instelling, dan beide). */
export function zoekBronnen() {
  const s = state.search.sources;
  return { tekst: s ? s.tekst !== false : true, annotaties: s ? s.annotaties !== false : true };
}

/**
 * Treffers van één pagina uit alle aangevinkte bronnen, in leesvolgorde.
 * De annotatietreffers komen uit doc.annotations; die staan al in het
 * geheugen, dus daar hoeft geen pagina voor te worden ingelezen.
 */
function zoekPaginaAlleBronnen(pageData, pattern, query, doc, bronnen) {
  const uit = [];
  if (bronnen.tekst && pageData) uit.push(...searchPage(pageData, pattern, query));
  if (bronnen.annotaties) {
    // The raw array: through the store every element read makes a proxy,
    // and this runs over all markups for every page.
    uit.push(...zoekInAnnotaties(doc?.annotations ? unwrap(doc.annotations) : doc?.annotations, pageData.pageNum, pattern, pageData.view));
  }
  uit.sort(compareResultsVisually);
  return uit;
}

/**
 * Build the search regex from query and options
 */
function buildPattern(query, matchCase, wholeWord) {
  const searchQuery = matchCase ? query : query.toLowerCase();
  const wordBoundary = wholeWord ? '\\b' : '';
  const escapedQuery = searchQuery.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(wordBoundary + escapedQuery + wordBoundary, matchCase ? 'g' : 'gi');
}

/**
 * Perform a full (non-progressive) search. Used as fallback.
 */
export async function performSearch(query, options = {}) {
  if (!query || !getActiveDocument()?.pdfDoc) return [];

  const { matchCase = false, wholeWord = false } = options;
  state.search.isSearching = true;

  try {
    const doc = getActiveDocument();
    const bronnen = zoekBronnen();
    const pagesText = await extractAllText(doc.pdfDoc);
    const pattern = buildPattern(query, matchCase, wholeWord);
    const results = [];

    for (const pageData of pagesText) {
      results.push(...zoekPaginaAlleBronnen(pageData, pattern, query, doc, bronnen));
    }

    results.sort(compareResultsVisually);
    results.forEach((r, i) => r.index = i);

    return results;
  } finally {
    state.search.isSearching = false;
  }
}

/**
 * Execute a progressive search: searches current page first for instant
 * feedback, then remaining pages in the background.
 */
export function executeProgressiveSearch(onProgress) {
  const { query, matchCase, wholeWord } = state.search;
  const doc = getActiveDocument();

  if (!query || !doc?.pdfDoc) {
    onProgress([], 0, 0, true);
    return () => {};
  }

  // Geen enkele bron aangevinkt: niets te zoeken — meteen klaar, geen fout.
  if (!zoekBronnen().tekst && !zoekBronnen().annotaties) {
    onProgress([], 0, 0, true);
    return () => {};
  }

  const generation = ++_searchGeneration;
  const pdfDoc = doc.pdfDoc;
  const totalPages = pdfDoc.numPages;
  const currentPage = doc.currentPage || 1;
  const pattern = buildPattern(query, matchCase, wholeWord);
  const bronnen = zoekBronnen();
  const docId = doc.id;
  const hasTextEdits = doc.textEdits?.length > 0;

  const cachedEntry = docId && !hasTextEdits ? textCache.get(docId) : null;
  const cachedText = cachedEntry && cachedEntry.pdfDoc === pdfDoc ? cachedEntry.pages : null;

  const allResults = [];
  let searchedCount = 0;

  const pageOrder = [currentPage];
  for (let p = 1; p <= totalPages; p++) {
    if (p !== currentPage) pageOrder.push(p);
  }

  let cancelled = false;

  (async () => {
    const pagesText = cachedText ? null : [];

    // The next page's text is asked for while this page's markups load and
    // are searched: the PDF.js worker reads it meanwhile, instead of waiting
    // for the main thread between pages. One page ahead, in page order.
    let ahead = null;
    const textOf = (pageNum) => {
      const promise = extractPageText(pdfDoc, pageNum, doc);
      promise.catch(() => {}); // a failure surfaces where it is awaited
      return { pageNum, promise };
    };

    for (let i = 0; i < pageOrder.length; i++) {
      const pageNum = pageOrder[i];
      if (cancelled || generation !== _searchGeneration) return;

      let pageData;
      if (cachedText) {
        pageData = cachedText[pageNum - 1];
      } else {
        const current = ahead && ahead.pageNum === pageNum ? ahead : textOf(pageNum);
        ahead = i + 1 < pageOrder.length ? textOf(pageOrder[i + 1]) : null;
        pageData = await current.promise;
        if (pagesText) pagesText.push(pageData);
      }

      if (cancelled || generation !== _searchGeneration) return;

      // Annotaties worden per pagina op aanvraag geladen; zonder deze stap
      // mist de zoektocht de annotaties van nog niet bezochte pagina's.
      if (bronnen.annotaties) {
        try {
          const { ensureAnnotationsForPage } = await import('../pdf/loader.js');
          await ensureAnnotationsForPage(pageNum, doc);
        } catch (e) {
          console.warn('[zoeken] annotaties van pagina', pageNum, 'niet geladen:', e);
        }
        if (cancelled || generation !== _searchGeneration) return;
      }

      const pageResults = zoekPaginaAlleBronnen(pageData, pattern, query, doc, bronnen);
      for (const r of pageResults) {
        r.index = allResults.length;
        allResults.push(r);
      }

      searchedCount++;
      onProgress(allResults, searchedCount, totalPages, false);

      if (searchedCount % 5 === 0) {
        await new Promise(r => setTimeout(r, 0));
      }
    }

    if (cancelled || generation !== _searchGeneration) return;

    // Not for a document that closed while this search ran.
    if (!cachedText && pagesText && docId && !hasTextEdits && documentStillOpen(docId, pdfDoc)) {
      pagesText.sort((a, b) => a.pageNum - b.pageNum);
      textCache.set(docId, { pdfDoc, pages: pagesText });
    }

    allResults.sort(compareResultsVisually);
    allResults.forEach((r, i) => r.index = i);

    onProgress(allResults, totalPages, totalPages, true);
  })();

  return () => { cancelled = true; };
}

/**
 * Execute a search with the current query and options (legacy sync API)
 */
export async function executeSearch() {
  const { query, matchCase, wholeWord } = state.search;

  if (!query) {
    state.search.results = [];
    state.search.totalMatches = 0;
    state.search.currentIndex = -1;
    return;
  }

  const results = await performSearch(query, { matchCase, wholeWord });

  state.search.results = results;
  state.search.totalMatches = results.length;

  if (results.length > 0) {
    const doc = getActiveDocument();
    const currentPage = doc ? doc.currentPage : 1;
    let firstIndex = results.findIndex(r => r.pageNum >= currentPage);
    if (firstIndex === -1) firstIndex = 0;
    state.search.currentIndex = firstIndex;
  } else {
    state.search.currentIndex = -1;
  }
}

export function findNext() {
  const { results, currentIndex } = state.search;
  if (results.length === 0) return null;
  let nextIndex = currentIndex + 1;
  if (nextIndex >= results.length) nextIndex = 0;
  state.search.currentIndex = nextIndex;
  return results[nextIndex];
}

export function findPrevious() {
  const { results, currentIndex } = state.search;
  if (results.length === 0) return null;
  let prevIndex = currentIndex - 1;
  if (prevIndex < 0) prevIndex = results.length - 1;
  state.search.currentIndex = prevIndex;
  return results[prevIndex];
}

export function getCurrentResult() {
  const { results, currentIndex } = state.search;
  if (currentIndex >= 0 && currentIndex < results.length) {
    return results[currentIndex];
  }
  return null;
}

export function getResultsForPage(pageNum) {
  return state.search.results.filter(r => r.pageNum === pageNum);
}

export function clearSearch() {
  state.search.query = '';
  state.search.results = [];
  state.search.totalMatches = 0;
  state.search.currentIndex = -1;
}

export function didSearchWrap(direction) {
  const { results, currentIndex } = state.search;
  if (results.length === 0) return false;
  if (direction === 'next') return currentIndex === 0;
  return currentIndex === results.length - 1;
}

// ==================== Replace helpers ====================

function findAnnotationForMatch(doc, result) {
  // Annotatietreffers dragen hun eigen id; de tekstzoektocht valt terug op de
  // eerste annotatie op die pagina met dezelfde tekst.
  if (result.annotationId) {
    return doc.annotations.find(a => a.id === result.annotationId) || null;
  }
  return doc.annotations.find(a => {
    if (!a.text || a.page !== result.pageNum) return false;
    return a.text.includes(result.matchText);
  }) || null;
}

function findTextEditForMatch(doc, result) {
  if (!doc.textEdits) return null;
  return doc.textEdits.find(e => {
    if (e.page !== result.pageNum) return false;
    return (e.newText || '').includes(result.matchText);
  }) || null;
}

function replaceInAnnotation(doc, result, replaceText) {
  const ann = findAnnotationForMatch(doc, result);
  if (!ann || !ann.text) return null;

  const oldText = ann.text;
  const matchText = result.matchText;
  const searchQuery = state.search.matchCase ? matchText : matchText.toLowerCase();
  const annText = state.search.matchCase ? ann.text : ann.text.toLowerCase();

  const idx = annText.indexOf(searchQuery);
  if (idx === -1) return null;

  ann.text = ann.text.substring(0, idx) + replaceText + ann.text.substring(idx + matchText.length);
  ann.modifiedAt = new Date().toISOString();

  return { type: 'annotation', id: ann.id, oldText, newText: ann.text };
}

function replaceInTextEdit(doc, result, replaceText) {
  if (!doc.textEdits) return null;
  const edit = findTextEditForMatch(doc, result);
  if (!edit || !edit.newText) return null;

  const oldText = edit.newText;
  const matchText = result.matchText;
  const searchQuery = state.search.matchCase ? matchText : matchText.toLowerCase();
  const editText = state.search.matchCase ? edit.newText : edit.newText.toLowerCase();

  const idx = editText.indexOf(searchQuery);
  if (idx === -1) return null;

  edit.newText = edit.newText.substring(0, idx) + replaceText + edit.newText.substring(idx + matchText.length);

  return { type: 'textEdit', id: edit.id, oldText, newText: edit.newText };
}

/**
 * Replace a match in base PDF content.
 *
 * Strategy: find the DOM span via dataset.itemIndex, read all PDF metadata
 * from span data attributes, and create a text edit that covers exactly
 * the span's area with the replaced text.
 */
/**
 * Replace text directly in the PDF content stream using pdf-lib.
 * This modifies the actual PDF data — no overlays, no white rectangles.
 */
let _replacing = false;

async function replaceInPdfContent(doc, result, replaceText) {
  if (_replacing) return null;
  _replacing = true;
  try {
    if (!doc.filePath) return null;

    const loaderMod = await import('../pdf/loader.js');
    const pdfBytes = await loaderMod.getPdfBytes(doc.filePath);
    if (!pdfBytes) return null;

    const pdfLib = await import('pdf-lib');
    const pdfLibDoc = await pdfLib.PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const matchText = result.matchText;
    let replaced = false;

    for (const [ref, obj] of pdfLibDoc.context.enumerateIndirectObjects()) {
      if (replaced) break;
      if (!(obj instanceof pdfLib.PDFRawStream)) continue;

      try {
        const sub = obj.dict?.get(pdfLib.PDFName.of('Subtype'));
        if (sub === pdfLib.PDFName.of('Image')) continue;
      } catch (_) { continue; }

      try {
        const decoded = pdfLib.decodePDFRawStream(obj).decode();
        const content = pdfLib.arrayAsString(decoded);

        if (content.includes(matchText)) {
          const newContent = content.replace(matchText, replaceText);
          if (newContent !== content) {
            const newStream = pdfLibDoc.context.flateStream(newContent);
            pdfLibDoc.context.assign(ref, newStream);
            replaced = true;
          }
        }
      } catch (_) {}
    }

    if (!replaced) return null;

    const newBytes = await pdfLibDoc.save();
    const newBytesArr = new Uint8Array(newBytes);
    loaderMod.setCachedPdfBytes(doc.filePath, newBytesArr);

    // Reload pdf.js document
    loaderMod.forgetPdfRangeSource(doc);
    const pdfjsLib = await import('pdfjs-dist');
    doc.pdfDoc = await pdfjsLib.getDocument({
      data: newBytesArr.slice(),
      cMapUrl: '/pdfjs/web/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/web/standard_fonts/',
    wasmUrl: '/pdfjs/web/wasm/',
      isEvalSupported: false,
      verbosity: 0,
    }).promise;
    const { forgetPdfLibReads } = await import('../pdf/pdf-lib-session.js');
    forgetPdfLibReads(doc);
    doc.modified = true;

    return { type: 'pdfContent', oldText: matchText, newText: replaceText };
  } catch (err) {
    console.error('[replaceInPdfContent]', err);
    return null;
  } finally {
    _replacing = false;
  }
}

function replaceAllInAnnotationText(doc, ann, matches, replaceText) {
  const oldText = ann.text;
  if (!oldText) return 0;

  const pattern = buildPattern(state.search.query, state.search.matchCase, state.search.wholeWord);
  ann.text = oldText.replace(pattern, replaceText);
  ann.modifiedAt = new Date().toISOString();

  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(oldText) !== null) count++;

  return count;
}

function replaceAllInTextEditText(doc, edit, matches, replaceText) {
  const oldText = edit.newText;
  if (!oldText) return 0;

  const pattern = buildPattern(state.search.query, state.search.matchCase, state.search.wholeWord);
  edit.newText = oldText.replace(pattern, replaceText);

  pattern.lastIndex = 0;
  let count = 0;
  while (pattern.exec(oldText) !== null) count++;

  return count;
}

// ==================== Replace exports ====================

/**
 * Replace the current search match.
 */
export async function replaceCurrentMatch(replaceText) {
  const result = getCurrentResult();
  if (!result) return null;

  const doc = getActiveDocument();
  if (!doc) return null;

  // Try annotation text first
  const replaced = replaceInAnnotation(doc, result, replaceText);
  if (replaced) return replaced;

  // Try existing text edits
  const replacedEdit = replaceInTextEdit(doc, result, replaceText);
  if (replacedEdit) return replacedEdit;

  // Base PDF content — create text edit via text-edit-tool infrastructure
  const replacedPdf = await replaceInPdfContent(doc, result, replaceText);
  if (replacedPdf) return replacedPdf;

  return null;
}

/**
 * Replace all search matches.
 */
export async function replaceAllMatches(replaceText) {
  const doc = getActiveDocument();
  if (!doc) return 0;

  const results = [...state.search.results];
  let count = 0;

  const annReplacements = new Map();
  const editReplacements = new Map();
  const pdfContentResults = [];

  for (const result of results) {
    const ann = findAnnotationForMatch(doc, result);
    if (ann) {
      if (!annReplacements.has(ann.id)) annReplacements.set(ann.id, []);
      annReplacements.get(ann.id).push(result);
      continue;
    }

    const edit = findTextEditForMatch(doc, result);
    if (edit) {
      if (!editReplacements.has(edit.id)) editReplacements.set(edit.id, []);
      editReplacements.get(edit.id).push(result);
      continue;
    }

    pdfContentResults.push(result);
  }

  for (const [annId, matches] of annReplacements) {
    const ann = doc.annotations.find(a => a.id === annId);
    if (!ann || !ann.text) continue;
    count += replaceAllInAnnotationText(doc, ann, matches, replaceText);
  }

  for (const [editId, matches] of editReplacements) {
    const edit = doc.textEdits?.find(e => e.id === editId);
    if (!edit) continue;
    count += replaceAllInTextEditText(doc, edit, matches, replaceText);
  }

  // PDF content — process each match individually via text-edit-tool
  for (const result of pdfContentResults) {
    const replaced = await replaceInPdfContent(doc, result, replaceText);
    if (replaced) count++;
  }

  return count;
}
