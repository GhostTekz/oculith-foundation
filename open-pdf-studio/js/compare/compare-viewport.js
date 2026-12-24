// Compare viewport orchestration.
// Loads each chosen PDF (re-using cached bytes when available), renders the
// requested page from each into an offscreen canvas at a target scale, and
// either lays them side-by-side or composes them into an overlay.
//
// Public API:
//   renderCompareSideBySide(canvasOld, canvasNew, opts)
//   renderCompareOverlay(canvasOld, canvasNew, opts, canvasHighlights)
//   getDocPageCount(filePath)
//
// Where opts = { oldPath, newPath, oldPage, newPage, scale, offset }

import * as pdfjsLib from 'pdfjs-dist';
import { getCachedPdfBytes, getPdfBytes } from '../pdf/loader.js';
import { drawHighlights } from './overlay-renderer.js';
import { detectChanges } from './change-detector.js';
import { findPageMove } from './auto-align.js';
import {
  compareOldPath, compareNewPath, compareOldPage, compareNewPage, compareOffset,
  compareAutoAlign, comparePairMove, applyPairMove,
  setChanges, setCompareDetecting,
} from './compare-store.js';

// Cap detection resolution to keep CPU bounded on huge pages.
const DETECTION_MAX_DIM = 1600;
// Alignment is entered at the normal compare render scale. Keeping this base
// fixed lets zooming preserve the same position in the drawing and detector.
export const COMPARE_BASE_SCALE = 1.5;
export function scaledCompareOffset(offset = {}, scale = COMPARE_BASE_SCALE) {
  const factor = scale / COMPARE_BASE_SCALE;
  return {
    dx: (offset.dx || 0) * factor,
    dy: (offset.dy || 0) * factor,
    rotation: offset.rotation || 0,
  };
}
let _detectTimer = null;
let _detectSeq = 0;

// Cache of pdfjs documents per filePath used by compare mode only — we don't
// reuse the document loaded by the main viewer because pdf.js transfers the
// underlying buffer; we always slice() bytes from originalBytesCache.
const _docCache = new Map();
const _docSource = new Map(); // path -> bytes used by the visible compare document

// Cache of rasterized ImageData used by change detection. Keyed by
// `${filePath}|${pageNum}|${scale}`. The same OLD rasterization is reused
// across multiple detection passes (only the NEW side changes when the user
// edits offsets, etc.). Capped to a small LRU to bound memory.
const _imageDataCache = new Map();
const _IMG_CACHE_MAX = 6;

// Cache van kant-en-klare detectieresultaten per pagina-paar (LRU). Bladeren
// door een multi-page vergelijking her-diffde voorheen élk bezoek aan een paar
// volledig; met deze cache is terugkeren naar een al bekeken paar direct.
// Sleutel bevat het uitlijnings-offset (en de schaal waarin dat offset is
// uitgedrukt) omdat detectie daarvan afhangt; zonder offset is de schaal
// irrelevant (zoom-only renders slaan detectie sowieso over).
const _changesCache = new Map();
const _CHANGES_CACHE_MAX = 24;
// Automatic alignment per page pair; small records, one per pair looked at.
const _moveCache = new Map();

function _changesCacheKey(opts) {
  const { oldPath, newPath, oldPage, newPage, offset = {}, scale } = opts;
  const dx = offset.dx || 0;
  const dy = offset.dy || 0;
  const rot = offset.rotation || 0;
  const offKey = (dx === 0 && dy === 0 && rot === 0) ? '0' : `${dx},${dy},${rot},${scale || 1.5}`;
  return `${oldPath}|${oldPage}|${newPath}|${newPage}|${offKey}`;
}

function _imgCacheGet(key) {
  if (!_imageDataCache.has(key)) return null;
  // LRU bump
  const v = _imageDataCache.get(key);
  _imageDataCache.delete(key);
  _imageDataCache.set(key, v);
  return v;
}
function _imgCacheSet(key, v) {
  if (_imageDataCache.has(key)) _imageDataCache.delete(key);
  _imageDataCache.set(key, v);
  while (_imageDataCache.size > _IMG_CACHE_MAX) {
    const first = _imageDataCache.keys().next().value;
    _imageDataCache.delete(first);
  }
}

