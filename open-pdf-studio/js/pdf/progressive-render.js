// progressive-render.js
//
// Progressieve whole-page render voor ZWARE raster-pagina's (bv. grote CAD-
// tekeningen): rendert de pagina in tegels via de bestaande
// render_pdf_page_region-worker-pool en blit elke tegel op een accumulator
// zodra hij binnen is, zodat de tekening zichtbaar invult i.p.v. een seconden-
// lang zwart scherm. Alleen bereikt via de aftakking in bitmap-orchestrator.js;
// niet-zware pagina's raken deze code nooit.
//
// De zware app-modules (pdf-viewport, platform, page-bitmap-cache) worden
// DYNAMISCH geïmporteerd binnen de async-functies. Daardoor heeft dit bestand
// geen top-level browser-afhankelijkheden en laadt het onder plain node, zodat
// de pure functies (isHeavyBytes, computeTileGrid) los unit-testbaar zijn.

import { sourceRenderRevision, sourceRenderCurrent, sourceWriteActive } from './source-render-revision.js';
import { closeBitmap } from './bitmap-lifetime.js';
import { pageImageBytes } from './range-document.js';

// Zware-pagina drempel: gecomprimeerde content-stream > 1 MB. Gevalideerd door
// de all-PDF-test zodat geen normale pagina onterecht als zwaar telt.
const HEAVY_CONTENT_BYTES = 1_000_000;
// PDFium / browser canvas axis-limiet (zelfde cap als bitmap-orchestrator).
const MAX_BITMAP_AXIS_PX = 4096;
// Ondergrens tegelgrootte in output-pixels. De werkelijke tegelgrootte schaalt
// mee met de bitmap (zie orchestrator) zodat het aantal tegels ~begrensd blijft
// (~10 per lange as, max ~80) i.p.v. honderden op een grote pagina. Laag genoeg
// dat óók de fit-zoom-accumulator (~500px) in ~4x3 tegels vult: dat spreidt het
// zware rasterwerk over alle workers én geeft zichtbare progressie.
const TILE_MIN_PX = 192;

/** Zwaar zodra de gecomprimeerde content-stream de drempel overschrijdt. */
export function isHeavyBytes(bytes) {
  return typeof bytes === 'number' && bytes > HEAVY_CONTENT_BYTES;
}

// ── [prog-perf]-instrumentatie (meting eind-van-run-gedrag) ──────────────
// Fase-timings + rAF-heartbeat (main-thread-gaten > 100 ms). Alles logt naar
// de console; de dump naar de detach-diag-log (uitleesbaar zonder MCP) staat
// UIT tenzij een test-rig `window.__progPerfDump = true` zet — normale
// sessies schrijven dus geen tempbestand vol.
const _perfBuf = [];
const PERF_BUF_MAX = 400;
let _perfHbActive = false;
let _perfHbLastActivity = 0;

export function perfMark(msg) {
  const t = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
  const line = `[prog-perf] @${Math.round(t)} ${msg}`;
  _perfBuf.push(line);
  if (_perfBuf.length > PERF_BUF_MAX) _perfBuf.splice(0, _perfBuf.length - PERF_BUF_MAX);
  try { console.log(line); } catch {}
  _perfHbLastActivity = t;
}

export function perfHeartbeat() {
  if (_perfHbActive || typeof requestAnimationFrame === 'undefined') return;
  _perfHbActive = true;
  let last = performance.now();
  _perfHbLastActivity = last;
  const step = (now) => {
    const gap = now - last;
    if (gap > 100) perfMark(`rAF-gat ${Math.round(gap)}ms`);
    last = now;
    if (now - _perfHbLastActivity < 12000) { requestAnimationFrame(step); return; }
    _perfHbActive = false;
    perfDump('hb-idle');
  };
  requestAnimationFrame(step);
}

export async function perfDump(reason) {
  if (typeof window === 'undefined' || !window.__progPerfDump) return;
  if (!_perfBuf.length) return;
  const lines = _perfBuf.splice(0, _perfBuf.length);
  try {
    const { invoke } = await import('../core/platform.js');
    for (let i = 0; i < lines.length; i += 40) {
      await invoke('detach_diag', { label: 'prog-perf', msg: `${reason}\n${lines.slice(i, i + 40).join('\n')}` });
    }
  } catch { /* meetcode mag nooit breken */ }
}
// ── einde instrumentatie ──

/**
 * Coördineert de eerste scene-aanroep per pagina. Tegels voor dezelfde nieuwe
 * pagina arriveren parallel; zonder deze poort starten ze allemaal tegelijk
 * dezelfde dure scene-extractie. Eén tegel voert de probe uit. De overige
 * tegels wachten en gaan na succes via de gecachete scene verder, of vallen na
 * één gedeelde fout meteen terug op PDFium.
 */
