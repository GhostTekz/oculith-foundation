// A small, read-mostly hook for the Android acceptance suites (accept/*.mjs,
// driven over the WebView's debugging port): run a command the way a menu
// item does, and read a summary of the open documents. It adds nothing a
// user cannot do from the menus; a release build has no debugging port to
// reach it from.
import { state } from './state.js';
import { paginaNaarClient } from '../pdf/weergave-ruimte.js';

function summary() {
  return {
    active: state.activeDocumentIndex,
    // Pointer state the select tool keeps between down and up (it must be
    // clear after a tap).
    pointer: { dragging: !!state.isDragging, resizing: !!state.isResizing, rubberBand: !!state.isRubberBanding },
    documents: state.documents.map((d) => ({
      name: d.fileName || null,
      page: d.currentPage,
      modified: !!d.modified,
      markups: (d.annotations || []).length,
      photos: (d.annotations || []).reduce((n, a) => n + (Array.isArray(a.capturePhotos) ? a.capturePhotos.length : 0), 0),
      types: [...new Set((d.annotations || []).map((a) => a.type))],
      // How many of each: markup types, photo pins ('photoPin') and the
      // photos per markup id (the photo placement checks).
      counts: (d.annotations || []).reduce((c, a) => {
        const k = a.issue?.look === 'photo' ? 'photoPin' : a.type;
        c[k] = (c[k] || 0) + 1;
        return c;
      }, {}),
      photosOn: Object.fromEntries((d.annotations || []).filter((a) => Array.isArray(a.capturePhotos) && a.capturePhotos.length)
        .map((a) => [a.id, a.capturePhotos.length])),
      selected: (d.selectedAnnotations || []).map((a) => a.id),
      // The document's drawing scale as stored (the accuracy steps compare it exactly).
      measureScale: d.measureScale ? JSON.parse(JSON.stringify(d.measureScale)) : null,
      pageScales: d.pageScales ? JSON.parse(JSON.stringify(d.pageScales)) : null,
      // The newest markup's look (the tool option steps).
      last: (() => { const a = (d.annotations || []).at(-1); return a ? { type: a.type, color: a.color, strokeColor: a.strokeColor,
        lineWidth: a.lineWidth, fillColor: a.fillColor, opacity: a.opacity, borderStyle: a.borderStyle, fontSize: a.fontSize, fontFamily: a.fontFamily } : null; })(),
      // Pictures (image markups): the box on the page and on screen.
      images: (d.annotations || []).filter((a) => a.type === 'image').map((a) => {
        const on = (x, y) => { try { const p = d === state.documents[state.activeDocumentIndex] ? paginaNaarClient(a.page, x, y, d) : null; return p ? [Math.round(p.x), Math.round(p.y)] : null; } catch { return null; } };
        return { id: a.id, page: a.page, box: [a.x, a.y, a.width, a.height].map((v) => Math.round(v * 10) / 10),
          client: { tl: on(a.x, a.y), br: on(a.x + a.width, a.y + a.height) } };
      }),
      // Photo callouts: the box and arrow tip on the page, and on screen
      // (client px) for the active drawing.
      callouts: (d.annotations || []).filter((a) => a.type === 'photoCallout').map((a) => {
        const on = (x, y) => { try { const p = d === state.documents[state.activeDocumentIndex] ? paginaNaarClient(a.page, x, y, d) : null; return p ? [Math.round(p.x), Math.round(p.y)] : null; } catch { return null; } };
        return {
          id: a.id, page: a.page, box: [a.x, a.y, a.width, a.height].map((v) => Math.round(v * 10) / 10),
          tip: [a.arrowX, a.arrowY].map((v) => Math.round(v * 10) / 10), photos: a.capturePhotos?.length || 0,
          client: { tl: on(a.x, a.y), br: on(a.x + a.width, a.y + a.height), tip: on(a.arrowX, a.arrowY) },
        };
      }),
    })),
  };
}

