import { openSpaceShortfall, openSpaceMessage } from './saver/range-save.js';
import { perfRecord } from '../core/perf.js';
import { state, getNextUntitledName, getActiveDocument } from '../core/state.js';
import { clearUndoHistory } from '../core/undo-stacks.js';
import { onDocumentClosed } from '../core/document-lifecycle.js';
import { showLoading, hideLoading } from '../ui/chrome/dialogs.js';
import { updateAllStatus } from '../ui/chrome/status-bar.js';
import { setViewMode, fitPage, presetFitScale } from './renderer.js';
import { generateThumbnails, refreshActiveTab } from '../ui/panels/left-panel.js';
import { createTab, updateWindowTitle, markDocumentModified } from '../ui/chrome/tabs.js';
import * as pdfjsLib from 'pdfjs-dist';
import { isTauri, isMobile, nativeRenderAvailable, readBinaryFile, openFileDialog, lockFile, invoke, authorizePath } from '../core/platform.js';
import { PDFDocument } from 'pdf-lib';
import { loadReadable } from './saver/protected-pdf.js';
// pdf-lib reads the non-number words an older save could write (pdf-lib-nonfinite.js).
import './pdf-lib-nonfinite.js';
import { resetAnnotationStorage } from './form-layer.js';
import { addRecentFile, getRecentFiles } from '../mobile/recent-files.js';
import { resumeReaderTracking } from './reader-mode-view.js';
import { extractFileName } from '../core/platform.js';
import i18next from '../i18n/config.js';
import { showMessage, refreshAnnotationLayers } from '../bridge.js';
import { verifieerHandtekeningen } from './handtekeningen/verificatie.js';
import { edition } from '../editions/active.js';

// Sub-module imports
import { extractAnnotationColors, applyDeferredRichText } from './loader/color-extraction.js';
import { extractStampImagesHybrid } from './loader/image-extraction.js';
import { pageAnnotations, keepPageAnnotations } from './page-annotations.js';
import { buildStampSheet } from './loader/stamp-sheet.js';
import { renderStampSheet } from './loader/stamp-sheet-render.js';
import { convertAndPushAnnotations as _convertAndPushAnnotations } from './loader/convert-page.js';
import { markupIdPlan } from '../annotations/durable-markup-id.js';
import { markupIdClaims } from './loader/markup-id-claims.js';
import { markupIdPageOrder, setMarkupIdPageOrder } from './markup-id-page-order.js';
import { loadIfNeeded } from './queued-load.js';
import { pasGelezenLagenToe } from './saver/annotatie-lagen.js';
import { readCatalogFields } from './pdf-lib-catalog.js';
import { PdfLibSession, WorkerUnavailable, workersUsable, forgetPdfLibReads } from './pdf-lib-session.js';
import { readRangeDocument, SAVE_READ_MAX_BYTES } from './range-document.js';
import { rememberRangeSource, guardAfterRefusal } from './refused-ranges.js';
import { applyMarkupColumns } from './markup-columns.js';
import { bewaar as bewaarKnipsel } from '../annotations/vector-snippet-store.js';
import { writeUntitledBacking } from './untitled-backing.js';
import { getTemplateDirs } from './template-scope.js';
import { sourceRenderRevision, sourceWriteActive } from './source-render-revision.js';
import { isLargeOpen, openAnnotationWindow, pageTypeChunks, LARGE_FILE_BYTES, RANGE_OPEN_BYTES } from './large-open.js';
import { closePageReaders, memoryRangeSource, readerFonts, readerImages } from './page-readers.js';

export { closePageReaders };
import { yieldToMain } from '../core/yield-to-main.js';
import { $RAW } from 'solid-js/store';
import { noteActivity } from './pdfjs-idle-cleanup.js';
import { pdfjsWorkerSrc } from './pdfjs-worker-src.js';
import { ownCatalogAnswers, loadOwnCatalog } from './own-catalog.js';
import { FileRangeSource, createRangeTransport, onRangeSourceFailed, RANGE_CHUNK_BYTES } from './file-range.js';
import { rememberDiskIdentity, forgetDiskIdentity, forgetAllDiskIdentities, moveDiskIdentity } from './disk-identity.js';
import { documentName } from '../core/document-name.js';
import { noteFileFailure } from '../core/problem-log.js';
import { noteUnreadSheet, forgetUnreadSheet, forgetUnreadSheets, unreadMarkupSheets, UNREAD_FAILED, UNREAD_TOO_LARGE } from './unread-markups.js';
import { unreadDrawingNotice } from './unread-markups-words.js';


// Cache for original PDF bytes (used by saver to avoid re-reading)
const originalBytesCache = new Map(); // filePath -> Uint8Array

// A large file is not read whole at open: PDF.js reads it by range through
// a FileRangeSource (file-range.js), kept here by path. getPdfBytes reads
// the whole opened version on demand, in chunks, and caches it; from then
// on the source serves PDF.js from those same bytes and lets the file go.
const rangeSources = new Map(); // filePath -> FileRangeSource
const wholeReads = new Map();   // filePath -> Promise<Uint8Array>

const PDFJS_OPTIONS = {
  cMapUrl: '/pdfjs/web/cmaps/',
  cMapPacked: true,
  standardFontDataUrl: '/pdfjs/web/standard_fonts/',
  wasmUrl: '/pdfjs/web/wasm/',
  isEvalSupported: false,
  verbosity: 0,
};

// A range PDF.js asked for that is too long to read on this device (one
// stream: a picture a sheet draws, an attached file), said once per set
// (a save by range moves the set to a new source). From then on every read
// that needs it fails at once (refused-ranges.js).
const toldTooLong = new Set();
function sayTooLongToRead(source, error) {
  guardAfterRefusal(source).catch(() => {});
  const key = source.path || source;
  if (toldTooLong.has(key)) return;
  toldTooLong.add(key);
  showMessage(i18next.t('tabletPartTooLargeToRead', {
    defaultValue: 'Part of this set is too large to read on this tablet ({{mb}} MB in one piece). The sheet that holds it cannot be searched here, and may not show all of it; open the set on a computer for that.',
    mb: Math.ceil(error.bytes / 1048576),
  }));
}

// PDF.js over a range source: only the ranges a page needs, no background
// fetch of the rest of the file.
function pdfjsRangeParams(source) {
  return {
    ...PDFJS_OPTIONS,
    range: createRangeTransport(pdfjsLib, source, null, { onTooLong: (error) => sayTooLongToRead(source, error) }),
    // On very large tablet sets a page-tree walk can need one otherwise
    // unused chunk per sheet. Keep that first read and the worker smaller.
    rangeChunkSize: source.openChunkSize ?? RANGE_CHUNK_BYTES,
    disableAutoFetch: true,
    disableStream: true,
  };
}

// Until the task resolves, the tab has no PDF.js document for the close
// path to destroy. A range that failed or a tab closed in this interval
// must release the worker and the file-open queue even when PDF.js is
// still waiting for the first bytes.
async function loadPdfjs(params, closed) {
  const task = pdfjsLib.getDocument(params);
  const waits = [task.promise];
  if (closed) waits.push(closed);
  const range = params.range;
  if (range) waits.push(new Promise((_, reject) => { range.onOpenError = reject; }));
  try {
    const pdf = await Promise.race(waits);
    if (!pdf) throw new Error('Document closed during open');
    return pdf;
  } catch (error) {
    try { await task.destroy?.(); } catch { /* the original error explains the failed open */ }
    throw error;
  } finally {
    if (range) range.onOpenError = null;
  }
}

/** A PDF.js document over a range source (`extra`: more getDocument options). */
function getRangeDocument(source, extra = {}, closed = null) {
  return loadPdfjs({ ...pdfjsRangeParams(source), ...extra }, closed)
    .then((pdfDoc) => { rememberRangeSource(pdfDoc, source); return pdfDoc; });
}

// Once per opened file (a source reports its first failure only).
onRangeSourceFailed((source) => {
  console.error('[loader] file changed on disk while open:', source.path);
  showMessage(i18next.t('fileChangedOnDisk', {
    defaultValue: 'This file was changed by another program while it was open. Close it and open it again to see the current version.',
  }));
});

/**
 * The bytes in the cache for `filePath`: a large file opened by range has
 * none until getPdfBytes read it. Use getPdfBytes where the whole file is
 * needed.
 */
export function getCachedPdfBytes(filePath) {
  return originalBytesCache.get(filePath);
}

/**
 * The range source a document reads through on Android (staged-range.js,
 * with its ocudoc `url`), or undefined: the PDFium worker reads it by range.
 */
export function getStagedRangeSource(filePath) {
  const source = rangeSources.get(filePath);
  return source && typeof source.url === 'string' ? source : undefined;
}

/**
 * A save by range wrote a new version of `doc`'s file (saver/range-save.js),
 * handed back as a staged read (platform.js mobileDocumentAppend): the
 * document reads that version from now on, in PDF.js, the PDFium worker and
 * the pdf-lib reads (saved-generation.js).
 */
export async function adoptSavedGeneration(doc, previous, generation) {
  const { moveToSavedGeneration } = await import('./saved-generation.js');
  return moveToSavedGeneration(doc, previous, generation, {
    openPdfjs: (source) => getRangeDocument(source),
    forgetReads: (d) => forgetPdfLibReads(d),
    register: (d, source) => {
      // A simultaneous export can have cached the previous file while
      // the native writer was replacing it. New readers must start fresh.
      const replace = (path) => {
        rangeSources.set(path, source);
        originalBytesCache.delete(path);
        wholeReads.delete(path);
        forgetDiskIdentity(path);
      };
      if (!rangeSources.has(d.filePath)) replace(d.filePath);
      for (const [path, s] of rangeSources) if (s === previous) replace(path);
    },
    closePdfium: (source) => {
      import('./pdfium-web/pdfium-web-rasterizer.js').then((m) => m.closePdfiumWeb(source)).catch(() => {});
    },
    protect: (d) => _attachPdfDocGetPageRecovery(d, d.filePath),
    stillOpen: () => state.documents.includes(doc),
  });
}

/** The PDF bytes for `filePath` (or a memory key), read on demand: Promise<Uint8Array|undefined>. */
export async function getPdfBytes(filePath) {
  const cached = originalBytesCache.get(filePath);
  if (cached) return cached;
  const source = rangeSources.get(filePath);
  if (!source) return undefined;
  let pending = wholeReads.get(filePath);
  if (!pending) {
    pending = source.readAll().then(async (bytes) => {
      // A save or edit set newer bytes meanwhile: those are the file's now.
      if (!originalBytesCache.has(filePath) && rangeSources.get(filePath) === source) {
        originalBytesCache.set(filePath, bytes);
        // Read through the source's own handle: the version that was opened.
        rememberDiskIdentity(filePath, bytes);
        await source.adopt(bytes);
      }
      return originalBytesCache.get(filePath) || bytes;
    }).finally(() => {
      if (wholeReads.get(filePath) === pending) wholeReads.delete(filePath);
    });
    wholeReads.set(filePath, pending);
  }
  return pending;
}

/** The byte length of `filePath` as opened, without reading it. */
export function getPdfByteLength(filePath) {
  return originalBytesCache.get(filePath)?.length ?? rangeSources.get(filePath)?.length ?? null;
}

// The document no longer reads from its range source (closed, or reloaded
// from new bytes).
function forgetRangeSource(filePath) {
  const source = rangeSources.get(filePath);
  if (!source) return;
  rangeSources.delete(filePath);
  wholeReads.delete(filePath);
  // The PDFium worker's document reads from it: close that first.
  if (typeof source.url === 'string') {
    import('./pdfium-web/pdfium-web-rasterizer.js').then((m) => m.closePdfiumWeb(source)).catch(() => {});
  }
  void source.close();
}

/** A reload from new bytes replaced the PDF.js document of `doc`. */
export function forgetPdfRangeSource(doc) {
  const source = doc?._rangeSource;
  if (!source) return;
  doc._rangeSource = null;
  if (rangeSources.get(doc.filePath) === source) rangeSources.delete(doc.filePath);
  for (const [path, s] of rangeSources) if (s === source) rangeSources.delete(path);
  void source.close();
}

/**
 * Further PDF.js documents of `doc`'s file, each with its own worker, for
 * reading many pages at once (a scan of the whole set). Over the file's
 * range source (no copy of the file in memory); with `memory`, a file read
 * whole is read by range over its bytes in memory instead (each reader
 * holds what it reads of it); only while the open document is that file,
 * page for page; none otherwise. `fontFaces` false: readers that are never
 * drawn, whose fonts are not installed in the window (their text and
 * operator lists are the same; installing each page's fonts is most of
 * what reading a page's line work costs the window's thread). `images`
 * false: readers whose operator lists leave out the images, which are
 * never decoded (readerImages). The caller closes them with
 * closePageReaders when done.
 */
export async function openPageReaders(doc, count, { fontFaces = true, memory = false, images = true } = {}) {
  const ranged = doc?._rangeSource;
  const bytes = !ranged && memory && doc?.filePath ? originalBytesCache.get(doc.filePath) : null;
  const source = ranged || (bytes?.length ? memoryRangeSource(bytes) : null);
  if (!source || !doc.pdfDoc || !(count > 0)) return [];
  const pdfDoc = doc.pdfDoc;
  const readers = [];
  for (let k = 0; k < count; k++) {
    try {
      const reader = await getRangeDocument(source, { ...readerFonts(fontFaces), ...readerImages(images) });
      if (reader.numPages !== pdfDoc.numPages || doc.pdfDoc !== pdfDoc || (ranged && doc._rangeSource !== ranged)) { closePageReaders([reader]); break; }
      readers.push(reader);
    } catch {
      break;
    }
  }
  return readers;
}

export function setCachedPdfBytes(filePath, bytes) {
  originalBytesCache.set(filePath, bytes);
}

/** The file was renamed or moved: its cached bytes and range source move along. */
export function moveCachedPdfBytes(oldPath, newPath) {
  if (!oldPath || !newPath || oldPath === newPath) return;
  const cached = originalBytesCache.get(oldPath);
  originalBytesCache.delete(oldPath);
  if (cached) originalBytesCache.set(newPath, cached);
  moveDiskIdentity(oldPath, newPath);
  const source = rangeSources.get(oldPath);
  rangeSources.delete(oldPath);
  if (source) {
    source.path = newPath;
    rangeSources.set(newPath, source);
  }
}

// A file at least RANGE_OPEN_BYTES, opened for range reads; null for a
// smaller file or where range reads are unavailable (it is read whole).
// Below this a document is read whole (a range source costs a request per
// missing chunk; a small file is quicker read at once).
export const STAGED_RANGE_BYTES = 8 * 1024 * 1024;

async function openStagedDocument(filePath, progress) {
  try {
    const { mobileDocumentStage } = await import('../core/platform.js');
    const staged = await mobileDocumentStage(filePath, progress);
    if (!staged) return null;
    const { StagedRangeSource } = await import('./staged-range.js');
    const source = new StagedRangeSource({
      path: filePath, file: staged.file, size: staged.size, token: staged.token, end: staged.end,
      again: staged.again,
      // The copy is gone and could not be made again: said once, in plain words.
      onLost: () => showMessage(i18next.t('tabletSetOpenAgain', {
        defaultValue: 'The tablet lost its working copy of this set and could not make it again. Close the set and open it again. Your markups are kept in recovery.',
      })),
    });
    // Use the copy we already made, including for a small file opened
    // whole. The normal whole-file path below remains the fallback on a
    // shell that only supports reading chunks over the bridge.
    if (source.length < STAGED_RANGE_BYTES) {
      try { return { bytes: source.length ? await source.read(0, source.length) : new Uint8Array(0) }; }
      finally { await source.close(); }
    }
    return { source };
  } catch (e) {
    // No room to stage it: reading the whole file stages the same copy, so
    // the refusal goes to the user as it is.
    if (openSpaceShortfall(e?.message ?? e)) throw e;
    console.warn('[loader] staged range reads unavailable, reading the whole file:', e?.message ?? e);
    return null;
  }
}

async function openLargeRangeSource(filePath) {
  let source;
  try {
    source = await FileRangeSource.open(filePath);
  } catch (e) {
    console.warn('[loader] range reads unavailable, reading the whole file:', e?.message ?? e);
    return null;
  }
  if (source.length >= RANGE_OPEN_BYTES) return source;
  await source.close();
  return null;
}

/**
 * Reload a document's pdfDoc from new bytes (used by Find & Replace).
 * Updates the pdf.js document object without reloading the entire UI.
 */
export async function reloadDocumentFromBytes(doc, bytes) {
  if (!doc) return;

  forgetPdfLibReads(doc);

  // Replace the pdf.js document with one loaded from the new bytes
  forgetPdfRangeSource(doc);
  doc.pdfDoc = await pdfjsLib.getDocument({
    data: bytes.slice(), // copy — pdf.js transfers the buffer
    cMapUrl: '/pdfjs/web/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/web/standard_fonts/',
    wasmUrl: '/pdfjs/web/wasm/',
    isEvalSupported: false,
    verbosity: 0,
  }).promise;

  doc.modified = true;
}

export function clearCachedPdfBytes(filePath) {
  if (filePath) {
    // Its copy in the PDFium worker (web rasterizer) goes with it.
    const held = originalBytesCache.get(filePath);
    if (held) import('./pdfium-web/pdfium-web-rasterizer.js').then((m) => m.closePdfiumWeb(held)).catch(() => {});
    originalBytesCache.delete(filePath);
    forgetRangeSource(filePath);
    // No open document saves to it any more (document-release.js): opened
    // again, it is read again and known from that read.
    forgetDiskIdentity(filePath);
  } else {
    originalBytesCache.clear();
    forgetAllDiskIdentities();
    for (const path of [...rangeSources.keys()]) forgetRangeSource(path);
  }
}

// PDF.js's worker, started through the WebKitGTK guard (pdfjs-worker-src.js).
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerSrc();

/**
 * Wrap doc.pdfDoc.getPage with a recovery layer that re-loads the doc when
 * PDF.js's shared-static PagesMapper rejects a valid page (see callsite for
 * full bug description). The recovery rebinds `doc.pdfDoc` to a freshly
 * loaded WorkerTransport whose PagesMapper static reflects THIS doc's
 * numPages. Re-attaches the wrapper to the new pdfDoc so the next bug hit
 * also recovers automatically.
 */
