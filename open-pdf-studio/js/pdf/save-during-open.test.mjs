// A save started while a drawing is still being opened.
//
// loadPDF shows the first sheet early and reads what the file holds beyond
// its pages (named scale regions, spaces, style presets, sequence counters,
// the Markups List columns) later in the load. A save in between must wait
// for those reads and then write: it never writes a model that takes "not
// read yet" for "read and empty".
//
// The real loadPDF, the real page read and the real saver on synthetic PDF
// bytes. The parts of the app loadPDF calls around them are stubs
// (loader-test-hooks.mjs); two of them are given a body here: the view that
// reads the sheet's markups, as the renderer does, and the bookmarks read,
// which holds the load right before its whole-file reads.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { createHash } from 'node:crypto';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './loader/color-extraction.js', './loader/convert-page.js', './pdf-lib-session.js',
  './pdf-viewports.js', './markup-columns.js', '../core/document-name.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
  '../annotations/named-viewports.js', '../spaces/model.js',
] } });
// loader.js imports 'pdfjs-dist' (the browser build, with a worker): under
// node the legacy build without one, as the other page-read tests use.
const legacyPdfjs = import.meta.resolve('pdfjs-dist/legacy/build/pdf.mjs');
const pdfjsForNode = `data:text/javascript,${encodeURIComponent(`export * from ${JSON.stringify(legacyPdfjs)}; export const GlobalWorkerOptions = {};`)}`;
register(`data:text/javascript,${encodeURIComponent(`export async function resolve(s, c, n) { return s === 'pdfjs-dist' ? { url: ${JSON.stringify(pdfjsForNode)}, shortCircuit: true } : n(s, c); }`)}`);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
globalThis.CustomEvent ??= class { constructor(type) { this.type = type; } };
document.dispatchEvent ??= () => true;
const { state, createDocument } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const catalogReader = await import('./pdf-lib-catalog.js');

// The editor's own code logs each read; keep the test output quiet.
console.log = () => {};
console.warn = () => {};

const MM100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
// Synthetic geometry: a 1:20 region on a 1:100 sheet, a Length that crosses
// its edge (1270 mm at its midpoint), one inside it, an area and a polyline
// length with a corner outside.
const DETAIL = { page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' };
const MEASUREMENTS = [
  { type: 'measureDistance', page: 1, startX: 150, startY: 150, endX: 330, endY: 150 },
  { type: 'measureDistance', page: 1, startX: 110, startY: 110, endX: 290, endY: 240 },
  { type: 'measureArea', page: 1, points: [{ x: 120, y: 120 }, { x: 340, y: 120 }, { x: 340, y: 200 }, { x: 120, y: 200 }] },
  { type: 'measurePerimeter', page: 1, points: [{ x: 130, y: 220 }, { x: 250, y: 230 }, { x: 350, y: 235 }] },
];
const SPACE = { id: 'sp-zone-a', page: 1, name: 'Zone A', color: '#2f80ed', points: [{ x: 400, y: 100 }, { x: 700, y: 100 }, { x: 700, y: 400 }, { x: 400, y: 400 }] };
const PRESETS = [{ id: 'preset-heavy', name: 'Heavy', props: { lineWidth: 3, color: '#cc0000' } }];
// A sequence counter: the next number after D-03 (key: prefix, a separator, suffix).
const SEQUENCES = { 'D-\u0001': 4 };

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };

function show(doc) {
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  return state.documents[0]; // the store's view of it, as the app holds it
}

async function save(doc) {
  written = null;
  const ok = await savePDF(doc.filePath, { zonderHandtekeningVraag: true }, doc);
  return { ok, bytes: written };
}

/** What a file holds: the whole-file reads' fields, and label, value and unit of each measurement of page 1. */
async function held(bytes) {
  const lib = await PDFDocument.load(bytes.slice(), { updateMetadata: false });
  const fields = JSON.parse(JSON.stringify(catalogReader.readCatalogFields(lib)));
  const measurements = [];
  for (const ref of lib.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()) {
    const dict = lib.context.lookup(ref);
    const value = dict.lookup(PDFName.of('OPS_MeasureValue'));
    if (!value) continue;
    measurements.push({ text: dict.lookup(PDFName.of('Contents'))?.decodeText?.(), value: value.asNumber(),
      unit: dict.lookup(PDFName.of('OPS_MeasureUnit'))?.decodeText?.() });
  }
  return { fields, measurements };
}

