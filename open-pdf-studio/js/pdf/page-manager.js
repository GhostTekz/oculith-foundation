import { state, getActiveDocument } from '../core/state.js';
import { documentName, isContentUri } from '../core/document-name.js';
import { remapPageList } from '../sets/sheet-names.js';
import { assertSafeSetDestination } from '../sets/publish-destination.js';
import { getCachedPdfBytes, getPdfBytes, setCachedPdfBytes, forgetPdfRangeSource, cancelAnnotationLoading, markAnnotationPagesLoaded } from './loader.js';
import { setViewMode } from './renderer.js';
import { generateThumbnails, clearThumbnailCache } from '../ui/panels/left-panel.js';
import { markDocumentModified } from '../ui/chrome/tabs.js';
import { updateAllStatus } from '../ui/chrome/status-bar.js';
import { hideProperties } from '../ui/panels/properties-panel.js';
import { saveFileDialog, writeBinaryFile, writeBinaryFileAtomic, readBinaryFile, isTauri, isMobile, fileExists, unlockFile, authorizePath } from '../core/platform.js';
import { showLoading, hideLoading } from '../ui/chrome/dialogs.js';
import { recordPageStructure } from '../core/undo-manager.js';
import { withHistoryLock } from '../core/history-lock.js';
import { PDFDocument, PDFDict, PDFObjectCopier } from 'pdf-lib';
import {
  herschikViewports, leesPdfViewports, viewportsVanPaginas,
  beginViewportLezing, rondViewportLezingAf, viewportLezingLoopt,
} from './pdf-viewports.js';
import * as pdfjsLib from 'pdfjs-dist';
import { resetAnnotationStorage } from './form-layer.js';
import { clearPdfVectorCache } from '../tools/pdf-snap-extractor.js';
import { clearTextCache } from '../search/find-controller.js';
import i18next from '../i18n/config.js';
import { showMessage } from '../bridge.js';
import { onthoudWerkbestand, losgelatenWerkbestanden, ruimWerkbestandenOp } from './document-release.js';
import { nieuwMergeVerslag, REDEN_VOORBEELD, REDEN_GEEN_PAGINAS } from './merge-verslag.js';
import { spacesOnPages } from '../spaces/model.js';
import { pageChange, writePageChange, announcePageChange } from './page-changes.js';
import { documentPathChanged } from '../core/document-lifecycle.js';
import { markupIdPageOrder, setMarkupIdPageOrder, movedMarkupIdPageOrder } from './markup-id-page-order.js';
import {
  annotationRefsByPage, remapPageAnnotations, readMarkupPages, readPagesAfterChange,
} from './page-markup-state.js';

// Page clipboard for cut/copy/paste
let pageClipboard = null; // { bytes: Uint8Array, cut: boolean, sourcePageNum: number }

export function getPageClipboard() {
  return pageClipboard;
}

/**
 * Copy a page to the page clipboard.
 * Extracts the page as a standalone single-page PDF.
 */
export async function copyPage(pageNum, doc = getActiveDocument()) {
  if (!doc?.pdfDoc) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;

  const srcDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
  const newDoc = await PDFDocument.create();
  const [copiedPage] = await newDoc.copyPages(srcDoc, [pageNum - 1]);
  newDoc.addPage(copiedPage);

  pageClipboard = {
    bytes: new Uint8Array(await newDoc.save()),
    cut: false,
    sourcePageNum: pageNum,
  };
}

/**
 * Copy multiple pages to the page clipboard.
 */
export async function copyPages(pageNumbers, doc = getActiveDocument()) {
  if (!doc?.pdfDoc || !pageNumbers || pageNumbers.length === 0) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;

  const srcDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
  const newDoc = await PDFDocument.create();
  const indices = pageNumbers.map(p => p - 1);
  const copiedPages = await newDoc.copyPages(srcDoc, indices);
  for (const page of copiedPages) newDoc.addPage(page);

  pageClipboard = {
    bytes: new Uint8Array(await newDoc.save()),
    cut: false,
    sourcePageNum: pageNumbers[0],
  };
}

/**
 * Cut a page (copy + delete), both on the tab where the cut started.
 */
export async function cutPage(pageNum) {
  const activeDoc = getActiveDocument();
  if (!activeDoc?.pdfDoc) return;
  if (activeDoc.pdfDoc.numPages <= 1) return;

  await copyPage(pageNum, activeDoc);
  if (pageClipboard) {
    pageClipboard.cut = true;
    await deletePages([pageNum], activeDoc);
  }
}

/**
 * Cut multiple pages (copy + delete).
 */
export async function cutPages(pageNumbers) {
  const activeDoc = getActiveDocument();
  if (!activeDoc?.pdfDoc || !pageNumbers || pageNumbers.length === 0) return;
  if (activeDoc.pdfDoc.numPages <= pageNumbers.length) return;

  await copyPages(pageNumbers, activeDoc);
  if (pageClipboard) {
    pageClipboard.cut = true;
    await deletePages(pageNumbers, activeDoc);
  }
}

/**
 * Paste the page clipboard after the given page number.
 */
export function pastePage(afterPageNum) {
  return withHistoryLock(() => pastePageNu(afterPageNum));
}