function _attachPdfDocGetPageRecovery(docArg, filePath) {
  if (!docArg?.pdfDoc) return;
  const orig = docArg.pdfDoc.getPage.bind(docArg.pdfDoc);
  // The PDF.js document outlives its tab in caches keyed by the document
  // (native-ocg-selection.js): reaching the document through a WeakRef keeps
  // this wrapper from holding a closed one.
  const docRef = new WeakRef(docArg);
  docArg.pdfDoc.getPage = async function (pageNum) {
    try {
      return await orig(pageNum);
    } catch (e) {
      const doc = docRef.deref();
      const msg = e?.message || '';
      if (doc && msg === 'Invalid page request.' && Number.isInteger(pageNum)
          && pageNum > 0 && pageNum <= doc.pdfDoc.numPages) {
        console.warn(`[loader] PDF.js pagesMapper out of sync (numPages=${doc.pdfDoc.numPages}, requested ${pageNum}); reloading doc to reset.`);
        // The version this document opened: its range source, else the cache.
        const source = doc._rangeSource;
        const cached = source ? null : originalBytesCache.get(filePath);
        if (!source && !cached) throw e;
        const fresh = await (source
          ? getRangeDocument(source)
          : pdfjsLib.getDocument({ ...PDFJS_OPTIONS, data: cached.slice() }).promise);
        doc.pdfDoc = fresh;
        _attachPdfDocGetPageRecovery(doc, filePath); // protect future calls
        return await doc.pdfDoc.getPage(pageNum);
      }
      throw e;
    }
  };
}

// ─── PDF/A compliance bar ──────────────────────────────────────────────────────

async function checkPdfACompliance(doc) {
  try {
    if (!doc || !doc.pdfDoc) return;
    const meta = await doc.pdfDoc.getMetadata();
    const metadata = meta && meta.metadata;
    if (!metadata) return;
    const part = metadata.get('pdfaid:part');
    const conformance = metadata.get('pdfaid:conformance');
    if (part) {
      doc.pdfaCompliance = { part, conformance: conformance || null };
      // Only show bar if this document is active
      if (state.documents[state.activeDocumentIndex] === doc) {
        showPdfABar(part, conformance, doc);
      }
    }
  } catch (e) {
    // Metadata not available – ignore
  }
}

function showPdfABar(part, conformance, doc) {
  if (!doc) return;
  if (doc.pdfADismissed) return;
  const label = `PDF/A-${part}${conformance ? conformance.toLowerCase() : ''}`;
  const text = `This document complies with the ${label} standard and has been opened read-only to prevent modification.`;
  import('../solid/stores/pdfaBarStore.js').then(m => m.showPdfABar(text));

  // Disable annotation tool buttons
  import('../tools/manager.js').then(m => m.updatePdfAToolState());
}

export function hidePdfABar() {
  import('../solid/stores/pdfaBarStore.js').then(m => m.hidePdfABar());
}

export function dismissPdfAForActiveDoc() {
  const activeDoc = state.documents[state.activeDocumentIndex];
  if (activeDoc) activeDoc.pdfADismissed = true;
  hidePdfABar();
  import('../tools/manager.js').then(m => m.updatePdfAToolState());
}

// Check if the active document is PDF/A and editing has NOT been enabled
export function isPdfAReadOnly() {
  const doc = state.documents[state.activeDocumentIndex];
  if (!doc) return false;
  if (!doc.pdfaCompliance) return false;
  return !doc.pdfADismissed;
}

