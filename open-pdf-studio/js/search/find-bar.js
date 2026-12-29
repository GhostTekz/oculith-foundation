/**
 * Find Bar - UI component for PDF text search
 */

import { createRoot, createEffect, on } from 'solid-js';
import { state, getActiveDocument } from '../core/state.js';
import { unwrap } from 'solid-js/store';
import { executeProgressiveSearch, findNext, findPrevious, getCurrentResult, clearSearch } from './find-controller.js';
import { renderPage, renderContinuous, goToPage } from '../pdf/renderer.js';
import { resultHighlightBoxes, boxToLayerPercent, freeArea } from './match-rect.js';
import { groepeerPerPagina, BRON_ANNOTATIE } from './search-sources.js';
import { annotationBounds } from '../annotations/spatial-index.js';
import { stopAlleWielScrollers } from '../pdf/wiel-scroll.js';
import {
  setFindBarResultGroups as setResultGroups,
  setFindBarCurrentResultPage as setCurrentResultPage,
  setFindBarSourcesOff as setSourcesOff,
  setFindBarProgress as setProgress,
  setFindBarCurrentResult as setCurrentResult,
  setFindBarListSize as setListSize,
  setFindBarSearchInText as setSearchInText,
  setFindBarSearchInAnnotations as setSearchInAnnotations,
} from '../bridge.js';
import {
  setFindBarVisible as setVisible, setFindBarFocusRequest as setFocusRequest, setFindBarResultsText as setResultsText,
  setFindBarMessageText as setMessageText, setFindBarNotFound as setNotFound,
  setFindBarNavDisabled as setNavDisabled,
  setFindBarSearching as setSearching,
} from '../bridge.js';

// Debounce timer for search input
let searchDebounceTimer = null;

// Cancel function for the current progressive search
let cancelProgressiveSearch = null;
// Whether the results are of every page, or of a search that was cut off.
let searchComplete = true;

function stopSearch() {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = null;
  cancelProgressiveSearch?.();
  cancelProgressiveSearch = null;
  setSearching(false);
}

// This module owns the single find bar. Save completed results by document
// identity and cancel both the pending keystroke and incremental reader.
// A closed tab releases its results even if another file has the same name.
const searches = new WeakMap();
let lastProgress = null;
createRoot(() => createEffect(on(getActiveDocument, (doc, previous) => {
  const s = state.search;
  if (previous) searches.set(previous, {
    query: s.query, replaceQuery: s.replaceQuery, results: s.results,
    currentIndex: s.currentIndex, totalMatches: s.totalMatches,
    progress: lastProgress, complete: searchComplete,
  });
  stopSearch();
  clearHighlights();
  const { progress = null, complete = true, ...saved } = searches.get(doc)
    || { query: '', replaceQuery: '', results: [], currentIndex: -1, totalMatches: 0 };
  Object.assign(s, saved);
  lastProgress = progress;
  searchComplete = complete;
  setProgress(progress);
  updateUI();
  // Its search was cut off when another drawing came to the front: go on (the
  // pages read before are kept), without leaving the page on screen.
  if (doc && s.isOpen && s.query && !complete) executeSearchAndUpdate({ jump: false });
}, { defer: true })));

/**
 * Initialize the find bar (no-op, retained for backward compatibility).
 * Event binding is now handled by the Solid.js FindBar component.
 */
export function initFindBar() {
  // No-op: DOM caching and event binding moved to FindBar.jsx
}

/**
 * Open the find bar
 */
export function openFindBar() {
  setVisible(true);
  // Ctrl+F on an open bar takes the keyboard back to the field as well.
  setFocusRequest((n) => n + 1);
  state.search.isOpen = true;

  // If there's existing search text, re-run search
  if (state.search.query) {
    executeSearchAndUpdate();
  }
}

/**
 * Close the find bar
 */
export function closeFindBar() {
  setVisible(false);
  state.search.isOpen = false;

  // Cancel any in-progress search
  stopSearch();

  // Clear highlights but keep search state
  navigation++;
  clearHighlights();
}

/**
 * Toggle the find bar
 */
export function toggleFindBar() {
  if (state.search.isOpen) {
    closeFindBar();
  } else {
    openFindBar();
  }
}

