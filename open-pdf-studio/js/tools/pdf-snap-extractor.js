import { state, getActiveDocument } from '../core/state.js';
import { pageHeld } from '../pdf/page-holds.js';
import { OPS } from 'pdfjs-dist';
import { geometryBatches } from './pdf-edge-operators.js';
import { getPageRotation } from '../core/state.js';
import { slaSnapExtractieOver } from './snap-extractie-beleid.js';
import RBush from '../vendor/rbush.js';
import { PackedGeometry, PackedGeometryBuilder, POINT_ENDPOINT, POINT_MIDPOINT, indexPackedGeometry, searchPackedIndex } from './pdf-snap-geometry.js';
import { nativeOcgPdfJsConfig, nativeOcgSelectionForDocument } from '../pdf/native-ocg-selection.js';

/**
 * PDF Vector Geometry Snap Extractor
 *
 * Parses pdf.js page.getOperatorList() to extract vector geometry
 * (lines, rectangles, curves) and produces snap points + edge segments
 * in the annotation coordinate system (CSS pixels at scale=1).
 *
 * In pdf.js v5.x, constructPath (OPS 91) bundles both path drawing AND
 * the paint operation. Args format:
 *   a[0] = paint OPS code (stroke=20, fill=22, endPath=28, etc.)
 *   a[1] = [interleavedData] — flat array of [op, coords..., op, coords...]
 *   a[2] = minMax bounding box
 *
 * DrawOPS sub-opcodes in the interleaved data:
 *   0=moveTo(x,y), 1=lineTo(x,y), 2=curveTo(6 args),
 *   3=quadraticCurveTo(4 args), 4=closePath(0 args)
 *
 * Results are cached per page and cleared on document switch.
 *
 * The cached snap geometry (Snap to Content, and Dynamic Fill) is the page's
 * own content alone, without the appearances of the annotations saved in
 * the PDF. Every annotation the sheet shows is a markup model, drawn by the
 * markup canvas and snapped to through Snap to Markup; the page render draws
 * no other annotation. Read here as well, a markup would be offered twice,
 * at its saved place after it was moved, or after it was deleted or hidden,
 * and an annotation that is not drawn at all would still snap.
 */

// DrawOPS constants (used inside constructPath interleaved data)
const DRAW_MOVETO = 0;
const DRAW_LINETO = 1;
const DRAW_CURVETO = 2;
const DRAW_QUADRATIC = 3;
const DRAW_CLOSEPATH = 4;

// Cache: pageNum → { points, edges, index: { pointTree, edgeTree } }
const pageCache = new Map();

// The geometry of the last few sheets only: a sheet of a CAD set holds tens
// of thousands of snap points and edges, and kept for every sheet visited it
// grew the page by about 1.3 MB a sheet while flipping through a set.
export const MAX_GEOMETRY_PAGES = 4;

// Extraction when the page is idle (requestIdleCallback where there is one).
function scheduleGeometry(pageNum) {
  if (pendingExtractions.has(pageNum) || scheduled.has(pageNum)) return;
  scheduled.add(pageNum);
  const run = () => { scheduled.delete(pageNum); prefetchPdfVectorGeometry(pageNum); };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
  else setTimeout(run, 50);
}
const scheduled = new Set();

// The geometry around one point of a page whose whole read is still under
// way (ensureSnapGeometryNear): pageNum -> { box, index }. The whole page's
// geometry replaces it when it arrives.
const regionCache = new Map();

/** How long a point may wait for the whole page's geometry before only its surroundings are read (ms). */
export const SNAP_WAIT_BUDGET_MS = 150;

const insideBox = (b, x, y, r) => x - r >= b.minX && x + r <= b.maxX && y - r >= b.minY && y + r <= b.maxY;

/**
 * Snap geometry for a point about to be placed at (x, y) on a page whose
 * geometry is not read yet: the whole page when that arrives within
 * `budgetMs`, else the geometry within `radius` of the point (read from
 * the same operator list, which PDF.js shares with the whole read that
 * goes on). Resolves to 'page', 'region' or 'none' (no document, or the
 * read failed).
 */
export async function ensureSnapGeometryNear(pageNum, x, y, radius, { budgetMs = SNAP_WAIT_BUDGET_MS } = {}) {
  if (pageCache.has(pageNum)) return 'page';
  const region = regionCache.get(pageNum);
  if (region && insideBox(region.box, x, y, radius / 2)) return 'region';
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return 'none';
  prefetchPdfVectorGeometry(pageNum);
  const whole = pendingExtractions.get(pageNum);
  if (whole) {
    let timer = 0;
    await Promise.race([whole, new Promise((resolve) => { timer = setTimeout(resolve, budgetMs); })]);
    clearTimeout(timer);
  }
  if (pageCache.has(pageNum)) return 'page';
  if (getActiveDocument() !== doc) return 'none';
  const box = { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius };
  try {
    // Stops once the whole page's geometry is kept: every tap that waited
    // started a read of its own, and on a dense sheet they ran beside the
    // whole read until their own ends (an AbortError lands in the catch).
    const part = await readPageGeometry(pageNum, { region: box, withoutAnnotations: true,
      isCurrent: () => getActiveDocument() === doc && !pageCache.has(pageNum) });
    if (pageCache.has(pageNum)) return 'page';
    if (getActiveDocument() !== doc) return 'none';
    regionCache.set(pageNum, { box, index: part.index || pdfSnapIndex([], []) });
    return 'region';
  } catch {
    return pageCache.has(pageNum) ? 'page' : 'none';
  } finally {
    freeListAfterLanding(doc, pageNum);
  }
}