export function createSceneAttemptCoordinator() {
  const broken = new Set();
  const ready = new Set();
  const probes = new Map();

  const markBroken = (key, error, onFailure) => {
    const firstFailure = !broken.has(key);
    broken.add(key);
    ready.delete(key);
    if (firstFailure) onFailure(error);
  };

  const renderKnownScene = async (key, args, render, onFailure) => {
    try {
      return await render(args);
    } catch (error) {
      markBroken(key, error, onFailure);
      return null;
    }
  };

  return {
    async tryRegion(key, args, render, onFailure) {
      if (broken.has(key)) return null;
      if (ready.has(key)) return renderKnownScene(key, args, render, onFailure);

      const existing = probes.get(key);
      if (existing) {
        const outcome = await existing;
        if (!outcome.ok || broken.has(key)) return null;
        return renderKnownScene(key, args, render, onFailure);
      }

      const probe = (async () => {
        try {
          const value = await render(args);
          ready.add(key);
          return { ok: true, value };
        } catch (error) {
          markBroken(key, error, onFailure);
          return { ok: false, value: null };
        } finally {
          probes.delete(key);
        }
      })();
      probes.set(key, probe);
      const outcome = await probe;
      return outcome.ok ? outcome.value : null;
    },
  };
}

// Route A: pagina's waarvoor de display-list-scene niet werkt (image-zwaar,
// exotische features) vallen blijvend terug op het PDFium-pool-pad.
const _sceneAttempts = createSceneAttemptCoordinator();

// Render lanes: a tile request may carry `renderLane` + `renderGeneration`.
// Once a newer generation is submitted on the same lane, the worker pool drops
// older queued requests on that lane before they reach a worker and rejects
// them with RENDER_SUPERSEDED. Only tag requests whose result the caller
// already throws away when its generation is no longer current. The page-load
// token keeps lanes of a reloaded view apart from those of the previous one.
const RENDER_LANE_TOKEN = (() => {
  try { if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID(); } catch {}
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
})();
export const RENDER_SUPERSEDED = 'render superseded';

/** Lane name unique to this page load. */
export function renderLane(name) {
  return `${RENDER_LANE_TOKEN}:${name}`;
}

/** Was this tile dropped because a newer view replaced it? */
export function isRenderSuperseded(error) {
  return String(error?.message ?? error) === RENDER_SUPERSEDED;
}

const PROGRESSIVE_LANE = renderLane('progressive');

/**
 * Tegel-invoke met scene-first en per-pagina PDFium-fallback. De eigen
 * display-list-engine rastert tegels parallel uit één gecachete scene
 * (~140 MB op een 5M-ops blad) i.p.v. PDFium-parse-state van ~1,1 GB per
 * worker; zelfde wire-format ([w u32][h u32][rgba]) en dezelfde argumenten
 * als render_pdf_page_region.
 */
export async function invokeTileRegion(args) {
  const { invoke } = await import('../core/platform.js');
  const { nativeOcgSelectionForPath } = await import('./native-ocg-selection.js');
  args = { ...args, ocgVisibility: args.ocgVisibility ?? nativeOcgSelectionForPath(args.path).ocgVisibility };
  // A layer ticket (nativeOcgRenderTicket of the selection the visibility
  // came from) lets the pool drop the tile once that layer view is superseded.
  const { layerTicket, ...withoutTicket } = args;
  args = withoutTicket;
  const layerArgs = typeof layerTicket?.layerLane === 'string' && Number.isSafeInteger(layerTicket.layerGeneration)
    ? { layerLane: layerTicket.layerLane, layerGeneration: layerTicket.layerGeneration } : {};
  // Onbewerkte ingelezen markeringen uit hun /AP (ap-render-state.js); de
  // scene-engine kent geen /AP, dus dan PDFium.
  const { nativeAnnotArgs } = await import('./ap-render-state.js');
  const annot = args.annotAppearance === undefined ? nativeAnnotArgs(args.path, args.pageIndex) : null;
  delete args.annotAppearance;
  delete args.annotAppearanceIndex;
  if (annot) Object.assign(args, annot);
  const annotAppearance = annot?.annotAppearance || null;
  // Only the worker pool queues requests; the scene engine takes no lane.
  const { renderLane: lane, renderGeneration, ...sceneArgs } = args;
  const laneArgs = lane && Number.isSafeInteger(renderGeneration) ? { renderLane: lane, renderGeneration } : {};
  args = sceneArgs;
  const key = `${args.path}|${args.pageIndex}|${args.rotation || 0}`;
  // How heavy the page is decides the routing below, whatever the layer
  // selection: a page with hidden layers or read-in markups skips the scene
  // engine, but its content stream costs each worker as much to parse.
  const size = await pageContentBytes(args.path, args.pageIndex + 1);
  // A large file the page reader cannot weigh must not trigger a full
  // scene parse or fan out to multiple workers. Keep its PDFium affinity.
  const extreme = size === null || isSceneCandidateBytes(size);
  const sceneCandidate = !args.ocgVisibility.length && !annotAppearance && isSceneCandidateBytes(size);
  // A page the scene engine refuses for its pictures goes to PDFium at once,
  // pinned to one worker as a refused scene is.
  const sceneWorthIt = sceneCandidate && !(await pageImagesRefuseScene(args.path, args.pageIndex + 1));
  if (sceneWorthIt) {
    const res = await _sceneAttempts.tryRegion(
      key,
      args,
      (regionArgs) => invoke('render_tile_scene_region', regionArgs),
      (error) => {
        perfMark(`scene-fallback p${args.pageIndex + 1}: ${String(error).slice(0, 80)}`);
        console.log(`[prog] scene-fallback p${args.pageIndex + 1}: ${String(error).slice(0, 140)}`);
      },
    );
    if (res !== null) {
      try {
        const { reportActiveEngine } = await import('../solid/stores/engineStatusStore.js');
        reportActiveEngine('scene', args.path, args.pageIndex + 1);
      } catch {}
      return res;
    }
  }
  // Gematigde bladen spreiden over de pool. Extreme bladen pinnen juist op
  // één affinity-worker: anders parsen vier processen elk dezelfde enorme
  // content-stream en groeit de worker-RSS tot meerdere gigabytes. Dat geldt
  // ook voor een blad met verborgen lagen: elke worker bouwt dan zijn eigen
  // kopie. De affinity hangt alleen van pad en pagina af, dus de kopie komt
  // op de worker die het blad al kent.
  const res = await invoke('render_pdf_page_region', {
    ...args,
    ...laneArgs,
    ...layerArgs,
    spread: shouldSpreadPdfiumFallback(extreme),
  });
  try {
    const { reportActiveEngine } = await import('../solid/stores/engineStatusStore.js');
    reportActiveEngine('pdfium', args.path, args.pageIndex + 1);
  } catch {}
  return res;
}

