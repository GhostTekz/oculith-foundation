// Largest bitmap side PDF.js draws (px). PDF.js paints on the main thread,
// and its time and memory grow with the bitmap area; at a deep zoom on a
// large sheet the full-resolution bitmap (8 000-17 000 px wide) froze the
// page or failed to allocate. 6144 keeps a 24" x 36" sheet sharp at 150 % on
// a HiDPI screen; above it the bitmap is CSS-stretched (slightly soft, like
// the native path's cap). The single-page view draws the visible part on top
// at full resolution (pdfjs-detail-layer.js), so it can use a smaller base.
import { releaseRaster, showRaster } from './raster-release.js';

export const PDFJS_MAX_BITMAP_AXIS_PX = 6144;

/**
 * Pixels per CSS px for a page of `width` x `height` CSS px: the dpr, capped.
 *
 * `maxPixels`: the base bitmap's budget once the sheet is past the axis cap,
 * where the single-page view draws the visible part sharp on top anyway
 * (pdfjs-detail-layer.js). A large sheet zoomed in then costs what a sheet
 * fitted to the screen costs, not a bitmap at the cap per turn. A sheet whose
 * whole bitmap fits under the cap is drawn at the dpr as before (no budget):
 * the budget never brings in a detail layer that was not needed.
 */
export function pdfJsBitmapRatio(width, height, dpr, maxAxisPx = PDFJS_MAX_BITMAP_AXIS_PX, maxPixels = Infinity) {
  const r = dpr > 0 ? dpr : 1;
  const longest = Math.max(width, height);
  if (!(longest > 0)) return r;
  const k = Math.min(r, maxAxisPx / longest);
  if (k >= r || !(maxPixels > 0) || !Number.isFinite(maxPixels)) return k;
  return Math.min(k, Math.sqrt(maxPixels / (width * height)));
}

/** The bitmap a page's viewport is drawn at: `k` bitmap px per CSS px, `width` x `height` px. */
export function pageBitmapSize(viewport, dpr, maxAxisPx = PDFJS_MAX_BITMAP_AXIS_PX, maxPixels = Infinity) {
  const k = pdfJsBitmapRatio(viewport.width, viewport.height, dpr, maxAxisPx, maxPixels);
  return { k, width: Math.floor(viewport.width * k), height: Math.floor(viewport.height * k) };
}

/**
 * A canvas for PDF.js to rasterise into. CPU-backed on purpose
 * (willReadFrequently): a CAD sheet is hundreds of thousands to millions of
 * thin strokes, and on a GPU-accelerated 2D canvas each stroke becomes GPU
 * work. Measured on a 1.8 M-segment sheet at 6048 x 4320 px: 47 s on a GPU
 * canvas (which then came back empty) vs 2.3 s on a CPU canvas. PDF.js's own
 * viewer makes the same choice (enableHWA is off by default). The finished
 * bitmap is copied once onto the visible canvas.
 */
export function createRasterCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) || canvas.getContext('2d');
  return { canvas, ctx };
}

/**
 * Lowest density of a held base bitmap, against what the new zoom would draw,
 * that is reused when a sharp cut-out is drawn on top anyway: the base is
 * then only the background around the cut-out and while panning or pinching.
 */
export const BASE_REUSE_MIN = 0.8;
/** Highest: a denser bitmap shown smaller (more would alias thin lines). */
export const BASE_REUSE_MAX = 1.25;

/**
 * May a base bitmap of `heldW` x `heldH` px stand in for the `width` x
 * `height` px that `k` bitmap px per CSS px would draw? Always at the exact
 * size. With `tolerant`, also near it: when the new zoom draws the base below
 * the dpr (a sharp cut-out goes on top), from BASE_REUSE_MIN; when the base
 * is the final picture, only when it is at least as dense as needed. Never
 * more than BASE_REUSE_MAX denser. The bitmap is CSS-scaled either way.
 */
export function baseReusable({ heldW, heldH, width, height, k, dpr, tolerant = false }) {
  if (!(heldW > 0) || !(heldH > 0) || !(width > 0) || !(height > 0)) return false;
  if (heldW === width && heldH === height) return true;
  if (!tolerant) return false;
  const lo = Math.min(heldW / width, heldH / height);
  const hi = Math.max(heldW / width, heldH / height);
  const r = dpr > 0 ? dpr : 1;
  const detailOnTop = k < r * 0.999;
  return lo >= (detailOnTop ? BASE_REUSE_MIN : 0.999) && hi <= BASE_REUSE_MAX;
}