// A region read that asked PDF.js for the page's operator list after the
// whole read let it go gets a new one, which PDF.js keeps until the page is
// cleaned up. Once the whole geometry is kept the list is not needed: it is
// let go again (cleanup waits on a render or read still using it).
function freeListAfterLanding(doc, pageNum) {
  if (!pageCache.has(pageNum) || getActiveDocument() !== doc || !doc?.pdfDoc) return;
  const pdfDoc = doc.pdfDoc;
  pdfDoc.getPage(pageNum).then((page) => {
    if (!pageHeld(pdfDoc, pageNum)) page.cleanup();
  }, () => {});
}

/** Whether snap geometry is at hand for (x, y) within `radius` on a page. */
export function hasSnapGeometryAt(pageNum, x, y, radius) {
  if (pageCache.has(pageNum)) return true;
  const region = regionCache.get(pageNum);
  return !!region && insideBox(region.box, x, y, radius);
}

/** Extract a page's geometry when the page is idle (unless it is cached or on its way). */
export function scheduleSnapGeometry(pageNum) {
  if (!pageCache.has(pageNum)) scheduleGeometry(pageNum);
}

function rememberPageGeometry(pageNum, result) {
  regionCache.delete(pageNum);
  pageCache.delete(pageNum);
  pageCache.set(pageNum, result);
  while (pageCache.size > MAX_GEOMETRY_PAGES) pageCache.delete(pageCache.keys().next().value);
  for (const fn of [...landedListeners]) {
    try { fn(pageNum); } catch (err) { console.error('[snap] geometry listener failed', err); }
  }
}

// Told the page number when a page's whole geometry has been read and kept
// for the active document (tool-dispatcher.js: a hover that found none is
// repeated once).
const landedListeners = new Set();

/** Call fn(pageNum) when a page's whole snap geometry arrives. Returns the unsubscribe. */
export function onSnapGeometryLanded(fn) {
  landedListeners.add(fn);
  return () => { landedListeners.delete(fn); };
}

/** Whether a page's whole snap geometry is not read yet but queued or being read. */
export function snapGeometryOnItsWay(pageNum) {
  return !pageCache.has(pageNum) && (scheduled.has(pageNum) || pendingExtractions.has(pageNum));
}

// Currently running extraction promises (to avoid duplicate work)
const pendingExtractions = new Map();

/**
 * Prefetch PDF vector geometry for a single page (fire-and-forget).
 */
export function prefetchPdfVectorGeometry(pageNum) {
  if (pageCache.has(pageNum)) return;
  if (pendingExtractions.has(pageNum)) return;

  // Geometry of the layers shown now; a layer change clears the cache, and a
  // result read under the previous layer view is not kept.
  const doc = getActiveDocument();
  const layerRevision = nativeOcgSelectionForDocument(doc).revision;
  const promise = readPageGeometry(pageNum, { withoutAnnotations: true })
    .then(result => {
      if (pendingExtractions.get(pageNum) !== promise) return;
      if (getActiveDocument() !== doc || nativeOcgSelectionForDocument(doc).revision !== layerRevision) return;
      rememberPageGeometry(pageNum, result);
    })
    .catch(() => {
      // Silently ignore extraction errors
    })
    .finally(() => {
      pendingExtractions.delete(pageNum);
    });

  pendingExtractions.set(pageNum, promise);
}

/**
 * The cached geometry of one page, extracting it first when needed (Dynamic
 * Fill). Resolves to { points, edges } (empty for a raster sheet) or null
 * when extraction failed. Its `points` and `edges` are made as objects on
 * first use and kept with the page (pdf-snap-geometry.js).
 */
export async function ensurePdfVectorGeometry(pageNum) {
  if (!pageCache.has(pageNum)) {
    prefetchPdfVectorGeometry(pageNum);
    await pendingExtractions.get(pageNum);
  }
  return pageCache.get(pageNum) || null;
}

/**
 * Load PDF vector snap data for all pages. Returns a promise.
 * Called on-demand when user activates snap-to-drawing.
 */
export async function loadAllPdfSnapData() {
  const pdfDoc = getActiveDocument()?.pdfDoc;
  if (!pdfDoc) return;

  const total = pdfDoc.numPages;
  const promises = [];
  for (let p = 1; p <= total; p++) {
    if (!pageCache.has(p) && !pendingExtractions.has(p)) {
      prefetchPdfVectorGeometry(p);
    }
    if (pendingExtractions.has(p)) {
      promises.push(pendingExtractions.get(p));
    }
  }
  await Promise.all(promises);
}