async function pastePageNu(afterPageNum) {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc || !pageClipboard) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Pasting page...');
  try {
    const destDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const oldNumPages = destDoc.getPageCount();
    const srcDoc = await PDFDocument.load(pageClipboard.bytes, { ignoreEncryption: true, updateMetadata: false });
    const srcPageCount = srcDoc.getPageCount();

    const indices = [];
    for (let i = 0; i < srcPageCount; i++) indices.push(i);
    const copiedPages = await destDoc.copyPages(srcDoc, indices);

    const insertIdx = afterPageNum; // insert after this page (0-based index = afterPageNum)
    for (let i = 0; i < copiedPages.length; i++) {
      destDoc.insertPage(insertIdx + i, copiedPages[i]);
    }

    // Build page mapping
    const pageMapping = {};
    for (let oldP = 1; oldP <= oldNumPages; oldP++) {
      if (oldP <= insertIdx) {
        pageMapping[oldP] = oldP;
      } else {
        pageMapping[oldP] = oldP + srcPageCount;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'paste', pageMapping, oldNumPages, destDoc.getPageCount());
    await writePageChange(change, destDoc);
    const newBytes = new Uint8Array(await destDoc.save());
    const targetPage = insertIdx + 1;

    // Meetschalen van de ingevoegde pagina's komen uit die pagina's zelf (#400).
    const newViewports = viewportsVanPaginas(copiedPages, insertIdx + 1);
    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, newViewports, change, read: readNow }, doc);
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
  } finally {
    hideLoading();
  }
}

// Get the cache key for the current document's bytes
export function getCacheKey(doc = getActiveDocument()) {
  if (!doc) return null;
  if (doc.filePath) return doc.filePath;
  return `__memory__${doc.id}`;
}

