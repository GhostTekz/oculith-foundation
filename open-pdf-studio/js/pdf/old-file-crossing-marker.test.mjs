// A drawing with measurements whose points lie under two scales, opened
// again. Two reads meet at the open, in either order: the page's markups
// and the file's scales (its page scale and named regions).
//
// - A file saved before crossings were marked: each such measurement gets
//   the (?) its label lacks, whichever read lands first, and every reader of
//   the markup sees the same label.
// - A file saved with the marker: the label and the value are the file's own
//   at every moment, also while the scales are not read yet or cannot be.
//
// The real loader page read (pdf.js, color extraction, conversion, the
// relabel that follows the push) and the real saver on synthetic PDF bytes.
// The document is the store's view of it, as the app holds it, and a
// reader follows the labels the way a list of markups does.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
register('./loader-test-hooks.mjs', import.meta.url, { data: { keep: [
  'pdf-lib', './pdf-lib-catalog.js', './loader/color-extraction.js', './loader/convert-page.js',
  '../annotations/measurement.js', '../annotations/scale-region.js', '../annotations/geos-area.js',
] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { createRoot, createEffect } = await import('solid-js');
const { unwrap } = await import('solid-js/store');
const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements, syncCrossingLabels } = await import('../annotations/measurement.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const { neemEigenViewportsOver, verwijderViewports } = await import('../annotations/named-viewports.js');
const { leesEigenViewports } = await import('./viewports-vp.js');
const { leesPdfViewports, beginViewportLezing, rondViewportLezingAf } = await import('./pdf-viewports.js');
const { undoStackOf } = await import('../core/undo-stacks.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

// The editor's own code logs each read; keep the test output quiet.
console.log = () => {};

const MM100 = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'mm'), unit: 'mm', method: 'ratio' };
// The region "Detail 3" at 1:20 on a 1:100 sheet. Synthetic geometry.
const DETAIL = { page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' };
// One end in the region, one outside: 180 pt at the midpoint's 1:20 is 1270 mm.
const CROSSING = { startX: 150, startY: 150, endX: 330, endY: 150 };
// Both ends in the region: 1567 mm.
const INSIDE = { startX: 110, startY: 110, endX: 290, endY: 240 };
// An area and a polyline length with one corner outside the region.
const AREA = [{ x: 120, y: 120 }, { x: 340, y: 120 }, { x: 340, y: 200 }, { x: 120, y: 200 }];
const POLY = [{ x: 130, y: 220 }, { x: 250, y: 230 }, { x: 350, y: 235 }];
const MARK = / \(\?\)$/u;

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };

function editorDoc(filePath, extra) {
  return {
    id: `old-file-${Math.random()}`, filePath, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    pageRotations: {}, textEdits: [], undoStack: [], redoStack: [], savedUndoStackLength: 0, selectedAnnotations: [],
    measureScale: null, _annotationLoadId: 0, _loadedAnnotationPages: new Set(), _annotationPagesReady: new Set(),
    _pagesNeedingColorUpdate: new Set(), ...extra,
  };
}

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
  assert.equal(await savePDF(doc.filePath, { zonderHandtekeningVraag: true }), true, 'the save succeeded');
  assert.ok(written, 'the saver wrote PDF bytes');
  return written;
}

const told = (a) => ({ type: a.type, text: a.measureText, value: a.measureValue, unit: a.measureUnit });

/**
 * The drawing as the editor writes it today (`current`), and the same file
 * as an editor from before the marker wrote it (`legacy`): each label that
 * ends in (?) without it. `marked`: the labels the current save marked.
 * `filed` / `filedLegacy`: label, value and unit of each measurement as
 * saved, in file order.
 */
async function drawings(filePath) {
  const blank = await PDFDocument.create();
  blank.addPage([792, 612]);
  L.setCachedPdfBytes(filePath, new Uint8Array(await blank.save()));
  const doc = show(editorDoc(filePath, { pdfDoc: { numPages: 1 }, pageScales: { 1: { ...MM100 } } }));
  doc.annotations = [
    createScaleRegion(DETAIL),
    createAnnotation({ type: 'measureDistance', page: 1, ...CROSSING }),
    createAnnotation({ type: 'measureDistance', page: 1, ...INSIDE }),
    createAnnotation({ type: 'measureArea', page: 1, points: AREA.map((p) => ({ ...p })) }),
    createAnnotation({ type: 'measurePerimeter', page: 1, points: POLY.map((p) => ({ ...p })) }),
  ];
  doc._loadedAnnotationPages.add(1);
  doc._annotationPagesReady.add(1);
  recalculateAllMeasurements();
  const filed = measurements(doc).map(told);
  const current = new Uint8Array(await save(doc));
  const old = await PDFDocument.load(current);
  const marked = [];
  for (const ref of old.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()) {
    const dict = old.context.lookup(ref);
    const text = dict.get(PDFName.of('Contents'))?.decodeText?.();
    if (typeof text !== 'string' || !MARK.test(text)) continue;
    marked.push(text);
    dict.set(PDFName.of('Contents'), PDFString.of(text.replace(MARK, '')));
  }
  state.documents = [];
  const filedLegacy = filed.map((f) => ({ ...f, text: f.text.replace(MARK, '') }));
  return { current, legacy: new Uint8Array(await old.save()), marked, filed, filedLegacy };
}

/** Label, value and unit of each measurement dictionary of page 1 of `bytes`, in file order. */
async function inFile(bytes) {
  const lib = await PDFDocument.load(bytes.slice(), { updateMetadata: false });
  const out = [];
  for (const ref of lib.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()) {
    const dict = lib.context.lookup(ref);
    const value = dict.lookup(PDFName.of('OPS_MeasureValue'));
    if (!value) continue;
    out.push({ text: dict.lookup(PDFName.of('Contents'))?.decodeText?.(), value: value.asNumber(),
      unit: dict.lookup(PDFName.of('OPS_MeasureUnit'))?.decodeText?.() });
  }
  return out;
}

/** `bytes` opened: the document in the store, no markups read yet, with the pdf.js document. */
async function open(bytes, filePath) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = show(editorDoc(filePath, { pdfDoc: pdf }));
  return { doc, close: () => task.destroy() };
}

