/**
 * Find Controller - Core search logic for PDF text search.
 * Supports searching many pages at once with progress and cancellation
 * and accurate text replacement via the text-edit-tool infrastructure.
 */

import { unwrap } from 'solid-js/store';
import { state, getActiveDocument } from '../core/state.js';
import { BRON_TEKST, zoekInAnnotaties } from './search-sources.js';
import { documentText, withAddedText } from './page-text.js';

export { clearTextCache, hasCachedText } from './page-text.js';

// Cancellation token for progressive search
let _searchGeneration = 0;

/**
 * A hit in the page text. The text items it covers and the words around it
 * are built when asked for: a common word has thousands of hits, of which a
 * few are ever drawn or listed. (A class, so the store does not wrap it.)
 */
class TextHit {
  constructor(page, startPos, endPos) {
    this.page = page;
    this.pageNum = page.pageNum;
    this.bron = BRON_TEKST;
    this.startPos = startPos;
    this.endPos = endPos;
    const anchor = page.anchor(startPos, endPos);
    // Visual anchor (PDF space, Y-up) of the first item with a place, used to
    // order results top-to-bottom on the page, not in content-stream order.
    this.anchorX = anchor ? anchor[0] : null;
    this.anchorY = anchor ? anchor[1] : null;
    this.index = 0; // its place among all results
  }

  get matchText() { return this.page.text.slice(this.startPos, this.endPos); }
  get items() { return this.page.itemsBetween(this.startPos, this.endPos); }
  get pageView() { return this.page.view; }
  get context() { return this.page.around(this.startPos, this.endPos); }
}

/**
 * Search a single page's text and return matches
 */
function searchPage(page, pattern) {
  const results = [];
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(page.text)) !== null) {
    const end = match.index + match[0].length;
    const i = page.itemAfter(match.index);
    if (i < page.count && page.start[i] < end) results.push(new TextHit(page, match.index, end));
    if (!match[0].length) pattern.lastIndex++;
  }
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
 * `page` null: van de pagina is geen tekst gelezen. De annotatietreffers
 * komen uit doc.annotations; die staan al in het geheugen.
 */
function zoekPagina(pageNum, page, pattern, doc, bronnen) {
  const uit = [];
  if (bronnen.tekst && page) uit.push(...searchPage(withAddedText(page, doc?.textEdits), pattern));
  if (bronnen.annotaties) {
    // The raw array: through the store every element read makes a proxy,
    // and this runs over all markups for every page.
    uit.push(...zoekInAnnotaties(doc?.annotations ? unwrap(doc.annotations) : doc?.annotations, pageNum, pattern, page?.view));
  }
  return uit.sort(compareResultsVisually);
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
    const pages = documentText(doc);
    const pattern = buildPattern(query, matchCase, wholeWord);
    const results = [];
    for (let n = 1; n <= doc.pdfDoc.numPages; n++) {
      // A page that cannot be read does not hide the hits on the others.
      const page = await pages.read(n).catch(() => null);
      results.push(...zoekPagina(n, page, pattern, doc, bronnen));
    }
    results.forEach((r, i) => { r.index = i; });
    return results;
  } finally {
    state.search.isSearching = false;
  }
}

// Pages read at once: the app runs four PDFium workers, and one stays free to
// draw the sheet a hit is on.
const AT_ONCE = 3;
// A page that takes longer than this no longer holds up the others: the next
// one starts, and its hits join when it is done.
const SLOW_PAGE_MS = 2500;
// With nothing but slow pages left and none of them done for this long, the
// search ends without them and names them.
const GIVE_UP_MS = 45_000;
// How often the result list is rebuilt while pages come in.
const PUBLISH_MS = 200;