// Reload PDF.js from new bytes, preserving annotations and rotations.
// `viewportUpdate.read` is the set of read pages taken with `annotations`
// (before the change), `viewportUpdate.readPages` the set recorded with
// restored markups (undo, redo). Returns the pages now marked read.
export async function reloadFromBytes(newBytes, annotations, rotations, targetPage, viewportUpdate = null, doc = getActiveDocument()) {
  if (!doc) return;

  const oldPath = doc.filePath || `__memory__${doc.id}`;
  if (!oldPath) return;

  // The pages whose markups are in the model, before the loading state is
  // reset: they stay read on their new numbers (page-markup-state.js).
  const readBefore = readMarkupPages(doc);

  // Cancel any in-progress annotation loading
  cancelAnnotationLoading(doc);

  // Destroy old pdf.js document to free memory
  if (doc.pdfDoc) {
    await (doc.pdfDoc.loadingTask || doc.pdfDoc).destroy();
  }

  // ── Issue #247 fix ──────────────────────────────────────────────────────
  // The PDFium main-view renderer reads each page bitmap from the file on
  // DISK, keyed by path (the Rust DocHandle / PdfBytes / PdfiumDoc / pixmap
  // caches are all path-keyed). After a structural edit (merge / insert /
  // delete) only the in-memory bytes change — the on-disk file does not — so
  // the main view kept rendering the pre-edit document while the thumbnails
  // (drawn from pdf.js) updated. Fix: persist the edited bytes to a FRESH temp
  // working file and point the document at it. A brand-new path has no cache
  // entries anywhere, so the main view rebuilds from the edited content, and
  // the user's original file is never touched (saved docs route Save → Save-As).
  let renderPath = oldPath;
  if (isTauri() && window.__TAURI__?.path && window.__TAURI__?.fs) {
    const invoke = window.__TAURI__?.core?.invoke;
    try {
      // Native code reserves the copy in the app cache and grants that file.
      renderPath = await invoke('create_edit_working_copy');
      await writeBinaryFile(renderPath, newBytes.slice());

      const prevPath = oldPath;
      const wasUntitled = !!doc.isUntitled;
      const prevWasOurTemp = !!doc._renderTemp; // a temp working copy WE created earlier
      // Remember the real file Ctrl+S must write to: the original opened path.
      // An untitled doc has none → it stays untitled (Ctrl+S → Save-As).
      const saveTarget = doc.saveTargetPath || (wasUntitled ? null : oldPath);
      const pathBefore = doc.filePath || null;
      doc.filePath = renderPath;
      doc._renderTemp = true;
      doc.saveTargetPath = saveTarget;
      doc.isUntitled = !saveTarget; // saved docs keep Ctrl+S → original; untitled → Save-As
      documentPathChanged(doc, pathBefore, renderPath);

      // Delete the previous working/temp file (never a real saved original).
      // A temp file that was opened through the normal open flow (the PDF of
      // an imported drawing, #400) carries the app's own file lock; the tab
      // only releases the lock of the path it points to when it closes, and
      // from here on that is the new working copy. Release it first, or the
      // file cannot be removed and stays locked until the app exits.
      if ((prevWasOurTemp || wasUntitled) && prevPath && prevPath !== renderPath) {
        try { await unlockFile(prevPath); } catch {}
        try { await window.__TAURI__.fs.remove(prevPath); } catch {}
      }
      // The document remembers the working files the app made for it (#400):
      // the PDF of an imported drawing and every `opds-edit` copy. Whatever it
      // no longer refers to goes now, after its per-path caches are released;
      // a file that is still in use stays remembered and is tried again at the
      // next edit and when the tab closes, instead of lingering until the
      // clean-up of the next day.
      onthoudWerkbestand(doc, renderPath);
      try {
        await ruimWerkbestandenOp(doc, losgelatenWerkbestanden(doc, state.documents.filter((d) => d !== doc)));
      } catch (e) {
        console.warn('[reloadFromBytes] working files not removed', e);
      }
    } catch (e) {
      console.warn('[reloadFromBytes] temp working-file write failed; main view may stay stale', e);
      renderPath = oldPath;
    }
  }

  // Update cache with new bytes (keyed by the path we now render from)
  setCachedPdfBytes(renderPath, newBytes.slice());

  // Reset form field annotation storage
  resetAnnotationStorage(doc);

  // Caches derived from the old bytes that are NOT keyed by file path: the
  // snap-to-content geometry (keyed by page number) and the search text (keyed
  // by document id). Neither notices that the bytes were replaced, so after a
  // shift/straighten/delete the snap points and search highlights would sit at
  // the old positions, or belong to another page. Cleared before the re-render
  // below, which prefetches the snap geometry again.
  clearPdfVectorCache();
  clearTextCache(doc.id);

  // Load new bytes into pdf.js (slice to prevent buffer detachment of the original)
  forgetPdfRangeSource(doc);
  doc.pdfDoc = await pdfjsLib.getDocument({
    data: newBytes.slice(),
    cMapUrl: '/pdfjs/web/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/web/standard_fonts/',
    wasmUrl: '/pdfjs/web/wasm/',
    isEvalSupported: false,
    verbosity: 0,
  }).promise;
  // A markup read that started while the old document was still in place
  // (a panel asking for a page during the awaits above) read the old file
  // and its pdf-lib reads: drop both, so every page is read from these bytes.
  cancelAnnotationLoading(doc);

  // The place each page counts with when two markups carry the same id
  // (markup-id-page-order.js) follows its page, in the same step: the next
  // page read asks the rule with it. Undo and redo put back the places of
  // their moment.
  if (viewportUpdate?.pageMapping) {
    setMarkupIdPageOrder(doc, movedMarkupIdPageOrder(markupIdPageOrder(doc), viewportUpdate.pageMapping, doc.pdfDoc.numPages));
  } else if (viewportUpdate && 'markupIdOrder' in viewportUpdate) {
    setMarkupIdPageOrder(doc, viewportUpdate.markupIdOrder);
  }

  // Meetschalen uit de PDF zelf (/VP + /Measure) staan per paginanummer; na
  // invoegen, verwijderen of verplaatsen horen ze bij andere pagina's (#400).
  // Met een paginatoewijzing verhuizen ze meteen mee — het document hoeft er
  // niet nog een keer voor door pdf-lib. Stond er nog een lezing open (net
  // bijgesneden, of het document was nog aan het openen), dan is wat hier
  // verhuist nog van vóór die lezing: het geldt als tussenwaarde en de nieuwe
  // bytes worden alsnog gelezen. De oude lezing komt niet meer binnen.
  //
  // Zonder toewijzing (bijsnijden, rechtzetten, formaat wijzigen, ongedaan
  // maken en opnieuw doen) is niet bekend welke pagina waar bleef en of de
  // schaal nog klopt. Dan gelden er even géén viewports — de maatvoering valt
  // terug op de schaal van het document — tot de lezing klaar is. Liever kort
  // geen meetschaal uit de PDF dan die van een andere pagina of versie.
  if (viewportUpdate?.pageMapping) {
    const lezingStondOpen = viewportLezingLoopt(doc);
    doc.pdfViewports = herschikViewports(doc.pdfViewports, viewportUpdate.pageMapping, viewportUpdate.newViewports);
    // De paginaschalen van de gebruiker verhuizen op dezelfde manier mee.
    if (doc.pageScales) doc.pageScales = herschikViewports(doc.pageScales, viewportUpdate.pageMapping);
    // Spaces follow their pages too.
    if (Array.isArray(doc.spaces)) doc.spaces = spacesOnPages(doc.spaces, viewportUpdate.pageMapping);
    // And the sheet numbers that wait for the next save.
    if (Array.isArray(doc.pageLabelEdit)) {
      doc.pageLabelEdit = remapPageList(doc.pageLabelEdit, viewportUpdate.pageMapping, doc.pdfDoc.numPages);
    }
    if (lezingStondOpen) leesViewportsOpnieuw(doc, newBytes);
  } else {
    doc.pdfViewports = undefined;
    leesViewportsOpnieuw(doc, newBytes);
  }

  // Restore annotations and rotations
  doc.annotations = annotations;
  doc.pageRotations = rotations;

  // The pages read before stay read; the others are read from the new file
  // when shown, and until then a save keeps their markups as the file has
  // them. Marking every page read would make the saver drop the markups of
  // every sheet that was not read yet. Marked before anything else can ask
  // for a page's markups (a page change listener), or that read would add
  // them a second time.
  const readNow = readPagesAfterChange({
    read: viewportUpdate?.read || readBefore,
    pageMapping: viewportUpdate?.pageMapping || null,
    explicit: viewportUpdate?.readPages || null,
    numPages: doc.pdfDoc.numPages,
    annotations,
  });
  markAnnotationPagesLoaded(readNow, doc);

  // What keeps its own data by page number follows its pages (page-changes.js).
  if (viewportUpdate?.change) await announcePageChange(viewportUpdate.change);

  // Clamp current page
  doc.currentPage = Math.max(1, Math.min(targetPage, doc.pdfDoc.numPages));

  // Clear selection
  if (doc) {
    doc.selectedAnnotation = null;
    doc.selectedAnnotations = [];
  }
  clearThumbnailCache(doc.id);
  doc.modified = true;
  doc.savedUndoStackLength = -1;
  if (getActiveDocument() !== doc) return readNow;
  hideProperties();

  // Re-render (preserve the book-spread / facing layout variants of continuous)
  await setViewMode(
    doc?.facingSpread && doc?.viewMode === 'continuous' ? 'facing'
    : doc?.bookSpread && doc?.viewMode === 'continuous' ? 'book'
    : (doc?.viewMode || 'single')
  );
  if (getActiveDocument() !== doc) return readNow;
  generateThumbnails();
  updateAllStatus();
  return readNow;
}

