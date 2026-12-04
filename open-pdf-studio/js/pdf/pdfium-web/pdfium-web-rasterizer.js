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
    try { worker.terminate(); } catch { /* gone */ }
    worker = null;
    geopend = new WeakMap();
    openLijst.length = 0;
    console.log('[pdfium-web] worker renewed: its heap passed the mark');
  }, RECYCLE_DELAY_MS);
}

function vraag(bericht, transfer = []) {
  const w = zorgVoorWorker();
  const id = ++volgnummer;
  return new Promise((resolve, reject) => {
    wachtend.set(id, { resolve, reject });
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
    p.catch(() => { kapotteBytes.add(source); geopend.delete(source); });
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
 */
export function pdfiumWebRasterizer({ bytes, inTauri, voorkeur, ocgAfwijkend, toonNms }) {
  if (!pdfiumWebToegestaan({ inTauri, voorkeur, heeftBytes: !!bytes?.length, ocgAfwijkend, moduleKapot,
    docKapot: bytes ? kapotteBytes.has(bytes) : false })) return null;

  async function teken(page, viewport, k, uitsnede, breedte, hoogte, renderParams) {
    if (moduleKapot || kapotteBytes.has(bytes)) return null;
    try {
      // PDF.js levert ook voor een PDF zonder /UserUnit expliciet 1.
      // Ontbrekende of ongeldige metadata blijft bij de PDF.js-renderroute.
      const userUnit = page.userUnit;
      if (!Number.isFinite(userUnit) || userUnit <= 0) return null;
      const docKey = await openDoc(bytes);
      const basis = page.getViewport({ scale: 1, rotation: page.rotate || 0 });
      const matrix = pdfiumMatrix({
        W: basis.width, H: basis.height,
        rotatie: extraRotatie(viewport.rotation, page.rotate),
        schaal: viewport.scale, k, userUnit, minX: uitsnede.minX, minY: uitsnede.minY,
      });
      const t0 = performance.now();
      const antwoord = await vraag({ type: 'render', docKey, pageIndex: page.pageNumber - 1,
        width: breedte, height: hoogte, matrix, show: toonNms(page, renderParams) });
      const canvas = naarRaster(antwoord);
      if (antwoord.heapBytes > RECYCLE_BYTES) recycleWhenIdle();
      console.log(`[pdfium-web] render ${breedte}x${hoogte}: PDFium ${antwoord.ms} ms, totaal ${Math.round(performance.now() - t0)} ms`);
      return canvas;
    } catch (e) {
      console.warn('[pdfium-web] terug naar PDF.js:', e?.message || e);
      if (/LoadMemDocument|niet geopend/.test(String(e?.message))) kapotteBytes.add(bytes);
      return null;
    }
  }

  return {
    naam: 'pdfium',
    /** Hele pagina op k bitmap-px per CSS-px; canvas van breedte x hoogte, of null. */
    renderPagina: ({ page, viewport, k, breedte, hoogte, renderParams }) =>
      teken(page, viewport, k, { minX: 0, minY: 0 }, breedte, hoogte, renderParams),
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