/**
 * Check if snap data is loaded for the current page.
 */
export function isPdfSnapLoaded(pageNum) {
  return pageCache.has(pageNum);
}

/**
 * Get ALL cached snap points for a page (synchronous).
 * Returns empty array if not yet extracted.
 * Prefer getPdfSnapPointsNear() on the hot mousemove path — this full-set
 * accessor is for one-shot consumers (e.g. move-session candidate caching).
 */
export function getCachedPdfSnapPoints(pageNum) {
  const cached = pageCache.get(pageNum);
  return cached ? cached.allPoints() : [];
}

/**
 * How many snap points a page's cached geometry holds (0 when it is not
 * read yet), without making them: a caller that takes the whole list only
 * up to a limit asks this first.
 */
export function getCachedPdfSnapPointCount(pageNum) {
  const cached = pageCache.get(pageNum);
  return cached ? cached.pointCount : 0;
}

/**
 * Get ALL cached edge segments for a page (synchronous).
 * Returns empty array if not yet extracted.
 */
export function getCachedPdfEdgeSegments(pageNum) {
  const cached = pageCache.get(pageNum);
  return cached ? cached.allEdges() : [];
}

function pointWrap(p) {
  return { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y, pt: p };
}

function edgeWrap(e) {
  const minX = Math.min(e.x1, e.x2);
  const minY = Math.min(e.y1, e.y2);
  const maxX = Math.max(e.x1, e.x2);
  const maxY = Math.max(e.y1, e.y2);
  return { minX, minY, maxX, maxY, edge: e };
}

function treesFrom(pointItems, edgeItems) {
  const pointTree = new RBush();
  const edgeTree = new RBush();
  if (pointItems.length) pointTree.load(pointItems);
  if (edgeItems.length) edgeTree.load(edgeItems);
  return { pointTree, edgeTree };
}

// One RBush.load of the conduit sheet's 544,736 points and 174,237 edges
// held the main thread for 476 ms. Slices of 8000 on that sheet stayed at
// 19 ms, and a search of the sliced tree matches one load. A later load()
// merges into the tree already built.
const INDEX_LOAD_CHUNK = 8000;

async function loadTree(tree, items, pause) {
  const total = items.length;
  if (!total) return;
  if (total <= INDEX_LOAD_CHUNK) {
    tree.load(items);
    return;
  }
  for (let start = 0; start < total; start += INDEX_LOAD_CHUNK) {
    tree.load(items.slice(start, start + INDEX_LOAD_CHUNK));
    if (start + INDEX_LOAD_CHUNK < total) await pause();
  }
}

async function treesFromYielding(pointItems, edgeItems, pause) {
  const pointTree = new RBush();
  const edgeTree = new RBush();
  await loadTree(pointTree, pointItems, pause);
  await loadTree(edgeTree, edgeItems, pause);
  return { pointTree, edgeTree };
}

/**
 * R-tree over one point and one edge wrapper each. The point and edge
 * objects are not given minX/minY; long edges are ordinary items.
 */
function wrappedSnapItems(points, edges) {
  const pointItems = new Array(points.length);
  for (let i = 0; i < points.length; i++) pointItems[i] = pointWrap(points[i]);
  const edgeItems = new Array(edges.length);
  for (let i = 0; i < edges.length; i++) edgeItems[i] = edgeWrap(edges[i]);
  return { pointItems, edgeItems };
}

export function pdfSnapIndex(points, edges) {
  const { pointItems, edgeItems } = wrappedSnapItems(points, edges);
  return treesFrom(pointItems, edgeItems);
}

/** Same index as pdfSnapIndex, built in slices so a dense page can yield. */
export async function pdfSnapIndexInSlices(points, edges) {
  const { pointItems, edgeItems } = wrappedSnapItems(points, edges);
  return treesFromYielding(pointItems, edgeItems, pacer());
}

/**
 * Points and edges whose boxes meet the square of `radius` around (x, y): of
 * a page's packed index (pdf-snap-geometry.js) or of pdfSnapIndex's.
 */
export function searchPdfSnapIndex(index, x, y, radius) {
  if (index.packed) return searchPackedIndex(index, x, y, radius);
  const r = Number.isFinite(radius) ? radius : 0;
  const box = { minX: x - r, minY: y - r, maxX: x + r, maxY: y + r };
  const pointHits = index.pointTree.search(box);
  const edgeHits = index.edgeTree.search(box);
  const points = new Array(pointHits.length);
  const edges = new Array(edgeHits.length);
  for (let i = 0; i < pointHits.length; i++) points[i] = pointHits[i].pt;
  for (let i = 0; i < edgeHits.length; i++) edges[i] = edgeHits[i].edge;
  return { points, edges };
}

function hasSnapIndex(idx) {
  return !!(idx && idx.pointTree && idx.edgeTree);
}

/**
 * Get snap points within `radius` (annotation px) of (x,y) on a page.
 * Uses the spatial index so cost scales with local density, not page total.
 */
