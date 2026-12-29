// PDFium-pixels voor de webversie: de kant van de hoofdthread.
//
// pdfjs-canvas-render.js en pdfjs-detail-layer.js hebben één inhaakpunt, een
// optioneel `rasterizer`-object. Deze module levert dat object zolang PDFium
// (WebAssembly, pdfium-web-worker.js) de pagina kan tekenen; anders null, en
// dan tekent PDF.js zoals voorheen. Wanneer niet:
//  - in de Tauri-schil (daar rastert de native PDFium; de PDF.js-route is daar
//    alleen voor lege documenten);
//  - de voorkeur "Pagina's tekenen met PDFium" staat uit;
//  - er zijn geen bytes van het document (leeg document, nog niet gecachet);
//  - de gebruiker zette PDF-lagen (OCG) anders dan het bestand: PDFium volgt
//    alleen de standaardstand van het bestand (/D), PDF.js kent de keuze;
//  - het laden of tekenen in PDFium mislukte (dan blijft het voor dat
//    document bij PDF.js, en na een fout in de module voor de hele sessie).

import { pdfiumMatrix, extraRotatie } from './pdfium-matrix.js';
import { createRenderQueue, ON_SCREEN, BACKGROUND, DROPPED } from './render-queue.js';
import { createSheetPixels } from './sheet-pixels.js';
import { registerBitmapCache, enforceBitmapBudget } from '../bitmap-budget.js';

/** Regels voor "mag PDFium deze pagina tekenen" (puur; zie pdfiumWebRasterizer). */
export function pdfiumWebToegestaan({ inTauri, voorkeur, heeftBytes, ocgAfwijkend, moduleKapot, docKapot }) {
  return !inTauri && voorkeur !== false && !!heeftBytes && !ocgAfwijkend && !moduleKapot && !docKapot;
}

let worker = null;
let volgnummer = 0;
const wachtend = new Map();
let moduleKapot = false;
let geopend = new WeakMap(); // bytes (Uint8Array) or range source -> Promise<docKey>
const kapotteBytes = new WeakSet();
let docTeller = 0;

function zorgVoorWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('./pdfium-web-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const { id, ...rest } = e.data || {};
    const w = wachtend.get(id);
    if (!w) return;
    wachtend.delete(id);
    if (rest.ok) w.resolve(rest); else w.reject(new Error(rest.error || 'PDFium-worker'));
  };
  worker.onerror = (e) => {
    console.warn('[pdfium-web] worker-fout:', e?.message, e?.filename, e?.lineno);
    moduleKapot = true;
    for (const w of wachtend.values()) w.reject(new Error(e?.message || 'PDFium-worker kapot'));
    wachtend.clear();
  };
  return worker;
}

// A WebAssembly heap never shrinks: after a heavy sheet the worker kept its
// high-water mark (185 MB on a scanned run of a drawing set) for the rest of
// the session. Above RECYCLE_BYTES, once nothing waits on the worker, it is ended
// and the next render starts a fresh one; documents read by range reopen
// cheaply (the cross-reference table only).
export const RECYCLE_BYTES = 128 * 1024 * 1024;
// Right after the render that passed the mark (as soon as nothing waits on the
// worker): a scanned sheet took the heap to 1.5 GB and it held that until the
// worker was idle for a while.
const RECYCLE_DELAY_MS = 50;
let recycleTimer = null;

function recycleWhenIdle() {
  if (recycleTimer) return;
  recycleTimer = setTimeout(() => {
    recycleTimer = null;
    if (!worker) return;
    if (wachtend.size > 0) { recycleWhenIdle(); return; }
    endWorker();
    console.log('[pdfium-web] worker renewed: its heap passed the mark');
  }, RECYCLE_DELAY_MS);
}

function endWorker() {
  try { worker?.terminate(); } catch { /* gone */ }
  worker = null;
  swollenBy = null;
  parsedOnScreen = null;
  geopend = new WeakMap();
  openLijst.length = 0;
}

