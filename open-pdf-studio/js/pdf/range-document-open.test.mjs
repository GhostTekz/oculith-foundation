// A large set opened by range: the pdf-lib worker reads the small file of
// range-document.js, not the whole file. Its sheets get the same markups
// (names, styling, custom fields) and the document the same catalog fields
// as from the whole file, and a save writes the same file.
//
// The real loader page reads, the real pdf-lib worker (run in this process
// behind a stand-in Worker) and the real saver, on synthetic PDF bytes.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFArray, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  './pdf-lib-session.js', './range-document.js', './own-catalog.js', './markup-columns.js',
] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };

// The pdf-lib worker, run here: each Worker a fresh instance of the module.
// `sent` counts the file bytes each worker was given.
const sent = [];
let instance = 0;
globalThis.Worker = class {
  constructor(url) {
    const scope = { onmessage: null, postMessage: (data) => setTimeout(() => this.onmessage?.({ data }), 0) };
    this.scope = scope;
    this.bytes = 0;
    sent.push(this);
    this.ready = (async () => {
      globalThis.self = scope;
      await import(`${new URL(url).href}?worker=${++instance}`);
    })();
  }
  postMessage(data) {
    if (data?.op === 'chunk') this.bytes += data.bytes.byteLength;
    if (data?.op === 'open' && data.bytes) this.bytes += data.bytes.byteLength;
    this.ready.then(() => { globalThis.self = this.scope; this.scope.onmessage({ data }); });
  }
  terminate() {}
};

const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { readMarkupTextColumn } = await import('./markup-text-column.js');
const { schrijfAnnotatieLagen } = await import('./saver/annotatie-lagen.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

console.log = () => {};

const PAGES = 4;

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };

function editorDoc(filePath, extra) {
  return {
    id: `range-${Math.random()}`, filePath, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0, selectedAnnotations: [],
    _annotationLoadId: 0, _loadedAnnotationPages: new Set(), _annotationPagesReady: new Set(),
    _pagesNeedingColorUpdate: new Set(), ...extra,
  };
}

async function save(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  written = null;
  assert.equal(await savePDF(doc.filePath, { zonderHandtekeningVraag: true }), true, 'the save succeeded');
  return written;
}

// Sheets drawn heavy (a content stream and an image each) so the small file is
// visibly smaller; markups and a custom column saved by the editor itself.
async function drawingSet(filePath) {
  const lib = await PDFDocument.create();
  for (let p = 1; p <= PAGES; p++) {
    const page = lib.addPage([600, 400]);
    const noise = new Uint8Array(150_000).map((_, i) => (i * 7919 + p * 104729) & 0xff);
    const image = lib.context.register(lib.context.stream(noise, {
      Type: 'XObject', Subtype: 'Image', Width: 300, Height: 500, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    }));
    page.node.Resources().set(PDFName.of('XObject'), lib.context.obj({ Im1: image }));
    page.node.set(PDFName.of('Contents'), lib.context.register(lib.context.stream(noise.slice(0, 120_000))));
  }
  L.setCachedPdfBytes(filePath, new Uint8Array(await lib.save({ useObjectStreams: false })));
  const doc = editorDoc(filePath, { pdfDoc: { numPages: PAGES }, markupTextColumnName: 'Zone' });
  doc.annotations = [
    createAnnotation({ type: 'textbox', page: 1, x: 40, y: 40, width: 160, height: 50, text: 'NOTE A',
      textColor: '#1144aa', fontSize: 17, subject: 'Coordination', author: 'Reviewer', markupTextValue: 'Zone 4' }),
    createAnnotation({ type: 'box', page: 2, x: 100, y: 100, width: 80, height: 40, strokeColor: '#ff8800',
      lineWidth: 3, markupTextValue: 'Zone 7' }),
    createAnnotation({ type: 'box', page: 4, x: 10, y: 10, width: 30, height: 30, strokeColor: '#00aa44' }),
  ];
  for (let p = 1; p <= PAGES; p++) { doc._loadedAnnotationPages.add(p); doc._annotationPagesReady.add(p); }
  const saved = await save(doc);
  state.documents = [];
  // Hyperlinks made by another program on sheets 2 and 3.
  const withLinks = await PDFDocument.load(saved, { updateMetadata: false });
  const ctx = withLinks.context;
  const target = withLinks.getPage(0).ref;
  const link = (rect, a) => ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], A: a }));
  const page2 = withLinks.getPage(1).node;
  const annots2 = page2.lookup(PDFName.of('Annots'), PDFArray);
  annots2.push(link([400, 300, 500, 330], { S: 'URI', URI: PDFString.of('https://example.com/spec') }));
  withLinks.getPage(2).node.set(PDFName.of('Annots'), ctx.obj([
    link([10, 10, 110, 40], { S: 'GoToR', F: ctx.obj({ Type: 'Filespec', F: PDFString.of('Part 2.pdf') }), NewWindow: true }),
    link([10, 60, 110, 90], { S: 'GoTo', D: [target, 'XYZ', 0, 400, null] }),
  ]));
  return new Uint8Array(await withLinks.save({ useObjectStreams: false }));
}