/**
 * Handle search input (called from component)
 * @param {string} value - The current input value
 */
export function handleSearchInput(value) {
  const query = value;
  state.search.query = query;

  stopSearch();

  if (!query) {
    clearSearch();
    showProgress(null);
    updateUI();
    clearHighlights();
    return;
  }

  searchComplete = false;
  searchDebounceTimer = setTimeout(() => {
    executeSearchAndUpdate();
  }, 300);
}

/**
 * Handle find next button click
 */
export async function onFindNext() {
  await step(findNext);
}

// Next or previous hit. New text in the field that is not searched yet is
// searched first; while a search has no hit yet it just goes on.
async function step(move) {
  if (searchDebounceTimer) {
    executeSearchAndUpdate();
    return;
  }
  if (state.search.results.length === 0) {
    if (state.search.query && !cancelProgressiveSearch) executeSearchAndUpdate();
    return;
  }
  const result = move();
  if (result) await showResult(result);
}

/**
 * Handle find previous button click
 */
export async function onFindPrevious() {
  await step(findPrevious);
}

/**
 * Handle options change (match case, whole word)
 * @param {{ matchCase: boolean, wholeWord: boolean }} options
 */
export function onOptionsChange(options) {
  state.search.matchCase = options.matchCase;
  state.search.wholeWord = options.wholeWord;

  // Cancel any in-progress search
  stopSearch();

  if (state.search.query) {
    // Reset results before re-searching
    state.search.results = [];
    state.search.totalMatches = 0;
    state.search.currentIndex = -1;
    executeSearchAndUpdate();
  }
}

/**
 * Handle highlight all checkbox change
 * @param {boolean} highlightAll
 */
export function onHighlightChange(highlightAll) {
  state.search.highlightAll = highlightAll;
  highlightResults();
}

/**
 * Zoekbronnen aan/uit (tekst en annotaties). De keuze blijft bewaard in de
 * voorkeuren, zodat hij een herstart overleeft.
 */
export function onSourcesChange({ tekst, annotaties }) {
  state.search.sources = { tekst: !!tekst, annotaties: !!annotaties };
  setSearchInText(!!tekst);
  setSearchInAnnotations(!!annotaties);
  state.preferences.searchInText = !!tekst;
  state.preferences.searchInAnnotations = !!annotaties;
  import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});

  stopSearch();
  state.search.results = [];
  state.search.totalMatches = 0;
  state.search.currentIndex = -1;
  clearHighlights();
  if (state.search.query) {
    executeSearchAndUpdate();
  } else {
    updateUI();
  }
}

/** Zet de opgeslagen bronkeuze terug bij het opstarten. */
export function applySourcePreferences() {
  const tekst = state.preferences.searchInText !== false;
  const annotaties = state.preferences.searchInAnnotations !== false;
  state.search.sources = { tekst, annotaties };
  setSearchInText(tekst);
  setSearchInAnnotations(annotaties);
  const { searchListWidth: width, searchListHeight: height } = state.preferences;
  setListSize(width > 0 && height > 0 ? { width, height } : null);
}

/**
 * Go to one hit of the list (a click on its row).
 */
export async function goToResult(result) {
  const results = unwrap(state.search.results);
  const wanted = unwrap(result);
  // A row drawn just before the page's hits were made anew names the same hit.
  const hit = results[wanted?.index] === wanted ? wanted : results.find((r) => sameHit(r, wanted));
  if (!hit) return;
  state.search.currentIndex = hit.index;
  await showResult(hit);
}

/** Go to a page from the list of pages that could not be searched. */
export async function goToUnreadPage(page) {
  navigation++;
  await goToPage(page, { instant: true });
}

/** Remember the size the user dragged the list to (CSS px). */
export function saveListSize({ width, height }) {
  setListSize({ width, height });
  state.preferences.searchListWidth = Math.round(width);
  state.preferences.searchListHeight = Math.round(height);
  import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
}

/** Show how far the search is under the search field. */
function showProgress(progress) {
  lastProgress = progress;
  setProgress(progress);
}

/**
 * Execute search and update UI progressively. `jump` false: the page on
 * screen stays (a search that goes on after a change of drawing).
 */