/** The file's scales into the model, as the open's whole-file read does (loader.js). */
async function scalesRead(doc, bytes) {
  const lib = await PDFDocument.load(bytes.slice());
  doc.pdfViewports = leesPdfViewports(lib);
  neemEigenViewportsOver(doc, leesEigenViewports(lib));
  syncCrossingLabels(doc);
}

/**
 * A reader that follows the measurements through the store, as a list of
 * markups does. `labels`: what it last saw; `history`: every state it was
 * told of, in order (label, value and unit of each measurement).
 */
function followLabels(doc, t) {
  const seen = { labels: [], history: [] };
  const dispose = createRoot((stop) => {
    createEffect(() => {
      const now = doc.annotations.filter((a) => a.type?.startsWith('measure')).map(told);
      seen.labels = now.map((m) => m.text);
      if (now.length) seen.history.push(now);
    });
    return stop;
  });
  t.after(dispose);
  return seen;
}

const measurements = (doc) => doc.annotations.filter((a) => a.type?.startsWith('measure'));
const byGeometry = (doc, g) => doc.annotations.find((a) => a.type === 'measureDistance' && a.startX === g.startX && a.endX === g.endX);
/** The label of each measurement as the store answers it, and as the object itself holds it. */
const labels = (doc) => measurements(doc).map((a) => ({ store: a.measureText, held: unwrap(a).measureText }));