// Leest de viewports van deze bytes op de achtergrond. Een lezing die nog liep
// wordt hiermee ongeldig; alleen de laatste zet haar uitkomst.
function leesViewportsOpnieuw(doc, bytes) {
  const kenmerk = beginViewportLezing(doc);
  PDFDocument.load(bytes.slice(), { ignoreEncryption: true, updateMetadata: false })
    .then(async (lib) => {
      if (!rondViewportLezingAf(doc, kenmerk, leesPdfViewports(lib))) return;
      // De eerste lezing bij het openen haalde de benoemde viewports niet
      // binnen (deze lezing verving haar): dan nu, uit de nieuwe bytes.
      if (doc._eigenViewportsGelezen === false) {
        const { leesEigenViewports } = await import('./viewports-vp.js');
        const { neemEigenViewportsOver } = await import('../annotations/named-viewports.js');
        neemEigenViewportsOver(doc, leesEigenViewports(lib));
      }
    })
    .catch(() => { rondViewportLezingAf(doc, kenmerk, null); /* viewports zijn optioneel */ });
}

// Markups on their new pages. Pass each page's /Annots before and after the
// change (annotationRefsByPage) when the change renumbered the PDF objects.
function remapAnnotations(annotations, pageMapping, refsBefore = null, refsAfter = null) {
  return remapPageAnnotations(annotations, pageMapping, refsBefore, refsAfter);
}

const plainCopy = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

// What else a page change renumbers (reloadFromBytes moves them with the
// page mapping): the user's page scales and the spaces. Undo and redo put
// back the state of their moment.
// Exported for the page operations in other modules (crop, deskew, resize,
// shift, flatten, page labels, image removal).
export function pageDataOf(doc, like = null) {
  // With the places the pages count with for a shared markup id, once a page
  // change gave them any (markup-id-page-order.js).
  const idOrder = markupIdPageOrder(doc);
  const data = { pageScales: plainCopy(doc.pageScales), spaces: plainCopy(doc.spaces),
    ...(idOrder ? { markupIdOrder: [...idOrder] } : {}) };
  // Sheet numbers waiting for the next save (sets/sheet-names-state.js),
  // when there are any, or were before the change (`like`).
  if (Array.isArray(doc.pageLabelEdit)) data.pageLabelEdit = plainCopy(doc.pageLabelEdit);
  else if (like && 'pageLabelEdit' in like) data.pageLabelEdit = null;
  return data;
}
export function pageDataChange(before, doc) {
  return { oldPageData: before, newPageData: pageDataOf(doc, before) };
}

// Build remapped rotations object based on page mapping
function remapRotations(rotations, pageMapping) {
  const remapped = {};
  for (const [pageStr, rotation] of Object.entries(rotations)) {
    const oldPage = parseInt(pageStr, 10);
    const newPage = pageMapping[oldPage];
    if (newPage !== undefined && newPage !== null && rotation !== 0) {
      remapped[newPage] = rotation;
    }
  }
  return remapped;
}

/**
 * Insert blank pages into the current document.
 * @param {'before'|'after'|'start'|'end'} position - Where to insert
 * @param {number} refPage - Reference page number (used for before/after)
 * @param {number} count - Number of pages to insert
 * @param {number} widthPt - Page width in points
 * @param {number} heightPt - Page height in points
 */
export function insertBlankPages(position, refPage, count, widthPt, heightPt) {
  return withHistoryLock(() => insertBlankPagesNu(position, refPage, count, widthPt, heightPt));
}