export function getPdfSnapPointsNear(pageNum, x, y, radius) {
  // Extracted on first use (a pointer move with snapping on), not on every
  // page turn: a sheet's geometry costs main-thread time and memory.
  if (!pageCache.has(pageNum)) {
    scheduleGeometry(pageNum);
    const region = regionCache.get(pageNum);
    return region && insideBox(region.box, x, y, radius) ? searchPdfSnapIndex(region.index, x, y, radius).points : [];
  }
  const cached = pageCache.get(pageNum);
  if (!cached) return [];
  if (!hasSnapIndex(cached.index)) return cached.points;
  return searchPdfSnapIndex(cached.index, x, y, radius).points;
}

/**
 * Get edge segments near (x,y) within `radius`. Each edge is one tree item,
 * so a segment is returned once.
 */
export function getPdfEdgeSegmentsNear(pageNum, x, y, radius) {
  const cached = pageCache.get(pageNum);
  if (!cached) {
    const region = regionCache.get(pageNum);
    return region && insideBox(region.box, x, y, radius) ? searchPdfSnapIndex(region.index, x, y, radius).edges : [];
  }
  if (!hasSnapIndex(cached.index)) return cached.edges;
  return searchPdfSnapIndex(cached.index, x, y, radius).edges;
}

/**
 * Gives the event loop a turn once the work has held the thread for about
 * a frame (checked at the callers' usual points), then runs `checkActive`.
 * A turn at every check point made a dense sheet wait on hundreds of timer
 * ticks for no gain in responsiveness.
 */
function pacer(checkActive = () => {}, budgetMs = 12) {
  let last = performance.now();
  return async () => {
    if (performance.now() - last < budgetMs) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
    checkActive();
    last = performance.now();
  };
}

/**
 * Clear the entire cache (call on document switch).
 */
export function clearPdfVectorCache() {
  pageCache.clear();
  regionCache.clear();
  pendingExtractions.clear();
}

/**
 * Read vector geometry from a PDF page's operator list, packed
 * (pdf-snap-geometry.js PackedGeometry, its R-tree in `index`).
 * Transforms all coordinates to annotation-space (CSS pixels at scale=1).
 * `options.edgesOnly` reads the edges alone (no snap points, no index).
 * `options.document` reads that document's page; the read stops when another
 * document becomes the active one, unless `options.isCurrent()` says
 * whether to go on (a document that is not shown, read for another).
 * `options.reader` reads the page through another PDF.js document of the
 * same file (one that is never drawn, see openPageReaders), its page
 * cleaned up after; the document still gives the layers and rotation.
 * `options.region` ({ minX, minY, maxX, maxY } in page space) keeps only the
 * geometry that comes into that box.
 * `options.withoutAnnotations` reads the page's own content alone, not the
 * appearances of the annotations saved in the PDF (the snap geometry reads
 * it so; see the top of this file). Without it each appearance is read
 * where the annotation is drawn: on its /Rect, through its /Matrix.
 * On a full drawing-only edge pass with the document's own page,
 * `options.observeDrawing(page)` can return { add(batch), complete(kept) }
 * to read each batch synchronously. Only a finished read calls complete.
 * kept() checks the lifetime of the page's objects (drawingOperators).
 */