function executeSearchAndUpdate({ jump = true } = {}) {
  stopSearch();

  const query = state.search.query;
  if (!query) return;

  // The hit the user was on, for a search that goes on.
  const kept = jump ? null : getCurrentResult();
  state.search.results = [];
  state.search.totalMatches = 0;
  state.search.currentIndex = -1;

  // Geen bron aangevinkt: geen zoekopdracht, wel een duidelijke toestand.
  const bronnen = state.search.sources;
  if (bronnen && !bronnen.tekst && !bronnen.annotaties) {
    showProgress(null);
    clearHighlights();
    updateUI();
    return;
  }

  searchComplete = false;
  setSearching(true);
  setMessageText('');
  setNotFound(false);
  setNavDisabled(true);
  clearHighlights();

  let current = null; // the hit the search stands on; its index moves as pages come in
  let shown = 0; // hits on the page on screen that are marked
  let ended = false;

  const cancel = executeProgressiveSearch(({ results, first, searched, total, markups, unread, done }) => {
    // The user may have stepped or clicked to another hit meanwhile.
    const chosen = unwrap(getCurrentResult());
    const started = !current && !!first;
    if (chosen) current = chosen;
    else if (first) current = (kept && results.find((r) => sameHit(r, kept))) || first;
    // Markups that came in make a page's hits anew.
    if (current && results[current.index] !== current) current = results.find((r) => sameHit(r, current)) || results[0] || null;

    state.search.results = results;
    state.search.totalMatches = results.length;
    state.search.currentIndex = current ? current.index : -1;
    showProgress({ searched, total, markups, unread, done });
    if (done) {
      ended = true;
      searchComplete = true;
      cancelProgressiveSearch = null;
      setSearching(false);
    }
    updateUI();

    const page = getActiveDocument()?.currentPage || 1;
    const here = results.reduce((n, r) => n + (r.pageNum === page ? 1 : 0), 0);
    if (started && jump) showResult(current);
    else if (here !== shown || done) highlightResults();
    shown = here;
  });
  if (!ended) cancelProgressiveSearch = cancel;
}

const sameHit = (a, b) => a.pageNum === b.pageNum && a.bron === b.bron && a.startPos === b.startPos && a.annotationId === b.annotationId;

// Counts the moves to a hit or page: a later one takes over from one that is
// still waiting for its page.
let navigation = 0;
// A dense sheet takes a moment to draw; its marks are placed after that.
const MARK_WAIT_MS = 8000;
// A sheet just turned to can still be placed and sized after its marks are
// there: the hit is looked at again until it stays in view.
const SETTLE_MS = 1500;

/** Go to a hit: its page, its mark in view, and its row in the list. */
async function showResult(result) {
  const mine = ++navigation;
  const doc = getActiveDocument();
  updateUI();
  if (doc && result.pageNum !== doc.currentPage) {
    clearHighlights();
    // At once: a hit can be hundreds of sheets on.
    await goToPage(result.pageNum, { instant: true });
  }
  // A wheel turn or a press on the drawing ends it: the view is the user's.
  const release = () => { if (mine === navigation) navigation++; };
  window.addEventListener('wheel', release, { capture: true, passive: true });
  window.addEventListener('pointerdown', release, true);
  try {
    let until = performance.now() + MARK_WAIT_MS;
    let seen = 0; // looks in a row at which the mark was in view
    let found = false;
    highlightResults();
    while (mine === navigation && getActiveDocument() === doc && performance.now() < until && seen < 3) {
      const at = bringMatchIntoView();
      if (at === null) highlightResults();
      else if (!found) {
        found = true;
        until = performance.now() + SETTLE_MS;
      }
      seen = at === 'in-view' ? seen + 1 : 0;
      await new Promise((r) => setTimeout(r, 60));
    }
  } finally {
    window.removeEventListener('wheel', release, true);
    window.removeEventListener('pointerdown', release, true);
  }
}

/**
 * Bring the mark of the current hit into view, clear of the find bar.
 * @returns {'in-view'|'moved'|null} null when the mark is not on the page yet
 */