// `reads` lists each sheet whose annotations PDF.js was asked for.
async function openPdfjs(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const reads = [];
  const getPage = pdf.getPage.bind(pdf);
  pdf.getPage = async (p) => {
    const page = await getPage(p);
    if (!page.__counted) {
      const getAnnotations = page.getAnnotations.bind(page);
      page.getAnnotations = (...args) => { reads.push(p); return getAnnotations(...args); };
      page.__counted = true;
    }
    return page;
  };
  return { pdf, reads, close: () => task.destroy() };
}

function pageModels(doc, page) {
  return doc.annotations.filter((a) => a.page === page).map((a) => {
    const copy = JSON.parse(JSON.stringify(a));
    delete copy.id;
    delete copy.createdAt;
    if (copy.pdfSource) delete copy.pdfSource.modelId;
    return copy;
  }).sort((a, b) => String(a.type).localeCompare(String(b.type)));
}

/** Every sheet's markups as the loader reads them from the whole file. */
async function fullRead(bytes, filePath) {
  L.setCachedPdfBytes(filePath, bytes);
  const { pdf, close } = await openPdfjs(bytes);
  state.documents = [editorDoc(filePath, { pdfDoc: pdf })];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  for (let p = 1; p <= PAGES; p++) await L.ensureAnnotationsForPage(p, doc);
  const models = Object.fromEntries([1, 2, 3, 4].map((p) => [p, pageModels(doc, p)]));
  doc._pdfLibSource?.session?.close({ now: true });
  state.documents = [];
  await close();
  return models;
}

async function savedMarkups(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const text = (d, key) => d.lookup(PDFName.of(key))?.decodeText?.() ?? null;
  return lib.getPages().map((page) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    return (annots ? annots.asArray() : []).map((r) => lib.context.lookup(r)).map((d) => ({
      subtype: d.get(PDFName.of('Subtype'))?.toString(),
      nm: text(d, 'NM'), field: text(d, 'OPS_MarkupTextValue'),
    })).sort((a, b) => a.subtype.localeCompare(b.subtype));
  });
}