export function installTestHooks() {
  if (typeof globalThis === 'undefined' || globalThis.__ocudrawTest) return;
  globalThis.__ocudrawTest = Object.freeze({
    run: (id, ...args) => import('../solid/commands/registry.js').then((m) => m.runCommand(id, ...args)),
    summary,
    // Open ▸ Add folder, as the Open panel does (the system folder picker).
    addPlace: async () => {
      const [{ openFolderDialog }, { addPlace }, { documentName, isContentUri }] = await Promise.all([
        import('./platform.js'), import('../stores/places.js'), import('./document-name.js'),
      ]);
      const folder = await openFolderDialog('Add folder');
      if (folder) addPlace(folder, isContentUri(folder) ? documentName(folder) : undefined);
      return folder || null;
    },
    places: () => import('../stores/places.js').then((m) => m.getSavedPlaces()),
    // A markup's stored values (numbers, strings, flags, point lists and
    // plain records; no photo or image data), read only: the accuracy steps compare them
    // exactly before and after an action.
    markup: (id) => {
      const doc = state.documents[state.activeDocumentIndex];
      const a = doc?.annotations?.find((x) => String(x.id) === String(id));
      if (!a) return null;
      const skip = new Set(['imageData', 'capturePhotos', 'attachedFile', 'photoPreview', 'pdfSource', 'modifiedAt']);
      const out = {};
      for (const [k, v] of Object.entries(a)) {
        if (skip.has(k) || k.startsWith('_') || typeof v === 'function') continue;
        if (v === null || ['number', 'string', 'boolean'].includes(typeof v)) out[k] = v;
        else if (Array.isArray(v) && v.every((p) => p && typeof p === 'object' && !Array.isArray(p))) out[k] = v.map((p) => ({ ...p }));
        else if (Array.isArray(v) && v.every((p) => typeof p !== 'object')) out[k] = [...v];
        // A plain record (a scale choice, a calibration): a JSON copy.
        else if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) {
          try { out[k] = JSON.parse(JSON.stringify(v)); } catch { /* not JSON */ }
        }
      }
      return out;
    },
    // The markups' ids in drawing order, with their types.
    markups: () => (state.documents[state.activeDocumentIndex]?.annotations || []).map((a) => ({ id: a.id, type: a.type, groupId: a.groupId || null })),
    // The scale a page measures with (set in this session or read from the
    // file's page-scale viewport), as a plain record; null without one.
    pageScale: (page) => import('../annotations/schaal-op-punt.js').then((m) => {
      const s = m.paginaSchaal(state.documents[state.activeDocumentIndex], Number(page));
      return s ? JSON.parse(JSON.stringify(s)) : null;
    }),
    listPlace: (tree) => import('./platform.js').then((m) => m.listPdfFiles(tree)),
    // Open ▸ Places ▸ a drawing of a folder, as the Open panel does.
    openFromPlace: async (path) => {
      const [{ createTab }, { loadPDFIfNeeded }] = await Promise.all([import('../ui/chrome/tabs.js'), import('../pdf/loader.js')]);
      const { index } = createTab(path);
      return loadPDFIfNeeded(path, index);
    },
    // The pages whose markups have been read so far, in the order they were
    // read (a large set reads a page's markups when the page is shown).
    markupPagesRead: () => {
      const doc = state.documents[state.activeDocumentIndex];
      return doc?._annotationPagesReady ? [...doc._annotationPagesReady] : [];
    },
    // What the model holds of the active drawing's file beyond its pages
    // (read after the first sheet is shown): its markup layers and style
    // presets, and whether each was read. Read only.
    fileData: () => {
      const doc = state.documents[state.activeDocumentIndex];
      if (!doc) return null;
      return {
        layers: (doc.annotationLayers || []).map((l) => ({ id: l.id, name: l.name || '', visible: l.visible !== false })),
        layersRead: doc._annotatieLagenGelezen === true,
        stylePresets: (doc.stylePresets || []).map((p) => ({ id: p.id, name: p.name })),
        catalogRead: doc._catalogFieldsRead === true,
      };
    },
    // The drawing's own PDF layers as the Layers panel has them: each with
    // its default and its current visibility, and whether PDFium can show a
    // changed view of this file (pdf/native-ocg-selection.js). Read only.
    pdfLayers: () => import('../pdf/native-ocg-selection.js').then(async (m) => {
      const doc = state.documents[state.activeDocumentIndex];
      if (!doc) return null;
      await m.initializeNativeOcgSelection(doc);
      return JSON.parse(JSON.stringify({ layers: m.nativeOcgLayerStates(doc), differs: m.nativeOcgSelectionDiffers(doc),
        support: await m.nativeOcgRenderSupport(doc) }));
    }),
    // The sheet names of the active drawing (sets/sheet-names-app.js). As
    // the lists on screen show them: one number and title per page, whether
    // they are this tablet's ('device'), whether page labels wait for the
    // next save. And `file`: the page labels the PDF holds, which is all a
    // stamp or an export carries (null without labels); `stamp`: what a
    // stamp's sheet-number field gives on the page shown. Read only.
    sheetNames: async () => {
      const doc = state.documents[state.activeDocumentIndex];
      if (!doc?.pdfDoc) return null;
      const [{ documentSheetNames, filePageLabels }, { stampFieldContext }] = await Promise.all([
        import('../sets/sheet-names-app.js'), import('../annotations/stamps.js'),
      ]);
      const names = await documentSheetNames(doc);
      const file = await filePageLabels(doc);
      const stamp = await stampFieldContext(doc, doc.currentPage || 1);
      return { pages: doc.pdfDoc.numPages, numbers: [...names.numbers], titles: [...names.titles], kept: names.kept,
        pending: names.pending, bookmarks: (doc.bookmarks || []).length, file: file ? [...file] : null,
        stamp: stamp.pageLabel || String(stamp.page) };
    },
    // Where a point of a page (page points, origin top left of the shown
    // sheet) is on screen, in client px: for a finger to drag a box round a
    // title block or tap a link at a known place. Null when the page is not shown.
    pagePoint: (page, x, y) => {
      try {
        const p = paginaNaarClient(Number(page), Number(x), Number(y), state.documents[state.activeDocumentIndex]);
        return p ? { x: p.x, y: p.y } : null;
      } catch { return null; }
    },
    // The staged copy the active drawing is read from (a large set on a
    // tablet): its file name and size, and how often it was made again after
    // it was gone; null for a drawing read whole.
    stagedCopy: () => {
      const s = state.documents[state.activeDocumentIndex]?._rangeSource;
      if (!s || typeof s.url !== 'string') return null;
      return { file: decodeURIComponent(s.url.split('/').pop() || ''), size: s.length, restaged: s.restaged || 0, inMemory: !!s.memory };
    },
    // The app's own update on a tablet (mobile/self-update.js): the step it
    // is at, as the banner shows it. Read only.
    update: () => import('../mobile/self-update.js').then((m) => m.androidUpdateState()),
    // Android's confirmation asked for on every install of an update from
    // now on, also where Android would install without asking (it can only
    // make an install stricter). Nothing in the app turns this on.
    updateAskConfirmation: (on = true) => import('../mobile/self-update.js').then((m) => m.requireInstallConfirmation(on)),
    // The file dialog as an import calls it (platform.js openFileDialog):
    // the file that came back, its name and size; null when nothing came
    // back (cancelled, or refused as another kind). Reads the file only.
    pickFile: async (extensions) => {
      const [{ openFileDialog, readBinaryFile }, { documentName }] = await Promise.all([import('./platform.js'), import('./document-name.js')]);
      const uri = await openFileDialog(extensions);
      if (!uri) return null;
      const bytes = await readBinaryFile(uri);
      return { uri, name: documentName(uri), size: bytes?.byteLength ?? bytes?.length ?? 0 };
    },
    // Sheet navigation on a tablet: the sheet on screen with its name, the
    // jump history Back and Forward walk (each place: drawing, page, zoom),
    // whether the sheet index is open or pinned, and the recents.
    nav: async () => {
      const [jumps, index] = await Promise.all([import('./jump-history.js'), import('../solid/stores/sheetIndexStore.js')]);
      const doc = state.documents[state.activeDocumentIndex];
      const history = jumps.jumpHistoryState();
      const nameOf = (id) => state.documents.find((d) => d?.id === id)?.fileName || null;
      const parts = doc ? index.sheetNamerOf(doc)?.parts(doc.currentPage || 1) : null;
      return {
        page: doc?.currentPage || null, pages: doc?.pdfDoc?.numPages || 0, modified: !!doc?.modified,
        number: parts?.number || '', title: parts?.title || '',
        canBack: jumps.canJumpBack(), canForward: jumps.canJumpForward(), at: history.index,
        jumps: history.entries.map((e) => ({ name: nameOf(e.doc), page: e.page, zoom: e.zoom ?? null })),
        indexOpen: index.sheetIndexOpen(), indexPinned: index.sheetIndexPinned(),
        recents: doc ? index.recentsOf(doc).map((r) => r.page) : [],
      };
    },
  });
}