async function insertBlankPagesNu(position, refPage, count, widthPt, heightPt) {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Inserting pages...');
  try {
    const pdfDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const oldNumPages = pdfDoc.getPageCount();

    // Determine insertion index (0-based)
    let insertIdx;
    switch (position) {
      case 'start': insertIdx = 0; break;
      case 'end': insertIdx = oldNumPages; break;
      case 'before': insertIdx = refPage - 1; break;
      case 'after': insertIdx = refPage; break;
      default: insertIdx = oldNumPages;
    }

    // Insert blank pages
    for (let i = 0; i < count; i++) {
      pdfDoc.insertPage(insertIdx + i, [widthPt, heightPt]);
    }

    // Build page mapping (old page num -> new page num)
    const pageMapping = {};
    for (let oldP = 1; oldP <= oldNumPages; oldP++) {
      if (oldP <= insertIdx) {
        pageMapping[oldP] = oldP;
      } else {
        pageMapping[oldP] = oldP + count;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'insert', pageMapping, oldNumPages, pdfDoc.getPageCount());
    await writePageChange(change, pdfDoc);

    const newBytes = new Uint8Array(await pdfDoc.save());

    // Determine which page to navigate to
    let targetPage = insertIdx + 1; // First inserted page

    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
  } finally {
    hideLoading();
  }
}

/**
 * Insert pages from another PDF file at a specific position relative to a
 * reference page. Mirrors replacePages()/mergeFiles(): opens a file picker,
 * loads the chosen PDF with pdf-lib, copies all its pages into the current
 * document and remaps annotations/rotations, all undo-able via the shared
 * page-structure convention.
 * @param {number} refPage - Reference page number (1-based)
 * @param {'before'|'after'} position - Insert before or after the reference page
 * @param {string|null} sourcePath - when given, no file picker is shown (the
 *   DWG/DXF import passes the PDF it just made, #400)
 * @param {{stil?: boolean}} [opties] - `stil`: show no message box when it
 *   fails; the caller reports the failure itself (the CAD import dialog shows
 *   it in its own status line, and one report is enough, #400)
 * @returns {Promise<boolean>} true when the pages were inserted; the CAD
 *   import dialog has to know whether it succeeded (#400)
 */
export function insertPagesFromFile(refPage, position, sourcePath = null, opties = {}) {
  return withHistoryLock(() => insertPagesFromFileNu(refPage, position, sourcePath, opties), false);
}

async function insertPagesFromFileNu(refPage, position, sourcePath = null, { stil = false } = {}) {
  const activeDoc = getActiveDocument();
  const doc = activeDoc;
  if (!activeDoc?.pdfDoc) return false;
  if (!isTauri()) return false;

  const numPages = activeDoc.pdfDoc.numPages;
  if (refPage < 1 || refPage > numPages) return false;

  // Open file dialog to pick the source PDF
  let filePath = sourcePath;
  if (!filePath) {
    try {
      filePath = await window.__TAURI__.dialog.open({
        multiple: false,
        filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
      });
    } catch (e) {
      return false;
    }
  }
  if (!filePath) return false;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return false;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Inserting pages...');
  let inserted = false;
  try {
    // The picked (or MCP-supplied) source file is authorized natively.
    await authorizePath(filePath);
    const fileData = await readBinaryFile(filePath);
    const srcBytes = new Uint8Array(fileData);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
    const srcPageCount = srcDoc.getPageCount();

    if (srcPageCount === 0) {
      if (!stil) showMessage(i18next.t('selectedPdfNoPages'));
      return false;
    }
    // Een voorbeeld van het importvenster kan inhoud missen: nooit invoegen (#400).
    {
      const { isVoorbeeldPdf } = await import('./cad-import-logica.js');
      const { PDFName } = await import('pdf-lib');
      if (isVoorbeeldPdf(srcDoc, { PDFName })) {
        if (!stil) showMessage(i18next.t('previewPdfRefused'));
        return false;
      }
    }

    const destDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const oldNumPages = destDoc.getPageCount();

    // 0-based insertion index
    const insertIdx = position === 'before' ? refPage - 1 : refPage;

    const indices = [];
    for (let i = 0; i < srcPageCount; i++) indices.push(i);
    const copiedPages = await destDoc.copyPages(srcDoc, indices);
    for (let i = 0; i < copiedPages.length; i++) {
      destDoc.insertPage(insertIdx + i, copiedPages[i]);
    }
    // PDF-lagen (OCG's) van de ingevoegde pagina's horen ook in de lagenlijst
    // van de catalogus; copyPages neemt alleen de verwijzingen in de inhoud
    // mee (#400).
    try {
      const { voegLagenSamen } = await import('./cad-import-logica.js');
      const { PDFName, PDFArray, PDFDict, PDFString, PDFHexString } = await import('pdf-lib');
      const herkomst = documentName(String(filePath)) || '';
      voegLagenSamen(destDoc, copiedPages, { PDFName, PDFArray, PDFDict, PDFString, PDFHexString }, srcDoc, herkomst);
    } catch (e) {
      console.warn('[insert-pages] lagen samenvoegen mislukt:', e);
    }

    // Build page mapping for existing annotations/rotations
    const pageMapping = {};
    for (let oldP = 1; oldP <= oldNumPages; oldP++) {
      if (oldP <= insertIdx) {
        pageMapping[oldP] = oldP;
      } else {
        pageMapping[oldP] = oldP + srcPageCount;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'insert', pageMapping, oldNumPages, destDoc.getPageCount());
    await writePageChange(change, destDoc);

    const newBytes = new Uint8Array(await destDoc.save());
    const targetPage = insertIdx + 1; // Navigate to first inserted page

    // De meetschalen van de ingevoegde pagina's komen uit de pagina's zelf;
    // die zijn hier al ingelezen (#400).
    const newViewports = viewportsVanPaginas(copiedPages, insertIdx + 1);
    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return false;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, newViewports, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
    inserted = true;
  } catch (err) {
    console.error('Failed to insert pages from file:', err);
    if (!stil) showMessage(i18next.t('failedToInsertPagesFromFile', { error: err.message }));
  } finally {
    hideLoading();
  }
  return inserted;
}

/**
 * Delete pages from the current document.
 * @param {number[]} pageNumbers - Page numbers to delete (1-based)
 */
export function deletePages(pageNumbers, doc = getActiveDocument()) {
  return withHistoryLock(() => deletePagesNu(pageNumbers, doc));
}

async function deletePagesNu(pageNumbers, doc) {
  const activeDoc = doc;
  if (!activeDoc?.pdfDoc) return;

  const numPages = activeDoc.pdfDoc.numPages;

  // Guard: can't delete all pages
  if (pageNumbers.length >= numPages) {
    showMessage(i18next.t('cannotDeleteAllPages'));
    return;
  }

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Deleting pages...');
  try {
    const pdfDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });

    // Sort descending so indices don't shift during removal
    const sorted = [...pageNumbers].sort((a, b) => b - a);
    const deleteSet = new Set(pageNumbers);

    for (const pageNum of sorted) {
      pdfDoc.removePage(pageNum - 1);
    }

    // Build page mapping: old page -> new page (deleted pages map to null)
    const pageMapping = {};
    let newIdx = 1;
    for (let oldP = 1; oldP <= numPages; oldP++) {
      if (deleteSet.has(oldP)) {
        pageMapping[oldP] = null;
      } else {
        pageMapping[oldP] = newIdx++;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'delete', pageMapping, numPages, pdfDoc.getPageCount());
    await writePageChange(change, pdfDoc);

    const newBytes = new Uint8Array(await pdfDoc.save());
    const newNumPages = pdfDoc.getPageCount();

    // Clamp current page
    let targetPage = Math.min(doc.currentPage, newNumPages);

    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
  } finally {
    hideLoading();
  }
}

// The native picker may offer the original file (or another open drawing).
// Check both the working file and the user-facing target of a staged copy.
async function checkExtractPath(path) {
  const sheets = state.documents.flatMap(d => [d.filePath, d.saveTargetPath])
    .filter(Boolean).map(filePath => ({ filePath, history: [] }));
  // A different spelling, link or parent folder can still refer to the
  // original. Desktop extraction always writes to a new file. A mobile
  // picker has already created its content URI, and a browser downloads.
  const desktop = isTauri() && !isMobile() && !isContentUri(path);
  try {
    await assertSafeSetDestination(path, { sheets }, desktop ? { fileExists } : {});
  } catch (cause) {
    throw new Error(i18next.t('dialogs:extractPages.destination'), { cause });
  }
}

/**
 * Extract 1-based pages from the document that opened the dialog.
 * Returns true on success, false on cancellation. Failures reach the dialog.
 */
export async function extractPages(pageNumbers, deleteFromOriginal, doc = getActiveDocument(), options = {}) {
  const pagesAndMarkupsOnly = options.pagesAndMarkupsOnly === true;
  // Project records stay in the working document. A sharing copy is never
  // a way to move pages out of it.
  if (pagesAndMarkupsOnly && deleteFromOriginal) throw new Error(i18next.t('dialogs:extractPages.invalid'));
  const pdf = doc?.pdfDoc;
  const total = pdf?.numPages;
  const sourcePath = doc?.filePath;
  const targetPath = doc?.saveTargetPath;
  const current = () => pdf && getActiveDocument() === doc && doc.pdfDoc === pdf && doc.filePath === sourcePath
    && doc.saveTargetPath === targetPath && pdf.numPages === total
    && !(deleteFromOriginal && (doc.readOnly || (doc.pdfaCompliance && !doc.pdfADismissed)));
  const checkCurrent = () => {
    if (!current()) throw new Error(i18next.t('dialogs:extractPages.changed'));
  };
  checkCurrent();
  const numbers = Array.isArray(pageNumbers) ? [...pageNumbers] : [];
  if (!numbers.length || new Set(numbers).size !== numbers.length ||
      numbers.some(n => !Number.isInteger(n) || n < 1 || n > pdf.numPages)) {
    throw new Error(i18next.t('dialogs:extractPages.invalid'));
  }
  if (deleteFromOriginal && numbers.length === pdf.numPages) {
    throw new Error(i18next.t('dialogs:deletePages.cannotDeleteAll'));
  }

  // A vector copy keeps every PDF layer at its default visibility: with
  // hidden layers, reset them first or export what is shown as raster
  // (layer-output-policy.js). Raster is offered only for a plain extract.
  const { confirmLayerRoute } = await import('./layer-output-policy.js');
  const layerChoice = await confirmLayerRoute(doc, 'extract-pages', (deleteFromOriginal || pagesAndMarkupsOnly) ? {
    ask: ({ options }) => import('../solid/stores/dialogStore.js').then(({ openDialog }) => new Promise((resolve) => {
      openDialog('layer-selection', { route: 'extract-pages', options: options.filter(o => o !== 'raster'), resolve });
    })),
  } : {});
  if (layerChoice === 'cancel') return false;
  checkCurrent();
  if (layerChoice === 'raster') {
    const { exportAsRasterPdf } = await import('./exporter.js');
    return !!(await exportAsRasterPdf({ pages: numbers, doc, checkDestination: checkExtractPath }));
  }

  const baseName = (doc.fileName || 'document').replace(/\.pdf$/i, '');
  const suffix = pagesAndMarkupsOnly ? (numbers.length === 1 ? `page-${numbers[0]}-markups` : 'pages-markups') : 'extracted';
  const savePath = await saveFileDialog(`${baseName}_${suffix}.pdf`,
    [{ name: 'PDF Files', extensions: ['pdf'] }], { throwOnError: true });
  if (!savePath) return false;
  await checkExtractPath(savePath);
  const { extractedPdfBytes } = await import('./saver.js');
  checkCurrent();
  const { bytes, editsUnchanged } = await extractedPdfBytes(doc, numbers, { pagesAndMarkupsOnly });

  showLoading(i18next.t('dialogs:extractPages.saving'));
  try {
    await checkExtractPath(savePath);
    checkCurrent();
    if (!bytes?.length || !await writeBinaryFileAtomic(savePath, bytes)) {
      throw new Error(i18next.t('dialogs:extractPages.failedWrite'));
    }
    if (deleteFromOriginal) {
      try {
        if (!current() || !editsUnchanged()) throw new Error('changed');
        await deletePages(numbers, doc);
        // An overlapping history action can refuse deletion without throwing.
        if (doc.pdfDoc?.numPages !== total - numbers.length) throw new Error('not deleted');
      } catch (cause) {
        throw new Error(i18next.t('dialogs:extractPages.failedDelete'), { cause });
      }
    }
    return true;
  } finally {
    hideLoading();
  }
}

/**
 * The file's info dictionary on the new document that replaces it, not
 * pdf-lib's: its /Producer tells the external editor's markups apart
 * (ext-interop.js producerIsExt).
 */
function keepInfo(srcDoc, newDoc) {
  const src = srcDoc.context;
  const info = src.trailerInfo.Info ? src.lookup(src.trailerInfo.Info) : null;
  if (!(info instanceof PDFDict)) return;
  newDoc.context.trailerInfo.Info = newDoc.context.register(PDFObjectCopier.for(src, newDoc.context).copy(info));
}

/**
 * Reorder pages in the current document.
 * @param {number[]} newPageOrder - Array where newPageOrder[i] = old page number that becomes page i+1
 *   e.g. [3,1,2,4] means old page 3 becomes new page 1, old page 1 becomes new page 2, etc.
 */
export function reorderPages(newPageOrder) {
  return withHistoryLock(() => reorderPagesNu(newPageOrder));
}

async function reorderPagesNu(newPageOrder) {
  const activeDoc = getActiveDocument();
  const doc = activeDoc;
  if (!activeDoc?.pdfDoc) return;

  const numPages = activeDoc.pdfDoc.numPages;
  if (newPageOrder.length !== numPages) return;

  // Check if order actually changed
  const unchanged = newPageOrder.every((p, i) => p === i + 1);
  if (unchanged) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Reordering pages...');
  try {
    const srcDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const newDoc = await PDFDocument.create({ updateMetadata: false });
    keepInfo(srcDoc, newDoc);

    // Copy pages in new order
    const indices = newPageOrder.map(p => p - 1);
    const copiedPages = await newDoc.copyPages(srcDoc, indices);
    for (const page of copiedPages) {
      newDoc.addPage(page);
    }

    // Build page mapping: old page -> new page
    const pageMapping = {};
    for (let newP = 0; newP < newPageOrder.length; newP++) {
      const oldP = newPageOrder[newP];
      pageMapping[oldP] = newP + 1;
    }

    // The copies are numbered afresh: each loaded markup's source follows
    // its annotation, which keeps its place in the page's /Annots.
    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping,
      annotationRefsByPage(srcDoc), annotationRefsByPage(newDoc));
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    // The pages were copied into a new document: what the old one kept in
    // its catalog is offered from `srcDoc`.
    const change = pageChange(doc, 'move', pageMapping, numPages, newDoc.getPageCount());
    await writePageChange(change, srcDoc, newDoc);

    const newBytes = new Uint8Array(await newDoc.save());

    // Navigate to the page that the current page moved to
    const targetPage = pageMapping[doc.currentPage] || 1;

    // Alle pagina's zijn gekopieerd; hun meetschalen komen uit de pagina's
    // zelf, genummerd vanaf de eerste (#400).
    const newViewports = viewportsVanPaginas(copiedPages, 1);
    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, newViewports, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
  } finally {
    hideLoading();
  }
}