test('a large set opened by range: the worker reads the small file, sheets and catalog as from the whole, and a save keeps them', async (t) => {
  const filePath = 'C:/set/range-open.pdf';
  let opened = null;
  const bytes = await drawingSet(filePath);
  // The reference: every sheet as PDF.js lists it (no worker, so no pdf-lib list).
  const worker = globalThis.Worker;
  delete globalThis.Worker;
  const reference = await fullRead(bytes, filePath);
  globalThis.Worker = worker;

  assert.equal(reference[1][0].markupTextValue, 'Zone 4');
  assert.equal(reference[2][0].type, 'box');

  // Opened as loadPDF opens a large file: no bytes in the page, a range source.
  L.setCachedPdfBytes(filePath, undefined);
  const { pdf, reads: pdfjsReads, close } = await openPdfjs(bytes);
  t.after(async () => { state.documents = []; await close(); });
  // The worker would wait for more sheets for a while: let it go at the end.
  t.after(() => { state.documents.length = 0; opened?._pdfLibSource?.session?.close({ now: true }); });
  const reads = { bytes: 0 };
  const rangeSource = { length: bytes.length, read: async (a, b) => { reads.bytes += Math.min(b, bytes.length) - a; return bytes.slice(a, b); } };
  state.documents = [editorDoc(filePath, { pdfDoc: pdf, _largeOpen: true, _deferSharedPdfLib: true, _rangeSource: rangeSource })];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  opened = doc;
  sent.length = 0;
  await L.loadExistingAnnotations(doc);
  await L.ensureAnnotationsForPage(4, doc);
  assert.equal(sent.length, 1, 'one pdf-lib worker');
  assert.ok(sent[0].bytes > 0 && sent[0].bytes < bytes.length / 5, `the worker got ${sent[0].bytes} of ${bytes.length} bytes`);
  assert.ok(reads.bytes < bytes.length / 5, `read ${reads.bytes} of ${bytes.length} bytes`);
  await L.ensureAllAnnotations(doc);
  for (const p of [1, 2, 3, 4]) assert.deepEqual(pageModels(doc, p), reference[p], `sheet ${p} as PDF.js lists it`);
  // Sheets 3 and 4 (outside the open window) were listed by pdf-lib: PDF.js read no hyperlink sheet's text for them.
  assert.equal(pdfjsReads.includes(3), false, 'sheet 3 (hyperlinks only) was not read by PDF.js');
  assert.equal(pdfjsReads.includes(4), false, 'sheet 4 was not read by PDF.js');
  // What the link layer gets for sheet 3: PDF.js's list, without the text under the links.
  const { pageAnnotations } = await import('./page-annotations.js');
  const kept = await pageAnnotations(await pdf.getPage(3));
  const fresh = await openPdfjs(bytes);
  const fromPdfjs = await (await fresh.pdf.getPage(3)).getAnnotations();
  await fresh.close();
  const plain = (v) => JSON.parse(JSON.stringify(v, (k, x) => (x instanceof Uint8ClampedArray ? [...x] : x)));
  assert.equal(kept.length, 2);
  assert.deepEqual(plain(kept), plain(fromPdfjs.map(({ overlaidText, ...rest }) => rest)));
  // Move the hyperlinks out of the recent-page cache, as on a long set.
  const { keepPageAnnotations } = await import('./page-annotations.js');
  const linkPage = await pdf.getPage(3);
  for (let i = 10; i < 30; i++) keepPageAnnotations({ _transport: linkPage._transport, _pageIndex: i }, []);
  const revisited = await pageAnnotations(linkPage);
  assert.notEqual(revisited, kept, 'the original list was evicted');
  assert.deepEqual(plain(revisited), plain(kept), 'the layer still has every destination in drawing order');
  assert.equal(pdfjsReads.includes(3), false, 'revisiting a known link sheet skips the second drawing parse');
  assert.equal(doc._pagesNeedingColorUpdate.size, 0, 'no sheet waits for markup data');
  const catalog = await L.pdfLibCatalog(doc);
  assert.equal(catalog.textColumnName, 'Zone', 'the catalog fields come from the small file');

  // The save reads the whole file (getPdfBytes), as after any large open.
  L.setCachedPdfBytes(filePath, bytes);
  const saved = await save(doc);
  assert.deepEqual(await savedMarkups(saved), await savedMarkups(bytes), 'the saved file has the same names and fields');
  assert.equal(readMarkupTextColumn(await PDFDocument.load(saved)), 'Zone', 'and the custom column');
  const content = (pages) => JSON.parse(JSON.stringify(pages, (k, v) => (k === 'pdfSource' || k === 'modifiedAt' ? undefined : v)));
  assert.deepEqual(content(await fullRead(saved, 'C:/set/range-open-saved.pdf')), content(reference), 'and reads back the same');
});

test('a large set opened by range lists its first sheets from the early small read, not by PDF.js', async (t) => {
  const filePath = 'C:/set/range-open-early.pdf';
  const bytes = await drawingSet(filePath);
  const worker = globalThis.Worker;
  delete globalThis.Worker;
  const reference = await fullRead(bytes, filePath);
  globalThis.Worker = worker;

  L.setCachedPdfBytes(filePath, undefined);
  const { pdf, reads: pdfjsReads, close } = await openPdfjs(bytes);
  let opened = null;
  t.after(async () => { opened?._pdfLibSource?.session?.close({ now: true }); state.documents = []; await close(); });
  const rangeSource = { length: bytes.length, read: async (a, b) => bytes.slice(a, b) };
  state.documents = [editorDoc(filePath, { pdfDoc: pdf, _largeOpen: true, _deferSharedPdfLib: true, _rangeSource: rangeSource })];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  opened = doc;
  sent.length = 0;
  // As loadPDF does on a large set opened by range.
  L.startEarlyPdfLibRead(doc);
  assert.ok(doc._earlyPdfLib, 'the early read was started');
  await L.loadExistingAnnotations(doc);
  await L.ensureAnnotationsForPage(3, doc, { mayDefer: true });
  // Sheet 1 holds a text box, which the pdf-lib list does not read: PDF.js
  // lists it. Sheet 2 (a box and a hyperlink) and sheet 3 (hyperlinks) are
  // listed from the early read.
  assert.deepEqual(pdfjsReads, [1], 'PDF.js was asked for sheet 1 only');
  assert.equal(sent.length, 1, 'one pdf-lib worker');
  assert.ok(sent[0].bytes < bytes.length / 5, 'with the small file');
  for (const p of [1, 2, 3]) assert.deepEqual(pageModels(doc, p), reference[p], `sheet ${p} as PDF.js lists it`);
  assert.equal(doc._pagesNeedingColorUpdate.size, 0, 'no sheet waits for markup data');
});