/** A drawing with a page scale, a named region, crossing measurements, a space, a style preset, a sequence counter and a list column. */
async function drawing(filePath) {
  const blank = await PDFDocument.create();
  blank.addPage([792, 612]);
  L.setCachedPdfBytes(filePath, new Uint8Array(await blank.save()));
  const doc = show({ ...createDocument(filePath), pdfDoc: { numPages: 1 }, pageScales: { 1: { ...MM100 } } });
  doc.annotations = [createScaleRegion(DETAIL), ...MEASUREMENTS.map((m) => createAnnotation(structuredClone(m)))];
  doc.spaces = [structuredClone(SPACE)];
  doc.stylePresets = structuredClone(PRESETS);
  doc.toolSequences = { ...SEQUENCES };
  doc.markupTextColumnName = 'Zone';
  doc._loadedAnnotationPages.add(1);
  doc._annotationPagesReady.add(1);
  recalculateAllMeasurements();
  const { ok, bytes } = await save(doc);
  assert.equal(ok, true, 'the fixture was saved');
  state.documents = [];
  const filed = await held(bytes);
  // The fixture is sensitive: it holds each thing a whole-file read fills in.
  assert.equal(filed.fields.ownViewports.length, 1, 'a named region');
  assert.equal(filed.fields.spaces.length, 1, 'a space');
  assert.deepEqual(filed.fields.stylePresets, PRESETS);
  assert.deepEqual(filed.fields.toolSequences, SEQUENCES);
  assert.equal(filed.fields.textColumnName, 'Zone');
  assert.deepEqual(filed.measurements.map((m) => m.text), ['1270 (?)', '1567', '0.88 m² (?)', '1556 mm (?)']);
  return { bytes: new Uint8Array(bytes), filed };
}

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};
const turns = (ms = 40) => new Promise((r) => setTimeout(r, ms));

/**
 * loadPDF of `bytes`, held right before its whole-file reads. `view(doc)` is
 * the first view of the document: by default it reads the sheet's markups, as
 * the renderer does. `catalog(lib)` stands in for the whole-file read.
 * Returns the document, `shown` (settles when the view is done), `release()`
 * (lets the load go on) and `loaded` (the load's own promise).
 */
function openHeld(bytes, filePath, { view, catalog } = {}) {
  const doc = show(createDocument(filePath));
  const hold = deferred();
  const shown = deferred();
  globalThis.__loaderTest = { impl: {
    setViewMode: async () => {
      try {
        if (view) await view(doc);
        else await L.ensureAnnotationsForPage(1, doc);
      } finally { shown.resolve(); }
    },
    loadBookmarksFromPdf: () => hold.promise,
    readCatalogFields: (lib) => (catalog ? catalog(lib) : catalogReader.readCatalogFields(lib)),
  } };
  const loaded = L.loadPDF(filePath, 0, bytes.slice(), { exactScopeGranted: true });
  return { doc, shown: shown.promise, release: () => hold.resolve([]), loaded };
}

/** Ends the PDF.js document of `doc` (the test process would wait for it). */
async function endPdfjs(doc) {
  try { await (doc?.pdfDoc?.loadingTask?.destroy?.() ?? doc?.pdfDoc?.destroy?.()); } catch { /* gone */ }
}

function closeAll(t) {
  t.after(async () => {
    for (const doc of state.documents) await endPdfjs(doc);
    state.documents = [];
    globalThis.__loaderTest = null;
  });
}

/** Every object of a saved file as written, its streams by their hash, with the save's own dates left out. */
async function objects(bytes) {
  const lib = await PDFDocument.load(bytes.slice(), { updateMetadata: false });
  return lib.context.enumerateIndirectObjects().map(([ref, obj]) => `${ref.objectNumber} ${ref.generationNumber} ` + (obj instanceof PDFRawStream
    ? `${obj.dict.toString()} stream ${createHash('sha256').update(obj.contents).digest('hex')}` : obj.toString()).replace(/D:\d{14}Z?/g, 'D:-'));
}