/**
 * Search the active document, several pages at once, from the page on screen
 * onwards and then from the start of the set. `onProgress(update)` gets:
 *
 *   results   all hits so far, in page order (`index` is the place in it)
 *   first     the hit to go to: the first one from the page on screen on,
 *             given once no page before it can still have one (null until then)
 *   searched, total   pages whose text is done, of how many
 *   markups   null, or { read, total }: markups are read after the text,
 *             page by page, for the pages where they are not in memory yet
 *   unread    [{ page, reason }] pages that could not be searched: 'failed',
 *             or 'empty' (a scan, or lettering drawn as lines)
 *   done
 *
 * Returns a function that cancels the search. Page text read so far is kept.
 */
export function executeProgressiveSearch(onProgress, { slowMs = SLOW_PAGE_MS, giveUpMs = GIVE_UP_MS, publishMs = PUBLISH_MS } = {}) {
  const { query, matchCase, wholeWord } = state.search;
  const doc = getActiveDocument();
  const bronnen = zoekBronnen();
  // Geen enkele bron aangevinkt: niets te zoeken — meteen klaar, geen fout.
  if (!query || !doc?.pdfDoc || (!bronnen.tekst && !bronnen.annotaties)) {
    onProgress({ results: [], first: null, searched: 0, total: 0, markups: null, unread: [], done: true });
    return () => {};
  }

  const generation = ++_searchGeneration;
  const { pdfDoc } = doc;
  const total = pdfDoc.numPages;
  const pattern = buildPattern(query, matchCase, wholeWord);
  const pages = documentText(doc);
  const from = Math.min(Math.max(doc.currentPage || 1, 1), total);
  const order = Array.from({ length: total }, (_, i) => ((from - 1 + i) % total) + 1);
  const abort = new AbortController();
  const live = () => !abort.signal.aborted && generation === _searchGeneration && doc.pdfDoc === pdfDoc;
  const markupsKnown = (n) => !doc._annotationPagesReady || doc._annotationPagesReady.has(n);

  const hits = new Map(); // page -> its hits
  const settled = new Set(); // pages whose text is done, or given up
  const passed = new Set(); // slow pages the first hit no longer waits for
  const unread = new Map();
  const reading = new Set();
  let next = 0; // into `order`
  let front = 0; // every page of `order` before this one is settled or passed
  let first = null;
  let textDone = false;
  let markups = null;
  let finished = false;
  let publishTimer = null;
  let publishCost = 0;
  let idleTimer = null;

  const publish = () => {
    clearTimeout(publishTimer);
    publishTimer = null;
    if (!live()) return;
    const t0 = performance.now();
    const results = [];
    for (let n = 1; n <= total; n++) {
      for (const hit of hits.get(n) || []) {
        hit.index = results.length;
        results.push(hit);
      }
    }
    onProgress({
      results, first, searched: settled.size, total, markups,
      unread: [...unread].map(([page, reason]) => ({ page, reason })).sort((a, b) => a.page - b.page),
      done: finished,
    });
    publishCost = performance.now() - t0;
  };
  // Spaced out further when a common word makes each list a long one.
  const publishSoon = () => { publishTimer ??= setTimeout(publish, Math.max(publishMs, publishCost * 5)); };

  const searchIn = (n) => {
    const found = zoekPagina(n, pages.pages.get(n) || null, pattern, doc, bronnen);
    if (found.length) {
      hits.set(n, found);
      pages.checkView(n);
    } else hits.delete(n);
  };

  const findFirst = () => {
    if (first) return false;
    for (; front < order.length; front++) {
      const n = order[front];
      if (hits.has(n)) { [first] = hits.get(n); return true; }
      if (!settled.has(n) && !passed.has(n)) return false;
    }
    // Everything before was empty: a slow page's hit is then the first.
    for (const n of order) if (hits.has(n)) { [first] = hits.get(n); return true; }
    return false;
  };

  const settle = (n, reason) => {
    if (settled.has(n)) return;
    settled.add(n);
    if (reason) unread.set(n, reason); else unread.delete(n);
    searchIn(n);
    // A slow page the first hit did not wait for, with nothing found since.
    if (!first && passed.has(n) && hits.has(n)) { [first] = hits.get(n); publish(); return; }
    // The first hit is shown at once; the rest of the list follows.
    if (findFirst()) publish(); else publishSoon();
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(idleTimer);
    publish();
  };

  const readMarkups = async () => {
    const waiting = new Set(order.filter((n) => !markupsKnown(n)));
    if (!waiting.size) return;
    const all = waiting.size;
    markups = { read: 0, total: all };
    publishSoon();
    const sweep = () => {
      if (!live()) return;
      for (const n of [...waiting]) {
        if (!markupsKnown(n)) continue;
        waiting.delete(n);
        searchIn(n);
      }
      markups = { read: all - waiting.size, total: all };
      findFirst();
      publishSoon();
    };
    const { ensureAllAnnotations, ensureAnnotationsForPage } = await import('../pdf/loader.js');
    if (!live()) return;
    try {
      await ensureAllAnnotations(doc, { signal: abort.signal, onProgress: sweep });
      sweep();
    } catch (e) {
      console.warn('[find] markups:', e?.message || e);
    }
    // One sheet whose markups cannot be read stops the read above.
    for (const n of [...waiting]) {
      if (!live()) return;
      try {
        await ensureAnnotationsForPage(n, doc);
      } catch (e) {
        console.warn(`[find] markups of page ${n}:`, e?.message || e);
      }
      if (live()) { waiting.delete(n); searchIn(n); markups = { read: all - waiting.size, total: all }; publishSoon(); }
    }
    findFirst();
  };

  const afterText = () => {
    if (textDone) return;
    textDone = true;
    clearTimeout(idleTimer);
    void (async () => {
      if (bronnen.annotaties) await readMarkups();
      if (live()) finish();
    })();
  };

  // No page came in for a while and none is left to start: the rest hangs.
  const watch = () => {
    clearTimeout(idleTimer);
    if (textDone || next < order.length) return;
    idleTimer = setTimeout(() => {
      if (!live()) return;
      for (const n of [...reading]) settle(n, 'failed');
      afterText();
    }, giveUpMs);
  };

  const readOne = (n) => {
    reading.add(n);
    let holding = true; // it takes one of the AT_ONCE places
    const release = () => { if (holding) { holding = false; places++; } };
    const slow = setTimeout(() => {
      if (!live()) return;
      passed.add(n);
      release();
      if (findFirst()) publish();
      fill();
    }, slowMs);
    const end = (reason) => {
      clearTimeout(slow);
      reading.delete(n);
      if (!live()) return;
      settle(n, reason);
      release();
      fill();
    };
    pages.read(n).then(
      (page) => end(/\S/.test(page.text) ? null : 'empty'),
      (e) => { console.warn(`[find] page ${n}:`, e?.message || e); end('failed'); },
    );
  };

  let places = AT_ONCE;
  function fill() {
    if (textDone) return;
    while (places > 0 && next < order.length) { places--; readOne(order[next++]); }
    watch();
    if (next >= order.length && !reading.size) afterText();
  }

  void (async () => {
    // Pages read before answer at once, without a wait per page.
    if (!bronnen.tekst) {
      for (const n of order) settled.add(n);
      next = order.length;
      for (const n of order) if (markupsKnown(n)) searchIn(n);
      findFirst();
    } else {
      let t = performance.now();
      while (next < order.length && pages.pages.has(order[next])) {
        const n = order[next++];
        settle(n, /\S/.test(pages.pages.get(n).text) ? null : 'empty');
        if (performance.now() - t > 30) {
          await new Promise((r) => setTimeout(r, 0));
          if (!live()) return;
          t = performance.now();
        }
      }
    }
    fill();
  })();

  return () => {
    abort.abort();
    clearTimeout(publishTimer);
    clearTimeout(idleTimer);
  };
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

export function clearSearch() {
  state.search.query = '';
  state.search.results = [];
  state.search.totalMatches = 0;
  state.search.currentIndex = -1;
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