// Load PDF from file path into a specific document by index.
// Optional preloadedData (Uint8Array) bypasses FS plugin read.
export async function loadPDF(filePath, docIndex, preloadedData = null, { exactScopeGranted = false, afterRestore = false } = {}) {
  const doc = state.documents[docIndex];
  if (!doc) return;
  // The tab that shows a working copy and saves to this file (after a page
  // edit) is the file's tab (createTab finds it by its save target) and keeps
  // its document: loaded from the file it would lose its unsaved work, and
  // the file would pass for the tab's own working copy, which the next page
  // edit removes (page-manager.js). A route that reloads a path after writing
  // it (an export over the file) only shows that tab; the tab's next save is
  // then checked against the file as the tab knows it.
  if (filePath && doc.pdfDoc && doc.saveTargetPath === filePath && doc.filePath !== filePath) return;

  // Guard against loading into a document that's already loading
  if (doc._isLoading) return;
  doc._isLoading = true;
  // What the file holds beyond its pages (named regions, spaces, columns,
  // presets) reaches the model late in this load. A save waits for it from
  // here on, and until then takes none of it for read and empty.
  const fileReads = expectFileReads(doc);

  // Helper: check if this document is the currently active one
  const isActive = () => state.documents[state.activeDocumentIndex] === doc;
  // Helper: check if document was closed during async operations
  const isClosed = () => !state.documents.includes(doc);
  // Android: what was asked about an interrupted save of this document
  // before it was read, and the journals still there (interrupted-saves.js).
  let journal = { asked: [], unsettled: [] };
  let rangeSource = null;
  const startedActive = isActive();
  let unsubscribe;
  const closed = new Promise((resolve) => {
    unsubscribe = onDocumentClosed((removed) => {
      if (removed !== doc) return;
      if (startedActive && !getActiveDocument()?._isLoading) hideLoading();
      resolve(null);
    });
  });
  // A question or a message about an interrupted save is not shown under the
  // "Loading PDF…" panel (the panel lay over the question's buttons): the
  // panel steps aside while it is up, and comes back for the load after.
  const asking = {
    ask: async (o) => {
      hideLoading();
      try {
        return await (await import('../mobile/ask-choice.js')).askChoice(o);
      } finally {
        if (doc._isLoading && isActive() && !isClosed()) showLoading('Loading PDF...');
      }
    },
    notify: async (message) => {
      hideLoading();
      return showMessage(message);
    },
  };

  try {
    const _t0 = performance.now();
    // The load's stages, for the load-time budgets (globalThis.__ocudrawLoadTimeline).
    doc._loadTimes = { start: _t0, firstPage: null, allPages: null };
    console.log('[PERF] ===== loadPDF START =====', filePath);
    if (isActive()) showLoading('Loading PDF...');

    // App-created backing files already have an exact native grant. Any
    // other path must already be authorized natively (dialog, drop, OS open,
    // an earlier session); a path from saved data (session, recent files, a
    // set, a link) asks the user once in a native confirmation.
    if (filePath && window.__TAURI__ && !exactScopeGranted) {
      const _sc0 = performance.now();
      await authorizePath(filePath, { prompt: true });
      perfRecord('open.scope', performance.now() - _sc0);
    }

    // ─── COLD-OPEN PARALLEL PRE-RENDER ───────────────────────────────────────
    // PDF.js getDocument burns 500-1000 ms on construction PDFs (24 MB NKD1a:
    // ~590 ms) just parsing xref/catalog/page-tree, blocking the first-page
    // render. But Rust render_pdf_page doesn't need PDF.js — it reads the
    // file itself (std::fs) and renders via PDFium. By firing it in parallel
    // with the JS file-read + getDocument, we can paint a bitmap PREVIEW of
    // page 1 hundreds of ms before the proper render runs. The proper
    // vector/raster path paints over it once PDF.js is ready; for vector
    // pages the bitmap is harmlessly overdrawn by sharper vector commands.
    //
    // Race / correctness:
    //   - !isActive() (user switched tab during async) → skip paint
    //   - doc.pdfDoc already set → kept as the page's preview and painted
    //     only while the view has no bitmap of the page yet (page-preview.js)
    //   - Pre-render fails (parse error, etc.) → silent, normal flow continues
    //   - scale=1.0 means w pixels = w points; viewport stretches to user zoom
    //   - originX/originY assumed 0; if MediaBox origin is non-zero (rare),
    //     preview is briefly mis-positioned by a few pt — corrected once
    //     proper render fires
    // The preview is an optimisation: its checks (is page 1 heavy? are the
    // render workers up?) and render run beside the file read instead of
    // before it; the heavy-page probe alone parsed the whole file first.
    //
    // A HEAVY page (large content stream) gets a low-resolution preview
    // instead (page-preview.js): a whole-page render at PREVIEW_SCALE on a
    // render worker, at thumbnail priority, so a tile already queued on that
    // worker goes first. The worker keeps the page it parsed, so its later
    // tiles are raster work only: the parse the preview pays was due there
    // anyway, and it starts seconds earlier than the first tile would. An
    // extreme page (scene engine) gets none: a PDFium parse of it holds a
    // gigabyte per worker. Either result is kept as the page's preview and
    // shown until the real bitmap lands, also after PDF.js has opened.
    void (async () => {
      let _preT0 = performance.now();
      let _heavy = false;
      let _extreme = false;
      if (filePath && nativeRenderAvailable()) {
        try {
          const prog = await import('./progressive-render.js');
          if (state.preferences && state.preferences.progressiveRender) {
            _heavy = await prog.isHeavyPage(filePath, 1);
            _extreme = _heavy && await prog.isExtremePage(filePath, 1);
          }
          if (_extreme) console.log('[prog-guard] extreme page → cold-open preview skipped');
        } catch {}
      }
      // The pre-render is an optimisation, not a requirement: when the PDFium
      // worker pool hasn't finished spawning (cold start via file association),
      // it would fall back to an in-process parse in the main process while
      // PDF.js parses the same bytes — on large documents that doubles peak
      // memory during boot and can take the whole load down. Skip it then.
      let _poolReady = false;
      if (filePath && nativeRenderAvailable() && !_extreme) {
        try { _poolReady = await invoke('worker_pool_ready'); } catch { _poolReady = false; }
        if (!_poolReady) console.log('[prog-guard] worker pool not ready → cold-open pre-render skipped');
      }
      if (!filePath || !nativeRenderAvailable() || _extreme || !_poolReady) return;
      const sourceRevision = sourceRenderRevision(filePath);
      const preview = await import('./page-preview.js');
      let request;
      let scale = 1.0;
      if (_heavy) {
        scale = preview.PREVIEW_SCALE;
        const { nativeOcgSelectionForPath } = await import('./native-ocg-selection.js');
        // workerOnly: thumbnail priority, never an in-process render.
        request = invoke('render_pdf_page', {
          path: filePath,
          pageIndex: 0,
          scale,
          rotation: 0,
          workerOnly: true,
          ocgVisibility: nativeOcgSelectionForPath(filePath).ocgVisibility,
        });
      } else {
        const { renderPdfPage: _renderPdfPage } = await import('./engine-router.js');
        request = _renderPdfPage({ path: filePath, pageIndex: 0, scale, rotation: 0 });
      }
      request.then(async (rgbaData) => {
        if (isClosed() || !isActive()) return;
        try {
          const decoded = preview.decodeWireBitmap(rgbaData);
          if (!decoded) return;
          const { w, h, rgba } = decoded;
          const bitmap = await createImageBitmap(new ImageData(rgba, w, h));
          if (isClosed() || !isActive()) { bitmap.close(); return; }
          if (!_heavy && !doc.pdfDoc) {
            // Before PDF.js: the viewport takes the page from the bitmap.
            const vp = await import('./pdf-viewport.js');
            vp.setPage(filePath, 1, w, h, 0, 0, 0);
            window.__pdfViewport.currentBitmap = bitmap;
            window.__pdfViewport.pageType = 'raster';
            window.__pdfViewport.dirty = true;
            const { setPreviewBitmap } = await import('./page-bitmap-cache.js');
            setPreviewBitmap(filePath, 1, 0, bitmap, w, h, scale, sourceRevision);
            perfRecord('page.preview', performance.now() - _t0);
            console.log(`[PERF] cold-open preview painted: ${(performance.now() - _preT0).toFixed(0)}ms (${w}x${h})`);
            return;
          }
          const shown = await preview.showPagePreview({
            filePath, pageNum: 1, rotation: 0, bitmap, w, h, scale, sourceRevision,
          });
          if (shown) perfRecord('page.preview', performance.now() - _t0);
          console.log(`[PERF] cold-open preview ${shown ? 'painted' : 'kept'}: ${(performance.now() - _preT0).toFixed(0)}ms (${w}x${h}, scale ${scale})`);
        } catch (e) {
          console.warn('[PERF] cold-open preview paint failed:', e?.message ?? e);
        }
      }).catch((e) => {
        console.warn('[PERF] cold-open pre-render failed:', e?.message ?? e);
      });
    })();

    let typedArray;
    let fileBytes = 0;
    forgetPdfRangeSource(doc);
    doc._rangeSaveStale = false;
    journal = { asked: [], unsettled: [] };

    if (preloadedData) {
      // Use pre-loaded bytes (e.g. from virtual printer capture, or browser file input)
      typedArray = preloadedData instanceof Uint8Array ? preloadedData : new Uint8Array(preloadedData);
      originalBytesCache.set(filePath, typedArray.slice());
      // For this window the file holds these bytes: a save writes back only
      // over them (disk-identity.js). A caller that read the file hands them
      // over as read, and the app's own backing files hold what it wrote;
      // bytes that are not what the file holds make the first save ask,
      // instead of writing over the file unchecked. (Memory keys and the
      // browser build have no file: nothing is checked there.)
      rememberDiskIdentity(filePath, typedArray);
    } else {
      let desktop = false;
      if (isTauri()) {
        // Lock the file to prevent other apps from writing while we have it open
        // (skip on Android — content:// URIs don't support filesystem locking)
        const { isMobile } = await import('../core/platform.js');
        if (isClosed()) return;
        desktop = !isMobile();
        if (desktop) {
          await lockFile(filePath);
          if (isClosed()) return;
        }
      }

      const _rd0 = performance.now();
      // A large file is read by range (PDF.js asks for what a page needs);
      // a smaller one is read whole, as before.
      let stagedBytes;
      if (desktop) rangeSource = await openLargeRangeSource(filePath);
      // Android: a set past STAGED_RANGE_BYTES is read by range from its
      // staged copy (staged-range.js), not held whole in the page.
      else if (typeof filePath === 'string' && filePath.startsWith('content://')) {
        // A save of this document whose replace was cut off: asked about
        // (and restored if the user says so) before it is read. An open the
        // user asked for asks again in the same run; the app's own opens
        // right after the question at start do not (interrupted-saves.js).
        try {
          const { offerBeforeOpen } = await import('../core/interrupted-saves.js');
          journal = await offerBeforeOpen({ uri: filePath, ...asking });
        } catch (e) {
          console.warn('[loader] interrupted save check failed:', e?.message ?? e);
        }
        if (isClosed()) return;
        let showedCopy = false;
        const pending = openStagedDocument(filePath, {
          active: () => doc._isLoading && isActive() && !isClosed(),
          show({ loaded, total }) {
            // A provider need not report a size and its estimate may be
            // outdated. Only show a total when it still makes sense.
            const mb = bytes => (bytes / 1e6).toLocaleString(undefined, { maximumFractionDigits: 1 });
            const amount = total > 0 && total >= loaded ? `${mb(loaded)} / ${mb(total)}` : mb(loaded);
            showLoading(i18next.t('tabletReadingFile', { amount }));
            showedCopy = true;
          },
        });
        const staged = await Promise.race([pending, closed]);
        if (isClosed()) {
          // The provider can finish after the user closed this tab.
          pending.then((result) => result?.source?.close()).catch(() => {});
          return;
        }
        if (showedCopy && isActive()) showLoading(i18next.t('tabletPreparingPage'));
        rangeSource = staged?.source ?? null;
        stagedBytes = staged?.bytes;
      }
      if (isClosed()) { void rangeSource?.close(); return; }
      // Still journaled (kept as it is): a document that ends without its
      // cross-reference is cut, and is not handed to the reader.
      if (rangeSource && journal.unsettled.length) {
        const { endsCut, CUT_DOCUMENT } = await import('../core/interrupted-saves.js');
        const end = rangeSource.length;
        let tail = null;
        try { tail = await rangeSource.read(Math.max(0, end - 2048), end); } catch (_) { /* unreadable: cut */ }
        if (isClosed()) { void rangeSource.close(); return; }
        if (endsCut(tail)) {
          await rangeSource.close();
          rangeSource = null;
          throw new Error(CUT_DOCUMENT);
        }
      }
      if (rangeSource) {
        perfRecord('open.rangeOpen', performance.now() - _rd0);
        forgetRangeSource(filePath);
        originalBytesCache.delete(filePath);
        // Known again once the whole file is read from this source (getPdfBytes).
        forgetDiskIdentity(filePath);
        rangeSources.set(filePath, rangeSource);
        doc._rangeSource = rangeSource;
        fileBytes = rangeSource.length;
      } else {
        // Read file using Tauri fs plugin or web file cache
        const data = stagedBytes ?? await readBinaryFile(filePath);
        perfRecord('open.readFile', performance.now() - _rd0);
        if (isClosed()) return;
        if (!data) throw new Error('File system access not available');
        // The bytes read are the saver's original; pdf.js gets its own copy
        // (it transfers the buffer to a web worker, which detaches it). One
        // copy of the file, not two: `new Uint8Array(uint8Array)` copied too.
        const original = data instanceof Uint8Array ? data : new Uint8Array(data);
        if (journal.unsettled.length) {
          const { endsCut, CUT_DOCUMENT } = await import('../core/interrupted-saves.js');
          if (endsCut(original.subarray(Math.max(0, original.length - 2048)))) throw new Error(CUT_DOCUMENT);
        }
        originalBytesCache.set(filePath, original);
        // What the file holds now: a save writes back only over this (disk-identity.js).
        rememberDiskIdentity(filePath, original);
        typedArray = original.slice();
      }
    }
    if (typedArray) fileBytes = typedArray.byteLength || typedArray.length;
    console.log(`[PERF] File read done: ${(performance.now() - _t0).toFixed(0)}ms, size: ${fileBytes} bytes${rangeSource ? ' (by range)' : ''}`);
    perfRecord('open.read', performance.now() - _t0);

    // The PDFium worker opens the same bytes meanwhile (web rasterizer only).
    if (filePath) {
      import('./renderer.js').then((m) => m.preopenWebRasterizer(filePath)).catch(() => {});
    }
    if (tooLargeToParseWhole(rangeSource)) rangeSource.beginOpenReads?.();
    // Load PDF using pdf.js (this transfers the buffer to a worker)
    const opened = await (rangeSource
      ? getRangeDocument(rangeSource, {}, closed)
      : loadPdfjs({ ...PDFJS_OPTIONS, data: typedArray }, closed));
    if (isClosed()) {
      await (opened.loadingTask || opened).destroy?.();
      return;
    }
    doc.pdfDoc = opened;
    // This file's named regions and spaces are not in the model yet.
    fileReads.notReadYet();
    if (isClosed()) return;
    console.log(`[PERF] PDF.js getDocument done: ${(performance.now() - _t0).toFixed(0)}ms, pages: ${doc.pdfDoc.numPages}`);
    perfRecord('open.pdfjs', performance.now() - _t0);
    const largeOpen = isLargeOpen({ numPages: doc.pdfDoc.numPages, byteLength: fileBytes });
    doc._largeOpen = largeOpen;
    // The pdf-lib read of the whole file (in a worker where there are
    // workers) waits on a large set until the sheet on screen actually needs
    // those colors or catalog fields.
    if (largeOpen) doc._deferSharedPdfLib = true;

    // ─── PDF.js v5.4 multi-doc pagesMapper RECOVERY PATCH ─────────────────
    // PDF.js 5.4 introduced a regression: PagesMapper.#pagesNumber is a
    // STATIC class field shared across all WorkerTransport instances. The
    // GetDoc message handler does
    //   this.#pagesMapper.pagesNumber = pdfInfo.numPages;
    // which OVERWRITES the static every time a new doc loads. After
    // opening a 5-page doc and then switching back to a 7-page doc,
    // pdfDoc.numPages still says 7 but pagesMapper says 5 — getPage(6)
    // and getPage(7) reject with "Invalid page request."
    //
    // We can't access the private static directly. Recovery: when getPage
    // fails for a page within doc.numPages, re-load the doc via
    // pdfjsLib.getDocument which re-runs the GetDoc handler and resets
    // pagesMapper to the correct count. ~500 ms cost on recovery only.
    _attachPdfDocGetPageRecovery(doc, filePath);

    // ─── BACKGROUND ANALYZE PRE-WARM ─────────────────────────────────────
    // analyze_page_type is what makes per-page navigation feel slow on
    // construction PDFs — the lopdf operator decoder takes 500-2800 ms per
    // huge content-stream page (NKD1a p2: ~2787 ms). Even with the new
    // size-shortcut in analyze_page_type, the FIRST call to each page still
    // pays the dict + size check. Fire one batch invoke for all pages in
    // parallel (rayon on the Rust side, populates PageTypeCache) so by the
    // time the user navigates anywhere, the result is a cached HashMap
    // lookup. Total batch cost on NKD1a: ~50 ms total instead of ~600 ms
    // × 7 pages sequentially as the user scrolls.
    // Classify pages so later navigation skips the analyze round-trip.
    // The command is synchronous. On a large set it runs after the first
    // paint, a few sheets at a time, so it does not sit in front of the
    // sheet on screen and does not decompress every content stream at once.
    // Only the vector path (window.__aecVectorPath, renderer.js) reads these
    // types; PDFium, the viewer, does not. Unasked, the native page analysis
    // reads and parses the whole file and keeps that parse. Range reads
    // always stay on the normal renderer, including in diagnostic mode.
    let warmLargePageTypes = null;
    if (filePath && nativeRenderAvailable() && !doc._rangeSource && doc.pdfDoc.numPages > 0 && window.__aecVectorPath === true) {
      const warmPageTypes = async () => {
        const _abT0 = performance.now();
        const total = doc.pdfDoc.numPages;
        const ptcMod = await import('./page-type-cache.js');
        let vector = 0;
        let tile = 0;
        for (const pageIndices of pageTypeChunks(total, largeOpen)) {
          if (isClosed()) return;
          try {
            const results = await window.__TAURI__.core.invoke('analyze_page_type_batch', {
              path: filePath,
              pageIndices,
            });
            ptcMod.cacheBatchResults(filePath, results, pageIndices[0] || 0);
            for (const kind of results) {
              if (kind === 'vector') vector++;
              else if (kind === 'tile') tile++;
            }
          } catch (e) {
            console.warn('[PERF] analyze_page_type_batch failed:', e?.message ?? e);
          }
          if (largeOpen) {
            await new Promise(r => setTimeout(r, 40));
          }
        }
        console.log(`[PERF] analyze_page_type_batch ${total} pages: ${(performance.now() - _abT0).toFixed(0)}ms (vector=${vector}, tile=${tile})`);
      };
      if (largeOpen) warmLargePageTypes = warmPageTypes;
      else void warmPageTypes();
    }

    doc.filePath = filePath;
    doc.fileName = filePath ? documentName(filePath) : 'Untitled';
    // An add-on may supply a display name for a locally opened document.
    if (filePath && edition.documentTitle) {
      void Promise.resolve().then(() => edition.documentTitle(filePath)).then(name => {
        const title = typeof name === 'string' ? name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, 180) : '';
        if (title && doc.filePath === filePath) {
          doc.fileName = title;
          updateWindowTitle();
        }
      }).catch(() => {});
    }

    // Reset annotation state (per-document)
    doc.annotations = [];
    doc.markupTextColumnName = '';
    doc.markupTextColumn2Name = '';
    doc.markupChoiceColumn = null;
    doc.markupChoiceColumn2 = null;
    doc.markupNumberColumn = null;
    doc.markupNumberColumn2 = null;
    doc.markupCheckmarkColumn = null;
    doc.markupFormulaColumn = null;
    doc.formulaCaptions = null;
    doc.assemblies = null;
    doc.markupStatusSet = null;
    // Annotatielagen (#468): opnieuw uit dit bestand te lezen.
    doc.annotationLayers = [];
    doc.currentLayerId = null;
    doc._annotatieLagenGelezen = false;
    doc._annotatieLaagOcgIds = null;
    import('./native-ocg-selection.js').then(m => m.initializeNativeOcgSelection(doc)).catch(() => {});
    doc._loadedAnnotationPages.clear();
    if (doc._annotationPagesReady) doc._annotationPagesReady.clear();
    annotationReads.delete(doc);
    doc._pagesNeedingColorUpdate.clear();
    forgetUnreadSheets(doc);
    forgetPdfLibReads(doc);
    // Another file in this tab: its pages count with their own numbers.
    setMarkupIdPageOrder(doc, null);
    clearUndoHistory(doc);
    doc.selectedAnnotation = null;
    doc.selectedAnnotations = [];
    doc.currentPage = 1;
    resetFirstPaint(doc);
    // A read of this document's markups that started before this point
    // belongs to what the document was before: doc.pdfDoc is set above, and
    // whatever follows it (a panel's store effect runs on the assignment)
    // may have asked for a sheet already. Left running, such a read pushes
    // its sheet's markups after the reset, and the open reads them again:
    // every markup twice. It pushes nothing now; a caller waiting for it
    // has the sheet read anew (ensureAnnotationsForPage).
    voidEarlierAnnotationReads(doc);

    // Start the pdf-lib read early, once the first sheet is on screen
    // (pdfLibSource). Even in a worker, the parse competes with the first
    // page render for the CPU; where it runs on the main thread, started
    // before the page bitmap came back, it held that bitmap off the screen.
    // A large set leaves this until a sheet needs it. See _deferSharedPdfLib.
    if (!doc._deferSharedPdfLib) {
      afterFirstPaint(doc).then(() => {
        if (!isClosed() && !doc._deferSharedPdfLib) pdfLibSource(doc);
      });
    } else {
      startEarlyPdfLibRead(doc, isClosed);
    }

    // UI operations — only if this is the active document
    if (isActive()) {
      // Reset form field annotation storage for the new document
      resetAnnotationStorage();

      // Hide PDF/A bar from previous document
      hidePdfABar();

      // manager.js resets the previous drawing's tool to Select. The first
      // render can already accept input while the outline is still loading.
      // Reset now so a late read cannot cancel a shortcut or a live drag.
      document.dispatchEvent(new CustomEvent('pdf-loaded'));

      // Show PDF container, hide placeholder
      const placeholder = document.getElementById('placeholder');
      const pdfContainer = document.getElementById('pdf-container');
      if (placeholder) placeholder.style.display = 'none';
      if (pdfContainer) pdfContainer.classList.add('visible');

      // Render first page immediately (before annotation loading)
      // On a tablet the page is drawn in the WebView at the document's
      // default scale; nothing there fits it to the view as the desktop's
      // native viewport does. Fit the first page once, as opened: its scale
      // is set before the first render, so the page is drawn once, at fit.
      const tabletFit = isMobile() && !nativeRenderAvailable();
      let fitPreset = false;
      if (tabletFit) {
        try { fitPreset = await presetFitScale(); } catch (e) { console.warn('[open] fit preset failed:', e); }
      }
      if (isClosed()) return;
      console.log(`[PERF] setViewMode START: ${(performance.now() - _t0).toFixed(0)}ms`);
      await setViewMode(doc.viewMode);
      if (isClosed()) return;
      console.log(`[PERF] setViewMode DONE: ${(performance.now() - _t0).toFixed(0)}ms`);
      hideLoading();
      // A large set: said when it opens what a tablet saves of it (markups,
      // by range) and what needs a computer (large-set-notice.js; the size
      // rule itself is saver.js tooLargeToSaveOnTablet).
      if (isMobile()) {
        import('./large-set-notice.js').then((m) => m.noticeIfTooLargeToSave(doc))
          .catch((error) => console.warn('[open] large-set notice failed:', error));
        // A drawing the tablet may read but not save over: said now, and
        // Save makes a copy (mobile/read-only-document.js).
        Promise.all([import('../mobile/read-only-document.js'), import('../core/platform.js'), import('../ui/chrome/status-bar.js')])
          .then(([ro, platform, bar]) => ro.checkAccessAtOpen(doc, {
            info: platform.mobileDocumentInfo,
            say: (text) => bar.updateStatusMessage(text, 15000),
            large: async (d) => (await import('./saver.js')).tooLargeToSaveOnTablet(d),
          }))
          .then((readOnly) => { if (readOnly) console.info('[open] read-only here: Save makes a copy'); })
          .catch((error) => console.warn('[open] read-only check failed:', error));
      }
      if (tabletFit && !fitPreset) {
        try { await fitPage(); } catch (e) { console.warn('[open] fit page failed:', e); }
        if (isClosed()) return;
      }

      // Reader Mode: jump to the saved page/zoom/scroll for this file,
      // overriding the just-rendered page-1 default. Bookmarks, highlights
      // and annotations are unaffected — this only ever touches the reading
      // position. Best-effort: any failure here shouldn't block the rest of
      // loading, so it's swallowed rather than surfaced.
      //
      // Per-file, not global: every newly opened PDF starts with tracking
      // OFF (createDocument), regardless of whether Reader Mode is on for
      // whatever document you had open before — otherwise every PDF you
      // ever open leaves a permanent .readerpos.json next to it, cluttering
      // folders with files the user never asked to track individually. A
      // file that already has a sidecar (from a previous session with
      // tracking on) resumes being tracked automatically; the ribbon toggle
      // turns it on/off per file. The flag is never reset here: loading the
      // same file again into its open tab must not undo the toggle.
      try {
        await resumeReaderTracking(doc);
        if (isClosed()) return;
      } catch (e) {
        console.warn('[reader-mode] restore failed:', e);
      }

      // Check for PDF/A compliance and show info bar if applicable
      checkPdfACompliance(doc);

      // Handtekeningen op de achtergrond verifiëren; de balk volgt vanzelf.
      verifieerHandtekeningen(doc);

      // Generate thumbnails for left panel
      console.log(`[PERF] generateThumbnails START: ${(performance.now() - _t0).toFixed(0)}ms`);
      generateThumbnails();
    } else {
      // Not active — still check PDF/A but don't show bar
      checkPdfACompliance(doc);
      verifieerHandtekeningen(doc);

      // Reader Mode: a document that finishes loading in a background tab
      // (multi-file open, session restore) resumes being tracked just the
      // same; its stored position is shown the first time the tab comes to
      // the front (switchToTab), and until then closing it leaves the
      // stored position alone.
      try {
        await resumeReaderTracking(doc);
        if (isClosed()) return;
      } catch (e) {
        console.warn('[reader-mode] restore failed:', e);
      }
    }

    if (warmLargePageTypes) void warmLargePageTypes();

    // Load bookmarks from PDF outline (data-only, always run)
    console.log(`[PERF] bookmarks START: ${(performance.now() - _t0).toFixed(0)}ms`);
    {
      const { loadBookmarksFromPdf } = await import('../ui/panels/bookmarks.js');
      if (isClosed()) return;
      doc.bookmarks = await loadBookmarksFromPdf(doc.pdfDoc);
      if (isClosed()) return;
      // As read: while unchanged, the saver keeps the file's outline.
      const { bladwijzerHandtekening } = await import('./saver/bookmarks.js');
      doc._bookmarksBron = bladwijzerHandtekening(doc.bookmarks);
      doc._bookmarksRead = true;
    }
    // A tablet: a set that opens without sheet names is offered naming, once
    // (sets/sheet-naming-flow.js). After the bookmarks: they can hold names.
    if (isMobile()) {
      import('../sets/sheet-naming-flow.js').then((m) => m.offerNamingOnOpen(doc))
        .catch((error) => console.warn('[open] sheet names offer failed:', error));
    }
    console.log(`[PERF] bookmarks DONE: ${(performance.now() - _t0).toFixed(0)}ms`);

    const catalogReads = [];
    // Catalog fields (line-style presets, Tool Chest sequence counters, the
    // Markups List columns, spaces, scale viewports): read once with pdf-lib
    // (pdf-lib-catalog.js, in the worker where there is one) and applied
    // here. Data only and non-blocking; a value the user set while the read
    // ran is kept.
    {
      if (!Array.isArray(doc.stylePresets)) doc.stylePresets = [];
      catalogReads.push(pdfLibCatalog(doc).then((catalog) => {
        if (isClosed() || !catalog) return;
        doc._catalogFieldsRead = true;
        if (catalog.stylePresets?.length > 0) doc.stylePresets = catalog.stylePresets;
      }).catch(() => { /* presets zijn optioneel — negeer leesfouten */ }));
    }
    // Tool Chest sequence counters (OPS_ToolSequences): a reopened PDF
    // continues D-01, D-02, ... A placement made while the catalog was still
    // loading keeps the higher value.
    catalogReads.push(pdfLibCatalog(doc).then((catalog) => {
      if (isClosed() || !catalog) return;
      const fromFile = catalog.toolSequences || {};
      const current = doc.toolSequences && typeof doc.toolSequences === 'object' ? doc.toolSequences : {};
      for (const [key, next] of Object.entries(fromFile)) {
        if (!Number.isInteger(current[key]) || current[key] < next) current[key] = next;
      }
      doc.toolSequences = current;
    }).catch(() => { /* Optional metadata cannot block PDF loading. */ }));
    // The Markups List columns, status set, Custom Captions and assemblies.
    // A user may have named a column while the catalog was still loading.
    catalogReads.push(pdfLibCatalog(doc).then(async (catalog) => {
      if (isClosed() || !catalog) return;
      applyMarkupColumns(doc, catalog);
      if (doc.assemblies == null) doc.assemblies = catalog.assemblies;
      if (isActive()) {
        const { updateAnnotationsList } = await import('../ui/panels/annotations-list.js');
        if (!isClosed()) updateAnnotationsList();
        // Custom Captions use the Formula columns: draw them now they are read.
        if (doc.formulaCaptions && !isClosed()) {
          const { redrawAnnotations, redrawContinuous } = await import('../annotations/rendering.js');
          if (!isClosed() && isActive()) (doc.viewMode === 'continuous' ? redrawContinuous : redrawAnnotations)();
        }
      }
    }).catch(() => { /* Optional metadata cannot block PDF loading. */ }));
    // An add-on reads its catalog data only when one of its declared keys is
    // present. It owns how that state joins an already opened document.
    catalogReads.push(pdfLibCatalog(doc).then(async (catalog) => {
      if (isClosed() || !catalog || !edition.pdf?.readWorkspace) return;
      const keys = edition.pdf.catalogKeys;
      if (Array.isArray(keys) && !keys.some((key) => catalog.catalogKeys?.includes(key))) {
        edition.pdf.applyWorkspace?.(doc, null);
        return;
      }
      const pdfLibDoc = await getSharedPdfLibDoc(doc, { keys: Array.isArray(keys) ? keys : null });
      if (isClosed() || !pdfLibDoc) return;
      edition.pdf.applyWorkspace?.(doc, edition.pdf.readWorkspace(pdfLibDoc));
      if (isActive()) {
        const { updateAnnotationsList } = await import('../ui/panels/annotations-list.js');
        if (!isClosed()) updateAnnotationsList();
      }
    }).catch(() => { /* Optional metadata cannot block PDF loading. */ }));

    // Spaces (/OPS_Spaces per page) into doc.spaces. Until then the saver
    // keeps the file's spaces (spaces/pdf-spaces.js; expectFileReads).
    catalogReads.push(pdfLibCatalog(doc).then(async (catalog) => {
      if (isClosed() || !catalog) return;
      const { takeOverSpaces } = await import('../spaces/model.js');
      if (isClosed()) return;
      if (takeOverSpaces(doc, catalog.spaces || []) && isActive()) {
        const m = await import('../annotations/rendering.js');
        if (isClosed()) return;
        if (doc.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
      }
    }).catch(() => { /* Optional metadata cannot block PDF loading. */ }));

    // Meetschalen uit de PDF zelf (/VP + /Measure): CAD-plots en de DWG/DXF-
    // import brengen ze mee, zodat de maatvoering meteen klopt (#400). Alleen
    // lezen, niet-blokkerend, net als de stijl-presets hierboven.
    // De lezing draagt een kenmerk: wijzigt de gebruiker de pagina's terwijl
    // ze nog loopt, dan komt deze uitkomst (van de oude bytes) niet meer
    // binnen en leest de paginabeheerder de nieuwe bytes zelf.
    // Een /VP over de hele pagina is de paginaschaal (ook de door OcuDraw
    // geschreven /OPS_PageScale-viewports); zie schaal-op-punt.paginaSchaal.
    // Daarna pas de oude documentschaal uit localStorage: die gaat naar de
    // pagina's zonder paginaschaal (migrateDocumentScale). Lukt het lezen
    // niet, dan blijft hij zoals vroeger de schaal van het hele document.
    catalogReads.push(import('./pdf-viewports.js').then(async ({ beginViewportLezing, rondViewportLezingAf }) => {
      if (isClosed()) return;
      const kenmerk = beginViewportLezing(doc);
      let paginaAantal = 0;
      // Benoemde viewports van OcuDraw (/OPS_Viewport) komen als scaleRegion-
      // annotaties in het model. Tot dan laat de saver ze in het bestand staan
      // (expectFileReads).
      try {
        const catalog = await pdfLibCatalog(doc);
        const geldig = !isClosed() && catalog && catalog.viewports;
        if (rondViewportLezingAf(doc, kenmerk, geldig ? catalog.viewports : null) && geldig) {
          paginaAantal = catalog.pageCount;
          const { neemEigenViewportsOver } = await import('../annotations/named-viewports.js');
          if (!isClosed() && catalog.ownViewports && neemEigenViewportsOver(doc, catalog.ownViewports) && isActive()) {
            const m = await import('../annotations/rendering.js');
            if (doc.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
          }
        }
      } catch {
        rondViewportLezingAf(doc, kenmerk, null); // viewports zijn optioneel
      }
      if (isClosed()) return;
      const { migrateDocumentScale, syncCrossingLabels } = await import('../annotations/measurement.js');
      if (isClosed()) return;
      migrateDocumentScale(doc, paginaAantal);
      // The file's scales are known now: a measurement already read whose
      // points lie under two of them gets the marker its label lacks.
      syncCrossingLabels(doc);
      // And the scale a stored area is compared at: areas an earlier rule
      // got wrong are recalculated and flagged (value-change-notice.js).
      void import('../annotations/value-change-notice.js').then((m) => m.reviewOpenedAreas(doc))
        .catch((error) => console.warn('[open] stored areas:', error));
      if (isActive()) updateAllStatus();
    }).catch(() => { /* viewports zijn optioneel — negeer leesfouten */ }));
    // A save waits for these reads (pdf/saver.js): one started before they
    // land would take a model they are still filling in, and their arrival
    // would read as an edit made during the save.
    fileReads.follow(Promise.all(catalogReads));

    // Look for a drawing scale ("1:100") in the page text if no scale is set
    // (fire-and-forget). This is only a suggestion: it is kept on the
    // document as detectedScale, the status bar offers it, and Set Scale is
    // prefilled with it. A ratio found in text is not a calibration and is
    // never applied without the user confirming it (K-004).
    // Always on THIS document: it may be loading in a background tab, and the
    // active document is then a different drawing with its own scale.
    if (!doc.measureScale) {
      import('../annotations/scale-bar.js').then(async ({ detectScaleFromPdf }) => {
        if (isClosed() || doc.measureScale) return;
        try {
          // It reads the page text: after the sheet is painted, with the
          // text layer's PDF.js request (page-text-content.js).
          if (doc._firstPaint) await untilOrAfter(doc._firstPaint, 10_000);
          if (isClosed() || doc.measureScale) return;
          // Page 1 is read as a sheet (title block, view titles, scale
          // bars) into scale proposals; other pages when they are shown or
          // on "Detect scales for all pages" (scale-proposals.js).
          const { ensurePageScanned } = await import('../annotations/scale-proposals.js');
          if (isClosed() || doc.measureScale) return;
          const entry = await ensurePageScanned(doc, 1);
          if (isClosed() || doc.measureScale) return;
          if (!entry) {
            const result = await detectScaleFromPdf(1, doc);
            if (isClosed() || doc.measureScale) return;
            if (result && result.ratio > 0) {
              doc.detectedScale = { ratio: result.ratio, scaleText: result.scaleText, imperial: result.imperial === true };
            }
          } else if (entry.pageScale) {
            doc.detectedScale = { ratio: entry.pageScale.ratio, scaleText: entry.pageScale.text,
              imperial: entry.pageScale.imperial === true };
          }
          if (isActive()) updateAllStatus();
        } catch (e) {
          // Non-critical — ignore auto-detect failures
        }
      });
    }

    // UI updates — only if active
    if (isActive()) {
      // Refresh active left panel tab (e.g. attachments, layers, etc.)
      refreshActiveTab();

      // Update status bar
      updateAllStatus();

      // Update window title
      updateWindowTitle();
    }

    // Track in recent files (skip in-memory keys and untitled temp-backed
    // docs — their temp path is deleted on close and would clutter the list)
    if (filePath && !filePath.startsWith('__memory__') && !doc.isUntitled) {
      addRecentFile(filePath, extractFileName(filePath));
    }

    // Persist the session NOW (debounced) so a dev-reload or crash right
    // after opening doesn't lose the open-documents list.
    window.__OPDS_SESSION_SAVE__?.();

    // Load existing annotations in background (non-blocking).
    // Page 1 annotations are already loaded by ensureAnnotationsForPage() during
    // the first render. The rest load lazily page-by-page as the user navigates,
    // plus this background task pre-loads remaining pages without blocking the UI.
    const backgroundRead = loadExistingAnnotations(doc);
    // What needs every page's markups waits for this read (readAllMarkups).
    noteBackgroundMarkupRead(doc, backgroundRead);
    backgroundRead.then(async () => {
      console.log(`[PERF-BG] loadExistingAnnotations .then() callback START`);
      if (isClosed()) return;
      if (doc._loadTimes && doc._loadTimes.allPages == null) doc._loadTimes.allPages = performance.now();
      // Sync doc.measureScale from any loaded scaleBar annotations
      const loadedScaleBar = doc.annotations.find(a => a.type === 'scaleBar');
      if (loadedScaleBar) {
        const { syncDocScale } = await import('../annotations/scale-bar.js');
        syncDocScale(loadedScaleBar, doc);
      }
      // Redraw annotations on the current page now that background loading is done
      if (isActive() && doc.pdfDoc) {
        console.log(`[PERF-BG] redrawAnnotations after bg load START`);
        const { redrawAnnotations } = await import('../annotations/rendering.js');
        redrawAnnotations();
        console.log(`[PERF-BG] redrawAnnotations after bg load DONE`);
      }
    }).catch((e) => { console.error('[PERF-BG] loadExistingAnnotations error:', e); });

    // Background prefetch for ALL pages, dispatched by per-page classification:
    //   - VECTOR pages → extract_draw_commands so thumbnails + main view hit
    //     the JS-replay cache instead of falling back to the Rust thumbnail
    //     path (which skips text operators and produces blank/colored
    //     placeholder thumbnails on text-heavy pages).
    //   - TILE pages → render_pdf_page at scale 1.0 so the Rust pixmap cache
    //     is warm. Without this, the FIRST time the user navigates to a
    //     tile-classified page (NKD1a pages 2-7, huge construction drawings)
    //     they wait 600-2500 ms for PDFium to walk all vector commands and
    //     produce the bitmap. With warm pixmap cache the navigation is
    //     ~150 ms total.
    //
    // Both go through the analyze cache (already populated by
    // analyze_page_type_batch earlier in loadPDF), so the per-page analyze
    // invoke is microseconds. Concurrency=2 keeps interactive renders
    // responsive.
    // A large set does not extract draw commands for every sheet. That walk
    // keeps the IPC queue busy for as long as the file is open. The sheet
    // on screen still extracts when it is drawn. Tile sheets stay cold:
    // prefetching their bitmaps blocked thumbnails. Without the vector path
    // there is nothing to prefetch, only the page analysis to start.
    if (filePath && nativeRenderAvailable() && !doc._largeOpen && window.__aecVectorPath === true) {
      (async () => {
        try {
          const vr = await import('./vector-renderer.js');
          const pbc = await import('./page-bitmap-cache.js');
          const numPages = doc.pdfDoc?.numPages || 0;
          if (numPages <= 0) return;

          let nextPage = 1;
          const CONCURRENCY = 2;
          let warmedVector = 0;
          let warmedTile = 0;

          const worker = async () => {
            while (true) {
              if (isClosed()) return;
              const p = nextPage++;
              if (p > numPages) return;

              try {
                const pageType = await invoke('analyze_page_type', {
                  path: filePath, pageIndex: p - 1,
                });
                if (isClosed()) return;

                if (pageType === 'vector') {
                  if (window.__aecVectorPath !== true) continue;
                  if (vr.hasCachedCommands(filePath, p, 0)) continue;
                  const cmdData = await invoke('extract_draw_commands', {
                    path: filePath, pageIndex: p - 1, rotation: 0,
                  });
                  if (isClosed()) return;
                  const cmdBytes = cmdData instanceof Uint8Array
                    ? cmdData : new Uint8Array(cmdData);
                  vr.cacheCommands(filePath, p, cmdBytes, 0);
                  await vr.prepareImages(filePath, p, 0);
                  warmedVector++;
                } else {
                  // TILE page — DELIBERATELY no prefetch.
                  //
                  // We tried prefetching tile-page bitmaps at scale=0.125 in
                  // v1.55/v1.56 (~1.5 s per huge construction-PDF page). It
                  // gave a blurry fallback bitmap that the orchestrator's
                  // getBestAvailableBitmap surfaced on first navigation, but:
                  //   - PDFium serializes via global mutex, so the prefetch
                  //     blocked the thumbnail-processor's render_thumbnail
                  //     calls for 6+ pages × ~1.5 s = 9-20 s. User reported
                  //     thumbnails "weer trager".
                  //   - The orchestrator's exact-bucket render still ran
                  //     after the fallback paint (~2.7 s for NKD1a fit-zoom),
                  //     so the user still waited for the crisp upgrade.
                  //   - Net win was only the brief "blurry instead of blank"
                  //     first paint — not worth the thumbnail regression.
                  //
                  // Better: let thumbnails own PDFium during cold-open. The
                  // first nav to a tile page pays the ~2.7 s cold-render
                  // cost ONCE; subsequent navigations hit the Rust pixmap
                  // cache and are ~150 ms. Multi-process PDFium (v1.58+)
                  // is the real fix for cold-render latency on huge pages.
                  warmedTile++; // counted as "decided not to warm" for diagnostics
                }
              } catch (e) {
                // One bad page shouldn't kill prefetch — just log and move on
                console.warn(`[PERF-BG] prefetch failed page ${p}:`, e?.message ?? e);
              }

              // Yield between pages so we don't starve interactive renders
              await new Promise(r => setTimeout(r, 0));
            }
          };

          const workers = [];
          for (let i = 0; i < CONCURRENCY; i++) workers.push(worker());
          await Promise.all(workers);
          console.log(`[PERF-BG] prefetch complete (${numPages} pages, vector=${warmedVector}, tile=${warmedTile})`);
        } catch (e) {
          console.warn('[PERF-BG] prefetch error:', e);
        }
      })();
    }

  } catch (error) {
    // Suppress errors from document being closed during background loading
    if (isClosed()) return;
    console.error('Error loading PDF:', error);
    noteFileFailure('file.open-failed', error);
    // A document whose save was interrupted and that does not open: never the
    // reader's error. The restore question (or, when it was just answered, a
    // plain line), and after a restore the document is opened again.
    let journaled = false;
    // (Too little room to open it is its own refusal, said as such below.)
    const noRoom = !!openSpaceShortfall(String(error?.message ?? error ?? ''));
    if (!noRoom && typeof filePath === 'string' && filePath.startsWith('content://') && !preloadedData) {
      try {
        const { offerAfterFailedOpen } = await import('../core/interrupted-saves.js');
        const after = await offerAfterFailedOpen({ uri: filePath, asked: journal.asked, ...asking });
        if (isClosed()) return;
        journaled = after.handled;
        if (after.retry && !afterRestore) {
          forgetPdfRangeSource(doc);
          doc._isLoading = false;
          return await loadPDF(filePath, state.documents.indexOf(doc), null, { exactScopeGranted, afterRestore: true });
        }
      } catch (e) {
        console.warn('[loader] interrupted save check after a failed open failed:', e?.message ?? e);
      }
    }
    if (isActive() && !journaled) {
      // Too little room on the tablet to open it: how much is needed, in words.
      // (A native refusal may arrive as a plain string, not an Error.)
      const reason = String(error?.message ?? error ?? '');
      const short = openSpaceShortfall(reason);
      showMessage(short ? openSpaceMessage(short, (k, o) => i18next.t(k, o))
        : i18next.t('failedToLoadPdf', { error: reason }));
    }
    // A tab whose file never opened is closed: the message says why, and the
    // next open of the same file gets a fresh tab rather than this empty one.
    if (!doc.pdfDoc && !doc.modified && !(doc.annotations?.length)) {
      (async () => {
        const { closeTab } = await import('../ui/chrome/tabs.js');
        const index = state.documents.indexOf(doc);
        if (index >= 0 && !doc.pdfDoc) await closeTab(index, true);
      })().catch((e) => console.warn('[loader] closing the tab of a failed open failed:', e?.message ?? e));
    }
  } finally {
    unsubscribe?.();
    rangeSource?.endOpenReads?.();
    doc._isLoading = false;
    fileReads.end();
    if (isActive()) hideLoading();
  }
}

// The whole-file reads of a document whose load begins (loadPDF).
// `doc._catalogApplied` is what a save waits for: it settles when the reads
// have been applied to the model, or when the load ended without starting
// them (the tab closed, the file did not open).
// notReadYet(), once the load holds the file's PDF.js document, marks its
// named regions, spaces, catalog fields and bookmarks as not read: the saver
// then keeps the file's instead of writing the model's none. The reads clear the marks as they
// land; a load that never gets to them leaves the marks set.
function expectFileReads(doc) {
  let settle;
  let started = false;
  const applied = new Promise((resolve) => { settle = resolve; });
  doc._catalogApplied = applied;
  return {
    notReadYet() {
      doc._eigenViewportsGelezen = false;
      doc._spacesRead = false;
      // Its presets and counters, and its bookmarks (saver/unread-catalog.js).
      doc._catalogFieldsRead = false;
      doc._bookmarksRead = false;
    },
    follow(reads) {
      started = true;
      reads.then(settle, settle);
    },
    end() {
      if (started) return;
      // A load started again from inside this one took the document over:
      // whoever waits here waits for that one.
      const later = doc._catalogApplied;
      if (later && later !== applied) later.then(settle, settle);
      else settle();
    },
  };
}

// Load a file into the tab an open route just got from createTab() - unless
// that tab already has its document. For a path that is already open
// createTab() returns the EXISTING tab, and loadPDF() would empty it: back to
// page 1, unsaved annotations and undo history gone, while doc.modified stays
// set so the next save writes the emptied model over the file. Such a tab is
// only shown (createTab switched to it). Returns true when a load ran.
//
// The reload after an export wrote a new file to a path that may be open is
// deliberate and keeps calling loadPDF() directly.
export function loadPDFIfNeeded(filePath, docIndex, preloadedData = null) {
  return loadIfNeeded(state.documents, docIndex, () => loadPDF(filePath, docIndex, preloadedData));
}

// Open file dialog and load PDF
export async function openPDFFile() {
  try {
    // Suggest the directory of the most-recently opened file as the
    // dialog's starting folder. The Windows Shell caches recently-visited
    // folders, so this is materially faster than letting the OS fall back
    // to its built-in default (Documents or the install dir on cold start).
    let defaultPath;
    try {
      const recents = getRecentFiles();
      if (recents.length > 0) {
        recents.sort((a, b) => b.timestamp - a.timestamp);
        const last = recents[0].path;
        // Strip the filename so the dialog opens IN that folder.
        const i = Math.max(last.lastIndexOf('\\'), last.lastIndexOf('/'));
        if (i > 0) defaultPath = last.slice(0, i);
      }
    } catch { /* recents is best-effort */ }

    // Allow selecting multiple PDFs at once; each opens in its own tab.
    // CAD-tekeningen mogen ook: die gaan via het importvenster (#400).
    const result = await openFileDialog(['pdf', 'dwg', 'dxf'], { defaultPath, multiple: true });
    if (result) {
      // Tauri returns an array with { multiple: true }; the invoke-fallback
      // still returns a single string — normalize to an array of paths.
      const paths = Array.isArray(result) ? result : [result];
      // Open sequentially (await per file) so tabs appear in selection order.
      // The last selected file ends up as the active tab — same behaviour as
      // opening files one after another by hand.
      for (const path of paths) {
        // Een CAD-tekening is geen PDF: die gaat via het importvenster (#400).
        const { openAlsCadTekening } = await import('./cad-import.js');
        if (await openAlsCadTekening(path)) continue;
        // Create a new tab for the file (will switch to existing tab if already open)
        const { index } = createTab(path);
        await loadPDFIfNeeded(path, index);
      }
    }
  } catch (error) {
    console.error('Error opening file dialog:', error);
  }
}

// Create a new UNTITLED document from a template PDF (drawing frame/kader):
// the template bytes are COPIED to a temp file and opened through the exact
// same loadPDF flow as createBlankPDF — the original frame file is never
// touched and Save routes to Save-As.
export async function createDocFromTemplate(templatePath, titleBlockPath = null) {
  try {
    showLoading('Creating document...');
    if (!(isTauri() && window.__TAURI__?.path && window.__TAURI__?.fs)) {
      throw new Error('templates require the desktop app');
    }
    await getTemplateDirs('kaders');
    const bytes = await window.__TAURI__.fs.readFile(templatePath);
    let typedArray = new Uint8Array(bytes);

    // Kaders zijn kaal; de onderhoek (titelblok) is een los PDF dat hier
    // rechtsonder op het vel wordt gezet. Mislukt dat, dan krijg je het kale
    // kader — beter een vel zonder onderhoek dan geen document.
    if (titleBlockPath) {
      try {
        await getTemplateDirs('onderhoeken');
        const tbBytes = await window.__TAURI__.fs.readFile(titleBlockPath);
        const { composeFrameWithTitleBlock } = await import('./titleblocks.js');
        typedArray = await composeFrameWithTitleBlock(typedArray, new Uint8Array(tbBytes));
      } catch (e) {
        console.warn('[onderhoek] samenstellen mislukt, kaal kader gebruikt:', e);
      }
    }

    const displayName = getNextUntitledName();
    const tempPath = await writeUntitledBacking(typedArray);

    const { index } = createTab(tempPath);
    const doc = state.documents[index];
    if (doc) doc.isUntitled = true;
    await loadPDF(tempPath, index, typedArray, { exactScopeGranted: true });
    if (doc) doc.fileName = displayName;
    markDocumentModified();
    try { await fitPage(); } catch (e) { console.warn('[template-pdf] fitPage failed:', e); }
    updateWindowTitle();
  } catch (e) {
    console.error('[template-pdf] failed:', e);
    alert(i18next.t('newDoc.frameFailed', { ns: 'dialogs', error: e?.message ?? e }));
  } finally {
    hideLoading();
  }
}

// Create a new blank PDF document.
//
// Desktop: the blank document is written to a temp .pdf file and opened via
// the EXACT same loadPDF() flow as any user-opened file — so render, zoom,
// pan and drawing behave identically to a normal PDF (Rust vector/raster
// pipeline, viewport fit, the lot). Only two things mark it as "new":
//   * the tab shows an Untitled display name instead of the temp filename;
//   * `isUntitled` routes Save → Save-As and deletes the temp file once the
//     user picks a real location (or closes the tab).
export async function createBlankPDF(widthPt, heightPt, numPages) {
  try {
    showLoading('Creating document...');

    // Build the blank PDF bytes
    const pdfDocLib = await PDFDocument.create();
    for (let i = 0; i < numPages; i++) {
      pdfDocLib.addPage([widthPt, heightPt]);
    }
    const pdfBytes = await pdfDocLib.save();
    const typedArray = new Uint8Array(pdfBytes);

    const displayName = getNextUntitledName();

    // ─── Desktop: temp file + the normal open flow ───────────────────────
    if (isTauri() && window.__TAURI__?.path && window.__TAURI__?.fs) {
      const tempPath = await writeUntitledBacking(typedArray);

      const { index } = createTab(tempPath);
      // Flag BEFORE loadPDF so its recent-files tracking skips the temp path.
      const doc = state.documents[index];
      if (doc) doc.isUntitled = true;
      // Pass the bytes as preloadedData: skips the redundant disk read and
      // the file lock (we own the temp file), otherwise identical to a
      // normal open.
      await loadPDF(tempPath, index, typedArray, { exactScopeGranted: true });
      if (doc) doc.fileName = displayName;
      // Mark as modified so Ctrl+S triggers Save As right away
      markDocumentModified();
      try { await fitPage(); } catch (e) { console.warn('[blank-pdf] fitPage failed:', e); }
      updateWindowTitle();
      return;
    }

    // ─── Browser fallback: in-memory document (no filesystem available) ──
    const { index } = createTab(null);
    const doc = state.documents[index];
    doc.fileName = displayName;

    // Pre-populate pageDims so plugins reading dimensions at click time
    // don't depend on the first renderPage having completed.
    doc.pageDims = {};
    for (let i = 1; i <= numPages; i++) {
      doc.pageDims[i] = { widthPt, heightPt };
    }

    // Cache bytes under a memory key for saving later
    const memoryKey = `__memory__${doc.id}`;
    originalBytesCache.set(memoryKey, typedArray.slice());

    // Load into pdf.js for viewing
    doc.pdfDoc = await pdfjsLib.getDocument({
      data: typedArray,
      cMapUrl: '/pdfjs/web/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/web/standard_fonts/',
    wasmUrl: '/pdfjs/web/wasm/',
      isEvalSupported: false,
      verbosity: 0,
    }).promise;

    // Reset annotation storage and state
    resetAnnotationStorage();
    doc.annotations = [];
    clearUndoHistory(doc);
    doc.selectedAnnotation = null;
    doc.selectedAnnotations = [];
    doc.currentPage = 1;

    // Show PDF container, hide placeholder
    const placeholder = document.getElementById('placeholder');
    const pdfContainer = document.getElementById('pdf-container');
    if (placeholder) placeholder.style.display = 'none';
    if (pdfContainer) pdfContainer.classList.add('visible');

    // Mark as modified so Ctrl+S will trigger Save As
    markDocumentModified();

    // Manual fit: the in-memory path bypasses the viewport, so fitPage() is
    // a no-op — compute a fit-zoom from the container directly.
    if (pdfContainer) {
      const r = pdfContainer.getBoundingClientRect();
      const padding = 20; // small breathing room around the page
      const availW = Math.max(100, r.width - padding * 2);
      const availH = Math.max(100, r.height - padding * 2);
      const fitScale = Math.min(availW / widthPt, availH / heightPt);
      doc.scale = Math.max(0.05, Math.min(1.5, fitScale));
    }

    await setViewMode(doc.viewMode);
    generateThumbnails();
    refreshActiveTab();
    updateAllStatus();
    updateWindowTitle();

  } catch (error) {
    console.error('Error creating blank PDF:', error);
    showMessage(i18next.t('failedToCreateDocument', { error: error.message }));
  } finally {
    hideLoading();
  }
}

/**
 * Open generated PDF bytes as an untitled document through the normal viewer
 * (Save asks where). `unsaved` false: bytes that are nobody's unsaved work (a
 * copy of a file the user picked) open as not changed.
 */
export async function openUntitledPDFBytes(bytes, displayName, { widthPt, heightPt, unsaved = true } = {}) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (!(data.length > 0)) throw new Error('The generated drawing is empty.');
  const name = String(displayName || getNextUntitledName()).slice(0, 180);
  if (isTauri() && window.__TAURI__?.path && window.__TAURI__?.fs) {
    const tempPath = await writeUntitledBacking(data);
    const { index } = createTab(tempPath);
    const doc = state.documents[index];
    doc.isUntitled = true;
    await loadPDF(tempPath, index, data, { exactScopeGranted: true });
    doc.fileName = name;
    if (unsaved) markDocumentModified();
    try { await fitPage(); } catch (error) { console.warn('[generated-pdf] fit failed:', error); }
    updateWindowTitle();
    return doc;
  }

  // The browser path keeps the same behavior as a newly created blank PDF.
  const { index } = createTab(null);
  const doc = state.documents[index];
  doc.fileName = name;
  const memoryKey = `__memory__${doc.id}`;
  originalBytesCache.set(memoryKey, data.slice());
  doc.pdfDoc = await pdfjsLib.getDocument({
    data: data.slice(), cMapUrl: '/pdfjs/web/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/pdfjs/web/standard_fonts/', wasmUrl: '/pdfjs/web/wasm/',
    isEvalSupported: false, verbosity: 0,
  }).promise;
  if (widthPt > 0 && heightPt > 0) doc.pageDims = { 1: { widthPt, heightPt } };
  resetAnnotationStorage();
  doc.annotations = [];
  clearUndoHistory(doc);
  doc.selectedAnnotation = null;
  doc.selectedAnnotations = [];
  doc.currentPage = 1;
  const placeholder = document.getElementById('placeholder');
  const pdfContainer = document.getElementById('pdf-container');
  if (placeholder) placeholder.style.display = 'none';
  if (pdfContainer) pdfContainer.classList.add('visible');
  markDocumentModified();
  if (pdfContainer && widthPt > 0 && heightPt > 0) {
    const rect = pdfContainer.getBoundingClientRect();
    doc.scale = Math.max(0.05, Math.min(1.5, Math.min(
      Math.max(100, rect.width - 40) / widthPt, Math.max(100, rect.height - 40) / heightPt,
    )));
  }
  await setViewMode(doc.viewMode);
  generateThumbnails();
  refreshActiveTab();
  updateAllStatus();
  updateWindowTitle();
  return doc;
}