/** The same drawing opened and left to settle, then saved: what a save writes when nothing is still being read. */
async function savedWhenSettled(bytes, filePath) {
  const { doc, shown, release, loaded } = openHeld(bytes, filePath);
  await shown;
  release();
  await loaded;
  await doc._catalogApplied;
  await turns();
  const { ok, bytes: out } = await save(doc);
  assert.equal(ok, true);
  await endPdfjs(doc);
  state.documents = [];
  return out;
}

test('a save started the moment the sheet\'s markups are in the model waits for the whole-file reads and writes the drawing whole', async (t) => {
  const { bytes, filed } = await drawing('C:/set/during-open-a.pdf');
  closeAll(t);
  const reference = await savedWhenSettled(bytes, 'C:/set/during-open-a-open.pdf');

  const { doc, shown, release, loaded } = openHeld(bytes, 'C:/set/during-open-a-open.pdf');
  await shown;
  assert.equal(doc.annotations.filter((a) => a.type?.startsWith('measure')).length, 4, 'the sheet\'s markups are in the model');
  assert.equal(doc.annotations.filter((a) => a.type === 'scaleRegion').length, 0, 'the file\'s region is not');
  const saving = save(doc);
  await turns(80);
  assert.equal(written, null, 'nothing is written while the file is not read whole');
  release();
  await loaded;
  const { ok, bytes: out } = await saving;
  assert.equal(ok, true, 'the save then succeeds');

  const saved = await held(out);
  assert.deepEqual(saved.fields, filed.fields, 'the region, the space, the presets, the counters, the column and every other whole-file field as in the file opened');
  assert.deepEqual(saved.measurements, filed.measurements, 'label, value and unit of every measurement as filed');
  assert.deepEqual(await objects(out), await objects(reference), 'object for object what a save after the open settled writes');
});

test('a save started before the sheet\'s markups are in the model: the same', async (t) => {
  const { bytes, filed } = await drawing('C:/set/during-open-b.pdf');
  closeAll(t);
  const reference = await savedWhenSettled(bytes, 'C:/set/during-open-b-open.pdf');

  let saving;
  const { shown, release, loaded } = openHeld(bytes, 'C:/set/during-open-b-open.pdf', {
    view: async (doc) => {
      assert.equal(doc.annotations.length, 0, 'no markup read yet');
      saving = save(doc);
      await L.ensureAnnotationsForPage(1, doc);
    },
  });
  await shown;
  await turns(80);
  assert.equal(written, null, 'nothing is written while the file is not read whole');
  release();
  await loaded;
  const { ok, bytes: out } = await saving;
  assert.equal(ok, true, 'the save then succeeds');

  const saved = await held(out);
  assert.deepEqual(saved.fields, filed.fields, 'every whole-file field as in the file opened');
  assert.deepEqual(saved.measurements, filed.measurements, 'label, value and unit of every measurement as filed');
  assert.deepEqual(await objects(out), await objects(reference), 'object for object what a save after the open settled writes');
});

test('the file\'s scales cannot be read: a save keeps the file\'s regions and spaces, no measurement is altered, nothing is said', async (t) => {
  const { bytes, filed } = await drawing('C:/set/during-open-c.pdf');
  closeAll(t);
  const said = [];
  // The whole-file read comes back without the scales (null: that read failed).
  const { doc, shown, release, loaded } = openHeld(bytes, 'C:/set/during-open-c-open.pdf', {
    catalog: (lib) => ({ ...catalogReader.readCatalogFields(lib), viewports: null }),
  });
  globalThis.__loaderTest.impl.showMessage = (message) => said.push(message);
  await shown;
  const saving = save(doc);
  release();
  await loaded;
  const first = await saving;
  assert.equal(first.ok, true);
  assert.equal(doc.annotations.filter((a) => a.type === 'scaleRegion').length, 0, 'the region did not reach the model');
  const again = await save(doc);
  for (const [when, out] of [['started during the open', first.bytes], ['after it', again.bytes]]) {
    const saved = await held(out);
    assert.deepEqual(saved.fields.ownViewports, filed.fields.ownViewports, `the region stays in the file (a save ${when})`);
    assert.deepEqual(saved.fields.viewports, filed.fields.viewports, 'with the page scale');
    assert.deepEqual(saved.fields.spaces, filed.fields.spaces, 'and the space');
    assert.deepEqual(saved.measurements, filed.measurements, 'label, value and unit of every measurement as filed');
  }
  assert.deepEqual(said, [], 'as before: no message');
  assert.ok(!doc.modified);
});