/**
 * Verdeel een w×h pixel-vlak in tegels van ~tilePx (laatste kolom/rij = rest).
 * Retour: [{ px, py, pw, ph }] in output-pixels (boven→onder, links→rechts).
 * Aaneensluitend en zonder gaten: dekt exact [0,w) × [0,h).
 */
export function computeTileGrid(w, h, tilePx) {
  const tiles = [];
  for (let py = 0; py < h; py += tilePx) {
    const ph = Math.min(tilePx, h - py);
    for (let px = 0; px < w; px += tilePx) {
      const pw = Math.min(tilePx, w - px);
      tiles.push({ px, py, pw, ph });
    }
  }
  return tiles;
}

// Content-groottes met cache per (filePath,pageNum): de RUWE bytes, zodat
// zowel de prog-drempel (1 MB) als de engine-keuze (scene vanaf
// SCENE_CONTENT_BYTES) uit één goedkope meting komen. Onbekend/niet-Tauri => 0.
// null is reserved for a large file that requires page-only reads.
const _contentBytesCache = new Map();

export async function pageContentBytes(filePath, pageNum) {
  if (!filePath) return 0;
  const key = `${filePath}:${pageNum}`;
  // A viewport can request several tiles before the first probe returns.
  // Share the pending read. Closing the file forgets that promise too, so
  // a late answer cannot repopulate the cache for a reopened drawing.
  if (!_contentBytesCache.has(key)) _contentBytesCache.set(key, readContentBytes(filePath, pageNum));
  return _contentBytesCache.get(key);
}

async function readContentBytes(filePath, pageNum) {
  let bytes = 0;
  try {
    const { nativeRenderAvailable, invoke } = await import('../core/platform.js');
    if (nativeRenderAvailable()) {
      const _s0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
      const result = await invoke('page_content_size', { path: filePath, pageIndex: pageNum - 1 });
      if (result === null) return null;
      bytes = Number(result) || 0;
      perfMark(`page_content_size p${pageNum} ${Math.round(((typeof performance !== 'undefined' && performance.now) ? performance.now() : 0) - _s0)}ms (${(bytes / 1048576).toFixed(1)}MB)`);
    }
  } catch {
    bytes = 0;
  }
  return bytes;
}

/** Content-groottes van één document weg (tabblad gesloten). */
export function forgetContentBytes(filePath) {
  const prefix = `${filePath}:`;
  for (const k of Array.from(_contentBytesCache.keys())) {
    if (k.startsWith(prefix)) _contentBytesCache.delete(k);
  }
  for (const k of Array.from(_imageBytesCache.keys())) {
    if (k.startsWith(prefix)) _imageBytesCache.delete(k);
  }
}

// The scene engine refuses a page whose pictures come to more than this
// (render_tile_scene_region in src-tauri/src/lib.rs: `scene.image_bytes`),
// but only after it has read and parsed the whole file and built the page's
// scene: seconds and gigabytes on a set of scanned or tiled sheets. A page
// that names more stored image bytes than this in its resources goes to
// PDFium at once. A page whose named pictures are not all drawn may lose a
// scene it could have had; PDFium draws it the same.
export const SCENE_IMAGE_BYTES = 2_000_000;
const _imageBytesCache = new Map();
const _memorySources = new WeakMap();

// The open document's file as a range source: its own (a large file opened
// by range) or its bytes in memory. Null when neither is here.
async function fileSourceOf(filePath) {
  const { state } = await import('../core/state.js');
  const doc = (state.documents || []).find((d) => d?.filePath === filePath);
  if (doc?._rangeSource) return doc._rangeSource;
  const { getCachedPdfBytes } = await import('./loader.js');
  const bytes = getCachedPdfBytes(filePath);
  if (!bytes) return null;
  if (!_memorySources.has(bytes)) {
    _memorySources.set(bytes, { length: bytes.length, read: async (a, b) => bytes.subarray(a, Math.min(bytes.length, b)) });
  }
  return _memorySources.get(bytes);
}