// Cancel any in-progress annotation loading for a document
// If no doc provided, cancels for the active document (backward compat)
export function cancelAnnotationLoading(doc) {
  if (!doc) {
    doc = getActiveDocument();
  }
  if (!doc) return;
  doc._annotationLoadId++;
  // Page loads already running belong to the old pages (ensureAnnotationsForPage).
  doc._annotationPagesEpoch = (doc._annotationPagesEpoch || 0) + 1;
  doc._loadedAnnotationPages.clear();
  if (doc._annotationPagesReady) doc._annotationPagesReady.clear();
  doc._pagesNeedingColorUpdate.clear();
  forgetUnreadSheets(doc);
  forgetPdfLibReads(doc);
  notePagesChanged(doc);
}

// loadPDF, once this document's markup state is reset for the file it
// opens: reads started before (of the file before, or of this one before the
// reset) push nothing, and the background read of a file before stops. Their
// callers resume and read the sheet again (ensureAnnotationsForPage).
function voidEarlierAnnotationReads(doc) {
  doc._annotationLoadId++;
  doc._annotationPagesEpoch = (doc._annotationPagesEpoch || 0) + 1;
  doc._annotationFileEpoch = doc._annotationPagesEpoch;
  notePagesChanged(doc);
}

// Mark these pages' markups as read: their markups are in the model (after a
// page change, page-manager.js). Other pages are read when shown, and until
// then a save keeps their markups as the file has them.
export function markAnnotationPagesLoaded(pages, doc) {
  if (!doc) {
    doc = getActiveDocument();
  }
  if (!doc) return;
  for (const i of pages) {
    doc._loadedAnnotationPages.add(i);
    if (doc._annotationPagesReady) doc._annotationPagesReady.add(i);
  }
}