/**
 * Restore page state (used by undo/redo).
 * @param {Uint8Array} bytes - PDF bytes to restore
 * @param {Array} annotations - Annotations array to restore
 * @param {Object} rotations - Page rotations to restore
 * @param {number} currentPage - Page to navigate to
 */
export async function restorePageState(bytes, annotations, rotations, currentPage, readPages = null,
  { doc = getActiveDocument(), pageData = null } = {}) {
  if (!doc || !state.documents.includes(doc)) return;
  showLoading('Restoring...');
  try {
    // The places of that moment go in with the bytes, before a page is read.
    const update = { ...(readPages ? { readPages } : {}),
      ...(pageData ? { markupIdOrder: pageData.markupIdOrder || null } : {}) };
    await reloadFromBytes(bytes, annotations, rotations, currentPage, Object.keys(update).length ? update : null, doc);
    // The page scales and spaces of that moment, on its page numbers.
    if (pageData) {
      doc.pageScales = plainCopy(pageData.pageScales);
      doc.spaces = plainCopy(pageData.spaces);
      if ('pageLabelEdit' in pageData) doc.pageLabelEdit = plainCopy(pageData.pageLabelEdit) || null;
    }
  } finally {
    hideLoading();
  }
}

/**
 * Replace a page in the current document with pages from another PDF file.
 * @param {number} pageNumber - The page number to replace (1-based)
 */