test('only desktop sends the reduced catalog for editor layers and mixed layers still go whole', async (t) => {
  const { forgetPdfLibReads } = await import('./pdf-lib-session.js');
  const previous = globalThis.__loaderTest;
  t.after(() => { globalThis.__loaderTest = previous; });
  const pdf = await PDFDocument.load(await drawingSet('C:/set/layered.pdf'));
  schrijfAnnotatieLagen(pdf, [{ id: 'survey', name: 'Survey', visible: false }]);
  const bytes = await pdf.save({ useObjectStreams: false });

  async function open(data, desktop, mobile) {
    globalThis.__loaderTest = { impl: { isTauri: () => desktop || mobile, isMobile: () => mobile } };
    const reader = { length: data.length, read: async (a, b) => data.slice(a, b) };
    const doc = editorDoc('C:/set/layers-by-range.pdf', { pdfDoc: { numPages: PAGES }, _rangeSource: reader });
    sent.length = 0;
    try {
      const catalog = await L.pdfLibCatalog(doc);
      assert.ok(catalog);
      assert.equal(sent.length, 1);
      return { bytes: sent[0].bytes, catalog };
    } finally {
      forgetPdfLibReads(doc, { now: true });
    }
  }

  const desktop = await open(bytes, true, false);
  assert.ok(desktop.bytes > 0 && desktop.bytes < bytes.length / 5, 'worker got only the metadata');
  for (const mobile of [false, true]) {
    const full = await open(bytes, false, mobile);
    assert.equal(full.bytes, bytes.length);
    assert.deepEqual(desktop.catalog, full.catalog);
  }
  const other = pdf.context.register(pdf.context.obj({ Type: 'OCG', Name: PDFString.of('Plan') }));
  pdf.catalog.lookup(PDFName.of('OCProperties')).lookup(PDFName.of('OCGs')).push(other);
  const mixed = await pdf.save({ useObjectStreams: true });
  assert.equal((await open(mixed, true, false)).bytes, mixed.length);
});

test('a tab closed during range preparation cannot start a late pdf-lib worker', async (t) => {
  const { forgetPdfLibReads } = await import('./pdf-lib-session.js');
  const lib = await PDFDocument.create();
  lib.addPage();
  const bytes = await lib.save({ useObjectStreams: false });
  const reader = { length: bytes.length, read: async (a, b) => bytes.slice(a, b) };
  const doc = editorDoc('range-replace.pdf', { pdfDoc: { numPages: 1 }, _rangeSource: reader });
  sent.length = 0;
  const pending = L.pdfLibCatalog(doc);
  const old = doc._pdfLibSource;
  t.after(() => {
    old.session?.close({ now: true });
    forgetPdfLibReads(doc, { now: true });
  });
  assert.equal(old.session, null, 'the range read has not started a worker yet');
  forgetPdfLibReads(doc, { now: true });
  const stale = await pending;
  assert.equal(sent.length, 0, 'no worker parsed a closed document');
  assert.equal(stale, null);
  assert.equal(doc._pdfLibSource, null);

  // A new read may use the same range data. Its own worker stays warm for unread sheets.
  assert.ok(await L.pdfLibCatalog(doc));
  assert.equal(sent.length, 1);
  const session = doc._pdfLibSource.session;
  assert.equal(session.canIdle(0), false);
  forgetPdfLibReads(doc, { now: true });
  assert.equal(session.worker, null);
  assert.equal(session.canIdle(0), true, 'a detached session never renews an idle timer');
});