// ─── pdf-lib reads at open ───────────────────────────────────────────────
// The catalog fields and each page's markup data (colors, private keys,
// layers: extractAnnotationColors) come from a pdf-lib parse of the file.
// Where there are workers it runs in one (pdf-lib-session.js), so the main
// thread neither spends the parse nor keeps its object graph; elsewhere
// (node tests, a worker that failed) it runs here on the shared pdf-lib
// document, as before.
//
// doc._pdfLibSource (PdfLibReads) holds them for the bytes the document
// opened with. forgetPdfLibReads (pdf-lib-session.js) drops it on a reset,
// new bytes or a close; the next read starts over.

// A large open queues the catalog readers and the sheets until a sheet asks
// for pdf-lib.
function releaseSharedPdfLib(doc) {
  if (!doc?._deferSharedPdfLib) return;
  doc._deferSharedPdfLib = false;
  const waiters = doc._pdfLibWaiters || [];
  doc._pdfLibWaiters = null;
  const pending = pdfLibSource(doc);
  for (const waiter of waiters) pending.then(waiter, () => waiter(null));
}

// With sheets still unread the worker stays for them, but not for ever: after
// this long without a request it goes, and the next sheet parses anew.
const PDF_LIB_UNUSED_MS = 90_000;

// Every sheet's markups are in the model: the worker can go when idle.
function allSheetsRead(doc) {
  const total = doc?.pdfDoc?.numPages || 0;
  return total > 0 && !!doc._annotationPagesReady && doc._annotationPagesReady.size >= total
    && !(doc._pagesNeedingColorUpdate?.size > 0);
}

// A class, not a plain object: the document store would hand back a proxy
// of a plain object, and `doc._pdfLibSource === source` would never hold.
class PdfLibReads {
  constructor() {
    this.bytes = null;       // the file bytes these reads describe
    this.reader = null;      // or the FileRangeSource they come from
    this.small = null;       // the worker's small file of the reader (range-document.js)
    this.session = null;     // PdfLibSession, or null when reading in place
    this.catalog = null;     // readCatalogFields() of the file
    this.settled = false;    // the catalog read is done (or failed)
    this.unreadable = false; // pdf-lib could not read the file
    this.cause = null;       // why not: UNREAD_FAILED or UNREAD_TOO_LARGE (unread-markups.js)
    this.ready = null;       // Promise<this>
    this.pdfjs = null;       // the PDF.js transport of the document these bytes opened
    this.ownCatalog = null;  // the file's own catalog entries (own-catalog.js) { bytes, keys }, from the worker
    this.ownCatalogDoc = null; // Promise<PDFDocument> of ownCatalog.bytes, loaded on first use
    this.plek = null;        // { pad, revisie }: the version of the file these reads describe
  }
}

// The small file of a range source (range-document.js), read once per
// source: the source is one opened version of the file.
// A desktop can also use this for layers listed and identified by the
// editor. An external layer may need the page resources to distinguish a
// markup layer from a drawing layer and still gets a whole read.
// A set that cannot be parsed whole has no other read of its markups: there
// a stream too long for the staged copy to answer in one piece (an attached
// scan) is left out of it unread, as a save by range leaves it out, and the
// sheets whose markups reach such a stream stay unread (leftOutSheet).
const smallDocuments = new WeakMap(); // FileRangeSource -> Promise<{ bytes, ... } | null>
function smallDocumentOf(rangeSource) {
  if (!smallDocuments.has(rangeSource)) {
    const tooLarge = tooLargeToParseWhole(rangeSource);
    smallDocuments.set(rangeSource, readRangeDocument(rangeSource, tooLarge
      ? { optionalContent: true, leaveOutOver: SAVE_READ_MAX_BYTES }
      : { allowOwnLayers: isTauri() && !isMobile() }));
  }
  return smallDocuments.get(rangeSource);
}

/**
 * Whether the markups of the PDF.js page `page` of `doc` reach a stream left
 * out of its small document (smallDocumentOf): they cannot be modelled
 * whole, so the sheet stays unread. Only a set too large to parse whole on a
 * tablet leaves anything out; for every other document this is false at once.
 */
async function leftOutSheet(doc, page) {
  const rangeSource = doc?._rangeSource;
  if (!rangeSource || !tooLargeToParseWhole(rangeSource) || !page?.ref) return false;
  if (!smallDocuments.has(rangeSource)) await afterFirstPaint(doc);
  const small = await smallDocumentOf(rangeSource).catch(() => null);
  return !!small?.leftOutPages?.has(page.ref.num);
}

/**
 * A large set opened by range: its pdf-lib read is a small file of a few
 * megabytes (range-document.js), not the whole file. It starts after the
 * first paint, as for a smaller file, so the first sheets' markups and
 * hyperlinks are listed from it rather than by PDF.js (which reads a
 * sheet's whole text for a hyperlink). A file that reader does not follow
 * stays deferred, as before. Sets doc._earlyPdfLib: Promise<source|null>.
 */
export function startEarlyPdfLibRead(doc, isClosed = () => false) {
  const rangeSource = doc?._rangeSource;
  if (!doc?._deferSharedPdfLib || !rangeSource || !workersUsable()) return;
  doc._earlyPdfLib = (async () => {
    await afterFirstPaint(doc);
    if (isClosed() || doc._rangeSource !== rangeSource || !doc._deferSharedPdfLib) return null;
    const small = await smallDocumentOf(rangeSource);
    if (!small || isClosed() || doc._rangeSource !== rangeSource) return null;
    releaseSharedPdfLib(doc);
    return pdfLibSource(doc);
  })().catch(() => null);
}

// How long a sheet's markup read waits for that early read before it asks
// PDF.js instead.
const EARLY_PDF_LIB_WAIT_MS = 5000;

// The largest file a tablet parses whole with pdf-lib (a range-read set
// whose small range document could not be made).
export const TABLET_WHOLE_PARSE_MAX_BYTES = 192 * 1024 * 1024;

// On a tablet a whole-file pdf-lib parse of a very large set does not fit:
// an 801 MB set took the worker to 2.1 GB, inside the page's own process.
// Without the small range document the sheets' markups come from PDF.js.
class TooLargeForTablet extends Error {}

// The worker read the small document (its session says so with each open:
// `reduced`). Optional content groups that markups point at and that cannot
// be told there to be another program's markup layer or a drawing layer are
// not taken for either (saver/annotatie-lagen.js); how many, for the log.
function noteUnknownGroups(opened) {
  if (!(opened.unknownGroups > 0)) return;
  console.info(`[loader] layers: ${opened.unknownGroups} group(s) that markups point at cannot be placed without page content; they stay as the file has them`);
}

// Streams the small document left out for their length (smallDocumentOf), for the log.
function noteLeftOut(small) {
  if (!small.leftOut?.size) return;
  const sizes = [...small.leftOut.values()].map((b) => `${(b / 1048576).toFixed(0)} MB`).join(', ');
  console.info(`[loader] range document: ${small.leftOut.size} stream(s) too long to read in one piece left out unread (${sizes}); markups on ${small.leftOutPages.size} sheet(s) reach one and stay in the file`);
}

/** Whether a set read by range is over the size a tablet parses whole. */
export function tooLargeToParseWhole(reader) {
  return !!reader && isMobile() && reader.length > TABLET_WHOLE_PARSE_MAX_BYTES;
}

function refuseWholeParseOnTablet(source) {
  if (!source.small && !source.bytes && tooLargeToParseWhole(source.reader)) {
    throw new TooLargeForTablet(`a ${Math.round(source.reader.length / 1048576)} MB set is not parsed whole on a tablet`);
  }
}

/** The document's pdf-lib reads, started on first use: Promise<source|null>. */
function pdfLibSource(doc) {
  if (!doc) return Promise.resolve(null);
  if (doc._pdfLibSource) return doc._pdfLibSource.ready;
  if (doc._deferSharedPdfLib) {
    return new Promise((resolve) => {
      if (!doc._pdfLibWaiters) doc._pdfLibWaiters = [];
      doc._pdfLibWaiters.push(resolve);
    });
  }
  const bytes = originalBytesCache.get(doc.filePath);
  // A file opened by range: the worker gets it in chunks from the source.
  const reader = bytes ? null : doc._rangeSource || null;
  if (!bytes && !reader) return Promise.resolve(null);
  // Welke versie van het bestand de markeringen beschrijven: een /Annots-plek
  // telt voor PDFium alleen zolang het bestand op schijf dezelfde versie is
  // (ap-render-state.js).
  doc._pdfLibBronRevisie = sourceWriteActive(doc.filePath) ? -1 : sourceRenderRevision(doc.filePath);
  const source = new PdfLibReads();
  // The same, kept with these reads: a page they read is stamped with it
  // (ext-interop.js onthoudExtBron), not with whatever read is the
  // document's when the page's conversion ends.
  source.plek = { pad: doc.filePath || null, revisie: doc._pdfLibBronRevisie };
  // The bytes PDF.js opened: a save replaces the cached bytes but not the
  // open PDF.js document, and a sheet read later must match that one.
  source.bytes = bytes;
  source.reader = reader;
  source.pdfjs = doc.pdfDoc?._transport || null;
  doc._pdfLibSource = source;
  const failed = (e) => {
    console.warn('[loader] pdf-lib read failed:', e?.message ?? e);
    source.unreadable = true;
    source.cause = e instanceof TooLargeForTablet ? UNREAD_TOO_LARGE : UNREAD_FAILED;
    source.settled = true;
    return source;
  };
  source.ready = openPdfLibSource(doc, source).catch((e) => {
    // A refusal by size stands. Anything else (a worker short of memory, a
    // read of the file that failed) gets one more try before the file's
    // markup data and catalog are given up for this open.
    if (e instanceof TooLargeForTablet || doc._pdfLibSource !== source) return failed(e);
    console.warn('[loader] pdf-lib read failed, trying once more:', e?.message ?? e);
    return openPdfLibSource(doc, source).catch(failed);
  });
  return source.ready;
}