async function _getDoc(filePath) {
  if (_docCache.has(filePath)) return _docCache.get(filePath);
  const bytes = await getPdfBytes(filePath);
  if (!bytes) throw new Error('Compare: no cached bytes for ' + filePath);
  const source = bytes.slice();
  const doc = await pdfjsLib.getDocument({
    data: source.slice(), // pdf.js transfers the buffer — retain the source for plan checks
    cMapUrl: '/pdfjs/web/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/web/standard_fonts/',
    wasmUrl: '/pdfjs/web/wasm/',
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  _docCache.set(filePath, doc);
  _docSource.set(filePath, source);
  return doc;
}

// A plan may only fingerprint the bytes whose pages the reviewer actually saw.
// A same-path Save can replace loader bytes while this pdf.js document remains
// mounted, so compare both cache identity and content before using its source.
export function getCompareDocSourceBytes(filePath) {
  const source = _docSource.get(filePath);
  const current = getCachedPdfBytes(filePath);
  if (!source) throw new Error('Comparison pages are still loading. Try again.');
  if (current?.length !== source.length
      || !current.every((byte, index) => byte === source[index])) {
    throw new Error('Selected PDF contents changed since comparison began. Restart the comparison and confirm page matches again.');
  }
  return source;
}

// Het compare-eigen pdf.js-document voor een pad — ook gebruikt door de
// tekstvergelijking (text-compare.js) zodat die geen tweede kopie laadt.
export function getCompareDoc(filePath) {
  return _getDoc(filePath);
}

export function clearCompareDocCache() {
  for (const d of _docCache.values()) {
    try { d.loadingTask.destroy(); } catch {}
  }
  _docCache.clear();
  _docSource.clear();
  _imageDataCache.clear();
  _changesCache.clear();
  _moveCache.clear();
}

export async function getDocPageCount(filePath) {
  if (!filePath) return 0;
  try {
    const d = await _getDoc(filePath);
    return d.numPages;
  } catch {
    return 0;
  }
}

async function _renderPageToCanvas(filePath, pageNum, scale, targetCanvas, fillWhite = true) {
  const doc = await _getDoc(filePath);
  const page = await doc.getPage(Math.max(1, Math.min(doc.numPages, pageNum)));
  const viewport = page.getViewport({ scale });
  targetCanvas.width = Math.ceil(viewport.width);
  targetCanvas.height = Math.ceil(viewport.height);
  const ctx = targetCanvas.getContext('2d');
  if (fillWhite) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetCanvas.width, targetCanvas.height);
  }
  await page.render({ canvasContext: ctx, viewport, intent: 'display' }).promise;
  return { width: targetCanvas.width, height: targetCanvas.height, viewport };
}

export async function renderCompareSideBySide(canvasOld, canvasNew, opts) {
  const { oldPath, newPath, oldPage, newPage, scale = 1.5, skipDetection = false } = opts;
  await Promise.all([
    _renderPageToCanvas(oldPath, oldPage, scale, canvasOld),
    _renderPageToCanvas(newPath, newPage, scale, canvasNew),
  ]);
  // Change detection is mode-independent: bboxes live in a fixed detection-px
  // space regardless of whether the pages are shown overlaid or side-by-side.
  // Kick it off here too so side-by-side gets the same red/green/yellow diff
  // highlights and the change list. Skipped on zoom-only re-renders.
  if (!skipDetection) scheduleChangeDetection(opts);
  return { width: canvasNew.width, height: canvasNew.height };
}

/**
 * Render the compare overlay.
 *
 * The new page is the base. The earlier page is rendered separately for the
 * reviewer's aligned, adjustable visual layer. Detected differences are
 * painted on an independent highlights canvas.
 *
 * Returns { width, height } of the rendered surface so the caller can size
 * its DOM containers.
 */
export async function renderCompareOverlay(canvasOld, canvasNew, opts, canvasHighlights = null) {
  const { oldPath, oldPage, newPath, newPage, scale = 1.5, skipDetection = false } = opts;

  await Promise.all([
    _renderPageToCanvas(newPath, newPage, scale, canvasNew),
    canvasOld ? _renderPageToCanvas(oldPath, oldPage, scale, canvasOld) : Promise.resolve(),
  ]);

  // Size the highlights canvas to match NEW; the actual rectangles are drawn
  // separately by paintHighlights() once changes are detected.
  if (canvasHighlights) {
    canvasHighlights.width = canvasNew.width;
    canvasHighlights.height = canvasNew.height;
    const ctx = canvasHighlights.getContext('2d');
    ctx.clearRect(0, 0, canvasHighlights.width, canvasHighlights.height);
  }

  // Kick off async, debounced change detection on a separately rasterized copy
  // of both pages. Visual rendering is not blocked. Skipped when the caller
  // knows only zoom (which doesn't affect detection results) has changed.
  if (!skipDetection) scheduleChangeDetection(opts);

  return { width: canvasNew.width, height: canvasNew.height };
}