// The sheet whose render took the heap past RECYCLE_BYTES, until the worker is
// renewed. Work waiting in the queue would keep the idle timer from ever
// firing, so the worker is renewed before another sheet is drawn on top of it.
let swollenBy = null;
// The sheet on screen this worker last drew: it still holds that page parsed.
let parsedOnScreen = null;

const INTERRUPTED = new Error('PDFium worker interrupted for the sheet on screen');

const queue = createRenderQueue({
  beforeStart(job) {
    if (swollenBy && swollenBy !== job.sheet && wachtend.size === 0) endWorker();
  },
  // PDFium cannot stop halfway: end the worker. A document read by range
  // opens again from its cross-reference; one held in memory would have to be
  // copied into the new worker whole, so there the render is waited for.
  interrupt(running, job) {
    if (!running.byRange) return false;
    // A zoom on the sheet the worker has parsed is quicker after a short wait
    // than in a new worker that has to parse it again.
    if (parsedOnScreen === job.sheet) return false;
    for (const w of wachtend.values()) if (!['render', 'openUrl', 'close'].includes(w.type)) return false;
    const pending = [...wachtend.values()];
    wachtend.clear();
    endWorker();
    for (const w of pending) w.reject(INTERRUPTED);
    return true;
  },
});

const sheets = createSheetPixels();
registerBitmapCache('pdfium-web-sheets', { bytes: sheets.bytes, evictOldest: sheets.evictOldest });
const drawing = new Map(); // sheet key -> the queued render of it
const sourceIds = new WeakMap(); // bytes or range source -> number, for the keys
let sourceCount = 0;
function sourceId(source) {
  if (!sourceIds.has(source)) sourceIds.set(source, ++sourceCount);
  return sourceIds.get(source);
}

function vraag(bericht, transfer = []) {
  const w = zorgVoorWorker();
  const id = ++volgnummer;
  return new Promise((resolve, reject) => {
    wachtend.set(id, { resolve, reject, type: bericht.type });
    w.postMessage({ id, ...bericht }, transfer);
  });
}

// Hoeveel documenten de worker open houdt (elk: de bytes plus PDFium's
// geparste pagina's). Na opslaan krijgt een document nieuwe bytes; het oude
// exemplaar valt er dan vanzelf uit.
export const MAX_OPEN_DOCS = 3;
const openLijst = []; // [{ bytes, docKey }] oudste eerst

// A document read by range (staged-range.js: { url, length }): the worker
// reads its blocks itself; nothing of it is copied here.
function openSource(source) {
  let p = geopend.get(source);
  const i = openLijst.findIndex((o) => o.bytes === source);
  if (i >= 0) openLijst.push(...openLijst.splice(i, 1));
  if (!p) {
    const docKey = `d${++docTeller}`;
    p = vraag({ type: 'openUrl', docKey, url: source.url, length: source.length }).then(() => docKey);
    p.catch((e) => {
      if (e !== INTERRUPTED) kapotteBytes.add(source);
      if (geopend.get(source) === p) geopend.delete(source);
    });
    geopend.set(source, p);
    openLijst.push({ bytes: source, docKey });
    while (openLijst.length > MAX_OPEN_DOCS) {
      const oud = openLijst.shift();
      geopend.delete(oud.bytes);
      vraag({ type: 'close', docKey: oud.docKey }).catch(() => {});
    }
  }
  return p;
}

const isRangeSource = (b) => !!b && typeof b.url === 'string' && Number.isFinite(b.length) && !(b instanceof Uint8Array);
const openDoc = (b) => (isRangeSource(b) ? openSource(b) : openBytes(b));

/** Closes a document's copy in the PDFium worker (its tab closed). */
export function closePdfiumWeb(bytesOrSource) {
  sheets.dropSource(bytesOrSource);
  const i = openLijst.findIndex((o) => o.bytes === bytesOrSource);
  if (i < 0) return;
  const [oud] = openLijst.splice(i, 1);
  geopend.delete(oud.bytes);
  vraag({ type: 'close', docKey: oud.docKey }).catch(() => {});
}