/** Does the scene engine refuse page `pageNum` for its pictures? Cached per (filePath, pageNum). */
export async function pageImagesRefuseScene(filePath, pageNum) {
  if (!filePath) return false;
  const key = `${filePath}:${pageNum}`;
  if (_imageBytesCache.has(key)) return _imageBytesCache.get(key) > SCENE_IMAGE_BYTES;
  let bytes = 0;
  try {
    const source = await fileSourceOf(filePath);
    const t0 = performance.now();
    bytes = (source && await pageImageBytes(source, pageNum - 1)) || 0;
    perfMark(`page_image_bytes p${pageNum} ${Math.round(performance.now() - t0)}ms (${(bytes / 1048576).toFixed(1)}MB)`);
  } catch {
    bytes = 0;
  }
  _imageBytesCache.set(key, bytes);
  return bytes > SCENE_IMAGE_BYTES;
}

/**
 * Is deze pagina "zwaar" genoeg voor het progressieve pad? Vraagt de
 * gecomprimeerde content-stream-lengte op via het Tauri-command
 * page_content_size (goedkoop, geen decompressie) en vergelijkt met de drempel.
 * Gecachet per (filePath,pageNum); buiten Tauri altijd false.
 */
export async function isHeavyPage(filePath, pageNum) {
  const size = await pageContentBytes(filePath, pageNum);
  return size === null || isHeavyBytes(size);
}

// Engine-BELEID: PDFium is de basis-engine voor alles. De eigen engine
// (AEC-PDF v1, de parallelle tegel-scene) wordt uitsluitend ingezet waar
// performance dat afdwingt: extreme CAD-bladen in de MV-03-klasse (8,5 MB
// content → PDFium-parse 3-7 s en ~1,1 GB per worker; AEC-PDF v1 doet het
// volle blad in ~3 s met ~290 MB). Bewust hoog gelegd — AEC-PDF v1 wordt
// ondertussen doorontwikkeld tot volwaardige engine (clips, images, tekst-
// randgevallen) en de drempel zakt pas wanneer de corpus-benchmark
// (examples/corpus_diff.rs) dat per bladklasse aantoont.
const SCENE_CONTENT_BYTES = 6_000_000;

export function isSceneCandidateBytes(bytes) {
  return typeof bytes === 'number' && bytes > SCENE_CONTENT_BYTES;
}

export async function isExtremePage(filePath, pageNum) {
  const size = await pageContentBytes(filePath, pageNum);
  return size === null || isSceneCandidateBytes(size);
}

export function shouldSpreadPdfiumFallback(sceneWorthIt) {
  return !sceneWorthIt;
}

/**
 * Toont de viewport nog de pagina waarvoor deze run rendert? De generatie-
 * teller hieronder wordt alleen door een nieuwe progressieve START verhoogd;
 * wisselt de gebruiker naar een document of pagina die géén progressief pad
 * neemt (gewone whole-page render), dan bleef een lopende run "actueel" en
 * publiceerde hij zijn tussenstanden en eindbeeld over de nieuwe pagina heen
 * (MV-03 → B3: de plattegrond van MV-03 onder de annotaties van B3). Daarom
 * telt naast de generatie ook het doel van de run zelf. Puur, voor de test.
 * @param {{filePath: string, pageNum: number, rotation?: number}} run
 * @param {{active?: boolean, filePath?: string, pageNum?: number, rotation?: number}} vp
 */
export function runVolgtViewport(run, vp) {
  if (!run || !vp || !vp.active) return false;
  return vp.filePath === run.filePath
    && vp.pageNum === run.pageNum
    && (((vp.rotation || 0) % 360) + 360) % 360 === (((run.rotation || 0) % 360) + 360) % 360;
}

/**
 * The pixels one progressive run owns: its accumulator canvas and the
 * intermediate bitmap it last put on screen. A full-page accumulator and each
 * intermediate are up to 4096×4096×4 = 64 MB, so every exit of the run (done,
 * stale, failed, thrown) has to give them back, not wait for the GC.
 *
 * publish() snapshots the accumulator and shows it, unless the run is no longer
 * current or already settled, or a later publish of the same run got there
 * first. Every await is followed by that check, so a late un-awaited publish
 * (a preview landing) can never replace the run's final bitmap or a newer view.
 *
 * @param {{
 *   canvas: { width: number, height: number },
 *   makeBitmap: (canvas: any) => Promise<any>,
 *   isCurrent: () => boolean,
 *   show: (bitmap: any) => void,
 *   close?: (bitmap: any) => void,
 * }} opts
 */