/**
 * Paint diff highlights onto an overlay canvas. Pure presentation — the change
 * list itself is computed elsewhere (change-detector.js / scheduleChangeDetection).
 *
 * @param {HTMLCanvasElement} canvas
 * @param {Array} changes
 * @param {Object} opts — { ratio, visibleTypes, selected }
 */
export function paintHighlights(canvas, changes, opts) {
  drawHighlights(canvas, changes, opts);
}

/**
 * Off-screen rasterize both pages to plain black-on-white at a bounded
 * resolution and run detectChanges(). Result is pushed into the compare-store.
 * Debounced so rapid zoom/offset changes don't spam the work.
 */
export function scheduleChangeDetection(opts) {
  if (_detectTimer) {
    clearTimeout(_detectTimer);
    _detectTimer = null;
  }
  const seq = ++_detectSeq;
  const key = _changesCacheKey(opts);
  const isCurrentPair = () => {
    const current = compareOffset();
    const scheduled = opts.offset || {};
    return opts.oldPath === compareOldPath() && opts.newPath === compareNewPath()
      && opts.oldPage === compareOldPage() && opts.newPage === compareNewPage()
      && (current.dx || 0) === (scheduled.dx || 0)
      && (current.dy || 0) === (scheduled.dy || 0)
      && (current.rotation || 0) === (scheduled.rotation || 0);
  };
  if (compareAutoAlign() && !comparePairMove()) {
    setCompareDetecting(true);
    _detectTimer = setTimeout(async () => {
      _detectTimer = null;
      let move;
      try {
        move = await findComparePairMove(opts);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn('[compare] automatic alignment failed', err);
        move = _pairMove({ status: 'unsure', dx: 0, dy: 0, agreement: 0 }, 1);
      }
      if (seq !== _detectSeq || !isCurrentPair() || !compareAutoAlign()) return;
      // A new shift draws the pages again, which comes back here with it set.
      if (!applyPairMove(move)) scheduleChangeDetection(opts);
    }, 50);
    return;
  }
  const cached = _changesCache.get(key);
  if (cached && isCurrentPair()) {
    // LRU-bump en direct toepassen — geen debounce nodig voor een cache-hit,
    // zodat bladeren naar een al bekeken paar meteen de juiste lijst toont.
    _changesCache.delete(key);
    _changesCache.set(key, cached);
    setChanges(cached);
    setCompareDetecting(false);
    return;
  }
  setCompareDetecting(true);
  _detectTimer = setTimeout(async () => {
    _detectTimer = null;
    try {
      const result = await detectComparePair(opts);
      // Drop result if a newer detection has been queued.
      if (seq !== _detectSeq || !isCurrentPair()) return;
      setChanges(result);
      setCompareDetecting(false);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[compare] change detection failed', err);
      if (seq === _detectSeq && isCurrentPair()) {
        setChanges([]);
        setCompareDetecting(false);
      }
    }
  }, 200);
}

// Detect a pair without changing the currently displayed comparison. Batch
// review and the live viewport share the same bounded raster and result cache.
export async function detectComparePair(opts) {
  const key = _changesCacheKey(opts);
  if (_changesCache.has(key)) {
    const cached = _changesCache.get(key);
    _changesCache.delete(key);
    _changesCache.set(key, cached);
    return cached;
  }
  const result = await runChangeDetection(opts);
  _changesCache.set(key, result);
  while (_changesCache.size > _CHANGES_CACHE_MAX) {
    _changesCache.delete(_changesCache.keys().next().value);
  }
  return result;
}

async function _rasterizeForDetection(filePath, pageNum, detectScale) {
  const key = `${filePath}|${pageNum}|${detectScale}`;
  const cached = _imgCacheGet(key);
  if (cached) return cached;
  const c = document.createElement('canvas');
  await _renderPageToCanvas(filePath, pageNum, detectScale, c);
  const data = c.getContext('2d').getImageData(0, 0, c.width, c.height);
  const entry = { width: c.width, height: c.height, data };
  _imgCacheSet(key, entry);
  return entry;
}