/** The catalog fields (pdf-lib-catalog.js) of `doc`, or null. */
export function pdfLibCatalog(doc = getActiveDocument()) {
  return pdfLibSource(doc).then((source) => source?.catalog || null);
}

async function openPdfLibSource(doc, source) {
  const current = () => doc._pdfLibSource === source;
  let catalog = null;
  if (workersUsable()) {
    const t0 = performance.now();
    // A file opened by range: the worker reads a small file of the objects
    // these reads look at (range-document.js), not the pages' content and
    // images; a file that reader does not follow goes whole, as before.
    if (!source.bytes && source.reader) {
      const small = await smallDocumentOf(source.reader);
      // A reset or close during the range read had no session to stop.
      // Starting one now would leave a worker outside the tab's cleanup.
      if (!current()) return null;
      if (small) {
        source.small = small.bytes;
        noteLeftOut(small);
        perfRecord('load.rangeDocument', performance.now() - t0);
        perfRecord('load.rangeDocumentMB', small.bytesRead / (1024 * 1024));
        console.log(`[PERF] range document: ${small.objects} objects, read ${(small.bytesRead / 1048576).toFixed(1)} MB in ${small.reads} reads, ${(performance.now() - t0).toFixed(0)}ms`);
      }
    }
    refuseWholeParseOnTablet(source);
    const session = new PdfLibSession(() => source.small || source.bytes || source.reader, {
      reduced: () => !!source.small,
      // A detached worker has no remaining sheets to wait for.
      canIdle: (idleMs) => !current() || allSheetsRead(doc) || idleMs >= PDF_LIB_UNUSED_MS,
      // A parse kept here for stamp images or an edition reader goes too.
      onIdle: () => { if (current() && !doc._sharedPdfLibDocPromise) doc._sharedPdfLibDoc = null; },
    });
    source.session = session;
    try {
      const opened = await session.open();
      catalog = opened.catalog;
      source.ownCatalog = opened.ownCatalog || null;
      keepMarkupIdClaims(source, opened);
      noteUnknownGroups(opened);
      console.log(`[PERF] pdf-lib worker ready: ${(performance.now() - t0).toFixed(0)}ms (parse ${opened.parseMs.toFixed(0)}ms)`);
      perfRecord('load.pdfLibWorker', performance.now() - t0);
      perfRecord('load.pdfLibParseWorker', opened.parseMs);
      perfRecord('load.pdfLibCatalog', opened.catalogMs);
    } catch (e) {
      session.close({ now: true });
      source.session = null;
      // A file pdf-lib cannot read fails the same way here: do not parse it
      // again on the main thread.
      if (!(e instanceof WorkerUnavailable)) throw e;
      console.warn('[loader] pdf-lib worker unavailable, reading in place:', e.message);
    }
  }
  if (!catalog) {
    const pdfLibDoc = await getSharedPdfLibDoc(doc);
    if (!pdfLibDoc) throw new Error('No file bytes');
    const t0 = performance.now();
    catalog = readCatalogFields(pdfLibDoc);
    perfRecord('load.pdfLibCatalog', performance.now() - t0);
  }
  source.catalog = catalog;
  source.settled = true;
  // Annotatielagen (#468): de lijst lezen zodra het document er is — vóór
  // de annotaties die dit document nodig hebben hun laag opzoeken. Eén keer
  // per geopend bestand; daarna is het model de waarheid. Not from a read
  // that a reset replaced: the document may hold another file by now.
  if (current() && pasGelezenLagenToe(doc, catalog.layers)) {
    import('./native-ocg-selection.js').then(m => m.initializeNativeOcgSelection(doc)).catch(() => {});
    refreshAnnotationLayers();
    if (state.documents[state.activeDocumentIndex] === doc) {
      import('../annotations/rendering.js').then((m) => {
        if (doc.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
      }).catch(() => {});
    }
  }
  return source;
}

const NO_PAGE_DATA = Object.freeze({ colors: null, imageSources: 0, images: null, pdfLibDoc: null });

// A page's markup data is lacking: not read at all, or read in part (a
// dictionary of the page the reader could not get through). A markup
// converted without it would lose what the file keeps beside it, and a save
// would write it back that way.
const dataLacking = (data) => !data || data === NO_PAGE_DATA || data.incomplete === true;

// pageMarkupData, with one more try when the first came back lacking. Not
// for a file that could not be read at all: that was tried twice already
// (pdfLibSource), and a set refused for its size stays refused.
async function pageMarkupDataTwice(doc, source, pageNum, options) {
  const data = await pageMarkupData(doc, source, pageNum, options);
  if (!dataLacking(data) || !source || source.unreadable || doc._pdfLibSource !== source) return data;
  console.warn(`[loader] page ${pageNum}: markup data not read, trying once more`);
  return pageMarkupData(doc, source, pageNum, options);
}

// The markups of `pageNum` stay in the file: its data could not be read.
// Nothing of the page enters the model and the page is not ready, so a save
// keeps the file's annotations for it (saver.js). Said on the sheet
// (UnreadMarkupsBar.jsx); when no sheet of the file can be read, also once
// when the first such sheet is met.
function leaveSheetUnread(doc, source, pageNum, onlyCause = null) {
  const whole = !onlyCause && (!source || source.unreadable);
  const cause = onlyCause || (whole && source?.cause) || UNREAD_FAILED;
  doc._pagesNeedingColorUpdate.delete(pageNum);
  noteUnreadSheet(doc, pageNum, cause);
  console.warn(`[loader] page ${pageNum}: markups left in the file (${cause})`);
  if (!whole || !source || source.said) return;
  source.said = true;
  showMessage(unreadDrawingNotice(i18next.t.bind(i18next), cause));
}

/** The sheets of `doc` whose markups were left in the file: [{ page, cause }] (unread-markups.js). */
export { unreadMarkupSheets };

// One page's markup data from `source`: { colors, imageSources, images, pdfLibDoc }.
// colors is extractAnnotationColors' Map (null when unreadable). From the
// worker, imageSources counts the page's image markups and images holds
// their pictures (null when the worker could not make them: then they need
// a pdf-lib document here); in place, pdfLibDoc is that document.
// `withList`: from the worker also list, the page's markups in the shape of
// PDF.js getAnnotations() when the page holds only the editor's own simple
// markups (loader/own-markup-list.js), else null.
// The ids every page of the file lays claim to (loader/markup-id-claims.js),
// as the worker's open-time read lists them.
function keepMarkupIdClaims(source, opened) {
  source.markupIdClaims = Array.isArray(opened.markupIds) ? opened.markupIds : null;
  if (!source.markupIdClaims) return;
  perfRecord('load.markupIdClaims', opened.markupIdsMs || 0);
  console.log(`[PERF] markup id claims: ${source.markupIdClaims.reduce((n, l) => n + l.length, 0)} on ${source.markupIdClaims.length} pages in ${(opened.markupIdsMs || 0).toFixed(1)}ms`);
}

// Who keeps an id that several pages of the file carry (durable-markup-id.js
// markupIdPlan), from the claims of the whole file as its pdf-lib read lists
// them. Every page's uniqueness pass asks it, so which of two markups keeps
// a shared id never depends on the page read first. Null (the first one read
// keeps it, as before) when the claims could not be listed.
// After pages of the open document were inserted, removed or moved, the
// reads are those of the changed file (a page change drops the old ones),
// so the claims are listed by the document's page numbers again; the rule's
// "lowest page" then counts each page with the place it was opened with
// (markup-id-page-order.js), and gives the pages not read yet the answer it
// would have given them before the change.
function markupIdPlanOf(doc, source) {
  if (!source?.markupIdClaims) return null;
  const order = markupIdPageOrder(doc);
  if (!source.markupIdPlan || source.markupIdPlan.order !== order) {
    source.markupIdPlan = markupIdPlan(source.markupIdClaims, order);
  }
  return source.markupIdPlan;
}

async function pageMarkupData(doc, source, pageNum, { withList = false } = {}) {
  if (!source || source.unreadable) return NO_PAGE_DATA;
  const t0 = performance.now();
  if (source.session) {
    try {
      const answer = await source.session.colors(pageNum, { withList,
        annotationKeys: edition.pdf?.annotationKeys || [] });
      for (const bytes of answer.snippets || []) bewaarKnipsel(bytes);
      applyDeferredRichText(answer.colors);
      perfRecord('load.colorsWorker', answer.ms);
      if (answer.images) perfRecord('load.stampsWorker', answer.imagesMs);
      if (withList) perfRecord('load.ownListWorker', answer.listMs);
      perfRecord('load.colors', performance.now() - t0);
      const images = Array.isArray(answer.images) ? new Map(answer.images) : null;
      return { colors: answer.colors, imageSources: answer.imageSources || 0, images, pdfLibDoc: null,
        incomplete: answer.incomplete === true, plek: source.plek,
        list: Array.isArray(answer.list) ? answer.list : null, idPlan: markupIdPlanOf(doc, source) };
    } catch (e) {
      // A reset closed the session, or the file could not be read there.
      if (!(e instanceof WorkerUnavailable)) {
        if (doc._pdfLibSource === source) console.warn(`[loader] page ${pageNum}: pdf-lib worker:`, e?.message ?? e);
        return NO_PAGE_DATA;
      }
      // The worker died: this document reads in place from now on.
      source.session = null;
    }
  }
  const pdfLibDoc = await getSharedPdfLibDoc(doc).catch(() => null);
  if (!pdfLibDoc) return NO_PAGE_DATA;
  const colors = await extractAnnotationColors(pageNum, pdfLibDoc,
    { annotationKeys: edition.pdf?.annotationKeys || [] });
  perfRecord('load.colors', performance.now() - t0);
  // Read in place (no worker): the claims come from this same parse, once.
  if (!source.markupIdClaims && doc._pdfLibSource === source) {
    try { source.markupIdClaims = markupIdClaims(pdfLibDoc); } catch { source.markupIdClaims = null; }
  }
  return { colors, imageSources: 0, images: null, pdfLibDoc, incomplete: colors.incomplete === true,
    idPlan: markupIdPlanOf(doc, source), plek: source.plek };
}

// The pdf-lib document the stamp images of a page come from: the one the
// colors came from, or, after a worker read, a parse here only when the
// page has image markups.
async function stampPdfLibDoc(doc, data) {
  if (!data) return null;
  if (data.pdfLibDoc) return data.pdfLibDoc;
  if (!data.imageSources || data.images) return null;
  const t0 = performance.now();
  const pdfLibDoc = await getSharedPdfLibDoc(doc).catch(() => null);
  perfRecord('load.stampPdfLib', performance.now() - t0);
  return pdfLibDoc;
}

// The pictures of a page's stamps and image markups (/IT /SquareImage), or
// null when it has none. A plain Square (an app-made rectangle) carries no
// picture: a page of those costs nothing here.
async function pageStampImages(doc, page, viewport, annotations, pageNum, data, side = null) {
  const stampAnnots = annotations.filter(a => a.subtype === 'Stamp');
  const hasSquareImages = annotations.some(a => a.subtype === 'Square' && a.it === 'SquareImage');
  if (stampAnnots.length === 0 && !hasSquareImages) return null;
  const t0 = performance.now();
  let map = null;
  try {
    const images = data?.images || null;
    map = await extractStampImagesHybrid(
      page, viewport, stampAnnots, pageNum, images ? null : await stampPdfLibDoc(doc, data),
      { images, onStep: perfRecord, stampSheet: stampSheetFor(doc, page, pageNum, data),
        renderPage: side ? () => sideReaderPage(doc, side, pageNum) : null },
    );
  } catch (e) {
    console.warn('[loader] hybrid stamp extraction failed:', e);
  }
  console.log(`[PERF] page ${pageNum}: stampExtraction (${stampAnnots.length} stamps): ${(performance.now() - t0).toFixed(0)}ms`);
  perfRecord('load.stamps', performance.now() - t0);
  return map;
}

// Stamps drawn from their own appearance (loader/stamp-sheet.js) instead of
// a render of the sheet under them: built where the colors were read (the
// pdf-lib worker, or the parse here), when that read is of the PDF.js
// document `page` belongs to. Null when there is no such read.
function stampSheetFor(doc, page, pageNum, data) {
  const source = doc._pdfLibSource;
  if (!source || !source.pdfjs || source.pdfjs !== page?._transport) return null;
  let build = null;
  if (data?.pdfLibDoc) build = (ids) => buildStampSheet(data.pdfLibDoc, pageNum, ids);
  else if (source.session) build = (ids) => source.session.stampSheet(pageNum, ids);
  if (!build) return null;
  return async (stamps) => {
    const ids = stamps.map((s) => s.id).filter(Boolean);
    if (!ids.length) return null;
    const t0 = performance.now();
    const sheet = await build(ids);
    perfRecord('load.stampSheetBuild', performance.now() - t0);
    if (!sheet) return null;
    return renderStampSheet(sheet, { rotation: page.rotate || 0, options: PDFJS_OPTIONS, onStep: perfRecord });
  };
}

/**
 * The whole file as a pdf-lib document on this thread, parsed on first use
 * and kept until the document's reads are reset (or, after a worker read,
 * until its worker goes idle). The loader itself needs it only where
 * workers are unavailable and for stamp images; an edition reader that
 * takes a pdf-lib document uses it too.
 *
 * `keys`: the caller reads only these catalog entries. It then gets the
 * small document of the file's own catalog entries when that answers for
 * them (ownCatalogDoc), and the whole file is not read or parsed here.
 */
export async function getSharedPdfLibDoc(doc, { keys = null } = {}) {
  if (!doc) {
    doc = getActiveDocument();
  }
  if (!doc) return null;
  if (keys) {
    const own = await ownCatalogDoc(doc, keys);
    if (own) return own;
  }
  if (doc._sharedPdfLibDoc) return doc._sharedPdfLibDoc;
  if (doc._sharedPdfLibDocPromise) return doc._sharedPdfLibDocPromise;
  let pdfBytes = doc._pdfLibSource?.bytes || originalBytesCache.get(doc.filePath);
  // Opened by range: the whole file, read here on demand.
  if (!pdfBytes && doc._rangeSource) {
    pdfBytes = doc._rangeSource.memory
      || (rangeSources.get(doc.filePath) === doc._rangeSource ? await getPdfBytes(doc.filePath) : await doc._rangeSource.readAll());
  }
  if (!pdfBytes) return null;
  if (doc._sharedPdfLibDoc) return doc._sharedPdfLibDoc;
  if (doc._sharedPdfLibDocPromise) return doc._sharedPdfLibDocPromise;
  const _pll0 = performance.now();
  console.log(`[PERF] PDFDocument.load START (${(pdfBytes.length / 1024 / 1024).toFixed(1)} MB)`);
  // The file's own info dictionary as it is: pdf-lib would replace /Producer
  // on load, and the markup reader tells the external editor's markups by it
  // (ext-interop.js producerIsExt).
  // A protected file the app saved into reads decrypted (saver/protected-pdf.js).
  const promise = loadReadable(pdfBytes, { updateMetadata: false }).then(pdfLibDoc => {
    console.log(`[PERF] PDFDocument.load DONE: ${(performance.now() - _pll0).toFixed(0)}ms`);
    perfRecord('load.pdfLibParse', performance.now() - _pll0);
    // A reset meanwhile: the caller gets this parse, the document does not keep it.
    if (doc._sharedPdfLibDocPromise === promise) {
      doc._sharedPdfLibDoc = pdfLibDoc;
      doc._sharedPdfLibDocPromise = null;
    }
    return pdfLibDoc;
  }, (e) => {
    if (doc._sharedPdfLibDocPromise === promise) doc._sharedPdfLibDocPromise = null;
    throw e;
  });
  doc._sharedPdfLibDocPromise = promise;
  return promise;
}

/**
 * A reader of only the catalog entries `keys`: the document's own catalog
 * entries (own-catalog.js) as the worker copied them from the file, when
 * they answer for those keys and the file is still the version a whole parse
 * here would read. Otherwise null (the caller parses the whole file).
 */
async function ownCatalogDoc(doc, keys) {
  const source = await pdfLibSource(doc).catch(() => null);
  if (!source || doc._pdfLibSource !== source || !source.ownCatalog || !source.catalog) return null;
  if (!ownCatalogAnswers(keys, source.ownCatalog.keys, source.catalog.catalogKeys)) return null;
  // getSharedPdfLibDoc parses source.bytes, else the cached bytes: after a
  // save those are a newer version than the one the worker read.
  if (!source.bytes) {
    const cached = originalBytesCache.get(doc.filePath);
    if (!source.reader || doc._rangeSource !== source.reader || (cached && cached !== source.reader.memory)) return null;
  }
  if (!source.ownCatalogDoc) {
    source.ownCatalogDoc = loadOwnCatalog(source.ownCatalog.bytes.slice());
    source.ownCatalogDoc.catch(() => { if (doc._pdfLibSource === source) source.ownCatalogDoc = null; });
  }
  return source.ownCatalogDoc.catch(() => null);
}

// The first sheet of a document on screen (renderer.js calls notePagePainted
// once its bitmap was drawn, or at once on a path without a bitmap of its
// own). The pdf-lib parse waits for it, up to FIRST_PAINT_WAIT_MS.
const FIRST_PAINT_WAIT_MS = 1500;

function resetFirstPaint(doc) {
  let klaar;
  doc._firstPaint = new Promise((resolve) => { klaar = resolve; });
  doc._firstPaintDone = klaar;
  doc._firstPaintDeadline = null;
}

/** renderer.js: the page of `doc` is on screen. */
export function notePagePainted(doc) {
  if (doc?._loadTimes && doc._loadTimes.firstPage == null) doc._loadTimes.firstPage = performance.now();
  allowMarkupRead(doc);
}

// On the PDF.js path the first bitmap itself depends on the page's
// appearances. Unblock their read independently of the paint timestamp.
export function allowMarkupRead(doc) {
  if (!doc?._firstPaintDone) return;
  doc._firstPaintDone();
  doc._firstPaintDone = null;
}

// Wait until the first sheet of `doc` is painted, up to FIRST_PAINT_WAIT_MS
// (one budget for the document, however many waits share it). Nothing to
// wait for once it was painted.
async function untilFirstPaint(doc, span) {
  if (!doc?._firstPaintDone) return;
  doc._firstPaintDeadline ??= performance.now() + FIRST_PAINT_WAIT_MS;
  const rest = doc._firstPaintDeadline - performance.now();
  if (rest <= 0) return;
  const t0 = performance.now();
  let wacht;
  await Promise.race([doc._firstPaint, new Promise((r) => { wacht = setTimeout(r, rest); })]);
  clearTimeout(wacht);
  perfRecord(span, performance.now() - t0);
}

// Before the pdf-lib parse starts: wait until the first sheet is painted.
// Nothing to wait for once the parse ran or is running.
async function afterFirstPaint(doc) {
  if (!doc?._firstPaintDone || doc._pdfLibSource) return;
  await untilFirstPaint(doc, 'load.waitPaint');
}

// The settled pdf-lib reads of `doc` in a worker, when they describe the
// PDF.js document `page` belongs to (a reload or a save replaces one of
// them): only then may they stand in for PDF.js getAnnotations().
function ownListSource(doc, page) {
  const source = doc._pdfLibSource;
  if (!source?.settled || source.unreadable || !source.session) return null;
  if (!source.pdfjs || source.pdfjs !== page?._transport || doc.pdfDoc?._transport !== source.pdfjs) return null;
  return source;
}

// Only for sheets already listed from the worker. On a revisit after
// eviction the link layer can otherwise make PDF.js parse every drawing
// operation just to recover the text under hyperlinks. Ask for the same
// display list again without reloading the document or its markup models.
async function readDisplayListAgain(page) {
  const doc = getActiveDocument();
  if (!doc) return null;
  const source = ownListSource(doc, page);
  if (!source) return null;
  const answer = await source.session.colors(page.pageNumber, {
    withList: true, annotationKeys: edition.pdf?.annotationKeys || [],
  });
  return !answer.incomplete && ownListSource(doc, page) === source ? answer.list : null;
}

// What loadAnnotationsForSinglePage returns for a page of a large set whose
// markups wait for the deferred pdf-lib read (see there).
const DEFERRED_READ = 'deferred';
// ... or for a page whose markup data could not be read (leaveSheetUnread).
const LEFT_UNREAD = 'unread';

// Markups drawn from their colors and the editor's own data (fill opacity,
// layer, the keys of an outline the file marks as something more): their
// page waits for the pdf-lib read even on a large set.
const SHAPE_SUBTYPES = new Set(['Square', 'Circle', 'Line', 'Polygon', 'PolyLine']);

// A page whose markups wait for the pdf-lib read of a large set: it is not
// ready (the file stays the truth for it in a save) and holds no markups of
// the file in the model until that read is released and the page is read
// again (readDeferredPages).
function awaitingDeferredRead(doc, pageNum) {
  return !!doc?._pagesNeedingColorUpdate?.has(pageNum) && !doc._annotationPagesReady?.has(pageNum);
}

// Load annotations for a single page on-demand (called when user navigates to a page)
// If waitForColors=false, skips color extraction when pdf-lib isn't ready yet.
// Returns DEFERRED_READ when the page's markups wait for a large set's
// pdf-lib read; nothing entered the model then.
async function loadAnnotationsForSinglePage(doc, pageNum, waitForColors = false, epoch = doc?._annotationPagesEpoch || 0, side = null) {
  if (!doc || !doc.pdfDoc) return;
  const _sp0 = performance.now();
  // PDF.js keeps what it parses for this: freed after a quiet spell.
  noteActivity(doc);

  const page = await doc.pdfDoc.getPage(pageNum);
  const viewport = page.getViewport({ scale: 1 });
  console.log(`[PERF] page ${pageNum}: getPage: ${(performance.now() - _sp0).toFixed(0)}ms`);
  perfRecord('load.getPage', performance.now() - _sp0);

  // The pdf-lib worker already holds this file: on a page of only the
  // editor's own simple markups it lists them as PDF.js would, together
  // with their colors, and PDF.js is not asked (loader/own-markup-list.js).
  let data = null;
  let annotations = null;
  // On a large set the early small pdf-lib read may still be under way.
  if (doc._earlyPdfLib && !ownListSource(doc, page)) {
    const _ew0 = performance.now();
    await untilOrAfter(doc._earlyPdfLib, EARLY_PDF_LIB_WAIT_MS);
    if (!state.documents.includes(doc)) return;
    perfRecord('load.earlyPdfLibWait', performance.now() - _ew0);
  }
  const parsedSource = ownListSource(doc, page);
  if (parsedSource) {
    const _ol0 = performance.now();
    data = await pageMarkupDataTwice(doc, parsedSource, pageNum, { withList: true });
    if (!state.documents.includes(doc)) return;
    if (data.list) {
      const reread = doc._rangeSource && !data.incomplete ? readDisplayListAgain : undefined;
      annotations = keepPageAnnotations(page, data.list, reread);
      perfRecord('load.ownList', performance.now() - _ol0);
    } else {
      perfRecord('load.ownListMiss', performance.now() - _ol0);
    }
  }
  if (!annotations) {
    const _ga0 = performance.now();
    // A whole-document read takes the list from its own PDF.js document of
    // the file (sideReaderAnnotations), so the open document does not keep
    // what that parse read of the file.
    if (side) annotations = await sideReaderAnnotations(doc, side, pageNum);
    if (!annotations) annotations = await pageAnnotations(page);
    perfRecord('load.getAnnotationsPdfjs', performance.now() - _ga0);
  }
  console.log(`[PERF] page ${pageNum}: getAnnotations (${annotations.length} annots): ${(performance.now() - _sp0).toFixed(0)}ms`);
  perfRecord('load.getAnnotations', performance.now() - _sp0);
  noteAnnotationsRead(doc, pageNum);

  if (annotations.length === 0) return;

  // Its markups reach a stream left out of a large set's small document:
  // they stay in the file (leftOutSheet).
  if (await leftOutSheet(doc, page)) {
    if (!state.documents.includes(doc) || epoch !== (doc._annotationPagesEpoch || 0)) return;
    leaveSheetUnread(doc, doc._pdfLibSource, pageNum, UNREAD_TOO_LARGE);
    return LEFT_UNREAD;
  }

  const needsExtraData = annotations.some(a => ['FreeText', 'Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Stamp', 'Caret', 'Link'].includes(a.subtype));

  const hasShapes = annotations.some(a => SHAPE_SUBTYPES.has(a.subtype));

  // The pdf-lib reads of this document: colors and stamp images. A document
  // that is not a large set reads them anyway (loadPDF starts them after
  // the first paint): wait for them rather than read the colors twice.
  // A large set starts them for shapes only: a page of text markups, stamps
  // or plain hyperlinks waits for the read that follows the open window
  // (DEFERRED_READ below) instead of parsing the whole file first.
  let source = doc._pdfLibSource?.settled ? doc._pdfLibSource : null;
  if (!source && (waitForColors || hasShapes || (needsExtraData && !doc._deferSharedPdfLib))) {
    await afterFirstPaint(doc);
    if (!state.documents.includes(doc)) return;
    const _pl0 = performance.now();
    releaseSharedPdfLib(doc);
    source = await pdfLibSource(doc);
    console.log(`[PERF] page ${pageNum}: pdf-lib ready: ${(performance.now() - _pl0).toFixed(0)}ms`);
    perfRecord('load.waitPdfLib', performance.now() - _pl0);
    // A parse in place held the main thread: let a bitmap or a frame through first.
    await yieldToMain();
  }

  if (needsExtraData && !data) {
    if (source) {
      const _ce0 = performance.now();
      data = await pageMarkupDataTwice(doc, source, pageNum);
      console.log(`[PERF] page ${pageNum}: colorExtraction: ${(performance.now() - _ce0).toFixed(0)}ms`);
      await yieldToMain();
    } else if (doc._deferSharedPdfLib) {
      // A large set before its pdf-lib read. Without that read, names,
      // styling, custom fields and the editor's own hyperlinks would be
      // missing from the models, and a save would write them back that way.
      // The page stays unread instead (ensureAnnotationsForPage) and is read
      // again once the read is released.
      doc._pagesNeedingColorUpdate.add(pageNum);
      return DEFERRED_READ;
    } else {
      // On-demand path: pdf-lib not ready, skip colors for now
      doc._pagesNeedingColorUpdate.add(pageNum);
    }
  }
  // The page's markups need their data and it could not be read: they stay
  // in the file, and none enters the model (leaveSheetUnread).
  if (needsExtraData && data && dataLacking(data)) {
    if (!state.documents.includes(doc) || epoch !== (doc._annotationPagesEpoch || 0)) return;
    leaveSheetUnread(doc, parsedSource || source, pageNum);
    return LEFT_UNREAD;
  }
  // Read with the page's data: no longer waiting for a deferred read.
  if (data) doc._pagesNeedingColorUpdate.delete(pageNum);
  forgetUnreadSheet(doc, pageNum);
  const annotColorMap = data?.colors || null;

  // What follows holds the main thread in long pieces (a stamp render, the
  // conversion and push of thousands of markups): let the first sheet's
  // bitmap reach the screen first.
  await untilFirstPaint(doc, 'load.waitPaintConvert');
  if (!state.documents.includes(doc)) return;

  const stampImageMap = await pageStampImages(doc, page, viewport, annotations, pageNum, data, side);
  // The pages changed meanwhile: these markups belong to the old file.
  if (epoch !== (doc._annotationPagesEpoch || 0)) return;

  const _cv0 = performance.now();
  const pushed = await _convertAndPushAnnotations(annotations, pageNum, viewport, stampImageMap, annotColorMap, doc,
    { onStep: perfRecord, idPlan: data?.idPlan || null, bronPlek: data?.plek || null,
      stillCurrent: () => state.documents.includes(doc) && epoch === (doc._annotationPagesEpoch || 0) });
  refineLoadedAreas(pushed);
  syncLoadedCrossings(doc, pushed);
  console.log(`[PERF] page ${pageNum}: convertAnnotations (${annotations.length}): ${(performance.now() - _cv0).toFixed(0)}ms`);
  console.log(`[PERF] page ${pageNum}: TOTAL: ${(performance.now() - _sp0).toFixed(0)}ms`);
  perfRecord('load.convert', performance.now() - _cv0);
  perfRecord('load.page', performance.now() - _sp0);
}

// The models a page load just pushed, not every model of the document: per
// sheet a walk over all markups made a whole-set load quadratic.
function refineLoadedAreas(models) {
  const loaded = (models || []).filter((ann) => ann && (
    ann.type === 'measureArea' || ann.type === 'filledArea' || ann.type === 'polygon' || ann.type === 'cloudPolyline'
  ));
  if (!loaded.length) return;
  void import('../annotations/geos-area.js').then((mod) => mod.scheduleAreaRefine(loaded, { fromFile: true }));
}

// The measurements a page load just pushed whose label disagrees with the
// scales under their points (a file saved before crossings were marked):
// relabelled (measurement.js syncCrossingLabels). Only those models: per
// sheet a walk over all markups made a whole-set load quadratic.
function syncLoadedCrossings(doc, models) {
  if (!Array.isArray(models)) return;
  if (models.some((a) => a?.type === 'measureDistance' || a?.type === 'measureArea' || a?.type === 'measurePerimeter')) {
    void import('../annotations/measurement.js').then((m) => m.syncCrossingLabels(doc, models))
      .catch((error) => console.warn('[open] crossing labels:', error));
  }
  // Areas an earlier rule measured differently, shapes without a label among
  // them (value-change-notice.js looks at the types itself).
  void import('../annotations/value-change-notice.js').then((m) => m.reviewOpenedAreas(doc, models))
    .catch((error) => console.warn('[open] stored areas:', error));
}

// Ensure annotations are loaded for a given page (on-demand, called from renderer)
// On a large set whose pdf-lib read is still deferred, only the renderer and
// the open window pass `mayDefer`: their page may wait, unread, for that read.
// Every other caller reads the page to change or inspect it, and must see it
// complete (crash recovery, search, plug-ins): it releases the read first.
export async function ensureAnnotationsForPage(pageNum, doc, options = {}) {
  if (!doc) {
    doc = getActiveDocument();
  }
  if (!doc) return;
  const epoch = doc._annotationPagesEpoch || 0;
  await readAnnotationPage(pageNum, doc, options);
  // loadPDF reset the document's markups for the file it opens while this
  // read ran (voidEarlierAnnotationReads): the read pushed nothing. The
  // caller asked for the sheet of the document as it is now: read it again.
  // Not after a page change, where the number may name another page.
  const now = doc._annotationPagesEpoch || 0;
  if (now !== epoch && doc._annotationFileEpoch === now && state.documents.includes(doc)
      && doc.pdfDoc && pageNum <= doc.pdfDoc.numPages) {
    await ensureAnnotationsForPage(pageNum, doc, options);
  }
}

async function readAnnotationPage(pageNum, doc, { mayDefer = false, side = null } = {}) {
  if (doc._deferSharedPdfLib && !mayDefer) releaseSharedPdfLib(doc);
  // A page change (cancelAnnotationLoading) during this load gives the page
  // number to another page: then this load neither adds its markups nor
  // marks that page as read.
  const epoch = doc._annotationPagesEpoch || 0;
  // A load of this page already running (renderPage starts it next to the
  // page render): wait for that one, so the caller sees the annotations.
  // One that started before a page change read another page of the old
  // file, and may never finish (the old PDF.js document is destroyed under
  // it): this page is read anew.
  const lopend = annotationPageLoads.get(doc)?.get(pageNum);
  if (lopend?.epoch === epoch) return lopend.wait;
  // A page whose read waited for a large set's pdf-lib read is read again
  // once that read was released; until then it stays unread.
  if (doc._loadedAnnotationPages.has(pageNum)
      && (doc._deferSharedPdfLib || !awaitingDeferredRead(doc, pageNum))) {
    return;
  }
  doc._loadedAnnotationPages.add(pageNum);
  const _ea0 = performance.now();
  console.log(`[PERF] ensureAnnotationsForPage(${pageNum}) START`);
  const laden = (async () => {
    const result = await loadAnnotationsForSinglePage(doc, pageNum, false, epoch, side);
    if (epoch !== (doc._annotationPagesEpoch || 0)) return;
    // No markups entered the model: the page is not ready, and a save keeps
    // its markups as the file has them (readDeferredPages reads it again).
    // Nor did any when the page's markup data could not be read.
    if (result === DEFERRED_READ || result === LEFT_UNREAD) return;
    // Pas nu staan de annotaties echt in het model; eerder mag de saver
    // deze pagina niet als 'geladen' behandelen (dataverlies-wachter).
    if (doc._annotationPagesReady) doc._annotationPagesReady.add(pageNum);
    console.log(`[PERF] ensureAnnotationsForPage(${pageNum}) DONE: ${(performance.now() - _ea0).toFixed(0)}ms`);
    if (getActiveDocument() === doc) scheduleMarkupsListRefresh();
  })();
  // Its callers go on at a page change: the load then adds nothing.
  const entry = { epoch, wait: Promise.race([laden, pagesChangedAfter(doc, epoch)]) };
  if (!annotationPageLoads.has(doc)) annotationPageLoads.set(doc, new Map());
  annotationPageLoads.get(doc).set(pageNum, entry);
  try {
    await entry.wait;
  } finally {
    const loads = annotationPageLoads.get(doc);
    if (loads?.get(pageNum) === entry) loads.delete(pageNum);
    noteAnnotationsRead(doc, pageNum);
  }
}
// The page's markups are in the model now: the Markups List follows. The
// redraw after a page load can be a light one that leaves the panels alone,
// and a reopened document then drew its markups while the list still said
// "0 annotations". One check per frame at most, and while pages of markups
// keep arriving (a search or an open loads them page after page) at most
// one every LIST_REFRESH_SPACING_MS: each build goes over every markup, so a
// build per page made loading a large set quadratic. The first comes at
// once; it builds only when something the list shows changed
// (updateAnnotationsListIfChanged).
const LIST_REFRESH_SPACING_MS = 250;
let markupsListRefresh = false;
let markupsListRefreshedAt = -Infinity;
function scheduleMarkupsListRefresh() {
  if (markupsListRefresh || typeof requestAnimationFrame !== 'function') return;
  markupsListRefresh = true;
  const refresh = () => requestAnimationFrame(() => {
    markupsListRefresh = false;
    markupsListRefreshedAt = performance.now();
    import('../ui/panels/annotations-list.js')
      .then((m) => m.updateAnnotationsListIfChanged())
      .catch(() => { /* the list is not loaded */ });
  });
  const wait = markupsListRefreshedAt + LIST_REFRESH_SPACING_MS - performance.now();
  if (wait > 0) setTimeout(refresh, wait); else refresh();
}

// Running annotation loads per document and page (ensureAnnotationsForPage):
// { epoch, wait }.
const annotationPageLoads = new WeakMap();

// Per document: settles at its next page change (cancelAnnotationLoading).
// Keyed by the raw document: the store hands out a proxy of the same one.
const pageChanges = new WeakMap();
const rawDoc = (doc) => doc?.[$RAW] || doc;

function pagesChangedAfter(doc, epoch) {
  if (epoch !== (doc._annotationPagesEpoch || 0)) return Promise.resolve();
  const key = rawDoc(doc);
  let change = pageChanges.get(key);
  if (!change) {
    let resolve;
    change = { promise: new Promise((r) => { resolve = r; }), resolve };
    pageChanges.set(key, change);
  }
  return change.promise;
}

function notePagesChanged(doc) {
  const key = rawDoc(doc);
  const change = pageChanges.get(key);
  pageChanges.delete(key);
  change?.resolve();
}

// Per document and page: settles once the page's annotation list was read
// (from PDF.js or the pdf-lib worker), or its load ended. The text layer
// waits for it (renderer.js): its own PDF.js request parses the whole page
// and would otherwise sit in front of the markups in the PDF.js worker.
const annotationReads = new WeakMap();

function annotationReadEntry(doc, pageNum) {
  let pages = annotationReads.get(doc);
  if (!pages) { pages = new Map(); annotationReads.set(doc, pages); }
  let entry = pages.get(pageNum);
  if (!entry) {
    let done;
    const promise = new Promise((resolve) => { done = resolve; });
    entry = { promise, done };
    pages.set(pageNum, entry);
  }
  return entry;
}

function noteAnnotationsRead(doc, pageNum) {
  if (doc) annotationReadEntry(doc, pageNum).done();
}

/** Settles once the annotation list of `pageNum` of `doc` was read. */
export function annotationsRead(doc, pageNum) {
  if (!doc || doc._annotationPagesReady?.has(pageNum)) return Promise.resolve();
  return annotationReadEntry(doc, pageNum).promise;
}

// On a large set the sheet on screen loads first; the other sheets' markups
// follow in the background, one sheet at a time with the window free in
// between, so stamps and the Markups List are complete without visiting
// every sheet. A sheet the user opens meanwhile loads at once (its load is
// shared, ensureAnnotationsForPage).
// Report the number of sheets whose markups are ready in large-open mode.
export function annotationSheetsLoaded(doc = getActiveDocument()) {
  const total = doc?.pdfDoc?.numPages || 0;
  if (!doc?._largeOpen) return { loaded: total, total };
  const loaded = doc._annotationPagesReady ? doc._annotationPagesReady.size : total;
  return { loaded: Math.min(loaded, total), total };
}

/**
 * Read every sheet's markups that has not been read yet (for what needs the
 * whole document: the Markups List's every-sheet view, totals, an edition's
 * whole-drawing work). `onProgress({ loaded, total })` after each sheet.
 * `signal` (an AbortSignal): the read stops before its next sheet once it is
 * aborted; the sheets read so far stay read.
 */
export async function ensureAllAnnotations(doc = getActiveDocument(), { onProgress, signal = null } = {}) {
  // Every sheet needs the pdf-lib read of a large set now.
  releaseSharedPdfLib(doc);
  // A sheet of the editor's own markups and hyperlinks is listed from that
  // read (own-markup-list.js) instead of by PDF.js, which for a hyperlink
  // reads the whole sheet's text: wait for the read, already started, first.
  if (workersUsable()) await pdfLibSource(doc).catch(() => null);
  const side = acquireSideReader(doc);
  try {
    for (let p = 1; ; p++) {
      if (!state.documents.includes(doc) || !doc.pdfDoc || signal?.aborted) return;
      if (p > doc.pdfDoc.numPages) break;
      if (doc._annotationPagesReady?.has(p)) continue;
      const epoch = doc._annotationPagesEpoch || 0;
      await ensureAnnotationsForPage(p, doc, { side });
      // The pages changed during this read: the pages read before stay read
      // on their new numbers; go over the new pages again for the rest.
      if (epoch !== (doc._annotationPagesEpoch || 0)) { p = 0; continue; }
      onProgress?.(annotationSheetsLoaded(doc));
    }
  } finally {
    releaseSideReader(side);
  }
  const { updateAnnotationsList } = await import('../ui/panels/annotations-list.js');
  if (getActiveDocument() === doc) updateAnnotationsList();
}

// The open-time read of every page of a file that is not a large set
// (loadExistingAnnotations, started by loadPDF), per raw document.
const backgroundReads = new WeakMap();

/** loadPDF: `read` is the open-time read of every page of `doc`. */
export function noteBackgroundMarkupRead(doc, read) {
  if (doc) backgroundReads.set(rawDoc(doc), Promise.resolve(read).catch(() => {}));
}

/** How many pages' markups are in the model: { loaded, total }. */
export function markupPagesState(doc = getActiveDocument()) {
  const total = doc?.pdfDoc?.numPages || 0;
  const ready = doc?._annotationPagesReady;
  if (!ready) return { loaded: total, total };
  let loaded = 0;
  for (let p = 1; p <= total; p++) if (ready.has(p)) loaded++;
  return { loaded, total };
}

/**
 * Every page's markups in the model, for what must cover the whole document
 * whatever pages were shown so far (an XFDF export or import). Reads the
 * pages left with the same reads a page gets when it is shown: its
 * annotation dictionaries (from the pdf-lib read, for a set opened by range
 * the small document; else PDF.js's annotation list, on a large set from the
 * side reader) and never a page's content or a render of it.
 *
 * `onProgress({ loaded, total })` as pages become ready; `signal` (an
 * AbortSignal) stops the read before its next page. Resolves to
 * { complete, cancelled, loaded, total }: `complete` only when every page of
 * the document, still open, is read.
 */
export async function readAllMarkups(doc = getActiveDocument(), { onProgress, signal = null } = {}) {
  const report = () => onProgress?.(markupPagesState(doc));
  const open = () => !!doc?.pdfDoc && state.documents.includes(doc);
  const all = () => { const s = markupPagesState(doc); return s.total > 0 && s.loaded >= s.total; };
  if (open() && !all()) {
    // A smaller file reads all its pages itself after it opens; a page that
    // read has taken is not read a second time, so wait for it to finish.
    const background = backgroundReads.get(rawDoc(doc));
    if (background) {
      const timer = onProgress ? setInterval(report, 200) : null;
      try { await untilAborted(background, signal); } finally { if (timer) clearInterval(timer); }
    }
    if (open() && !signal?.aborted && !all()) {
      await ensureAllAnnotations(doc, { onProgress: report, signal });
    }
  }
  const { loaded, total } = markupPagesState(doc);
  const cancelled = !!signal?.aborted;
  return { complete: open() && !cancelled && total > 0 && loaded >= total, cancelled, loaded, total };
}

// `promise` settled, or `signal` aborted, whichever is first.
function untilAborted(promise, signal) {
  if (!signal) return Promise.resolve(promise).catch(() => {});
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { signal.removeEventListener('abort', done); resolve(); };
    signal.addEventListener('abort', done, { once: true });
    Promise.resolve(promise).then(done, done);
  });
}