async function readPageGeometry(pageNum, options = {}) {
  const doc = options.document || getActiveDocument();
  const pdfDoc = options.reader || doc?.pdfDoc;
  if (!pdfDoc) return emptyGeometry();
  const checkActive = () => {
    const current = options.isCurrent ? options.isCurrent() : !options.document || getActiveDocument() === doc;
    if (options.signal?.aborted || !current) {
      throw new DOMException('Vector extraction aborted', 'AbortError');
    }
  };
  checkActive();

  // Rasterblad zonder vectorinhoud (gescande tekening: één grote JPEG)?
  // Dan niets uitlezen: getOperatorList() zou de hele afbeelding in
  // JavaScript decoderen (seconden per pagina) voor een lege snap-set.
  // Zie snap-extractie-beleid.js voor de smalle regel.
  if (doc.filePath) {
    const [{ getCachedPageType, cachePageType }, { pageContentBytes }, { nativePathAccess, invoke }] = await Promise.all([
      import('../pdf/page-type-cache.js'),
      import('../pdf/progressive-render.js'),
      import('../core/platform.js'),
    ]);
    let pageType = getCachedPageType(doc.filePath, pageNum - 1);
    // A cold native classification parses and retains the entire file.
    // For large drawings keep the existing page reader and walk its edges
    // normally when the optional raster shortcut is unavailable.
    if (!pageType && !doc._rangeSource && !doc._largeOpen && nativePathAccess()) {
      try {
        pageType = await invoke('analyze_page_type', { path: doc.filePath, pageIndex: pageNum - 1 });
        cachePageType(doc.filePath, pageNum - 1, pageType);
      } catch { /* PDF.js remains the fallback when native classification fails. */ }
      checkActive();
    }
    const contentBytes = pageType === 'tile' ? await pageContentBytes(doc.filePath, pageNum) : 0;
    if (slaSnapExtractieOver({ pageType, contentBytes })) {
      console.log(`[snap] p${pageNum}: rasterblad zonder vectorinhoud (${contentBytes} B) → geometrie-extractie overgeslagen`);
      return emptyGeometry();
    }
  }

  const page = await pdfDoc.getPage(pageNum);
  checkActive();

  // Get viewport at scale 1 (annotation coordinate system)
  const extraRotation = options.document ? options.document.pageRotations?.[pageNum] || 0 : getPageRotation(pageNum);
  const vpOpts = { scale: 1 };
  if (extraRotation) {
    vpOpts.rotation = (page.rotate + extraRotation) % 360;
  }
  const viewport = page.getViewport(vpOpts);
  const viewportTransform = viewport.transform;

  // Hidden PDF layers give no snap points or edges (docs/foundation/PDF-LAYERS.md).
  // `options.allLayers` reads every layer regardless of the view.
  const ocConfig = options.allLayers ? null : await nativeOcgPdfJsConfig(doc).catch(() => null);
  checkActive();
  const layers = optionalContentTracker(ocConfig);

  // PDF transform matrix stack (with the line width, the colours and the
  // dash pattern, which save/restore also scope)
  const matrixStack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let lineWidth = 1;
  let strokeColor = '#000000';
  let fillColor = '#000000';
  let dash = null;
  // matrixStack depth at each open beginAnnotation
  const annotationDepths = [];

  // The results, packed (pdf-snap-geometry.js): no object per point or edge.
  // Only the edges (a reader of the line work, not snapping): no snap
  // points and no index.
  const edgesOnly = !!options.edgesOnly;
  const region = options.region || null;
  const out = new PackedGeometryBuilder({ withPoints: !edgesOnly });
  const walker = pathWalker(out, region);

  const pause = pacer(checkActive);

  // One graphics state and path walker for the whole page, including
  // saves, transforms and layer scopes that span worker batches.
  let visited = 0;
  for await (const opList of geometryBatches(page, options, checkActive)) {
    const ops = opList.fnArray;
    const argsArray = opList.argsArray;

    for (let i = 0; i < ops.length; i++) {
      if (visited++ % 2000 === 1999) await pause();
      const op = ops[i];
      const a = argsArray[i];

      if (op === OPS.beginMarkedContentProps) { layers.begin(a); continue; }
      if (op === OPS.beginMarkedContent) { layers.begin(null); continue; }
      if (op === OPS.endMarkedContent) { layers.end(); continue; }
      if (layers.hidden() && (op === OPS.constructPath || op === OPS.rectangle)) continue;

      switch (op) {
        case OPS.save:
          matrixStack.push([ctm.slice(), lineWidth, strokeColor, fillColor, dash]);
          break;

        case OPS.restore:
          if (matrixStack.length > 0) {
            [ctm, lineWidth, strokeColor, fillColor, dash] = matrixStack.pop();
          }
          break;

        case OPS.setLineWidth:
          if (Number.isFinite(a?.[0])) lineWidth = a[0];
          break;

        case OPS.setGState:
          for (const [k, v] of a?.[0] || []) {
            if (k === 'LW' && Number.isFinite(v)) lineWidth = v;
            if (k === 'D') dash = Array.isArray(v) ? v : null;
          }
          break;

        case OPS.setDash:
          dash = a || null;
          break;

        // pdf.js hands every colour space over as RGB hex; a pattern has none.
        case OPS.setStrokeRGBColor:
          strokeColor = typeof a?.[0] === 'string' ? a[0] : null;
          break;

        case OPS.setFillRGBColor:
          fillColor = typeof a?.[0] === 'string' ? a[0] : null;
          break;

        case OPS.setStrokeColorN:
        case OPS.setStrokeTransparent:
          strokeColor = null;
          break;

        case OPS.setFillColorN:
        case OPS.setFillTransparent:
          fillColor = null;
          break;

        case OPS.transform: {
          const [ta, tb, tc, td, te, tf] = a;
          ctm = multiplyMatrices(ctm, [ta, tb, tc, td, te, tf]);
          break;
        }

        // A form XObject: drawn through its /Matrix, its graphics state scoped
        // to the form (PDF.js paints it between a save and a restore).
        case OPS.paintFormXObjectBegin:
          matrixStack.push([ctm.slice(), lineWidth, strokeColor, fillColor, dash]);
          if (a?.[0]?.length === 6) ctm = multiplyMatrices(ctm, Array.from(a[0]));
          break;

        case OPS.paintFormXObjectEnd:
          if (matrixStack.length > 0) {
            [ctm, lineWidth, strokeColor, fillColor, dash] = matrixStack.pop();
          }
          break;

        // An annotation's appearance stream ([id, rect, transform, matrix, ...]).
        // Its content is in the appearance's form space; PDF.js draws it from
        // the page's base transform through `transform` (the appearance's BBox
        // fitted onto the annotation's /Rect) and then its /Matrix, in a fresh
        // graphics state. Without them the appearance would land at the page
        // origin instead of on the markup.
        case OPS.beginAnnotation: {
          annotationDepths.push(matrixStack.length);
          matrixStack.push([ctm.slice(), lineWidth, strokeColor, fillColor, dash]);
          const t = a?.[2]?.length === 6 ? Array.from(a[2]) : [1, 0, 0, 1, 0, 0];
          const m = a?.[3]?.length === 6 ? Array.from(a[3]) : [1, 0, 0, 1, 0, 0];
          ctm = multiplyMatrices(t, m);
          lineWidth = 1;
          strokeColor = '#000000';
          fillColor = '#000000';
          dash = null;
          break;
        }

        case OPS.endAnnotation:
          // Back to the state before the appearance, whatever it left unrestored.
          if (annotationDepths.length > 0) {
            const depth = annotationDepths.pop();
            if (matrixStack.length > depth) {
              matrixStack.length = depth + 1;
              [ctm, lineWidth, strokeColor, fillColor, dash] = matrixStack.pop();
            }
          }
          break;

        case OPS.constructPath: {
          // pdf.js v5.x format:
          //   a[0] = paint OPS code (endPath=28, fill=22, stroke=20, etc.)
          //   a[1] = [interleavedPathData] — array containing one typed-array-like object
          //   a[2] = minMax bounding box
          // A read of a region: a path whose bounds lie outside the region
          // gives nothing there, so it is not unpacked. Unpacked, every path
          // of the sheet became objects only to be dropped: a region read of
          // a sheet of two million segments allocated as much as the whole
          // page's read, once per tap that waited for snap geometry.
          if (region && pathOutsideRegion(a[2], ctm, viewportTransform, region)) break;
          const pathData = a[1]?.[0];
          if (!pathData || !pathData.length) break;

          // Every subpath (even of endPath — for snap purposes all geometry is
          // useful) gives its points and edges. Each edge carries how it was
          // painted and its stroke width in page points, so Dynamic Fill can
          // ignore thin lines and unpainted clip paths, and its pen: the colour
          // it was painted in (null for a pattern) and its dash pattern in page
          // points ('' for a solid line).
          const paint = paintKind(a[0]);
          await walker.path(pathData, ctm, viewportTransform, () => ({ paint, w: strokeWidthOnPage(lineWidth, ctm, viewportTransform),
            c: paint === 'f' ? fillColor : strokeColor, d: dashKey(dash, ctm, viewportTransform) }), pause);
          break;
        }

        case OPS.rectangle: {
          const [rx, ry, rw, rh] = a;
          walker.rectangle(rx, ry, rw, rh, ctm, viewportTransform);
          break;
        }
      }
    }
  }

  const geometry = out.finish();
  if (!edgesOnly) await indexPackedGeometry(geometry, pause);
  // A whole page's read: PDF.js keeps the operator list it gave until the
  // page is cleaned up, and on a dense sheet that list (a typed array per
  // path) is hundreds of megabytes the read no longer needs. It is let go
  // once the index is built: the geometry is kept in the same tick, so a
  // tap cannot start a region read in between that would fetch the list
  // again. A region read leaves it: it runs while the whole read is on its
  // way, which gets the same list from PDF.js instead of a second one.
  if (!region && !options.reader && !pageHeld(pdfDoc, pageNum)) page.cleanup();
  return geometry;
}