// Pick a modest scale capped by DETECTION_MAX_DIM so CPU stays bounded.
// Use NEW page's natural size at scale=1 to set the target dimensions.
async function _detectionScale(newPath, newPage) {
  const newDoc = await _getDoc(newPath);
  const np = await newDoc.getPage(Math.max(1, Math.min(newDoc.numPages, newPage)));
  const baseVp = np.getViewport({ scale: 1 });
  return Math.min(1.5, DETECTION_MAX_DIM / Math.max(baseVp.width, baseVp.height));
}

// The shift is kept in the same display pixels as one typed by hand.
function _pairMove(found, detectScale) {
  const display = value => Math.round(value * (COMPARE_BASE_SCALE / detectScale) * 100) / 100 || 0;
  return {
    status: found.status, agreement: found.agreement,
    offset: { dx: display(found.dx), dy: display(found.dy), rotation: 0 },
  };
}

/** How far the old page of a pair has to move to lie on the new one. */
export async function findComparePairMove({ oldPath, newPath, oldPage, newPage }) {
  const key = `${oldPath}|${oldPage}|${newPath}|${newPage}`;
  if (_moveCache.has(key)) return _moveCache.get(key);
  const detectScale = await _detectionScale(newPath, newPage);
  const [oldEntry, newEntry] = await Promise.all([
    _rasterizeForDetection(oldPath, oldPage, detectScale),
    _rasterizeForDetection(newPath, newPage, detectScale),
  ]);
  const move = _pairMove(findPageMove(oldEntry, newEntry), detectScale);
  _moveCache.set(key, move);
  return move;
}

async function runChangeDetection(opts) {
  const { oldPath, newPath, oldPage, newPage, offset = { dx: 0, dy: 0, rotation: 0 } } = opts;
  if (!oldPath || !newPath) return [];

  const detectScale = await _detectionScale(newPath, newPage);

  // Rasterize both at detectScale, reusing cached ImageData when available.
  // This is the hot path on offset/page changes — detection scale is fixed
  // per (path,page), so cache hits are guaranteed across repeated calls.
  const [oldEntry, newEntry] = await Promise.all([
    _rasterizeForDetection(oldPath, oldPage, detectScale),
    _rasterizeForDetection(newPath, newPage, detectScale),
  ]);

  // Apply alignment offset to OLD so detection respects the same alignment as
  // the visual overlay. NEW remains at native position. We blit the cached
  // OLD ImageData into a fresh aligned canvas (cheap drawImage of an
  // ImageBitmap-equivalent vs a full PDF.js re-render).
  const cOldAligned = document.createElement('canvas');
  cOldAligned.width = newEntry.width;
  cOldAligned.height = newEntry.height;
  const aCtx = cOldAligned.getContext('2d');
  aCtx.fillStyle = '#ffffff';
  aCtx.fillRect(0, 0, cOldAligned.width, cOldAligned.height);

  // Materialize cached OLD ImageData onto an offscreen canvas to draw with
  // alignment transform (putImageData ignores transforms).
  const oldRaw = document.createElement('canvas');
  oldRaw.width = oldEntry.width;
  oldRaw.height = oldEntry.height;
  oldRaw.getContext('2d').putImageData(oldEntry.data, 0, 0);

  aCtx.save();
  const off = scaledCompareOffset(offset, detectScale);
  aCtx.translate(off.dx, off.dy);
  if (off.rotation) {
    aCtx.translate(cOldAligned.width / 2, cOldAligned.height / 2);
    aCtx.rotate((off.rotation * Math.PI) / 180);
    aCtx.translate(-cOldAligned.width / 2, -cOldAligned.height / 2);
  }
  aCtx.drawImage(oldRaw, 0, 0);
  aCtx.restore();

  const oldData = aCtx.getImageData(0, 0, cOldAligned.width, cOldAligned.height);
  const newData = newEntry.data;

  const changes = detectChanges(oldData, newData, undefined, { moved: !!(off.dx || off.dy || off.rotation) });
  // Tag the detection scale so the UI can map bbox px back to display px.
  return changes.map(c => ({ ...c, detectScale }));
}