export function createProgressiveSurface({ canvas, makeBitmap, isCurrent, show, close = closeBitmap }) {
  let settled = false;
  let intermediate = null;
  let requested = 0;
  let shown = 0;
  const drop = (bitmap) => { if (bitmap) { try { close(bitmap); } catch { /* already gone */ } } };
  const releaseCanvas = () => {
    try { canvas.width = 0; canvas.height = 0; } catch { /* nothing to free */ }
  };
  return {
    get settled() { return settled; },
    get intermediate() { return intermediate; },
    /** Show the accumulator as it is now. Never rejects. */
    async publish() {
      if (settled || !isCurrent()) return false;
      const seq = ++requested;
      let bitmap;
      try {
        bitmap = await makeBitmap(canvas);
      } catch {
        return false;
      }
      if (settled || !isCurrent() || seq < shown) { drop(bitmap); return false; }
      shown = seq;
      show(bitmap);
      const previous = intermediate;
      intermediate = bitmap;
      if (previous && previous !== bitmap) drop(previous);
      return true;
    },
    /**
     * The final bitmap of a complete run. Settles first, so a publish still in
     * flight drops its snapshot; then releases the accumulator and the last
     * intermediate. Null when the snapshot fails.
     */
    async finalize() {
      settled = true;
      let bitmap = null;
      try { bitmap = await makeBitmap(canvas); } catch { bitmap = null; }
      this.release();
      return bitmap;
    },
    /** Give back everything the run holds. Idempotent. */
    release() {
      settled = true;
      releaseCanvas();
      const last = intermediate;
      intermediate = null;
      drop(last);
    },
  };
}

// Generatie-teller voor stale-guards: elke start bumpt hem; na elke await checken
// we of onze generatie nog actueel is voor we viewport-state muteren. Zo kan een
// tragere in-flight progressieve render nooit een nieuwere (zoom/pagina/tab) over-
// schrijven — analoog aan _bitmapGen in bitmap-orchestrator.js.
let _progGen = 0;

export function cancelProgressiveRenderForFile(filePath) {
  if (_inflightKey?.startsWith(`${filePath}:`)) {
    ++_progGen;
    ++_restartToken;
    _inflightKey = null;
  }
}

// In-flight-dedupe: renderPage vuurt tijdens één open meerdere keren (open,
// fit, her-render). Zonder dedupe herstart elke aanroep de progressieve run
// (verse witte accumulator overschrijft de bijna-volle!). Zelfde doelrun
// (pad+pagina+schaal+rotatie) → meteen terugkeren (aanroepers zijn
// fire-and-forget; de lopende run publiceert zelf).
let _inflightKey = null;

/** Loopt er op dit moment een progressieve run? Gebruikt door de pre-warm
 *  (bitmap-orchestrator) om interactie-werk voorrang te geven. */
export function progressiveRunActive() {
  return _inflightKey !== null;
}

// The running run's accumulator, for a page preview that lands while the
// tiles are still coming in (page-preview.js).
let _previewSink = null;

/**
 * Draw a low-resolution preview of the page under the tiles of the running
 * run, where no tile is yet, and show the result. False when no run of this
 * page is filling, or it already started from a cached bitmap.
 */
export function offerPreviewToProgressiveRun(filePath, pageNum, rotation, bitmap) {
  const sink = _previewSink;
  if (!sink || sink.filePath !== filePath || sink.pageNum !== pageNum
      || (((sink.rotation || 0) % 360) + 360) % 360 !== (((rotation || 0) % 360) + 360) % 360) return false;
  return sink.take(bitmap);
}

// Herstart-demper: tijdens openen/fit wisselt de zoom een paar keer kort
// achter elkaar en zou elke wissel een verse run starten, terwijl de al
// ingediende tegels van de vorige run nog op de (gepinde) worker in de rij
// staan — die stale tegels kosten seconden per stuk. Een vervangende run
// wacht daarom kort; komt er binnen die tijd wéér een nieuwe schaal, dan
// wint die en vervalt deze stilletjes.
let _restartToken = 0;
const RESTART_DEBOUNCE_MS = 300;

/**
 * Progressieve whole-page render voor de actieve ZWARE raster-pagina. Rendert de
 * pagina tegel-voor-tegel via render_pdf_page_region (worker-pool) en publiceert
 * tussentijds een bijgewerkte viewport.currentBitmap zodat de tekening zichtbaar
 * invult. Het eind-composiet is pixel-equivalent aan de gewone whole-page render
 * (zelfde bucket + aaneensluitende regio's) en wordt in de page-bitmap-cache
 * gezet zodat zoom/pan/re-visit cache-hits blijven. Bij een tegel-fout valt hij
 * terug op één gewone render_pdf_page.
 */