test('the whole-file read fails: a save keeps the file\'s regions and spaces and the labels, and the unread markups are said', async (t) => {
  const { bytes, filed } = await drawing('C:/set/during-open-c2.pdf');
  closeAll(t);
  const said = [];
  const { doc, shown, release, loaded } = openHeld(bytes, 'C:/set/during-open-c2-open.pdf', {
    catalog: () => { throw new Error('the file is not read'); },
  });
  globalThis.__loaderTest.impl.showMessage = (message) => said.push(message);
  await shown;
  const saving = save(doc);
  release();
  await loaded;
  const { ok, bytes: out } = await saving;
  assert.equal(ok, true);
  const saved = await held(out);
  assert.deepEqual(saved.fields.ownViewports, filed.fields.ownViewports, 'the region stays in the file');
  assert.deepEqual(saved.fields.viewports, filed.fields.viewports, 'with the page scale');
  assert.deepEqual(saved.fields.spaces, filed.fields.spaces, 'and the space');
  const lib = await PDFDocument.load(out.slice(), { updateMetadata: false });
  const labels = lib.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()
    .map((ref) => lib.context.lookup(ref).lookup(PDFName.of('Contents'))?.decodeText?.());
  assert.deepEqual(labels, filed.measurements.map((m) => m.text), 'every label as filed, markers included');
  // The sheet's markups could not be read with their data: said once
  // (read-whole.test.mjs has the rest of that state).
  assert.deepEqual(said, ['markupsUnreadDrawing'], 'the drawing\'s markups are said to be unread, once');
});

test('a load that ends before its whole-file reads does not hold a save for good, and the save keeps the file\'s regions and spaces', async (t) => {
  const { bytes, filed } = await drawing('C:/set/during-open-d.pdf');
  closeAll(t);
  const said = [];
  let saving;
  const { doc, shown, loaded } = openHeld(bytes, 'C:/set/during-open-d-open.pdf', {
    view: async (d) => {
      await L.ensureAnnotationsForPage(1, d);
      saving = save(d);
      throw new Error('the view failed');
    },
  });
  globalThis.__loaderTest.impl.showMessage = (message) => said.push(message);
  const quiet = console.error;
  console.error = () => {};
  t.after(() => { console.error = quiet; });
  await shown;
  await loaded;
  // Never released: the load ended in its error, before the bookmarks read.
  const { ok, bytes: out } = await saving;
  assert.equal(ok, true, 'the waiting save went on when the load ended');
  assert.deepEqual(said, ['failedToLoadPdf'], 'the failed open is said, as before');
  const saved = await held(out);
  assert.deepEqual(saved.fields.ownViewports, filed.fields.ownViewports, 'the region stays in the file');
  assert.deepEqual(saved.fields.spaces, filed.fields.spaces, 'and the space');
  assert.deepEqual(saved.measurements, filed.measurements, 'label, value and unit of every measurement as filed');
  assert.equal(doc._isLoading, false);
});

test('a tab closed while a save waits for its load: the save ends, nothing is written', async (t) => {
  const { bytes } = await drawing('C:/set/during-open-e.pdf');
  closeAll(t);
  const { doc, shown, release, loaded } = openHeld(bytes, 'C:/set/during-open-e-open.pdf');
  // The saver logs why it stopped ("The document changed while saving").
  const quiet = console.error;
  console.error = () => {};
  t.after(() => { console.error = quiet; });
  await shown;
  const saving = save(doc);
  await turns(20);
  state.documents = [];
  release();
  await loaded;
  const { ok, bytes: out } = await saving;
  assert.notEqual(ok, true, 'a closed drawing is not saved');
  assert.equal(out, null);
  await endPdfjs(doc);
});

// ─── Crash recovery across the open ──────────────────────────────────────