const EMPTY_GEOMETRY_PARTS = () => ({ px: new Float64Array(0), py: new Float64Array(0), ptype: new Uint8Array(0), ec: new Float64Array(0), epen: new Int32Array(0), pens: [] });

/** A geometry with nothing in it (no document, a raster sheet). */
function emptyGeometry() {
  const g = new PackedGeometry(EMPTY_GEOMETRY_PARTS());
  g.empty = true;
  return g;
}

/**
 * Extract vector geometry from a PDF page's operator list: { points, edges,
 * index } as objects (see readPageGeometry for the options). `edgesOnly`
 * gives { points: [], edges } without an index; a sheet with nothing to read
 * gives { points: [], edges: [] }. For an edge-only consumer that can use
 * the reader's arrays, packedEdges returns the exact coordinates and pen
 * indices (-1 for a rectangle). Only asking for edges makes the objects.
 */
export async function extractPageGeometry(pageNum, options = {}) {
  const g = await readPageGeometry(pageNum, options);
  if (g.empty) return { points: [], edges: [] };
  if (options.edgesOnly && options.packedEdges) {
    return {
      points: [],
      packedEdges: { xy: g.ec, pen: g.epen, pens: g.pens },
      get edges() { return g.allEdges(); },
    };
  }
  if (options.edgesOnly) return { points: [], edges: g.allEdges() };
  return { points: g.allPoints(), edges: g.allEdges(), index: g.index };
}

/**
 * Turns the path data of constructPath operators into points and edges of
 * `out`, as they lie on the page: every subpath of two points or more gives
 * its points (deduplicated on a tenth of a page unit) and the edges between
 * them longer than half a unit, each with the midpoint. A curve is sampled
 * at a quarter, half, three quarters and its end. Inside `region` only, when
 * one is given.
 */
