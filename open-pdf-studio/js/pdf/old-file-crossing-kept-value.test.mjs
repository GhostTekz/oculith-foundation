// A crossing measurement whose file holds a value that today's rule would
// not give (a drawing made by hand, or by an editor with another rule: the
// whole line at the page scale, "6350", where today reads 1270 at the
// reference point). Reading a file never changes a number:
//
// - at the open only the marker is added: "6350 (?)", value and unit as filed,
//   whichever read lands first; a save writes exactly that;
// - the value stays the file's until its own points or a scale under them
//   change: a scale set on another page, a region drawn elsewhere on its
//   page and a change of the display unit leave it, while every other
//   measurement follows;
// - a scale set on its own page, or the scale picked in Properties,
//   recalculates it as an ordinary change with undo;
// - a stray marker is taken off the label, the value stays;
// - a file filed with today's values behaves as before.
//
// The real loader page read and the real saver on synthetic PDF bytes, as
// old-file-crossing-marker.test.mjs does.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';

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
const { unwrap } = await import('solid-js/store');
const { state } = await import('../core/state.js');
const L = await import('./loader.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const {
  applyPageScale, chooseMeasurementScale, measurementScaleOf, recalculateAllMeasurements, showsFiledValue, syncCrossingLabels,
} = await import('../annotations/measurement.js');
const { setMeasureDisplay } = await import('../annotations/measure-display-setting.js');
const { crossingWarning } = await import('../annotations/scale-crossing.js');
const { createScaleRegion, invalidateScaleRegionCache, pixelsPerUnitFor } = await import('../annotations/scale-region.js');
const { neemEigenViewportsOver, voegViewportsToe } = await import('../annotations/named-viewports.js');
const { leesEigenViewports } = await import('./viewports-vp.js');
const { leesPdfViewports } = await import('./pdf-viewports.js');
const { undoStackOf } = await import('../core/undo-stacks.js');
const undoManager = await import('../core/undo-manager.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

console.log = () => {};

const scale = (ratio) => ({ pixelsPerUnit: pixelsPerUnitFor(ratio, 'mm'), unit: 'mm', method: 'ratio' });
// "Detail 3" at 1:20 on a 1:100 sheet. Synthetic geometry.
const DETAIL = { page: 1, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' };
// One end in the region, one outside: 180 pt. At the midpoint's 1:20: 1270 mm. The whole line at 1:100: 6350 mm.
const CROSSING = { startX: 150, startY: 150, endX: 330, endY: 150 };
// Both ends in the region: 1567 mm.
const INSIDE = { startX: 110, startY: 110, endX: 290, endY: 240 };
// Wholly under the page scale.
const OUTSIDE = { startX: 400, startY: 300, endX: 600, endY: 300 };
const AREA = [{ x: 120, y: 120 }, { x: 340, y: 120 }, { x: 340, y: 200 }, { x: 120, y: 200 }];
const POLY = [{ x: 130, y: 220 }, { x: 250, y: 230 }, { x: 350, y: 235 }];
// On sheet 2.
const OTHER_SHEET = { startX: 100, startY: 100, endX: 300, endY: 100 };
const MARK = / \(\?\)$/u;

const afterPageRead = () => new Promise((r) => setTimeout(r, 30));

let written = null;
globalThis.__saverTest = { impl: {
  writeBinaryFile: (_p, data) => { written = new Uint8Array(data); return true; },
  writeBinaryFileAtomic: (_p, data) => { written = new Uint8Array(data); return true; },
} };

function editorDoc(filePath, extra) {
  return {
    id: `kept-${Math.random()}`, filePath, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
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
  return state.documents[0];
}

async function save(doc) {
  written = null;
  assert.equal(await savePDF(doc.filePath, { zonderHandtekeningVraag: true }), true, 'the save succeeded');
  assert.ok(written, 'the saver wrote PDF bytes');
  return new Uint8Array(written);
}

const told = (a) => ({ type: a.type, page: a.page, text: a.measureText, value: a.measureValue, unit: a.measureUnit });
const measurements = (doc) => doc.annotations.filter((a) => a.type?.startsWith('measure'));
const length = (doc, g, page = 1) => doc.annotations.find((a) => a.type === 'measureDistance' && a.page === page
  && a.startX === g.startX && a.endX === g.endX && a.startY === g.startY);
const area = (doc) => doc.annotations.find((a) => a.type === 'measureArea');
const poly = (doc) => doc.annotations.find((a) => a.type === 'measurePerimeter');
const kept = (doc) => [length(doc, CROSSING), area(doc), poly(doc)];
const followers = (doc) => [length(doc, INSIDE), length(doc, OUTSIDE), length(doc, OTHER_SHEET, 2)];

// The colours a measurement has once read from a file, so a first save and a later one write the same keys.
const LOOK = { color: '#ff0000', strokeColor: '#ff0000' };

function model(withRegion) {
  return [
    ...(withRegion ? [createScaleRegion(DETAIL)] : []),
    createAnnotation({ type: 'measureDistance', page: 1, ...LOOK, ...CROSSING }),
    createAnnotation({ type: 'measureDistance', page: 1, ...LOOK, ...INSIDE }),
    createAnnotation({ type: 'measureDistance', page: 1, ...LOOK, ...OUTSIDE }),
    createAnnotation({ type: 'measureArea', page: 1, ...LOOK, points: AREA.map((p) => ({ ...p })) }),
    createAnnotation({ type: 'measurePerimeter', page: 1, ...LOOK, points: POLY.map((p) => ({ ...p })) }),
    createAnnotation({ type: 'measureDistance', page: 2, ...LOOK, ...OTHER_SHEET }),
  ];
}

async function blank(filePath) {
  const pdf = await PDFDocument.create();
  pdf.addPage([792, 612]);
  pdf.addPage([792, 612]);
  L.setCachedPdfBytes(filePath, new Uint8Array(await pdf.save()));
  const doc = show(editorDoc(filePath, { pdfDoc: { numPages: 2 }, pageScales: { 1: scale('1:100'), 2: scale('1:100') } }));
  for (const page of [1, 2]) { doc._loadedAnnotationPages.add(page); doc._annotationPagesReady.add(page); }
  return doc;
}

/**
 * Three drawings of the same sheets, each one a file the editor itself has opened and saved before (so a later
 * save has nothing of its own to add), then:
 * `today`: left as the editor writes it now (each crossing value at its reference point, marked).
 * `otherRule`: made by hand from it: the three crossing measurements hold the value of the whole shape at the
 *   page scale and no marker; the Length reads "6350". Only /Contents and /OPS_MeasureValue are edited.
 * `stray`: today's labels and values (marked), in a file without the region: nothing crosses there.
 * `filed*`: label, value and unit of every measurement as each file holds them.
 */
async function drawings(tag) {
  // Today's rule, through one open and save.
  let doc = await blank(`C:/set/${tag}-first.pdf`);
  doc.annotations = model(true);
  recalculateAllMeasurements();
  const filedToday = measurements(doc).map(told);
  const first = await save(doc);
  const round = await open(first, `C:/set/${tag}-today.pdf`);
  await scalesRead(round.doc, first);
  await L.ensureAnnotationsForPage(1, round.doc);
  await L.ensureAnnotationsForPage(2, round.doc);
  await afterPageRead();
  assert.deepEqual(measurements(round.doc).map(told), filedToday, 'the fixture reads back as made');
  const today = await save(round.doc);
  await round.close();

  // Another rule: every value at the page scale, as if no region was known when they were made.
  doc = await blank(`C:/set/${tag}-other.pdf`);
  doc.annotations = model(false);
  recalculateAllMeasurements();
  const pageRule = measurements(doc).map(told);
  const crosses = (m) => MARK.test(m.text);
  const filedOther = filedToday.map((m, i) => (crosses(m) ? { ...m, text: pageRule[i].text, value: pageRule[i].value, unit: pageRule[i].unit } : m));
  const lib = await PDFDocument.load(today.slice(), { updateMetadata: false });
  let at = 0;
  for (const page of lib.getPages()) {
    for (const ref of page.node.lookup(PDFName.of('Annots')).asArray()) {
      const dict = lib.context.lookup(ref);
      if (!dict.lookup(PDFName.of('OPS_MeasureValue'))) continue;
      const was = filedToday[at], now = filedOther[at];
      at += 1;
      if (!crosses(was)) continue;
      assert.equal(dict.lookup(PDFName.of('Contents')).decodeText(), was.text, 'the dictionary of this measurement');
      dict.set(PDFName.of('Contents'), PDFHexString.fromText(now.text));
      dict.set(PDFName.of('OPS_MeasureValue'), lib.context.obj(now.value));
    }
  }
  assert.equal(at, filedToday.length);
  const otherRule = new Uint8Array(await lib.save({ useObjectStreams: false }));

  // Today's marked labels in a file that has no region.
  doc = await blank(`C:/set/${tag}-stray.pdf`);
  doc.annotations = model(false);
  measurements(doc).forEach((a, i) => Object.assign(a, { measureText: filedToday[i].text, measureValue: filedToday[i].value, measureUnit: filedToday[i].unit }));
  const stray = await save(doc);

  state.documents = [];
  return { today, otherRule, stray, filedToday, filedOther };
}

/** Every measurement dictionary of `bytes`, in file order: its page and each key with its value as text. */
async function dictionaries(bytes) {
  const lib = await PDFDocument.load(bytes.slice(), { updateMetadata: false });
  const out = [];
  lib.getPages().forEach((page, i) => {
    const annots = page.node.lookup(PDFName.of('Annots'));
    for (const ref of annots ? annots.asArray() : []) {
      const dict = lib.context.lookup(ref);
      if (!dict.lookup(PDFName.of('OPS_MeasureValue'))) continue;
      const keys = {};
      for (const [key, value] of dict.entries()) {
        const held = lib.context.lookup(value);
        // The sheet it is on is named by reference: the sheet itself is not the markup's.
        keys[key.decodeText()] = key === PDFName.of('P') ? `sheet ${lib.getPages().findIndex((pg) => pg.node === held) + 1}` : (held?.toString?.() ?? String(value));
      }
      out.push({ page: i + 1, text: dict.lookup(PDFName.of('Contents'))?.decodeText?.(), value: dict.lookup(PDFName.of('OPS_MeasureValue')).asNumber(),
        unit: dict.lookup(PDFName.of('OPS_MeasureUnit'))?.decodeText?.(), keys });
    }
  });
  return out;
}

async function open(bytes, filePath) {
  L.setCachedPdfBytes(filePath, bytes);
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  const doc = show(editorDoc(filePath, { pdfDoc: pdf, pageScales: { 1: scale('1:100'), 2: scale('1:100') } }));
  return { doc, close: () => task.destroy() };
}

/** The file's scales into the model, as the open's whole-file read does (loader.js). */
async function scalesRead(doc, bytes) {
  const lib = await PDFDocument.load(bytes.slice());
  doc.pdfViewports = leesPdfViewports(lib);
  neemEigenViewportsOver(doc, leesEigenViewports(lib));
  doc._eigenViewportsGelezen = true;
  syncCrossingLabels(doc);
}

/** Opened whole: both sheets' markups and the scales, in the given order. */
async function opened(t, bytes, filePath, order = 'markups first') {
  const { doc, close } = await open(bytes, filePath);
  t.after(async () => { state.documents = []; await close(); });
  if (order === 'scales first') await scalesRead(doc, bytes);
  await L.ensureAnnotationsForPage(1, doc);
  await L.ensureAnnotationsForPage(2, doc);
  await afterPageRead();
  if (order !== 'scales first') await scalesRead(doc, bytes);
  await afterPageRead();
  return doc;
}

const marked = (f) => ({ ...f, text: `${f.text} (?)` });
/** What the hand-made file's measurements read as once open: the three crossing ones marked, numbers as filed. */
const otherRuleOpen = (filedOther) => filedOther.map((f) => (
  (f.type === 'measureDistance' && f.page === 1 && Math.round(f.value) === 6350) || f.type !== 'measureDistance' ? marked(f) : f));

function assertAsFiled(doc, filedOther, why) {
  assert.deepEqual(measurements(doc).map(told), otherRuleOpen(filedOther), why);
  for (const a of measurements(doc)) assert.equal(a.measureText, unwrap(a).measureText, 'the store answers what the markup holds');
  for (const a of kept(doc)) assert.equal(showsFiledValue(a, doc), true, `${a.type} shows the file's own value`);
  for (const a of followers(doc)) assert.equal(showsFiledValue(a, doc), false);
}

test('the fixture: the hand-made file holds 6350 for the crossing Length, today\'s rule gives 1270', async () => {
  const { filedToday, filedOther, otherRule } = await drawings('fixture');
  const crossingToday = filedToday.find((m) => m.type === 'measureDistance' && MARK.test(m.text));
  assert.equal(crossingToday.text, '1270 (?)');
  assert.ok(Math.abs(crossingToday.value - 1270) < 1e-9);
  const other = filedOther[0];
  assert.equal(other.text, '6350', 'no marker in the hand-made file');
  assert.ok(Math.abs(other.value - 6350) < 1e-9);
  assert.equal(filedOther.filter((m) => MARK.test(m.text)).length, 0);
  // The area and the polyline length differ from today's too.
  for (const type of ['measureArea', 'measurePerimeter']) {
    const a = filedOther.find((m) => m.type === type), b = filedToday.find((m) => m.type === type);
    assert.ok(Math.abs(a.value - b.value) > 1, `${type}: ${a.value} against today's ${b.value}`);
  }
  assert.deepEqual((await dictionaries(otherRule)).map(({ page, text, value, unit }) => ({ page, text, value, unit })),
    filedOther.map(({ page, text, value, unit }) => ({ page, text, value, unit })), 'the file holds what was filed');
});

for (const order of ['scales first', 'markups first']) {
  test(`a value filed by another rule, ${order}: only the marker is added at the open; value, unit and digits stay the file's`, async (t) => {
    const { otherRule, filedOther } = await drawings(`open-${order.replace(' ', '-')}`);
    const doc = await opened(t, otherRule, `C:/set/open-${order.replace(' ', '-')}.pdf`, order);

    const crossing = length(doc, CROSSING);
    assert.equal(crossing.measureText, '6350 (?)');
    assert.equal(crossing.measureValue, filedOther[0].value, 'the very number the file holds');
    assert.equal(crossing.measureUnit, filedOther[0].unit);
    assertAsFiled(doc, filedOther, 'every measurement: label digits, value and unit as filed, the three crossing ones marked');
    assert.ok(!doc.modified, 'reading the file is not an edit');
    assert.equal(undoStackOf(doc).length, 0, 'nothing to undo');
    assert.equal(syncCrossingLabels(doc), 0, 'a further pass changes nothing');
    assertAsFiled(doc, filedOther, 'and leaves everything as it was');
    // Properties says whose value it is, and offers the scales.
    const resolved = measurementScaleOf(crossing, doc);
    assert.match(crossingWarning(resolved, undefined, { filed: showsFiledValue(crossing, doc) }), /The value is the one stored in the file/u);
    assert.doesNotMatch(crossingWarning(resolved, undefined, { filed: showsFiledValue(crossing, doc) }), /The value uses/u);
  });
}

test('a value filed by another rule, saved: the file holds the filed value and the label with the marker, every other key as it was; opened again it is known as the file\'s own', async (t) => {
  const { otherRule, filedOther } = await drawings('save');
  const doc = await opened(t, otherRule, 'C:/set/save-open.pdf');
  const before = await dictionaries(otherRule);
  const saved = await save(doc);
  const after = await dictionaries(saved);

  assert.deepEqual(after.map(({ page, text, value, unit }) => ({ page, text, value, unit })),
    otherRuleOpen(filedOther).map(({ page, text, value, unit }) => ({ page, text, value, unit })),
    'label (with the marker on the three), value and unit of every measurement');
  assert.equal(after.length, before.length);
  after.forEach((now, i) => {
    const was = before[i];
    // The label, and what is drawn from it (the appearance), carry the marker now; a save stamps its time.
    // The box round a label that grew by the marker grows with it.
    const gained = MARK.test(now.text) && !MARK.test(was.text);
    // /Measure is derived from the value at each save (ext-natief.js): the hand-made file still had the one
    // of the value it replaced, the save writes the one of the value filed.
    const skip = new Set(['Contents', 'AP', 'M', ...(gained ? ['Rect', 'Measure'] : [])]);
    const changed = [...new Set([...Object.keys(was.keys), ...Object.keys(now.keys)])]
      .filter((key) => !skip.has(key) && was.keys[key] !== now.keys[key]);
    assert.deepEqual(changed, [], `measurement ${i + 1} (${was.text}): keys that differ after the save`);
    if (gained) {
      const box = (text) => text.replace(/[[\]]/gu, '').trim().split(/\s+/u).map(Number);
      const [ax, ay, bx, by] = box(was.keys.Rect), [cx, cy, dx, dy] = box(now.keys.Rect);
      assert.ok(cx <= ax && cy <= ay && dx >= bx && dy >= by, `the box holds the old one: ${was.keys.Rect} in ${now.keys.Rect}`);
    }
    if (!MARK.test(now.text)) assert.equal(now.keys.Contents, was.keys.Contents, 'an unmarked label is written as it was');
  });
  for (const now of after) assert.ok(!Object.keys(now.keys).some((key) => /filed/iu.test(key)), 'nothing about "kept" is written to the file');
  // 6350 mm over 180 pt.
  assert.match(after[0].keys.Measure, /1 pt = 35\.277777778 mm/u, 'the measure dictionary says the filed value\'s scale');

  // A second save of the saved file changes no key at all.
  const stable = await opened(t, saved, 'C:/set/save-stable.pdf');
  const twice = await dictionaries(await save(stable));
  twice.forEach((now, i) => {
    const changed = Object.keys({ ...after[i].keys, ...now.keys }).filter((key) => !['AP', 'M'].includes(key) && after[i].keys[key] !== now.keys[key]);
    assert.deepEqual(changed, [], `measurement ${i + 1} (${now.text}): a second save`);
  });

  const again = await opened(t, saved, 'C:/set/save-again.pdf');
  assertAsFiled(again, filedOther, 'marked in the file now: label, value and unit as filed, and known as the file\'s own');
  assert.ok(!again.modified);
  assert.equal(undoStackOf(again).length, 0);
});

test('a kept value is left alone by what does not concern it: a scale on another sheet, a region elsewhere on its sheet, the display unit', async (t) => {
  const { otherRule, filedOther } = await drawings('alone');
  const doc = await opened(t, otherRule, 'C:/set/alone-open.pdf');
  const asOpened = otherRuleOpen(filedOther);
  const keptNow = () => kept(doc).map(told);
  const keptFiled = [asOpened[0], asOpened[3], asOpened[4]];

  // A scale set on sheet 2.
  applyPageScale(scale('1:50'), [2]);
  assert.deepEqual(keptNow(), keptFiled, 'sheet 2\'s scale does not touch sheet 1\'s kept values');
  const other = length(doc, OTHER_SHEET, 2);
  assert.ok(Math.abs(other.measureValue - asOpened[5].value / 2) < 1e-6, 'the Length on sheet 2 follows its new scale');
  assert.deepEqual([length(doc, INSIDE), length(doc, OUTSIDE)].map(told), [asOpened[1], asOpened[2]], 'sheet 1\'s other measurements are as they were');
  assert.equal(undoStackOf(doc).length, 1, 'one undo step, the scale');

  // A region drawn elsewhere on sheet 1, over none of their points.
  const added = voegViewportsToe([{ page: 1, x: 500, y: 400, width: 120, height: 100, label: 'Detail 9', scaleString: '1:50', units: 'mm' }]);
  assert.equal(added.length, 1, 'the region is added');
  assert.deepEqual(keptNow(), keptFiled, 'a region elsewhere on the sheet does not touch them');
  for (const a of kept(doc)) assert.equal(showsFiledValue(a, doc), true);

  // The display unit: every other measurement is relabelled, a kept label stays as filed.
  const labelsBefore = followers(doc).map((a) => a.measureText);
  setMeasureDisplay({ unit: 'm' });
  t.after(() => { state.preferences.measureDisplayUnit = 'auto'; });
  assert.deepEqual(keptNow(), keptFiled, 'label, value and unit of a kept measurement as filed');
  followers(doc).forEach((a, i) => {
    assert.notEqual(a.measureText, labelsBefore[i], `${labelsBefore[i]} is shown in metres now`);
    assert.match(a.measureText, /m$/u, a.measureText);
  });
  setMeasureDisplay({ unit: 'auto' });
  assert.deepEqual(followers(doc).map((a) => a.measureText), labelsBefore, 'and back');
  assert.deepEqual(keptNow(), keptFiled);
});

test('a kept value is recalculated when a scale that applies to it is set: its own sheet\'s scale, as an ordinary change with undo', async (t) => {
  const { otherRule, filedOther } = await drawings('own');
  const doc = await opened(t, otherRule, 'C:/set/own-open.pdf');
  const asOpened = otherRuleOpen(filedOther);

  applyPageScale(scale('1:50'), [1]);
  const crossing = length(doc, CROSSING);
  // Its midpoint lies in Detail 3 (1:20): today's rule reads it there.
  assert.equal(crossing.measureText, '1270 (?)', 'recalculated by today\'s rule, still crossing (1:20 and 1:50)');
  assert.ok(Math.abs(crossing.measureValue - 1270) < 1e-9);
  for (const a of kept(doc)) {
    assert.equal(showsFiledValue(a, doc), false, 'no longer the file\'s own value');
    assert.equal(a.measureFiled, undefined);
  }
  assert.ok(Math.abs(area(doc).measureValue - asOpened[3].value) > 1, 'the area was recalculated too');
  assert.equal(undoStackOf(doc).length, 1, 'one undo step');
  assert.match(crossingWarning(measurementScaleOf(crossing, doc), undefined, { filed: showsFiledValue(crossing, doc) }), /The value uses/u);

  await undoManager.undo();
  assert.deepEqual(measurements(doc).map(told), asOpened, 'undone: the file\'s values again');
  for (const a of kept(doc)) assert.equal(showsFiledValue(a, doc), true, 'and known as the file\'s own again');
});

test('a kept value is recalculated when the person picks the scale that applies, one undo step', async (t) => {
  const { otherRule, filedOther } = await drawings('pick');
  const doc = await opened(t, otherRule, 'C:/set/pick-open.pdf');
  const crossing = length(doc, CROSSING);
  const page = measurementScaleOf(crossing, doc).options.find((o) => o.id === 'page');
  assert.ok(page, 'the page scale is one of the two');

  assert.equal(chooseMeasurementScale(crossing, page.id), true);
  assert.equal(crossing.measureText, '6350', 'the page scale, chosen: no marker');
  assert.ok(Math.abs(crossing.measureValue - 6350) < 1e-9);
  assert.equal(showsFiledValue(crossing, doc), false);
  assert.equal(undoStackOf(doc).length, 1);
  // The others were not touched.
  assert.deepEqual([area(doc), poly(doc)].map(told), [otherRuleOpen(filedOther)[3], otherRuleOpen(filedOther)[4]]);

  await undoManager.undo();
  assert.equal(length(doc, CROSSING).measureText, '6350 (?)');
  assert.equal(showsFiledValue(length(doc, CROSSING), doc), true);
});

test('a kept value whose own point moved is no longer the file\'s: the next recalculation takes it along', async (t) => {
  const { otherRule } = await drawings('moved');
  const doc = await opened(t, otherRule, 'C:/set/moved-open.pdf');
  const crossing = length(doc, CROSSING);
  crossing.endX += 20; // a point moved (the edit writes its own value; here only the geometry)
  assert.equal(showsFiledValue(crossing, doc), false);
  recalculateAllMeasurements();
  assert.ok(Math.abs(crossing.measureValue - 1270 * (200 / 180)) < 1e-6, 'recalculated for its new length');
  assert.equal(showsFiledValue(area(doc), doc), true, 'the others stay the file\'s own');
});

test('a stray marker is taken off the label and the value stays the file\'s, also where today\'s rule would give another', async (t) => {
  const { stray, filedToday } = await drawings('stray');
  const doc = await opened(t, stray, 'C:/set/stray-open.pdf');
  // No region in this file: nothing crosses. Today's rule would read the whole line at 1:100.
  const crossing = length(doc, CROSSING);
  assert.equal(crossing.measureText, '1270', 'the marker is gone');
  assert.equal(crossing.measureValue, filedToday[0].value, 'the value is the file\'s: not 6350');
  assert.deepEqual(measurements(doc).map(told), filedToday.map((f) => ({ ...f, text: f.text.replace(MARK, '') })),
    'every label without a marker, every value and unit as filed');
  for (const a of measurements(doc)) assert.equal(a.measureFiled, undefined, 'nothing is kept: no measurement crosses');
  assert.ok(!doc.modified);
  assert.equal(undoStackOf(doc).length, 0);
});

test('a file filed with today\'s values behaves as before: nothing is kept, and a change of the display unit relabels every measurement', async (t) => {
  const { today, filedToday } = await drawings('today');
  const doc = await opened(t, today, 'C:/set/today-open.pdf');
  assert.deepEqual(measurements(doc).map(told), filedToday, 'label, value and unit as filed');
  for (const a of measurements(doc)) {
    assert.equal(a.measureFiled, undefined, `${a.measureText}: not a kept value`);
    assert.equal(showsFiledValue(a, doc), false);
  }
  const crossing = length(doc, CROSSING);
  assert.match(crossingWarning(measurementScaleOf(crossing, doc), undefined, { filed: showsFiledValue(crossing, doc) }), /The value uses Detail 3 \(1:20\)/u);
  setMeasureDisplay({ unit: 'm' });
  t.after(() => { state.preferences.measureDisplayUnit = 'auto'; });
  for (const a of measurements(doc)) assert.match(a.measureText, /m( \(\?\))?$|m²( \(\?\))?$/u, `${a.measureText} is shown in metres`);
  assert.equal(crossing.measureText.endsWith(' (?)'), true, 'still marked');
  setMeasureDisplay({ unit: 'auto' });
  assert.deepEqual(measurements(doc).map(told), filedToday, 'and back to what the file says');
});