export function replacePages(pageNumber) {
  return withHistoryLock(() => replacePagesNu(pageNumber));
}

async function replacePagesNu(pageNumber) {
  const activeDoc = getActiveDocument();
  const doc = activeDoc;
  if (!activeDoc?.pdfDoc) return;
  if (!isTauri()) return;

  const numPages = activeDoc.pdfDoc.numPages;
  if (pageNumber < 1 || pageNumber > numPages) return;

  // Open file dialog to pick replacement PDF
  let filePath;
  try {
    filePath = await window.__TAURI__.dialog.open({
      multiple: false,
      filters: [{ name: 'PDF Files', extensions: ['pdf'] }],
    });
  } catch (e) {
    return;
  }
  if (!filePath) return;

  const cacheKey = getCacheKey(doc);
  const currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes) return;
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Replacing page...');
  try {
    // Read replacement file
    const fileData = await readBinaryFile(filePath);
    const srcBytes = new Uint8Array(fileData);
    const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
    const srcPageCount = srcDoc.getPageCount();

    if (srcPageCount === 0) {
      showMessage(i18next.t('selectedPdfNoPages'));
      return;
    }

    const destDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const oldNumPages = destDoc.getPageCount();

    // Copy all pages from source
    const indices = [];
    for (let i = 0; i < srcPageCount; i++) indices.push(i);
    const copiedPages = await destDoc.copyPages(srcDoc, indices);

    // Remove the target page
    destDoc.removePage(pageNumber - 1);

    // Insert replacement pages at the same position
    for (let i = 0; i < copiedPages.length; i++) {
      destDoc.insertPage(pageNumber - 1 + i, copiedPages[i]);
    }

    // Build page mapping
    // Pages before the replaced page: unchanged
    // The replaced page: mapped to null (deleted)
    // Pages after: shifted by (srcPageCount - 1)
    const pageMapping = {};
    for (let oldP = 1; oldP <= oldNumPages; oldP++) {
      if (oldP < pageNumber) {
        pageMapping[oldP] = oldP;
      } else if (oldP === pageNumber) {
        pageMapping[oldP] = null; // replaced page loses its annotations
      } else {
        pageMapping[oldP] = oldP + srcPageCount - 1;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'replace', pageMapping, oldNumPages, destDoc.getPageCount());
    await writePageChange(change, destDoc);

    const newBytes = new Uint8Array(await destDoc.save());
    const targetPage = pageNumber; // Navigate to where replacement starts

    // De vervangende pagina's brengen hun eigen meetschalen mee, vanaf de
    // plek van de vervangen pagina (#400).
    const newViewports = viewportsVanPaginas(copiedPages, pageNumber);
    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return;
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, newViewports, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
  } catch (err) {
    console.error('Failed to replace page:', err);
    showMessage(i18next.t('failedToReplacePage', { error: err.message }));
  } finally {
    hideLoading();
  }
}