function pathWalker(out, region) {
  const inRegion = (ax, ay, bx, by) => !region || !(Math.max(ax, bx) < region.minX || Math.min(ax, bx) > region.maxX
    || Math.max(ay, by) < region.minY || Math.min(ay, by) > region.maxY);
  const keys = out.keys;
  const withPoints = out.withPoints;
  // The subpath being read, in the path's own space, and on the page.
  let sx = new Float64Array(256), sy = new Float64Array(256);
  let tx = new Float64Array(256), ty = new Float64Array(256);
  let n = 0;
  let pen = -2; // -2: this path's pen is not asked for yet
  let penOf = null;
  const push = (x, y) => {
    if (n >= sx.length) {
      const grow = (arr) => { const next = new Float64Array(arr.length * 2); next.set(arr); return next; };
      sx = grow(sx); sy = grow(sy); tx = grow(tx); ty = grow(ty);
    }
    sx[n] = x; sy[n] = y; n++;
  };
  const commit = (ctm, vt) => {
    if (n < 2) { n = 0; return; }
    for (let j = 0; j < n; j++) {
      // PDF user space -> PDF device space (CTM) -> CSS pixel space (viewport).
      const cx = ctm[0] * sx[j] + ctm[2] * sy[j] + ctm[4];
      const cy = ctm[1] * sx[j] + ctm[3] * sy[j] + ctm[5];
      tx[j] = vt[0] * cx + vt[2] * cy + vt[4];
      ty[j] = vt[1] * cx + vt[3] * cy + vt[5];
    }
    for (let j = 0; j < n; j++) {
      const px = tx[j], py = ty[j];
      // Endpoint snap point
      if (withPoints && inRegion(px, py, px, py) && !keys.has(Math.round(px * 10), Math.round(py * 10))) {
        keys.add(Math.round(px * 10), Math.round(py * 10));
        out.addPoint(px, py, POINT_ENDPOINT);
      }
      // Edge segments + midpoint snap
      if (j < n - 1) {
        const qx = tx[j + 1], qy = ty[j + 1];
        const dx = qx - px;
        const dy = qy - py;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (len > 0.5 && inRegion(px, py, qx, qy)) {
          if (pen === -2) pen = out.pen(penOf ? penOf() : null);
          out.addEdge(px, py, qx, qy, pen);
          if (!withPoints) continue;
          const mx = (px + qx) / 2;
          const my = (py + qy) / 2;
          if (keys.add(Math.round(mx * 10), Math.round(my * 10))) out.addPoint(mx, my, POINT_MIDPOINT);
        }
      }
    }
    n = 0;
  };
  return {
    async path(data, ctm, vt, meta, pause) {
      pen = -2;
      penOf = meta;
      n = 0;
      let currentX = 0, currentY = 0;
      let i = 0;
      let nextYield = 10000;
      while (i < data.length) {
        if (i >= nextYield) {
          nextYield = i + 10000;
          await pause();
        }
        const drawOp = data[i++];
        switch (drawOp) {
          case DRAW_MOVETO:
            commit(ctm, vt);
            currentX = data[i++];
            currentY = data[i++];
            push(currentX, currentY);
            break;
          case DRAW_LINETO:
            currentX = data[i++];
            currentY = data[i++];
            push(currentX, currentY);
            break;
          case DRAW_CURVETO: {
            const cp1x = data[i++], cp1y = data[i++];
            const cp2x = data[i++], cp2y = data[i++];
            const ex = data[i++], ey = data[i++];
            pushCubic(push, currentX, currentY, cp1x, cp1y, cp2x, cp2y, ex, ey);
            currentX = ex;
            currentY = ey;
            break;
          }
          case DRAW_QUADRATIC: {
            const qcpx = data[i++], qcpy = data[i++];
            const qex = data[i++], qey = data[i++];
            // Convert quadratic to cubic control points
            const qcp1x = currentX + 2 / 3 * (qcpx - currentX);
            const qcp1y = currentY + 2 / 3 * (qcpy - currentY);
            const qcp2x = qex + 2 / 3 * (qcpx - qex);
            const qcp2y = qey + 2 / 3 * (qcpy - qey);
            pushCubic(push, currentX, currentY, qcp1x, qcp1y, qcp2x, qcp2y, qex, qey);
            currentX = qex;
            currentY = qey;
            break;
          }
          case DRAW_CLOSEPATH:
            if (n > 1) push(sx[0], sy[0]);
            break;
          default:
            // Unknown op — skip (shouldn't happen)
            break;
        }
      }
      commit(ctm, vt);
      penOf = null;
    },
    rectangle(rx, ry, rw, rh, ctm, vt) {
      pen = -2;
      penOf = null;
      n = 0;
      push(rx, ry);
      push(rx + rw, ry);
      push(rx + rw, ry + rh);
      push(rx, ry + rh);
      push(rx, ry);
      commit(ctm, vt);
    },
  };
}