function bringMatchIntoView() {
  const el = document.querySelector('.search-highlight.current');
  if (!el) return null;
  const hr = el.getBoundingClientRect();
  if (!(hr.width > 0 && hr.height > 0)) return null;
  // Een lopende wieluitloop zou de sprong naar de treffer afbreken (#522).
  stopAlleWielScrollers();
  return panViewportToElement(hr) ?? scrollContainerToElement(el, hr);
}

/** The open bar with its list, on screen; null when it is closed. */
const barRect = () => document.querySelector('.find-bar.visible')?.getBoundingClientRect() || null;

const inside = (r, free, margin = 12) => r.left >= free.left + margin && r.right <= free.right - margin
  && r.top >= free.top + margin && r.bottom <= free.bottom - margin;

/** Continuous view: scroll the hit to the middle of what the list leaves free. */
function scrollContainerToElement(el, hr) {
  const box = document.getElementById('pdf-container');
  if (!box?.contains(el)) {
    el.scrollIntoView({ block: 'center', inline: 'center' });
    return 'in-view';
  }
  const area = box.getBoundingClientRect();
  const bar = barRect();
  let free = freeArea(area, bar);
  // Pages that fit the width cannot move sideways: a hit in the bar's columns
  // goes under the bar.
  if (bar && box.scrollWidth <= box.clientWidth) {
    free = hr.right > bar.left && hr.left < bar.right && bar.bottom < area.bottom
      ? { left: area.left, right: area.right, top: bar.bottom, bottom: area.bottom }
      : area;
  }
  if (inside(hr, free)) return 'in-view';
  box.scrollBy({
    left: (hr.left + hr.right) / 2 - (free.left + free.right) / 2,
    top: (hr.top + hr.bottom) / 2 - (free.top + free.bottom) / 2,
  });
  return 'moved';
}

/**
 * Enkele pagina: de pagina hangt in de viewport (canvas + eigen verschuiving),
 * niet in een scrollbare container — scrollIntoView doet daar niets. Ligt de
 * treffer buiten beeld of onder de zoekbalk, dan schuift de viewport hem naar
 * het midden van het vrije deel.
 * @returns {'in-view'|'moved'|null} null als de viewport de pagina niet toont
 */
function panViewportToElement(hr) {
  const vp = window.__pdfViewport;
  const canvas = document.getElementById('pdf-canvas');
  if (!vp || !vp.active || !canvas) return null;
  const cr = canvas.getBoundingClientRect();
  if (!(cr.width > 0 && cr.height > 0)) return null;
  const free = freeArea(cr, barRect());
  if (inside(hr, free)) return 'in-view';
  vp.offsetX += (free.left + free.right) / 2 - (hr.left + hr.right) / 2;
  vp.offsetY += (free.top + free.bottom) / 2 - (hr.top + hr.bottom) / 2;
  vp.dirty = true;
  return 'moved';
}

/**
 * Update the find bar UI via store signals
 */
function updateUI() {
  const { results, currentIndex, totalMatches, query } = state.search;
  publiceerResultatenlijst();
  const bronnenUit = state.search.sources
    && !state.search.sources.tekst && !state.search.sources.annotaties;
  setSourcesOff(!!bronnenUit);
  if (bronnenUit) {
    setResultsText('');
    setMessageText('');
    setNotFound(false);
    setNavDisabled(true);
    return;
  }

  // Update results count
  if (totalMatches > 0) {
    // "+": more may come, the search is still going.
    setResultsText(`${currentIndex + 1} of ${totalMatches}${searchComplete ? '' : '+'}`);
  } else if (query && !searchComplete) {
    setResultsText('');
  } else if (query) {
    setResultsText('No results');
  } else {
    setResultsText('');
  }

  // Not found is said only once every page was searched.
  const notFound = !!query && totalMatches === 0 && searchComplete;
  setMessageText(notFound ? 'Phrase not found' : '');
  setNotFound(notFound);

  // Update nav button disabled state
  setNavDisabled(totalMatches === 0);
}

/**
 * Highlight search results on the current page
 */