test('a recovery entry written before the file was read whole, restored after it: the file\'s region stays in the model and in the next save', async (t) => {
  const { recoveryEntry, applyRecoveredMarkups, parseRecovery } = await import('../core/crash-recovery.js');
  const { bytes, filed } = await drawing('C:/set/during-open-f.pdf');
  closeAll(t);
  // The run that ended: a change in the first seconds, the entry written
  // before the whole-file reads.
  const first = openHeld(bytes, 'C:/set/during-open-f-open.pdf');
  await first.shown;
  first.doc.annotations.find((a) => a.type === 'measureDistance').color = '#00aa00';
  first.doc.modified = true;
  const written = JSON.stringify({ version: 1, savedAt: 1, documents: [recoveryEntry(first.doc)] });
  assert.equal(JSON.parse(written).documents[0].annotations.filter((a) => a.type === 'scaleRegion').length, 0, 'the entry holds no region: it was not read yet');
  first.release();
  await first.loaded;
  await first.doc._catalogApplied;
  await endPdfjs(first.doc);
  state.documents = [];

  // The next start: the drawing opened again and left to settle, then the
  // entry put back, as the offer does (ensurePage, then the whole file).
  for (const order of ['after the whole-file reads', 'while they are still held']) {
    const entry = parseRecovery(written).documents[0];
    const again = openHeld(bytes, 'C:/set/during-open-f-open.pdf');
    await again.shown;
    let restoring;
    if (order === 'after the whole-file reads') {
      again.release();
      await again.loaded;
      await again.doc._catalogApplied;
      await turns();
      assert.equal(again.doc.annotations.filter((a) => a.type === 'scaleRegion').length, 1, 'the region is in the model');
      restoring = applyRecoveredMarkups(again.doc, entry, { ensurePage: (page, d) => L.ensureAnnotationsForPage(page, d), wholeFile: (d) => d._catalogApplied });
    } else {
      restoring = applyRecoveredMarkups(again.doc, entry, { ensurePage: (page, d) => L.ensureAnnotationsForPage(page, d), wholeFile: (d) => d._catalogApplied });
      await turns(60);
      again.release();
      await again.loaded;
    }
    const result = await restoring;
    await turns();
    assert.equal(result.restored, 4, `the four measurements come back (${order})`);
    assert.equal(again.doc.annotations.filter((a) => a.type === 'scaleRegion').length, 1, `the file's region is still in the model (${order})`);
    assert.equal(again.doc.annotations.filter((a) => a.type?.startsWith('measure')).length, 4, 'each measurement once');
    assert.equal(again.doc.annotations.find((a) => a.type === 'measureDistance').color, '#00aa00', 'with the unsaved change');
    const { ok, bytes: out } = await save(again.doc);
    assert.equal(ok, true);
    const saved = await held(out);
    assert.deepEqual(saved.fields.ownViewports, filed.fields.ownViewports, `the region stays in the file (${order})`);
    assert.deepEqual(saved.measurements, filed.measurements, 'label, value and unit of every measurement as filed');
    await endPdfjs(again.doc);
    state.documents = [];
  }
});

test('opening resets the tool before the first interactive sheet, never after its outline finishes', async (t) => {
  closeAll(t);
  const blank = await PDFDocument.create();
  blank.addPage([740, 460]);
  const order = [];
  const dispatch = document.dispatchEvent;
  document.dispatchEvent = function (event) {
    // manager.js handles this event by switching the current tool to Select.
    if (event.type === 'pdf-loaded') order.push('reset');
    return dispatch.call(this, event);
  };
  t.after(() => { document.dispatchEvent = dispatch; });

  const { shown, loaded, release, doc } = openHeld(await blank.save(), 'C:/set/first-input.pdf', {
    view: async (drawing) => {
      // The web renderer sizes the markup canvas and removes the loading
      // overlay during setViewMode, before the rest of the file is read.
      L.notePagePainted(drawing);
      order.push('interactive');
      await L.ensureAnnotationsForPage(1, drawing);
    },
  });
  await shown;
  release();
  await loaded;
  await doc._catalogApplied;
  assert.ok(doc._bookmarksRead);
  assert.deepEqual(order, ['reset', 'interactive']);
});