/** The points of a cubic Bézier at t = 1/4, 1/2, 3/4 and 1, after (p0x, p0y). */
function pushCubic(push, p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y) {
  for (let s = 1; s <= 4; s++) {
    const t = s / 4;
    const mt = 1 - t;
    const mt2 = mt * mt;
    const t2 = t * t;
    push(mt2 * mt * p0x + 3 * mt2 * t * p1x + 3 * mt * t2 * p2x + t2 * t * p3x,
      mt2 * mt * p0y + 3 * mt2 * t * p1y + 3 * mt * t2 * p2y + t2 * t * p3y);
  }
}

/**
 * Tracks whether the current content is in a hidden optional-content group,
 * the same way PDF.js decides it while painting: a marked-content section
 * with an /OC property is hidden when its group (or membership dictionary)
 * is not visible, and everything nested inside a hidden section is hidden.
 * @param {{isVisible: (group: any) => boolean}|null} config
 */
export function optionalContentTracker(config) {
  const stack = [];
  let hiddenDepth = 0;
  return {
    begin(args) {
      const isOc = Array.isArray(args) && args[0] === 'OC';
      let hidden = false;
      if (isOc && config && args[1]) {
        try { hidden = !config.isVisible(args[1]); } catch { hidden = false; }
      }
      stack.push(hidden);
      if (hidden) hiddenDepth++;
    },
    end() {
      if (stack.pop()) hiddenDepth--;
    },
    hidden: () => hiddenDepth > 0,
  };
}

// Slack (page px) around a path's bounds: PDF.js keeps them as 32-bit
// floats, the extractor samples curves in 64-bit, so a point on the edge
// of the bounds may lie a rounding step past them.
const PATH_BOUNDS_SLACK = 1;

/**
 * Whether a constructPath whose bounds are `minMax` ([minX, minY, maxX,
 * maxY] in the path's own space, as PDF.js gives them) lies wholly outside
 * `region` once drawn through `ctm` and the viewport transform. False when
 * the bounds are missing or not finite: such a path is read as before.
 */
export function pathOutsideRegion(minMax, ctm, vt, region) {
  if (!minMax || minMax.length < 4) return false;
  const [x0, y0, x1, y1] = minMax;
  if (!(Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1)) || x0 > x1 || y0 > y1) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [px, py] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]]) {
    const cx = ctm[0] * px + ctm[2] * py + ctm[4];
    const cy = ctm[1] * px + ctm[3] * py + ctm[5];
    const vx = vt[0] * cx + vt[2] * cy + vt[4];
    const vy = vt[1] * cx + vt[3] * cy + vt[5];
    if (vx < minX) minX = vx; if (vx > maxX) maxX = vx;
    if (vy < minY) minY = vy; if (vy > maxY) maxY = vy;
  }
  const s = PATH_BOUNDS_SLACK;
  return maxX + s < region.minX || minX - s > region.maxX || maxY + s < region.minY || minY - s > region.maxY;
}

/**
 * How a constructPath was painted: 's' stroke, 'f' fill, 'fs' fill and
 * stroke, 'n' not painted (endPath: a clip path or an invisible path).
 */
export function paintKind(op) {
  switch (op) {
    case OPS.stroke: case OPS.closeStroke: return 's';
    case OPS.fill: case OPS.eoFill: return 'f';
    case OPS.fillStroke: case OPS.eoFillStroke: case OPS.closeFillStroke: case OPS.closeEOFillStroke: return 'fs';
    case OPS.endPath: return 'n';
    default: return undefined;
  }
}

/**
 * A line width in user space as a width in page points: scaled by the CTM
 * and the viewport (their area scale). Width 0 (the thinnest line a device
 * can draw) stays 0.
 */
export function strokeWidthOnPage(lw, ctm, vt) {
  if (!(lw > 0)) return 0;
  const det = Math.abs((ctm[0] * ctm[3] - ctm[1] * ctm[2]) * (vt[0] * vt[3] - vt[1] * vt[2]));
  return lw * Math.sqrt(det);
}

/**
 * A dash pattern (`[dashArray, phase]`, as setDash gives it) as a key in
 * page points: the dash and gap lengths, to a tenth of a point, joined by
 * commas; '' for a solid line.
 */
export function dashKey(dash, ctm, vt) {
  const list = Array.isArray(dash?.[0]) || ArrayBuffer.isView(dash?.[0]) ? [...dash[0]] : [];
  if (!list.length || !list.some((v) => v > 0)) return '';
  const k = strokeWidthOnPage(1, ctm, vt);
  return list.map((v) => Math.round(v * k * 10) / 10).join(',');
}

/**
 * Multiply two 2D affine transform matrices [a,b,c,d,e,f].
 * Result = A * B (B applied first, then A).
 */
function multiplyMatrices(A, B) {
  return [
    A[0] * B[0] + A[2] * B[1],
    A[1] * B[0] + A[3] * B[1],
    A[0] * B[2] + A[2] * B[3],
    A[1] * B[2] + A[3] * B[3],
    A[0] * B[4] + A[2] * B[5] + A[4],
    A[1] * B[4] + A[3] * B[5] + A[5]
  ];
}