/** Waits until the relabel that follows a page read has run (it is not awaited by the read). */
async function settled(doc, wanted) {
  for (let i = 0; i < 200; i++) {
    const held = measurements(doc).map((a) => unwrap(a).measureText);
    if (wanted.every((text) => held.includes(text))) return;
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The checks every order ends with. `filed`: what the file says of each measurement (drawings()). */
function assertSettled(doc, marked, filed) {
  const crossing = byGeometry(doc, CROSSING);
  const inside = byGeometry(doc, INSIDE);
  assert.equal(crossing.measureText, '1270 (?)', 'the crossing Length is marked for every reader');
  assert.equal(unwrap(crossing).measureText, '1270 (?)', 'and on the markup itself');
  assert.equal(inside.measureText, '1567', 'a Length inside one region keeps the file\'s label');
  for (const label of labels(doc)) assert.equal(label.store, label.held, 'the store answers what the markup holds');
  assert.deepEqual(measurements(doc).map((a) => a.measureText).filter((text) => MARK.test(text)).sort(), [...marked].sort(),
    'the length, the area and the polyline length carry the marker a save of today writes, once');
  // Only the marker: the digits, the value and the unit are the file's.
  assert.deepEqual(measurements(doc).map(told).map((m) => ({ ...m, text: m.text.replace(MARK, '') })),
    filed.map((f) => ({ ...f, text: f.text.replace(MARK, '') })), 'label digits, value and unit as filed');
  assert.equal(doc.annotations.filter((a) => a.type === 'scaleRegion').length, 1, 'one region, the file\'s');
  assert.equal(measurements(doc).length, 4, 'no markup doubled or lost');
  // Reading the file is not an edit.
  assert.ok(!doc.modified, 'the drawing is not marked changed');
  assert.equal(undoStackOf(doc).length, 0, 'nothing to undo');
}

/** The relabel that follows a page read is not awaited by the read: give it its turn. */
const afterPageRead = () => new Promise((r) => setTimeout(r, 30));

test('an old file, scales read first, the page\'s markups after, a reader on the labels: every crossing measurement carries the marker', async (t) => {
  const { legacy, marked, filedLegacy } = await drawings('C:/set/old-crossing.pdf');
  assert.equal(marked.length, 3, `the length, the area and the polyline length cross: ${JSON.stringify(marked)}`);
  const { doc, close } = await open(legacy, 'C:/set/old-crossing-legacy.pdf');
  t.after(async () => { state.documents = []; await close(); });

  await scalesRead(doc, legacy);
  const seen = followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  await settled(doc, marked);

  assertSettled(doc, marked, filedLegacy);
  assert.deepEqual(seen.labels, measurements(doc).map((a) => a.measureText), 'the reader was told');
});

test('an old file, the page\'s markups read first, the scales after: the same labels', async (t) => {
  const { legacy, marked, filedLegacy } = await drawings('C:/set/old-crossing-b.pdf');
  const { doc, close } = await open(legacy, 'C:/set/old-crossing-b-legacy.pdf');
  t.after(async () => { state.documents = []; await close(); });

  const seen = followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  await afterPageRead();
  assert.deepEqual(measurements(doc).map(told), filedLegacy, 'no scale known yet: the file\'s labels and values');
  await scalesRead(doc, legacy);

  assertSettled(doc, marked, filedLegacy);
  assert.deepEqual(seen.labels, measurements(doc).map((a) => a.measureText), 'the reader was told');
});

test('an old file, the page\'s markups read a second time after the open settled: the marker stays', async (t) => {
  const { legacy, marked, filedLegacy } = await drawings('C:/set/old-crossing-c.pdf');
  const { doc, close } = await open(legacy, 'C:/set/old-crossing-c-legacy.pdf');
  t.after(async () => { state.documents = []; await close(); });

  const seen = followLabels(doc, t);
  await scalesRead(doc, legacy);
  await L.ensureAnnotationsForPage(1, doc);
  await settled(doc, marked);
  assertSettled(doc, marked, filedLegacy);

  // The pass that reads a page again with its markup data swaps the page's
  // models for the file's (loader.js loadExistingAnnotations).
  const before = measurements(doc).map((a) => unwrap(a));
  doc._pagesNeedingColorUpdate.add(1);
  await L.loadExistingAnnotations(doc);
  assert.ok(measurements(doc).every((a) => !before.includes(unwrap(a))), 'the page was read again');
  await settled(doc, marked);

  assertSettled(doc, marked, filedLegacy);
  assert.deepEqual(seen.labels, measurements(doc).map((a) => a.measureText), 'the reader was told');
});

test('a file saved with the marker, scales read first: it opens as saved, nothing is marked twice', async (t) => {
  const { current, marked, filed } = await drawings('C:/set/marked-first.pdf');
  const { doc, close } = await open(current, 'C:/set/marked-first-open.pdf');
  t.after(async () => { state.documents = []; await close(); });

  await scalesRead(doc, current);
  const seen = followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  await afterPageRead();

  assertSettled(doc, marked, filed);
  assert.deepEqual(measurements(doc).map(told), filed, 'label, value and unit as filed');
  assert.equal(syncCrossingLabels(doc), 0, 'a further pass changes nothing');
  for (const state of seen.history) assert.deepEqual(state, filed, 'the reader never saw anything but the file\'s own');
});

test('a file saved with the marker, the page\'s markups read first: label, value and unit are the file\'s own at every moment until the scales are read, and after', async (t) => {
  const { current, marked, filed } = await drawings('C:/set/marked-later.pdf');
  const { doc, close } = await open(current, 'C:/set/marked-later-open.pdf');
  t.after(async () => { state.documents = []; await close(); });

  const seen = followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  const held = () => measurements(doc).map((a) => told(unwrap(a)));
  assert.deepEqual(held(), filed, 'as filed when the page is read');
  await afterPageRead();
  assert.deepEqual(held(), filed, 'as filed after the page load\'s own pass, with no scale known');
  assert.deepEqual(measurements(doc).map(told), filed, 'and so the store answers');
  assert.equal(syncCrossingLabels(doc), 0, 'a whole-document pass before the scales changes nothing either');
  assert.deepEqual(held(), filed);

  await scalesRead(doc, current);
  assertSettled(doc, marked, filed);
  assert.deepEqual(measurements(doc).map(told), filed, 'label, value and unit as filed once the scales are in');
  assert.ok(seen.history.length >= 1, 'the reader followed the markups');
  for (const state of seen.history) assert.deepEqual(state, filed, 'the reader never saw anything but the file\'s own');
});

for (const followed of [false, true]) {
  test(`a file saved with the marker, saved again before its scales are read (${followed ? 'a reader on the labels' : 'no reader'}): the file's own labels and values are written`, async (t) => {
    const { current, filed } = await drawings('C:/set/marked-save.pdf');
    const source = await inFile(current);
    assert.deepEqual(source, filed.map(({ text, value, unit }) => ({ text, value, unit })), 'the fixture holds what was filed');
    const { doc, close } = await open(current, `C:/set/marked-save-open-${followed}.pdf`);
    t.after(async () => { state.documents = []; await close(); });

    if (followed) followLabels(doc, t);
    await L.ensureAnnotationsForPage(1, doc);
    await afterPageRead();
    assert.deepEqual(await inFile(await save(doc)), source, 'label, value and unit of every measurement as in the file opened');
  });
}

test('a file saved with the marker whose scales cannot be read: the marker and the value stay as filed', async (t) => {
  const { current, filed } = await drawings('C:/set/marked-unreadable.pdf');
  const { doc, close } = await open(current, 'C:/set/marked-unreadable-open.pdf');
  t.after(async () => { state.documents = []; await close(); });

  const seen = followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  await afterPageRead();
  // The open's whole-file read failed, as loader.js settles it: no
  // viewports, the named regions not taken over, then the pass over all.
  doc._eigenViewportsGelezen = false;
  rondViewportLezingAf(doc, beginViewportLezing(doc), null);
  assert.equal(syncCrossingLabels(doc), 0, 'nothing is relabelled');
  // A page read after the failed read (the colour pass) changes nothing either.
  doc._pagesNeedingColorUpdate.add(1);
  await L.loadExistingAnnotations(doc);
  await afterPageRead();

  assert.deepEqual(measurements(doc).map(told), filed, 'label, value and unit as filed');
  assert.deepEqual(measurements(doc).map((a) => told(unwrap(a))), filed, 'on the markups themselves too');
  for (const state of seen.history) assert.deepEqual(state, filed, 'the reader never saw anything but the file\'s own');
  assert.ok(!doc.modified);
});

test('after the scales are read, a region taken away in the session: the marker goes and the value follows the page scale', async (t) => {
  const { current, marked, filed } = await drawings('C:/set/marked-region.pdf');
  const { doc, close } = await open(current, 'C:/set/marked-region-open.pdf');
  t.after(async () => { state.documents = []; await close(); });

  await L.ensureAnnotationsForPage(1, doc);
  await afterPageRead();
  await scalesRead(doc, current);
  assertSettled(doc, marked, filed);

  const region = doc.annotations.find((a) => a.type === 'scaleRegion');
  assert.equal(verwijderViewports([region.id]), 1, 'the region is deleted');
  const crossing = byGeometry(doc, CROSSING);
  assert.equal(crossing.measureText, '6350', 'no marker, 180 pt at 1:100');
  assert.ok(Math.abs(crossing.measureValue - 6350) < 1e-9);
  assert.equal(unwrap(crossing).measureText, '6350');
  assert.deepEqual(measurements(doc).map((a) => a.measureText).filter((text) => MARK.test(text)), [], 'no measurement crosses any more');
  assert.equal(undoStackOf(doc).length, 1, 'the deletion is one undo step, as before');
});

test('a marker the file carries where its scales, once read, show no crossing is taken away', async (t) => {
  const { legacy, filedLegacy } = await drawings('C:/set/stray.pdf');
  // The inside Length's label with a marker it should not have.
  const lib = await PDFDocument.load(legacy);
  for (const ref of lib.getPages()[0].node.lookup(PDFName.of('Annots')).asArray()) {
    const dict = lib.context.lookup(ref);
    if (dict.get(PDFName.of('Contents'))?.decodeText?.() === '1567') dict.set(PDFName.of('Contents'), PDFString.of('1567 (?)'));
  }
  const bytes = new Uint8Array(await lib.save());
  const { doc, close } = await open(bytes, 'C:/set/stray-open.pdf');
  t.after(async () => { state.documents = []; await close(); });

  followLabels(doc, t);
  await L.ensureAnnotationsForPage(1, doc);
  await afterPageRead();
  const inside = byGeometry(doc, INSIDE);
  assert.equal(inside.measureText, '1567 (?)', 'kept while the scales are not read');
  await scalesRead(doc, bytes);
  assert.equal(inside.measureText, '1567', 'gone once they are');
  assert.equal(unwrap(inside).measureText, '1567');
  assert.ok(Math.abs(inside.measureValue - filedLegacy[1].value) < 1e-9, 'the value is the one it had');
});