export function highlightResults() {
  // Clear existing highlights first
  clearHighlights();

  if (!state.search.highlightAll || state.search.results.length === 0) {
    // Still highlight current match even if highlightAll is off
    const currentResult = getCurrentResult();
    if (currentResult && currentResult.pageNum === (getActiveDocument()?.currentPage || 1)) {
      highlightMatch(currentResult, true);
    }
    return;
  }

  // Only pages with a text layer can show a mark: the sheet on screen, or
  // in continuous mode the ones near it.
  const doc = getActiveDocument();
  const pages = doc?.viewMode === 'continuous'
    ? new Set([...document.querySelectorAll('.page-wrapper .textLayer')].map((el) => Number(el.closest('.page-wrapper').dataset.page)))
    : new Set([doc?.currentPage || 1]);
  const currentResult = getCurrentResult();
  for (const result of unwrap(state.search.results)) {
    if (pages.has(result.pageNum)) highlightMatch(result, currentResult?.index === result.index);
  }
}

/**
 * Highlight search results on a page.
 *
 * Highlights are positioned from the matched items' own PDF-space geometry
 * (transform/width captured at text extraction), NOT from measuring DOM
 * spans: the text-layer builders (PDF.js layer on a single page, stock
 * PDF.js TextLayer in continuous mode, Rust-extracted spans in vector mode)
 * produce different span structures.
 *
 * All of those layers are laid out in the unrotated page box (origin at the
 * box's top-left, Y down) and apply rotation + zoom themselves. The rects are
 * therefore set in PERCENT of that box (see match-rect.js), like PDF.js does
 * for its spans: no layer scale or layer height is read. Those values were
 * unreliable right after a (re)build — the scale came from an ancestor and
 * the height from the container until the viewport sync ran — which put the
 * highlights at the wrong spot and size.
 */
function highlightMatch(result, isCurrent) {
  if (!result) return;
  const view = result.pageView;
  if (!view) return;

  const pageNum = result.pageNum;
  const doc = getActiveDocument();
  const textLayer = tekstlaagVanPagina(pageNum, doc);
  if (!textLayer) return;

  // Annotatietreffer: een kader om de annotatie zelf; de tekst ervan staat
  // niet in de tekstlaag, dus er is geen letterpositie om op te mikken.
  if (result.bron === BRON_ANNOTATIE) {
    const ann = doc?.annotations?.find(a => a.id === result.annotationId);
    const doos = ann ? annotationBounds(ann) : null;
    if (!doos) return;
    const el = maakMarkering(result, isCurrent);
    el.classList.add('search-highlight-annotation');
    const W = view[2] - view[0];
    const H = view[3] - view[1];
    el.style.left = (100 * doos.x) / W + '%';
    el.style.top = (100 * doos.y) / H + '%';
    el.style.width = (100 * doos.width) / W + '%';
    el.style.height = (100 * doos.height) / H + '%';
    el.style.transformOrigin = '0 0';
    el.style.transform = 'none';
    textLayer.appendChild(el);
    return;
  }

  if (!result.items || result.items.length === 0) return;

  for (const box of resultHighlightBoxes(result, view, textMeasurer)) {
    const pct = boxToLayerPercent(box, view);

    const highlight = maakMarkering(result, isCurrent);
    highlight.style.left = pct.left + '%';
    highlight.style.top = pct.top + '%';
    highlight.style.width = pct.width + '%';
    highlight.style.height = pct.height + '%';
    // Inline transform: the layer's generic span rule would otherwise apply
    // its scale/rotate variables to this div as well.
    highlight.style.transformOrigin = '0 0';
    highlight.style.transform = pct.angle ? `rotate(${pct.angle}rad)` : 'none';
    textLayer.appendChild(highlight);
  }
}

/** De tekstlaag van een pagina in de huidige weergave. */
function tekstlaagVanPagina(pageNum, doc) {
  if (doc?.viewMode === 'continuous') {
    const wrapper = document.querySelector(`.page-wrapper[data-page="${pageNum}"]`);
    return wrapper?.querySelector('.textLayer') || null;
  }
  if (doc && doc.currentPage !== pageNum) return null;
  // Scoped: the hidden continuous layers stay in the DOM after a view switch.
  return document.querySelector('#canvas-container .textLayer');
}