// ─── The side reader of a whole-document read ───────────────────────────
// PDF.js keeps every part of the file it read for the open document until
// that document closes. Reading every sheet's annotation list there (link
// destinations, form fields, appearance streams) leaves hundreds of
// megabytes of a large drawing set in the window's process for good. A
// whole-document read of a large set opened by range therefore asks a PDF.js
// document of its own over the same range source (openPageReaders): the
// same file, so the same list, and what it read goes when it is closed, once
// the last whole-document read using it is done.

const sideReaders = new WeakMap(); // raw doc -> { pdfDoc, users, reader }

function acquireSideReader(doc) {
  if (!doc?._largeOpen || !doc._rangeSource || !doc.pdfDoc) return null;
  const key = rawDoc(doc);
  let side = sideReaders.get(key);
  if (!side || side.pdfDoc !== doc.pdfDoc) {
    side = { key, pdfDoc: doc.pdfDoc, users: 0, reader: null };
    sideReaders.set(key, side);
  }
  side.users++;
  return side;
}

function releaseSideReader(side) {
  if (!side || --side.users > 0) return;
  if (sideReaders.get(side.key) === side) sideReaders.delete(side.key);
  const reader = side.reader;
  side.reader = null;
  void reader?.then((r) => closePageReaders(r ? [r] : []), () => {});
}