/**
 * Merge external PDF files into the current document.
 * @param {string[]} filePaths - Paths of PDF files to merge in
 * @param {'end'|'start'|'after'} position - Where to insert the merged pages
 * @returns {Promise<object>} what really happened (merge-verslag.js): the files
 *   that went in, the ones that were refused or failed, and the pages inserted.
 *   A skipped file is not an error here, so a caller that has to report (the
 *   MCP bridge) reads this instead of assuming success.
 */
export function mergeFiles(filePaths, position) {
  return withHistoryLock(() => mergeFilesNu(filePaths, position), nieuwMergeVerslag('busy'));
}

async function mergeFilesNu(filePaths, position) {
  if (!filePaths || filePaths.length === 0) return nieuwMergeVerslag('no-files');
  if (!isTauri()) return nieuwMergeVerslag('not-desktop');

  // Must have a document open
  const doc = getActiveDocument();
  if (!doc?.pdfDoc) return nieuwMergeVerslag('no-document');
  const verslag = nieuwMergeVerslag();

  const cacheKey = getCacheKey(doc);
  let currentBytes = getCachedPdfBytes(cacheKey) || await getPdfBytes(cacheKey);
  if (!currentBytes && doc.filePath) {
    // Bytes may not be in the JS cache yet (e.g. a just-opened doc) — read
    // them from disk like savePDF does, so merge never silently no-ops.
    try { currentBytes = new Uint8Array(await readBinaryFile(doc.filePath)); } catch {}
  }
  if (!currentBytes) return nieuwMergeVerslag('no-bytes');
  const oldAnnotations = doc.annotations.map(a => ({ ...a }));
  const readBefore = readMarkupPages(doc);
  const oldRotations = { ...doc.pageRotations };
  const oldPage = doc.currentPage;
  const dataBefore = pageDataOf(doc);

  showLoading('Merging PDFs...');
  try {
    const destDoc = await PDFDocument.load(currentBytes, { ignoreEncryption: true, updateMetadata: false });
    const oldNumPages = destDoc.getPageCount();

    // Determine insertion index (0-based)
    let insertIdx;
    switch (position) {
      case 'start': insertIdx = 0; break;
      case 'after': insertIdx = doc.currentPage; break;
      case 'end':
      default: insertIdx = oldNumPages; break;
    }

    // Read and merge each file
    let totalInserted = 0;
    for (const filePath of filePaths) {
      try {
        // The picked (or MCP-supplied) source file is authorized natively.
        await authorizePath(filePath);
        const fileData = await readBinaryFile(filePath);
        const srcBytes = new Uint8Array(fileData);
        const srcDoc = await PDFDocument.load(srcBytes, { ignoreEncryption: true, updateMetadata: false });
        const srcPageCount = srcDoc.getPageCount();

        if (srcPageCount === 0) {
          verslag.refused.push({ path: filePath, reason: REDEN_GEEN_PAGINAS });
          continue;
        }
        // Een voorbeeld van het importvenster kan inhoud missen: overslaan (#400).
        {
          const { isVoorbeeldPdf } = await import('./cad-import-logica.js');
          const { PDFName } = await import('pdf-lib');
          if (isVoorbeeldPdf(srcDoc, { PDFName })) {
            showMessage(i18next.t('previewPdfRefused'));
            verslag.refused.push({ path: filePath, reason: REDEN_VOORBEELD });
            continue;
          }
        }

        const indices = [];
        for (let i = 0; i < srcPageCount; i++) indices.push(i);
        const copiedPages = await destDoc.copyPages(srcDoc, indices);

        for (let i = 0; i < copiedPages.length; i++) {
          destDoc.insertPage(insertIdx + totalInserted + i, copiedPages[i]);
        }

        totalInserted += srcPageCount;
        verslag.merged.push(filePath);
      } catch (err) {
        console.error(`Failed to merge file: ${filePath}`, err);
        const fileName = documentName(filePath);
        const detail = err?.message || String(err);
        verslag.failed.push({ path: filePath, error: detail });
        showMessage(`${i18next.t('failedToMergeFile', { file: fileName, error: detail })}\n(${detail})`);
      }
    }

    if (totalInserted === 0) {
      return verslag;
    }
    verslag.pagesInserted = totalInserted;

    // Build page mapping for existing annotations/rotations
    const pageMapping = {};
    for (let oldP = 1; oldP <= oldNumPages; oldP++) {
      if (oldP <= insertIdx) {
        pageMapping[oldP] = oldP;
      } else {
        pageMapping[oldP] = oldP + totalInserted;
      }
    }

    // Read in the same moment as the markups it goes with.
    const readNow = readMarkupPages(doc);
    const newAnnotations = remapAnnotations(doc.annotations, pageMapping);
    const newRotations = remapRotations(doc.pageRotations, pageMapping);
    const change = pageChange(doc, 'merge', pageMapping, oldNumPages, destDoc.getPageCount());
    await writePageChange(change, destDoc);

    const newBytes = new Uint8Array(await destDoc.save());

    // Navigate to first merged page
    const targetPage = insertIdx + 1;

    // Meetschalen van alle samengevoegde pagina's, op hun nieuwe nummer (#400).
    const newViewports = viewportsVanPaginas(destDoc.getPages().slice(insertIdx, insertIdx + totalInserted), insertIdx + 1);
    // The tab may have closed during the work above.
    if (!state.documents.includes(doc)) return nieuwMergeVerslag('closed');
    const readAfter = await reloadFromBytes(newBytes, newAnnotations, newRotations, targetPage, { pageMapping, newViewports, change, read: readNow }, doc);

    // Record undo
    recordPageStructure(currentBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, targetPage, {
      pageChange: change, readBefore, readAfter, doc, ...pageDataChange(dataBefore, doc),
    });
    return verslag;
  } finally {
    hideLoading();
  }
}