/** Leeg markeringselement met de juiste klassen. */
function maakMarkering(result, isCurrent) {
  const el = document.createElement('div');
  el.className = 'search-highlight' + (isCurrent ? ' current' : '');
  el.dataset.resultIndex = result.index;
  return el;
}

// Share of a partial match within its run, measured in the run's (generic)
// font family instead of by character count.
let _measureCtx = null;
function textMeasurer(item) {
  if (typeof document === 'undefined') return null;
  if (!_measureCtx) _measureCtx = document.createElement('canvas').getContext('2d');
  if (!_measureCtx) return null;
  const family = item.fontFamily || 'sans-serif';
  return (str) => {
    _measureCtx.font = `100px ${family}`;
    return _measureCtx.measureText(str).width;
  };
}

/**
 * Clear all search highlights
 */
export function clearHighlights() {
  const highlights = document.querySelectorAll('.search-highlight');
  highlights.forEach(h => h.remove());
}

/**
 * Re-highlight after page render.
 * Uses requestAnimationFrame to ensure the text layer is fully laid out
 * before measuring positions, preventing highlights from flashing at
 * wrong positions during zoom.
 */
export function onPageRendered() {
  if (state.search.isOpen && state.search.results.length > 0) {
    requestAnimationFrame(() => {
      highlightResults();
    });
  }
}

// ==================== Replace handlers ====================

export async function onReplace() {
  try {
    const { replaceCurrentMatch, clearTextCache, getCurrentResult } = await import('./find-controller.js');
    const replaceWith = state.search.replaceQuery || '';

    // Ensure we're on the correct page
    const currentResult = getCurrentResult();
    if (currentResult) {
      const doc = getActiveDocument();
      if (doc && currentResult.pageNum !== doc.currentPage) {
        await showResult(currentResult);
      }
    }

    const replaced = await replaceCurrentMatch(replaceWith);
    if (replaced) {
      const { markDocumentModified } = await import('../ui/chrome/tabs.js');
      markDocumentModified();

      const doc = getActiveDocument();
      if (doc) clearTextCache(doc.id);

      if (getActiveDocument()?.viewMode === 'continuous') {
        await renderContinuous();
      } else {
        await renderPage(getActiveDocument()?.currentPage || 1);
      }
      executeSearchAndUpdate();
    }
  } catch (err) {
    console.error('[onReplace]', err);
  }
}

export async function onReplaceAll() {
  const { replaceAllMatches, clearTextCache } = await import('./find-controller.js');
  const replaceWith = state.search.replaceQuery || '';

  const count = await replaceAllMatches(replaceWith);
  if (count > 0) {
    const { markDocumentModified } = await import('../ui/chrome/tabs.js');
    markDocumentModified();

    const doc = getActiveDocument();
    if (doc) clearTextCache(doc.id);

    // Re-render to show the text edits
    if (getActiveDocument()?.viewMode === 'continuous') {
      const { redrawContinuous } = await import('../annotations/rendering.js');
      redrawContinuous();
    } else {
      await renderPage(getActiveDocument()?.currentPage || 1);
    }

    // Re-search
    executeSearchAndUpdate();

    setMessageText(`Replaced ${count} occurrences`);
  } else {
    setMessageText('No replacements made');
  }
}

export function handleReplaceInput(value) {
  state.search.replaceQuery = value;
}

/**
 * De resultatenlijst onder de zoekbalk: treffers per pagina plus de huidige
 * treffer. Wordt ook tijdens de zoektocht bijgewerkt, zodat de lijst meegroeit.
 * A page whose hits did not change keeps its entry: its rows stay in place
 * under the pointer while others come in.
 */
let listed = new Map();
function publiceerResultatenlijst() {
  const results = unwrap(state.search.results);
  const huidig = results[state.search.currentIndex] || null;
  if (results !== listed.results) {
    const groups = groepeerPerPagina(results).map((g) => {
      const known = listed.get(g.pagina);
      return known && known.totaal === g.totaal && known.treffers[0] === g.treffers[0] ? known : g;
    });
    listed = new Map(groups.map((g) => [g.pagina, g]));
    listed.results = results;
    setResultGroups(groups);
  }
  setCurrentResultPage(huidig ? huidig.pageNum : 0);
  setCurrentResult(huidig);
}