export async function ensureProgressiveBitmapForCurrentView() {
  const { viewport } = await import('./pdf-viewport.js');
  const { invoke } = await import('../core/platform.js');
  const { computeZoomBucket, getBestAvailableBitmap, getCachedBitmap, setCachedBitmapEntry, ensureBitmapAtScale, wholePageRenderScale } =
    await import('./page-bitmap-cache.js');

  if (!viewport.active || !viewport.filePath || viewport.pageType !== 'raster') return;

  // Render-schaal: zoom*dpr, HARD gecapt op 4096 px langste as. Belangrijk: we
  // gebruiken de GECAPTE schaal direct, niet via computeZoomBucket — dat rondt
  // naar boven af en zou de cap overschrijden (bv. 6740 px i.p.v. 4096 op MV-03),
  // wat bij herhaald createImageBitmap tot een geheugen-crash leidde. cacheBucket
  // is enkel de cache-sleutel.
  const dpr = window.devicePixelRatio || 1;
  const maxAxisPt = Math.max(viewport.pageW, viewport.pageH);
  if (maxAxisPt <= 0) return;
  const capScale = MAX_BITMAP_AXIS_PX / maxAxisPt;
  let renderScale = Math.min(viewport.zoom * dpr, capScale);
  const rotation = viewport.rotation || 0;
  // Leg pagina-identiteit vast: de render gebruikt deze locals, niet live
  // viewport-velden, zodat een tab-/paginawissel nooit de verkeerde pagina rendert.
  const filePath = viewport.filePath;
  if (sourceWriteActive(filePath)) return;
  const sourceRevision = sourceRenderRevision(filePath);
  const pageNum = viewport.pageNum;
  const { nativeOcgSelectionForPath, nativeOcgRenderTicket } = await import('./native-ocg-selection.js');
  const selection = nativeOcgSelectionForPath(filePath);

  // Zelfde doelrun al bezig? Niet herstarten (zie _inflightKey).
  let runKey = `${filePath}:${pageNum}:${rotation}:${renderScale.toFixed(4)}:${selection.revision}:${sourceRevision}`;
  perfMark(`aanroep zoom=${viewport.zoom.toFixed(3)} scale=${renderScale.toFixed(3)} inflight=${_inflightKey ? 'ja' : 'nee'}`);
  if (_inflightKey === runKey) return;
  // SNELPAD vóór de herstart-demper: is de doel-bucket al gecachet, dan is
  // deze zoomstand per direct toonbaar — zonder 300 ms demper en zonder een
  // verse run te starten. Een eventuele lopende run op een ANDERE schaal is
  // daarmee achterhaald: de gen-bump maakt hem stale zodat hij de zojuist
  // getoonde weergave niet later met een verkeerde schaal overschrijft.
  {
    const hitBucket = computeZoomBucket(renderScale);
    const hit = getCachedBitmap(filePath, pageNum, rotation, hitBucket);
    if (hit && hit.bitmap) {
      perfMark(`cache-hit-direct bucket=${hitBucket} scale=${renderScale.toFixed(3)}`);
      ++_progGen;
      _inflightKey = null;
      viewport.currentBitmap = hit.bitmap;
      viewport.dirty = true;
      return;
    }
  }
  // Vervangt deze aanroep een LOPENDE run op een andere schaal? Even dempen
  // (zie _restartToken) zodat een fit-/zoomcascade één echte run oplevert.
  // Ná de demping gaan we door met de dán actuele schaal — de laatste
  // aanroep rendert dus altijd de eindstand.
  if (_inflightKey !== null) {
    const tok = ++_restartToken;
    await new Promise((r) => setTimeout(r, RESTART_DEBOUNCE_MS));
    if (tok !== _restartToken) return; // alweer vervangen door een nieuwere
    if (!viewport.active || viewport.filePath !== filePath || viewport.pageNum !== pageNum) return;
    renderScale = Math.min(viewport.zoom * dpr, capScale);
    if (!sourceRenderCurrent(filePath, sourceRevision)) return;
    runKey = `${filePath}:${pageNum}:${rotation}:${renderScale.toFixed(4)}:${selection.revision}:${sourceRevision}`;
    if (_inflightKey === runKey) return; // lopende run is al de juiste
  }
  const cacheBucket = computeZoomBucket(renderScale);
  const myGen = ++_progGen;
  // Stale zodra een nieuwere run start (generatie) óf de viewport een andere
  // pagina/document toont (zie runVolgtViewport).
  const actueel = () => myGen === _progGen
    && sourceRenderCurrent(filePath, sourceRevision)
    && nativeOcgSelectionForPath(filePath).revision === selection.revision
    && runVolgtViewport({ filePath, pageNum, rotation }, viewport);
  _inflightKey = runKey;

  // Al gerenderd op deze bucket? Meteen tonen en klaar.
  const exact = getCachedBitmap(filePath, pageNum, rotation, cacheBucket);
  if (exact && exact.bitmap) {
    perfMark(`cache-hit bucket=${cacheBucket} scale=${renderScale.toFixed(3)}`);
    viewport.currentBitmap = exact.bitmap;
    viewport.dirty = true;
    _inflightKey = null;
    return;
  }
  // Anders: toon vast de best beschikbare (lagere bucket) terwijl we renderen.
  const fallback = getBestAvailableBitmap(filePath, pageNum, rotation, cacheBucket);
  if (fallback && fallback.bitmap) {
    viewport.currentBitmap = fallback.bitmap;
    viewport.dirty = true;
  }

  // Volledige bitmapmaat (≤ 4096 px per as door de cap hierboven).
  const fullW = Math.max(1, Math.round(viewport.pageW * renderScale));
  const fullH = Math.max(1, Math.round(viewport.pageH * renderScale));

  // Accumulator-canvas. Zonder OffscreenCanvas-ondersteuning: gewone render.
  let acc, actx;
  try {
    acc = new OffscreenCanvas(fullW, fullH);
    actx = acc.getContext('2d');
    actx.fillStyle = '#ffffff';
    actx.fillRect(0, 0, fullW, fullH);
    // Seed met de beste beschikbare bitmap: tussenstanden zijn dan altijd
    // "oude weergave + nieuwe tegels" en kunnen nooit terugvallen naar wit.
    if (fallback && fallback.bitmap) {
      try { actx.drawImage(fallback.bitmap, 0, 0, fullW, fullH); } catch {}
    }
  } catch {
    if (acc) { try { acc.width = 0; acc.height = 0; } catch {} }
    if (_inflightKey === runKey) _inflightKey = null;
    const e = await ensureBitmapAtScale(filePath, pageNum, rotation, cacheBucket, wholePageRenderScale(renderScale, maxAxisPt, MAX_BITMAP_AXIS_PX));
    if (actueel() && e && e.bitmap) { viewport.currentBitmap = e.bitmap; viewport.dirty = true; }
    return;
  }

  // Publiceert de accumulator als viewport-bitmap en sluit de vorige
  // tussenstand na de swap; geeft accumulator en tussenstand terug op elk
  // einde van de run (zie createProgressiveSurface).
  const surface = createProgressiveSurface({
    canvas: acc,
    makeBitmap: async (canvas) => {
      const _p0 = performance.now();
      const bmp = await createImageBitmap(canvas);
      perfMark(`createImageBitmap ${fullW}x${fullH} ${Math.round(performance.now() - _p0)}ms`);
      return bmp;
    },
    isCurrent: actueel,
    show: (bmp) => { viewport.currentBitmap = bmp; viewport.dirty = true; },
  });
  const publish = () => surface.publish();

  // Tegelgrootte schaalt mee zodat het aantal region-renders HARD begrensd
  // blijft (~4 op de lange as → ~12 totaal). Belangrijk: op extreme vector-
  // pagina's betaalt élke tegel een flink deel van de display-list-walk, dus
  // meer tegels = meer totaaltijd. 6-12 tegels geeft zichtbare progressie én
  // een begrensde totaaltijd, op elke schaal.
  const tilePx = Math.max(TILE_MIN_PX, Math.ceil(Math.max(fullW, fullH) / 4));
  const tiles = computeTileGrid(fullW, fullH, tilePx);
  let failed = false;
  let lastPublish = 0;         // throttle tussentijdse publicaties
  const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
  let tilesDone = 0;
  // The tiles already in the accumulator: a preview is drawn around them.
  const doneRects = [];
  let seeded = !!(fallback && fallback.bitmap);
  const sink = {
    filePath, pageNum, rotation,
    take: (bmp) => {
      if (seeded || failed || surface.settled || !actueel() || tilesDone >= tiles.length) return false;
      seeded = true;
      try {
        actx.save();
        actx.beginPath();
        actx.rect(0, 0, fullW, fullH);
        for (const r of doneRects) actx.rect(r.px, r.py, r.pw, r.ph);
        actx.clip('evenodd');
        actx.drawImage(bmp, 0, 0, fullW, fullH);
        actx.restore();
      } catch { return false; }
      perfMark(`preview onder ${tilesDone} tegels`);
      void publish();
      return true;
    },
  };
  _previewSink = sink;
  const dropSink = () => { if (_previewSink === sink) _previewSink = null; };
  console.log(`[prog] start ${fullW}x${fullH}px, ${tiles.length} tegels (tile=${tilePx}px) p${pageNum}`);
  perfMark(`run-start ${fullW}x${fullH} ${tiles.length} tegels p${pageNum} scale=${renderScale.toFixed(3)}`);
  perfHeartbeat();

  const renderTile = async (t) => {
    if (!actueel() || failed || surface.settled) return;
    // output-pixel-tegel -> PDF-punt-regio (scale = renderScale => tegel = t.pw×t.ph px)
    const regionXPt = t.px / renderScale;
    const regionYPt = t.py / renderScale;
    const regionWPt = t.pw / renderScale;
    const regionHPt = t.ph / renderScale;
    let bytes;
    try {
      const _i0 = performance.now();
      const res = await invokeTileRegion({
        path: filePath, pageIndex: pageNum - 1,
        scale: renderScale, rotation,
        regionXPt, regionYPt, regionWPt, regionHPt,
        ocgVisibility: selection.ocgVisibility,
        // actueel() drops this run's tiles once the layer view changes.
        layerTicket: nativeOcgRenderTicket(selection),
        // A newer run bumps _progGen, and every result below is discarded
        // once myGen !== _progGen: the pool may drop this tile while queued.
        renderLane: PROGRESSIVE_LANE, renderGeneration: myGen,
      });
      bytes = res instanceof Uint8Array ? res : new Uint8Array(res);
      perfMark(`tegel-invoke ${t.pw}x${t.ph} ${Math.round(performance.now() - _i0)}ms (${(bytes.length / 1048576).toFixed(1)}MB)`);
    } catch (error) {
      // Dropped for a newer run: this run is stale, not failed.
      if (isRenderSuperseded(error)) return;
      failed = true;
      return;
    }
    if (myGen !== _progGen || surface.settled) return;
    if (!bytes || bytes.length <= 8) return;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, 8);
    const w = dv.getUint32(0, true);
    const h = dv.getUint32(4, true);
    if (w * h * 4 !== bytes.length - 8) return;
    const rgba = new Uint8ClampedArray(bytes.buffer, bytes.byteOffset + 8, w * h * 4);
    const _b0 = performance.now();
    actx.putImageData(new ImageData(rgba, w, h), t.px, t.py);
    doneRects.push(t);
    const _bMs = performance.now() - _b0;
    if (_bMs > 5) perfMark(`putImageData ${w}x${h} ${Math.round(_bMs)}ms`);
    tilesDone++;
    // Tussenstand publiceren: de EERSTE tegel direct (snelste eerste content),
    // daarna getthrottled zodat grote pagina's niet te veel volledige-canvas-
    // bitmaps maken.
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    if (tilesDone === 1) {
      console.log(`[prog] eerste tegel @${Math.round(now - t0)}ms`);
      lastPublish = now;
      await publish();
    } else if (now - lastPublish >= 300) {
      lastPublish = now;
      await publish();
    }
  };

  // De tegels worden GESPREID over de pool (zie invokeTileRegion: spread=true),
  // dus CONC bepaalt hoeveel workers tegelijk werken. CONC=4 = alle vier de
  // workers parallel op één blad; dat brengt een NKD1a-blad van ~6 s (serieel)
  // naar ~1,5 s. Hoger dan het aantal workers heeft geen zin. Tegels die bij
  // een gen-wissel nog in de rij staan, laat de pool vallen (renderLane/
  // renderGeneration); alleen tegels die al op een worker lopen, renderen af.
  const CONC = 4;
  let idx = 0;
  let finalBmp = null;
  try {
    const workers = Array.from({ length: CONC }, async () => {
      while (idx < tiles.length && actueel() && !failed) {
        const t = tiles[idx++];
        await renderTile(t);
      }
    });
    await Promise.all(workers);
    dropSink();
    if (!actueel()) { perfMark(`run-STALE na ${tilesDone} tegels (scale=${renderScale.toFixed(3)})`); return; }

    if (failed) {
      // Terugval: één gewone whole-page render via de bestaande cache-weg.
      // Accumulator en tussenstand eerst terug: de terugval rendert zelf
      // weer een volle bitmap.
      perfMark(`run-GEFAALD na ${tilesDone} tegels`);
      console.warn('[prog] tegel-fout — terugval naar whole-page render');
      surface.release();
      if (_inflightKey === runKey) _inflightKey = null;
      const e = await ensureBitmapAtScale(filePath, pageNum, rotation, cacheBucket, wholePageRenderScale(renderScale, maxAxisPt, MAX_BITMAP_AXIS_PX));
      if (actueel() && e && e.bitmap) { viewport.currentBitmap = e.bitmap; viewport.dirty = true; }
      return;
    }

    // Klaar: cache de volledige bitmap (zoom/pan/re-visit = cache-hit). De
    // surface sluit de laatste tussenstand en geeft de accumulator terug; de
    // finalBmp blijft leven in de cache/viewport.
    finalBmp = await surface.finalize();
    if (!finalBmp) return; // snapshot failed: nothing to show or cache
    if (!actueel()) { closeBitmap(finalBmp); finalBmp = null; return; }
  } finally {
    dropSink();
    surface.release();
    if (_inflightKey === runKey && !finalBmp) _inflightKey = null;
  }
  const _c0 = performance.now();
  // Het eindbeeld is compleet en klopt voor zíjn pagina: altijd cachen (een
  // terugkeer naar die pagina is dan een cache-hit). Alleen tonen als de
  // viewport hem nog toont.
  if (!setCachedBitmapEntry(filePath, pageNum, rotation, cacheBucket, finalBmp, fullW, fullH, renderScale, sourceRevision)) {
    if (_inflightKey === runKey) _inflightKey = null;
    return;
  }
  if (actueel()) {
    viewport.currentBitmap = finalBmp;
    viewport.dirty = true;
  } else {
    perfMark(`run-klaar maar viewport elders (${String(viewport.filePath).split(/[\\/]/).pop()} p${viewport.pageNum}) — niet gepubliceerd`);
  }
  perfMark(`setCachedBitmapEntry ${Math.round(performance.now() - _c0)}ms`);
  if (_inflightKey === runKey) _inflightKey = null;
  const tEnd = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
  console.log(`[prog] klaar @${Math.round(tEnd - t0)}ms (${tiles.length} tegels)`);
  perfMark(`run-klaar na ${Math.round(tEnd - t0)}ms`);

  // Thumbnail alsnog laten maken: die is voor zware pagina's uitgesteld
  // (zie left-panel renderThumbnailToDataURL) en knipt nu gratis uit de
  // zojuist gecachete whole-page-bitmap.
  try {
    const _t1 = performance.now();
    const lp = await import('../ui/panels/left-panel.js');
    lp.invalidateThumbnail(pageNum);
    perfMark(`invalidateThumbnail ${Math.round(performance.now() - _t1)}ms`);
  } catch { /* thumbnail is best-effort */ }

  // 300%-pre-cache: warm de zoom-tegels voor de huidige view alvast op zodat
  // gecentreerd inzoomen direct scherp is. Fire-and-forget; de pre-warm stopt
  // zelf bij tab-/paginawissel.
  try {
    const orch = await import('./bitmap-orchestrator.js');
    orch.prewarmZoomTiles(filePath, pageNum);
  } catch { /* pre-warm is best-effort */ }
}