function openBytes(bytes) {
  let p = geopend.get(bytes);
  const i = openLijst.findIndex((o) => o.bytes === bytes);
  if (i >= 0) openLijst.push(...openLijst.splice(i, 1));
  if (!p) {
    const docKey = `d${++docTeller}`;
    const kopie = bytes.slice().buffer; // de cache-bytes blijven van de saver
    p = vraag({ type: 'open', docKey, bytes: kopie }, [kopie]).then(() => docKey);
    p.catch(() => { kapotteBytes.add(bytes); geopend.delete(bytes); });
    geopend.set(bytes, p);
    openLijst.push({ bytes, docKey });
    while (openLijst.length > MAX_OPEN_DOCS) {
      const oud = openLijst.shift();
      geopend.delete(oud.bytes);
      vraag({ type: 'close', docKey: oud.docKey }).catch(() => {});
    }
  }
  return p;
}

// The worker's pixels, written straight into the canvas that shows them
// (pixelsInto): no second canvas or ImageBitmap in between. Drawing either
// onto the page canvas made the WebView keep a decoded copy per render.
function naarRaster(antwoord) {
  return { pixels: true, width: antwoord.width, height: antwoord.height, rgba: antwoord.rgba };
}


/**
 * Het rasterizer-object voor dit document, of null (PDF.js tekent).
 * @param {object} o
 * @param {Uint8Array|null} o.bytes      de bytes van het document
 * @param {boolean} o.inTauri
 * @param {boolean} [o.voorkeur]         state.preferences.pdfiumWebRender
 * @param {boolean} o.ocgAfwijkend       PDF-lagen anders dan het bestand
 * @param {(page: object, renderParams: object|null) => string[]|null} o.toonNms
 *   /NM's van de markeringen die met hun eigen uiterlijk getekend worden, of
 *   null (geen annotaties)
 * @param {number} [o.revision]          the version of the file these bytes are
 */