// Page `pageNum` of the side reader, or null (no reader, the document
// changed, a failed read): the caller then uses the open document's page.
async function sideReaderPage(doc, side, pageNum) {
  if (side.users <= 0 || doc.pdfDoc !== side.pdfDoc) return null;
  if (!side.reader) {
    side.reader = openPageReaders(doc, 1).then((r) => r[0] || null, () => null);
  }
  const reader = await side.reader;
  if (!reader || side.users <= 0 || doc.pdfDoc !== side.pdfDoc) return null;
  return reader.getPage(pageNum).catch(() => null);
}

// The annotation list of `pageNum` from the side reader, or null.
async function sideReaderAnnotations(doc, side, pageNum) {
  const page = await sideReaderPage(doc, side, pageNum);
  if (!page) return null;
  try {
    return await page.getAnnotations();
  } catch {
    return null;
  } finally {
    page.cleanup?.();
  }
}

// How long the neighbours of a large set wait for the sheet on screen.
const NEIGHBOUR_WAIT_MS = 4000;

// `promise` settled or `ms` passed, whichever is first.
function untilOrAfter(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((resolve) => { timer = setTimeout(resolve, ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Read the pages of a large set whose markups waited for its pdf-lib read
// (DEFERRED_READ), now that it was released: each with its names, styling
// and custom fields, before it is marked ready. A page change clears the
// list (cancelAnnotationLoading); the pages left are read on their own.
async function readDeferredPages(doc) {
  const epoch = doc._annotationPagesEpoch || 0;
  const pages = [...doc._pagesNeedingColorUpdate].sort((a, b) => a - b);
  for (const pageNum of pages) {
    if (!state.documents.includes(doc) || !doc.pdfDoc || epoch !== (doc._annotationPagesEpoch || 0)) return;
    if (!awaitingDeferredRead(doc, pageNum)) continue;
    await ensureAnnotationsForPage(pageNum, doc);
  }
}

// Load existing annotations from PDF
export async function loadExistingAnnotations(doc) {
  if (!doc) {
    doc = getActiveDocument();
  }
  if (!doc || !doc.pdfDoc) return;

  // The sheet on screen and its neighbours. Other sheets load when shown
  // (ensureAnnotationsForPage). Save keeps the marks on sheets not yet read.
  if (doc._largeOpen) {
    const pages = openAnnotationWindow(doc.currentPage || 1, doc.pdfDoc.numPages);
    for (const pageNum of pages) {
      if (!state.documents.includes(doc)) return;
      // A neighbour's getPage and getAnnotations queue in the same PDF.js
      // worker as the sheet on screen: its text, link and form layers go
      // first (renderer.js sets doc._visibleLayers), up to a few seconds.
      if (pageNum !== (doc.currentPage || 1) && doc._visibleLayers) {
        const _nw0 = performance.now();
        await untilOrAfter(doc._visibleLayers, NEIGHBOUR_WAIT_MS);
        perfRecord('load.neighbourWait', performance.now() - _nw0);
        if (!state.documents.includes(doc)) return;
      }
      await ensureAnnotationsForPage(pageNum, doc, { mayDefer: true });
    }
    // Catalog fields (scale viewports, spaces, columns) follow the open
    // sheet, once, instead of starting a full-file parse before first paint.
    releaseSharedPdfLib(doc);
    // The pages whose markups waited for that read are read now, with it.
    await readDeferredPages(doc);
    return;
  }

  const loadId = ++doc._annotationLoadId;
  const pdfDoc = doc.pdfDoc;
  const numPages = pdfDoc.numPages;
  const BATCH_SIZE = 10;
  const _bg0 = performance.now();
  console.log(`[PERF-BG] loadExistingAnnotations START (${numPages} pages)`);

  for (let batchStart = 1; batchStart <= numPages; batchStart += BATCH_SIZE) {
    if (loadId !== doc._annotationLoadId) return;
    if (!state.documents.includes(doc)) return;

    // Yield to the browser between batches so the UI stays responsive
    if (batchStart > 1) {
      await new Promise(r => setTimeout(r, 0));
      if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;
    }

    const batchEnd = Math.min(batchStart + BATCH_SIZE - 1, numPages);

    // Collect page numbers not yet loaded on-demand
    const pagesToLoad = [];
    for (let p = batchStart; p <= batchEnd; p++) {
      if (doc._loadedAnnotationPages.has(p)) {
        // already loaded
      } else {
        pagesToLoad.push(p);
        doc._loadedAnnotationPages.add(p);
      }
    }

    if (pagesToLoad.length === 0) continue;
    console.log(`[PERF-BG] batch ${batchStart}-${batchEnd} (${pagesToLoad.length} pages to load): ${(performance.now() - _bg0).toFixed(0)}ms`);

    // Fetch all pages in this batch in parallel
    const pages = await Promise.all(pagesToLoad.map(p => pdfDoc.getPage(p)));
    if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;

    // Fetch all annotations in this batch in parallel
    const annotResults = await Promise.all(pages.map(page => pageAnnotations(page)));
    if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;
    for (const p of pagesToLoad) noteAnnotationsRead(doc, p);

    // The pdf-lib reads, once per batch (started on the first)
    await afterFirstPaint(doc);
    if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;
    const source = await pdfLibSource(doc);
    if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;

    // Process each page's annotations — yield after every page to keep UI responsive
    for (let i = 0; i < pages.length; i++) {
      if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;

      // Yield to the browser so UI stays responsive during background loading
      await new Promise(r => setTimeout(r, 0));
      if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;

      const pageNum = pagesToLoad[i];
      const page = pages[i];
      const viewport = page.getViewport({ scale: 1 });
      const annotations = annotResults[i];

      if (annotations.length === 0) {
        if (doc._annotationPagesReady) doc._annotationPagesReady.add(pageNum);
        continue;
      }
      if (await leftOutSheet(doc, page)) {
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;
        leaveSheetUnread(doc, source, pageNum, UNREAD_TOO_LARGE);
        continue;
      }

      const needsExtraData = annotations.some(a => ['FreeText', 'Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Stamp', 'Caret', 'Link'].includes(a.subtype));

      let stampImageMap = null;
      let data = null;

      if (needsExtraData && source) {
        data = await pageMarkupDataTwice(doc, source, pageNum);
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;
        // Its data could not be read: the page stays the file's, unread.
        if (dataLacking(data)) { leaveSheetUnread(doc, source, pageNum); continue; }
      }
      const annotColorMap = data?.colors || null;

      stampImageMap = await pageStampImages(doc, pages[i], viewport, annotations, pageNum, data);
      if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) return;

      const current = () => loadId === doc._annotationLoadId && state.documents.includes(doc);
      const pushedNow = await _convertAndPushAnnotations(annotations, pageNum, viewport, stampImageMap, annotColorMap, doc,
        { stillCurrent: current, idPlan: data?.idPlan || null, bronPlek: data?.plek || null });
      refineLoadedAreas(pushedNow);
      syncLoadedCrossings(doc, pushedNow);
      // Cancelled meanwhile (a page change): this page's markups were not added.
      if (!current()) return;
      if (doc._annotationPagesReady) doc._annotationPagesReady.add(pageNum);
    }
  }

  // Fix up pages that were loaded on-demand without color data
  if (doc._pagesNeedingColorUpdate.size > 0 && loadId === doc._annotationLoadId && state.documents.includes(doc)) {
    const source = await pdfLibSource(doc);
    if (source && !source.unreadable && loadId === doc._annotationLoadId && state.documents.includes(doc)) {
      const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
      for (const pageNum of doc._pagesNeedingColorUpdate) {
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) break;

        // Yield to keep UI responsive
        await new Promise(r => setTimeout(r, 0));
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) break;

        // Reload with full color data
        const page = await pdfDoc.getPage(pageNum);
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) break;
        const viewport = page.getViewport({ scale: 1 });
        const annotations = await pageAnnotations(page);
        if (loadId !== doc._annotationLoadId || !state.documents.includes(doc)) break;

        if (annotations.length === 0) continue;

        const needsExtraData = annotations.some(a => ['FreeText', 'Square', 'Circle', 'Line', 'PolyLine', 'Polygon', 'Ink', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Stamp', 'Caret', 'Link'].includes(a.subtype));

        const data = needsExtraData ? await pageMarkupDataTwice(doc, source, pageNum) : null;
        // Not read this time either: the page keeps the markups it has.
        if (needsExtraData && dataLacking(data)) continue;
        const annotColorMap = data?.colors || null;
        const stampImageMap = await pageStampImages(doc, page, viewport, annotations, pageNum, data);

        // The page's markups are swapped for the coloured ones in one step,
        // right before the push: until then the page keeps its markups, so a
        // save or a page change meanwhile never sees the page read and empty.
        // Named viewports are /VP entries, not /Annots: they stay.
        const pushed = await _convertAndPushAnnotations(annotations, pageNum, viewport, stampImageMap, annotColorMap, doc, {
          idPlan: data?.idPlan || null,
          bronPlek: data?.plek || null,
          stillCurrent: () => loadId === doc._annotationLoadId && state.documents.includes(doc),
          beforePush: () => {
            doc.annotations = doc.annotations.filter(a => a.page !== pageNum || a.type === 'scaleRegion');
          },
        });
        if (!pushed) break;
        refineLoadedAreas(pushed);
        invalidateScaleRegionCache();
        syncLoadedCrossings(doc, pushed);
      }
      doc._pagesNeedingColorUpdate.clear();
    }
  }
  console.log(`[PERF-BG] loadExistingAnnotations DONE (${doc.annotations.length} total annotations): ${(performance.now() - _bg0).toFixed(0)}ms`);
}

// The load stages of the open drawings, in ms since the page started: when
// the load began, its first page was on screen, and every page's markups
// were read (the background read). For the load-time budgets of the
// acceptance runs; times only, no names.
globalThis.__ocudrawLoadTimeline = () => state.documents.map((d) => {
  const t = d?._loadTimes || {};
  const r = (v) => (v == null ? null : Math.round(v));
  return { start: r(t.start), firstPage: r(t.firstPage), allPages: r(t.allPages),
    pages: Number(d?.pdfDoc?.numPages) || 0, pagesRead: d?._annotationPagesReady?.size || 0 };
});