/**
 * Render into a detached canvas so a superseded PDF.js request never paints
 * over the active page.
 *
 * `renderKey`: when the visible canvas already holds this page, at this key
 * and bitmap size, only its CSS size changes. Past the bitmap cap every zoom
 * step has the same bitmap, so re-rasterising it would only cost time. The
 * key carries the page, rotation, layer selection, /AP set and engine.
 * `reuseNear`: also reuse a held bitmap near the size (baseReusable).
 * A render of this page and key already on its way to this canvas is
 * awaited instead of drawn again (the single PDFium worker cannot cancel:
 * a second render right after the first, as an open and the fit after it
 * made, cost the first one's time twice).
 * `maxPixels`: the base bitmap's budget past the axis cap (pdfJsBitmapRatio).
 * `renderParams`: extra page.render() parameters.
 * `onOperatorList`: receives the operator list of a real PDF.js render (not on reuse).
 * `rasterizer`: optional other engine ({ renderPagina }) tried first; null
 *   from it means PDF.js draws.
 * `onStretched`: when the canvas holds this page and key at another density
 *   (a zoom), it is shown stretched to the new size at once and this is
 *   called before the new bitmap is asked for, so a sharp cut-out can be
 *   drawn first (the single PDFium worker takes requests in order).
 * Returns true when the canvas shows the page, false when superseded.
 */
export async function renderPdfJsPageToCanvas({ page, viewport, canvas, dpr, optionalContentConfigPromise,
  isCurrent = () => true, maxAxisPx = PDFJS_MAX_BITMAP_AXIS_PX, maxPixels = Infinity, renderKey = null, renderParams = null,
  onOperatorList = null, rasterizer = null, reuseNear = false, onStretched = null }) {
  const { k, width, height } = pageBitmapSize(viewport, dpr, maxAxisPx, maxPixels);
  const cssWidth = Math.floor(viewport.width) + 'px';
  const cssHeight = Math.floor(viewport.height) + 'px';
  const fits = (w, h) => baseReusable({ heldW: w, heldH: h, width, height, k, dpr, tolerant: reuseNear });
  const held = canvas._pdfjsBitmap;
  if (renderKey != null && held && held.page === page && held.key === renderKey && fits(canvas.width, canvas.height)) {
    if (!isCurrent()) return false;
    canvas.style.width = cssWidth;
    canvas.style.height = cssHeight;
    return true;
  }
  const onWay = canvas._pdfjsOnWay;
  let job;
  if (renderKey != null && onWay && onWay.page === page && onWay.key === renderKey && fits(onWay.width, onWay.height)) {
    job = onWay;
    job.users++;
  } else {
    // The same content at another zoom: stretched, it is the right picture
    // in the right place, only softer, until the new bitmap lands.
    if (onStretched && renderKey != null && held && held.page === page && held.key === renderKey && isCurrent()) {
      canvas.style.width = cssWidth;
      canvas.style.height = cssHeight;
      try { onStretched(); } catch (e) { console.warn('[render] onStretched:', e); }
    }
    job = { page, key: renderKey, width, height, users: 1, taken: false,
      promise: rasterise({ page, viewport, k, width, height, optionalContentConfigPromise, renderParams, rasterizer }) };
    if (renderKey != null) canvas._pdfjsOnWay = job;
  }
  let result;
  try {
    result = await job.promise;
  } finally {
    job.users--;
    if (canvas._pdfjsOnWay === job && job.users === 0) canvas._pdfjsOnWay = null;
  }
  const { rendered, operatorList } = result;
  // De operatorlijst van deze render (zelfde parameters = zelfde lijst als
  // een latere detailrender): pdfjs-detail-layer.js bouwt er zijn index uit.
  if (operatorList) { try { onOperatorList?.(operatorList); } catch { /* optioneel */ } }
  if (!isCurrent()) {
    // The last one waiting lets go of pixels nobody showed.
    if (job.users === 0 && !job.taken) releaseRaster(rendered);
    return false;
  }
  if (job.taken) {
    // Another current caller showed these pixels already.
    const shown = canvas._pdfjsBitmap;
    if (!shown || shown.page !== page || shown.key !== renderKey) return false;
    canvas.style.width = cssWidth;
    canvas.style.height = cssHeight;
    return true;
  }
  job.taken = true;
  // Resizing clears the backing store even if the pixel transfer fails.
  // Going back must redraw that page instead of reusing an empty canvas.
  canvas._pdfjsBitmap = null;
  showRaster(canvas, rendered);
  canvas.style.width = cssWidth;
  canvas.style.height = cssHeight;
  canvas._pdfjsBitmap = renderKey != null ? { page, key: renderKey } : null;
  return true;
}

async function rasterise({ page, viewport, k, width, height, optionalContentConfigPromise, renderParams, rasterizer }) {
  // Een andere rasteraar (PDFium als WebAssembly, pdfium-web/) mag eerst;
  // levert die niets, dan tekent PDF.js.
  const fromRasterizer = rasterizer
    ? await rasterizer.renderPagina({ page, viewport, k, breedte: width, hoogte: height, renderParams })
    : null;
  if (fromRasterizer) return { rendered: fromRasterizer, operatorList: null };
  const raster = createRasterCanvas(width, height);
  const ctx = raster.ctx;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  const task = page.render({ canvasContext: ctx, canvas: raster.canvas, viewport, annotationMode: 0,
    optionalContentConfigPromise, ...(renderParams || {}) });
  await task.promise;
  return { rendered: raster.canvas, operatorList: task._internalRenderTask?.operatorList || null };
}