export function pdfiumWebRasterizer({ bytes, inTauri, voorkeur, ocgAfwijkend, toonNms, revision = 0 }) {
  if (!pdfiumWebToegestaan({ inTauri, voorkeur, heeftBytes: !!bytes?.length, ocgAfwijkend, moduleKapot,
    docKapot: bytes ? kapotteBytes.has(bytes) : false })) return null;

  async function teken(page, viewport, k, uitsnede, breedte, hoogte, renderParams,
    { priority = ON_SCREEN, wanted = null, keep = false } = {}) {
    if (moduleKapot || kapotteBytes.has(bytes)) return null;
    try {
      // PDF.js levert ook voor een PDF zonder /UserUnit expliciet 1.
      // Ontbrekende of ongeldige metadata blijft bij de PDF.js-renderroute.
      const userUnit = page.userUnit;
      if (!Number.isFinite(userUnit) || userUnit <= 0) return null;
      const basis = page.getViewport({ scale: 1, rotation: page.rotate || 0 });
      const rotation = extraRotatie(viewport.rotation, page.rotate);
      const matrix = pdfiumMatrix({
        W: basis.width, H: basis.height,
        rotatie: rotation,
        schaal: viewport.scale, k, userUnit, minX: uitsnede.minX, minY: uitsnede.minY,
      });
      const show = toonNms(page, renderParams);
      const sheet = `${sourceId(bytes)}|${page.pageNumber}`;
      const work = async (job) => {
        const docKey = await openDoc(bytes);
        const t0 = performance.now();
        const antwoord = await vraag({ type: 'render', docKey, pageIndex: page.pageNumber - 1,
          width: breedte, height: hoogte, matrix, show, passing: job.priority !== ON_SCREEN });
        if (job.priority === ON_SCREEN) parsedOnScreen = sheet;
        if (antwoord.heapBytes > RECYCLE_BYTES) { swollenBy = sheet; recycleWhenIdle(); }
        console.log(`[pdfium-web] render ${breedte}x${hoogte}: PDFium ${antwoord.ms} ms, totaal ${Math.round(performance.now() - t0)} ms`);
        return antwoord;
      };
      const request = { sheet, priority, wanted, work, byRange: isRangeSource(bytes) };
      if (!keep) {
        const antwoord = await queue.add(request).promise;
        return antwoord === DROPPED ? DROPPED : naarRaster(antwoord);
      }
      // Everything the pixels depend on: the file's version, the sheet, how
      // it lies on the bitmap and which markups are drawn into it.
      const key = `${sheet}|${revision}|${breedte}x${hoogte}|${matrix.join(',')}|${JSON.stringify(show)}`;
      const held = sheets.get(key);
      if (held) return naarRaster(held);
      let pending = drawing.get(key);
      if (pending) pending.raise(priority);
      else {
        pending = queue.add(request);
        drawing.set(key, pending);
        const done = () => { if (drawing.get(key) === pending) drawing.delete(key); };
        pending.promise.then((antwoord) => {
          done();
          if (antwoord === DROPPED || kapotteBytes.has(bytes)) return;
          sheets.set(key, { rgba: antwoord.rgba, width: antwoord.width, height: antwoord.height,
            source: bytes, page: page.pageNumber, rotation, plain: !show });
          enforceBitmapBudget();
        }, done);
      }
      const antwoord = await pending.promise;
      return antwoord === DROPPED ? DROPPED : naarRaster(antwoord);
    } catch (e) {
      console.warn('[pdfium-web] terug naar PDF.js:', e?.message || e);
      if (/LoadMemDocument|niet geopend/.test(String(e?.message))) kapotteBytes.add(bytes);
      return null;
    }
  }

  return {
    naam: 'pdfium',
    /**
     * Hele pagina op k bitmap-px per CSS-px; canvas van breedte x hoogte, of null.
     * With a `priority` below ON_SCREEN (render-queue.js) and `wanted`, a
     * render nobody waits for yet: it can come back as DROPPED.
     */
    renderPagina: ({ page, viewport, k, breedte, hoogte, renderParams, priority, wanted }) =>
      teken(page, viewport, k, { minX: 0, minY: 0 }, breedte, hoogte, renderParams, { priority, wanted, keep: true }),
    /** A small picture of the page without markups (thumbnail, preview); pixels, DROPPED or null. */
    renderSmall: ({ page, viewport, k, width, height, wanted }) =>
      teken(page, viewport, k, { minX: 0, minY: 0 }, width, height, null, { priority: BACKGROUND, wanted }),
    /** The pixels of a sheet already drawn whole, without markups in them, or null. */
    drawnSheet(page, viewport) {
      const rotation = extraRotatie(viewport.rotation, page.rotate);
      const held = sheets.find((s) => s.source === bytes && s.page === page.pageNumber && s.rotation === rotation && s.plain);
      return held ? naarRaster(held) : null;
    },
    /** Uitsnede (viewport-CSS-px) op dpr; canvas, of null. */
    renderUitsnede: ({ page, viewport, uitsnede, dpr, breedte, hoogte, renderParams }) =>
      teken(page, viewport, dpr, uitsnede, breedte, hoogte, renderParams),
  };
}

/**
 * Opens the document in the PDFium worker ahead of the first render, while
 * PDF.js reads the structure: the copy into the worker and PDFium's load of
 * a large set no longer wait in front of the first page.
 */
export function preopenPdfiumWeb(bytes) {
  if (moduleKapot || !bytes?.length || kapotteBytes.has(bytes)) return;
  openDoc(bytes).catch(() => {});
}

/** Vroeg opstarten (wasm ophalen en compileren) zodra een document opent. */
export function warmPdfiumWebOp() {
  if (moduleKapot) return;
  vraag({ type: 'ping' }).catch(() => { moduleKapot = true; });
}

/** Alleen voor tests. */
export function _zetModuleKapot(v) { moduleKapot = !!v; }
