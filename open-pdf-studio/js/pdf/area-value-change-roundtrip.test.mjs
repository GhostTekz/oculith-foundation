// Stored areas on real PDF bytes: a file holding an earlier rule's value is
// reopened, recalculated and flagged; the flag survives a save until it is
// acknowledged and stays quiet after; a file whose areas were right is not
// touched. Saved by the real saver, read back by the real loader.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, degrees } = await import('pdf-lib');
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { reviewStoredAreas, formatMeasurement, recalculateAllMeasurements, shapeAreaText, applyPageScale } = await import('../annotations/measurement.js');
const { createScaleRegion } = await import('../annotations/scale-region.js');
const { ratioPixelsPerUnit } = await import('../annotations/scale-entry.js');
const nv = await import('../annotations/named-viewports.js');
const { leesPdfViewports } = await import('./pdf-viewports.js');
const { leesEigenViewports } = await import('./viewports-vp.js');
const { pendingDocumentLine, pendingInDocument, acknowledgeDocumentLine } = await import('../annotations/value-change-notice.js');
const { acknowledgeValueChange, pendingValueChanges } = await import('../annotations/value-change.js');
const { VALUE_CHANGE_KEY, AREA_RULE_KEY } = await import('./value-change-pdf.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

const PT_PER_FT = 18;
const QUARTER_INCH = { pixelsPerUnit: PT_PER_FT, unit: 'ft' }; // 1/4" = 1'-0"
const rect = (x, y, w, h) => [
  { x: 60 + x * PT_PER_FT, y: 60 + y * PT_PER_FT }, { x: 60 + (x + w) * PT_PER_FT, y: 60 + y * PT_PER_FT },
  { x: 60 + (x + w) * PT_PER_FT, y: 60 + (y + h) * PT_PER_FT }, { x: 60 + x * PT_PER_FT, y: 60 + (y + h) * PT_PER_FT },
];

async function blankPdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]);
  return pdf.save();
}

function openDocument(annotations, extra = {}) {
  state.documents = [{ id: `vc-rt-${Math.random()}`, filePath: null, pdfDoc: {}, currentPage: 1, annotations,
    measureScale: QUARTER_INCH, pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    selectedAnnotation: null, selectedAnnotations: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

/**
 * The file as a version before this rule wrote it: no /OPS_AreaRuleV1 beside
 * the numbers (the note that says today's rule made them).
 */
async function asEarlierVersion(bytes) {
  const pdf = await PDFDocument.load(bytes.slice());
  for (const page of pdf.getPages()) {
    const annots = page.node.Annots();
    for (const ref of annots ? annots.asArray() : []) pdf.context.lookup(ref).delete(PDFName.of(AREA_RULE_KEY));
  }
  return pdf.save();
}

async function save(bytes, annotations, extra) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  const doc = extra?.keepDocument ? state.documents[state.activeDocumentIndex] : openDocument(annotations, extra);
  doc.filePath = 'C:/vc/input.pdf';
  assert.equal(await savePDF('C:/vc/output.pdf', { zonderHandtekeningVraag: true }), true);
  assert.ok(saved, 'the saver wrote PDF bytes');
  return saved;
}

async function reopen(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m) models.push(m);
    }
    return models;
  } finally { await task.destroy(); }
}

/** The annotation dictionaries of page 1, straight from the bytes. */
async function annotDicts(bytes) {
  const pdf = await PDFDocument.load(bytes.slice());
  const annots = pdf.getPage(0).node.Annots();
  return annots ? annots.asArray().map((ref) => pdf.context.lookup(ref)) : [];
}

function area(id, points, holes, value) {
  return {
    id, type: 'measureArea', page: 1, points, ...(holes ? { holes } : {}),
    color: '#ff0000', strokeColor: '#ff0000', lineWidth: 1,
    measureValue: value, measureUnit: 'ft²',
    measureText: formatMeasurement({ value, unit: 'ft²', calibrated: true }),
  };
}

const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1e-9, `${msg ?? ''} ${a} != ${b}`);

test('a file with an earlier value is flagged on reopen, stays flagged over a save, and is quiet once acknowledged', async () => {
  // The file as an earlier version wrote it: the overlap counted twice.
  const old = await asEarlierVersion(await save(await blankPdf(), [
    area('overlap', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 200),
    area('fine', rect(12, 12, 12, 10), [rect(16, 15, 4, 3)], 108),
  ]));
  for (const dict of await annotDicts(old)) assert.equal(dict.get(PDFName.of(VALUE_CHANGE_KEY)), undefined);

  // Reopened: recalculated and flagged, with the old and the new value.
  let models = await reopen(old);
  assert.equal(models.length, 2);
  let doc = openDocument(models);
  const fineBefore = JSON.stringify(doc.annotations.find((a) => a.measureValue > 100 && a.measureValue < 120));
  assert.equal(reviewStoredAreas(doc).length, 1);
  let flagged = pendingValueChanges(doc.annotations);
  assert.equal(flagged.length, 1);
  near(flagged[0].valueChange.from, 200, 'old value');
  near(flagged[0].measureValue, 150, 'new value');
  assert.equal(flagged[0].valueChange.reason, 'overlap-union');
  assert.equal(flagged[0].valueChange.text, '200.00 ft²');
  assert.equal(flagged[0].measureText, '150.00 ft²');
  // The area that was right is the same model, field for field.
  assert.equal(JSON.stringify(doc.annotations.find((a) => !a.valueChange)), fineBefore);

  // Saved unacknowledged: the file holds the corrected value and the flag.
  const saved = await save(old, models);
  const dicts = await annotDicts(saved);
  const withRecord = dicts.filter((d) => d.get(PDFName.of(VALUE_CHANGE_KEY)));
  assert.equal(withRecord.length, 1);
  near(withRecord[0].get(PDFName.of('OPS_MeasureValue')).asNumber(), 150, 'stored value');
  assert.equal(withRecord[0].get(PDFName.of('Contents')).decodeText(), '150.00 ft²');

  models = await reopen(saved);
  doc = openDocument(models);
  assert.equal(reviewStoredAreas(doc).length, 0, 'nothing new to flag');
  flagged = pendingValueChanges(doc.annotations);
  assert.equal(flagged.length, 1, 'still flagged after a save and reopen');
  near(flagged[0].valueChange.from, 200);
  near(flagged[0].measureValue, 150);

  // Acknowledged, saved, reopened: not flagged again.
  assert.equal(acknowledgeValueChange(flagged[0]), true);
  const acknowledged = await save(saved, models);
  models = await reopen(acknowledged);
  doc = openDocument(models);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
  const kept = doc.annotations.find((a) => a.valueChange);
  assert.equal(kept.valueChange.acknowledged, true);
  near(kept.measureValue, 150);

  // A second save changes neither the value nor the record.
  const again = await reopen(await save(acknowledged, models));
  const keptAgain = again.find((a) => a.valueChange);
  assert.equal(keptAgain.measureValue, kept.measureValue);
  const { id: _id, ...filed } = kept.valueChange; // the id is the session's, not the file's
  assert.deepEqual({ ...keptAgain.valueChange }, filed);
  assert.equal(keptAgain.measureText, '150.00 ft²');
});

test('a file whose areas were right is not flagged and its markups are written as an ordinary save writes them', async () => {
  const annotations = () => [
    area('hole', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108),
    area('apart', rect(14, 0, 12, 10), [rect(28, 0, 4, 3)], 132),
    area('island', rect(0, 12, 12, 10), [rect(2, 14, 8, 6), rect(4, 15, 2, 2)], 76),
    area('plain', rect(14, 12, 6, 5), null, 30),
  ];
  const file = await save(await blankPdf(), annotations());

  // Opened with the review, then saved.
  const reviewed = await reopen(file);
  const before = JSON.stringify(reviewed);
  const doc = openDocument(reviewed);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(JSON.stringify(reviewed), before, 'no model changed');
  const afterReview = await annotDicts(await save(file, reviewed));

  // Opened without the review, then saved: the ordinary save.
  const ordinary = await annotDicts(await save(file, await reopen(file)));

  assert.equal(afterReview.length, ordinary.length);
  const timeKeys = new Set(['M', 'CreationDate', 'AP']);
  afterReview.forEach((dict, index) => {
    const other = ordinary[index];
    const keys = (d) => d.keys().map((k) => k.decodeText()).sort();
    assert.deepEqual(keys(dict), keys(other));
    for (const key of dict.keys()) {
      if (timeKeys.has(key.decodeText())) continue;
      assert.equal(dict.get(key).toString(), other.get(key).toString(), key.decodeText());
    }
    assert.equal(dict.get(PDFName.of(VALUE_CHANGE_KEY)), undefined);
  });

  // Two saves: the same stored values.
  const once = await reopen(file);
  const twice = await reopen(await save(await save(file, once), await reopen(file)));
  assert.deepEqual(twice.map((m) => m.measureValue), once.map((m) => m.measureValue));
  assert.deepEqual(twice.map((m) => m.measureText), once.map((m) => m.measureText));
});

test('a key this reader does not know is ignored: the area opens with its value', async () => {
  // What an older version sees in a file saved with a record: one more
  // /OPS_ key on the annotation. The loader asks for the keys it knows by
  // name and passes the rest by.
  const file = await save(await blankPdf(), [area('hole', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108)]);
  const pdf = await PDFDocument.load(file.slice());
  const dict = pdf.context.lookup(pdf.getPage(0).node.Annots().asArray()[0]);
  dict.set(PDFName.of('OPS_FromALaterVersionV9'), PDFString.of('{"anything":true}'));
  const models = await reopen(await pdf.save());
  assert.equal(models.length, 1);
  assert.equal(models[0].type, 'measureArea');
  near(models[0].measureValue, 108);
  assert.equal(models[0].holes.length, 1);
});

// ── Today's rule says so in the file ────────────────────────────────────────

test('an area saved by the rule of today is not taken for an earlier one, whatever scale it is opened at', async () => {
  // Overlapping parts, measured today: 150 ft². Saved, then opened on a
  // sheet with no scale and on one at another scale: the note beside the
  // number says today's rule made it, so no recalculation flags it.
  const file = await save(await blankPdf(), [area('overlap', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 150)]);
  const [dict] = await annotDicts(file);
  assert.equal(dict.get(PDFName.of(AREA_RULE_KEY)).decodeText(), '{"rule":2,"value":150}');
  for (const measureScale of [null, { pixelsPerUnit: 9, unit: 'ft' }, QUARTER_INCH]) {
    const models = await reopen(file);
    const doc = openDocument(models, { measureScale });
    assert.equal(reviewStoredAreas(doc).length, 0);
    recalculateAllMeasurements();
    assert.equal(pendingValueChanges(doc.annotations).length, 0, JSON.stringify(measureScale));
  }
  // An area the earlier rule read the same carries no note at all.
  const plain = await save(await blankPdf(), [area('hole', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108)]);
  assert.equal((await annotDicts(plain))[0].get(PDFName.of(AREA_RULE_KEY)), undefined);
  // A writer that does not know the note and changes the value leaves one
  // that no longer matches: the area is checked again.
  const pdf = await PDFDocument.load(file.slice());
  const edited = pdf.context.lookup(pdf.getPage(0).node.Annots().asArray()[0]);
  edited.set(PDFName.of('OPS_MeasureValue'), PDFNumber.of(200));
  edited.set(PDFName.of('Contents'), PDFHexString.fromText('200.00 ft²'));
  const doc = openDocument(await reopen(await pdf.save()));
  assert.equal(reviewStoredAreas(doc).length, 1);
  near(doc.annotations[0].measureValue, 150);
});

test('an earlier file opened with no scale: unflagged and unchanged, saved as it was, flagged when the scale is set', async () => {
  const old = await asEarlierVersion(await save(await blankPdf(), [area('overlap', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 200)]));
  let models = await reopen(old);
  let doc = openDocument(models, { measureScale: null });
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(doc.annotations[0].measureValue, 200);
  // Saved in that state: the number is still not vouched for.
  const resaved = await save(old, models, { measureScale: null });
  const [dict] = await annotDicts(resaved);
  assert.equal(dict.get(PDFName.of(AREA_RULE_KEY)), undefined);
  near(dict.get(PDFName.of('OPS_MeasureValue')).asNumber(), 200);
  // Reopened, the scale set, everything recalculated: flagged with what it held.
  models = await reopen(resaved);
  doc = openDocument(models, { measureScale: null });
  reviewStoredAreas(doc);
  doc.measureScale = QUARTER_INCH;
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  const flagged = pendingValueChanges(doc.annotations);
  assert.equal(flagged.length, 1);
  near(flagged[0].measureValue, 150);
  near(flagged[0].valueChange.from, 200);
  assert.equal(flagged[0].valueChange.text, '200.00 ft²');
  // And that flag is in the next save.
  const after = await save(resaved, models, { keepDocument: true });
  assert.equal((await annotDicts(after)).filter((d) => d.get(PDFName.of(VALUE_CHANGE_KEY))).length, 1);
});

// ── UserUnit, a crop box and rotated pages ──────────────────────────────────

test('an earlier area is flagged on reopen for every UserUnit and page rotation, and stays put through two saves', async () => {
  for (const userUnit of [0.5, 1, 2]) {
    for (const rotation of [0, 90, 180, 270]) {
      const label = `UserUnit ${userUnit}, rotation ${rotation}`;
      const source = await PDFDocument.create();
      const page = source.addPage([1200, 1600]);
      page.setCropBox(50, 70, 900, 1100);
      page.setRotation(degrees(rotation));
      page.node.set(PDFName.of('UserUnit'), PDFNumber.of(userUnit));
      const outline = rect(0, 0, 10, 10);
      const second = rect(5, 0, 10, 10);
      const old = await asEarlierVersion(await save(await source.save(), [area('overlap', outline, [second], 200)]));
      const models = await reopen(old);
      assert.equal(models.length, 1, label);
      // The outline is where it was drawn, in page-view space.
      models[0].points.forEach((p, i) => {
        assert.ok(Math.abs(p.x - outline[i].x) < 0.02 && Math.abs(p.y - outline[i].y) < 0.02, `${label}: point ${i} ${JSON.stringify(p)}`);
      });
      const doc = openDocument(models);
      assert.equal(reviewStoredAreas(doc).length, 1, `${label}: flagged`);
      const flagged = doc.annotations[0];
      // 180 pt sides read back within 0.02 pt: the area within 4 * 0.02 / 180 of 150.
      assert.ok(Math.abs(flagged.measureValue - 150) <= 150 * 4 * 0.02 / 180, `${label}: ${flagged.measureValue}`);
      near(flagged.valueChange.from, 200, label);
      assert.equal(flagged.valueChange.reason, 'overlap-union');
      // Saved flagged, reopened, saved again: the same value, still flagged, the outline in place.
      const once = await reopen(await save(old, models));
      const twice = await reopen(await save(await save(old, models), once));
      for (const again of [once, twice]) {
        const reread = openDocument(again);
        assert.equal(reviewStoredAreas(reread).length, 0, `${label}: nothing new`);
        assert.equal(pendingValueChanges(reread.annotations).length, 1, `${label}: still flagged`);
        assert.ok(Math.abs(reread.annotations[0].measureValue - flagged.measureValue) <= 1e-9, label);
        again[0].points.forEach((p, i) => {
          assert.ok(Math.abs(p.x - outline[i].x) < 0.02 && Math.abs(p.y - outline[i].y) < 0.02, `${label}: point ${i} after saves`);
        });
      }
    }
  }
});

// ── A scale of its own inside a viewport ────────────────────────────────────

test('earlier areas under a page scale and inside a viewport at another scale are each flagged at their own scale', async () => {
  const FT_48 = { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' };
  const src = await PDFDocument.create();
  src.addPage([1224, 792]);
  const box = (x, y, w, h) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
  const stored = (id, points, holes, value) => ({ ...area(id, points, holes, value) });
  const build = () => {
    const doc = openDocument([], { measureScale: null, filePath: 'C:/vc/input.pdf', pdfDoc: { numPages: 1 },
      undoStack: [], redoStack: [], savedUndoStackLength: 0 });
    applyPageScale(FT_48, [1]);
    // Detail at 1/2" = 1'-0" (36 pt per foot) in the left half of the sheet.
    const region = createScaleRegion({ page: 1, x: 40, y: 40, width: 600, height: 500, scaleString: '1:100', units: 'mm', label: '' });
    doc.annotations.push(region);
    assert.equal(nv.pasViewportToe(region.id, { label: 'Detail', scaleString: '1/2" = 1\'-0"', units: 'ft' }, { isNew: true }).ok, true);
    // Inside the detail: two 5 * 5 ft parts (180 pt) overlapping by half: 37.5 ft², earlier 50.
    doc.annotations.push(stored('in-detail', box(100, 100, 180, 180), [box(190, 100, 180, 180)], 50));
    // Under the page scale (18 pt per foot): two 10 * 10 ft parts: 150 ft², earlier 200.
    doc.annotations.push(stored('on-page', box(700, 100, 180, 180), [box(790, 100, 180, 180)], 200));
    invalidateScaleRegionCache();
    return doc;
  };
  build();
  const old = await asEarlierVersion(await save(await src.save(), null, { keepDocument: true }));

  // Reopened as the loader does: the file's viewports, then the markups.
  const lib = await PDFDocument.load(old.slice());
  const models = (await reopen(old)).filter((m) => m.type === 'measureArea');
  assert.equal(models.length, 2);
  const doc = openDocument(models, { measureScale: null, pdfDoc: { numPages: 1 }, pdfViewports: leesPdfViewports(lib) });
  doc._eigenViewportsGelezen = false;
  nv.neemEigenViewportsOver(doc, leesEigenViewports(lib));
  invalidateScaleRegionCache();
  assert.equal(reviewStoredAreas(doc).length, 2);
  const byFrom = (from) => doc.annotations.find((a) => a.valueChange && Math.abs(a.valueChange.from - from) < 1e-9);
  near(byFrom(50).measureValue, 37.5, 'inside the viewport, at its scale');
  assert.equal(byFrom(50).measureUnit, 'ft²');
  near(byFrom(200).measureValue, 150, 'under the page scale');
  // Had the viewport's area been read at the page scale it would be 150 too: it is not.
  assert.ok(Math.abs(byFrom(50).measureValue - 150) > 100);
});

// ── Shapes whose area the schedules read from their geometry ────────────────

test('a filled area, a polygon and a cloud that an earlier rule measured differently: flagged, saved, reopened, acknowledged', async () => {
  const shape = (type, points, holes) => ({
    id: `${type}-${Math.random()}`, type, page: 1, points, ...(holes ? { holes } : {}),
    color: '#ff0000', strokeColor: '#ff0000', fillColor: '#ffcc00', lineWidth: 1, opacity: 1,
  });
  const drawn = () => [
    shape('filledArea', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)]),
    shape('polygon', [rect(0, 12, 4, 4)[0], rect(0, 12, 4, 4)[2], rect(0, 12, 4, 4)[3], rect(0, 12, 4, 4)[1]]),
    shape('cloudPolyline', rect(20, 12, 10, 10), [rect(25, 12, 10, 10)]),
    shape('filledArea', rect(20, 0, 12, 10), [rect(24, 3, 4, 3)]),
  ];
  const old = await asEarlierVersion(await save(await blankPdf(), drawn()));
  let models = await reopen(old);
  const types = models.map((m) => m.type).sort();
  let doc = openDocument(models);
  const flagged = reviewStoredAreas(doc);
  // Every shape that came back with its rings and that the earlier rule read differently.
  const expected = models.filter((m) => m.id && Array.isArray(m.points) && m.points.length >= 3 && m.type !== 'measureArea');
  assert.ok(expected.length >= 3, `shapes read back: ${types.join(', ')}`);
  const pendingTypes = pendingInDocument(doc).map((a) => a.type).sort();
  assert.ok(pendingTypes.includes('filledArea'), pendingTypes.join(', '));
  assert.ok(pendingTypes.includes('polygon'), pendingTypes.join(', '));
  assert.equal(flagged.length, pendingTypes.length);
  const fill = pendingInDocument(doc).find((a) => a.type === 'filledArea');
  assert.equal(fill.valueChange.text, '200.00 ft²');
  assert.equal(shapeAreaText(fill, doc), '150.00 ft²');
  const count = pendingTypes.length;

  // Saved unacknowledged and reopened: the same shapes are still flagged, nothing new.
  const saved = await save(old, models);
  assert.equal((await annotDicts(saved)).filter((d) => d.get(PDFName.of(VALUE_CHANGE_KEY))).length, count);
  models = await reopen(saved);
  doc = openDocument(models);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.deepEqual(pendingInDocument(doc).map((a) => a.type).sort(), pendingTypes);

  // Acknowledged, saved, reopened: quiet, and quiet after one more save.
  for (const ann of pendingInDocument(doc)) assert.equal(acknowledgeValueChange(ann), true);
  const quiet = await save(saved, models);
  for (const bytes of [quiet, await save(quiet, await reopen(quiet))]) {
    const reread = openDocument(await reopen(bytes));
    assert.equal(reviewStoredAreas(reread).length, 0);
    assert.equal(pendingInDocument(reread).length, 0);
  }

  // The same shapes drawn and saved today are never flagged.
  const today = openDocument(await reopen(await save(await blankPdf(), drawn())));
  assert.equal(reviewStoredAreas(today).length, 0);
});

test('the line about regular polygons, once raised, is kept in the file until acknowledged, then gone', async () => {
  // A regular polygon is kept as its box only in the session it is drawn
  // in: it is written as its vertices and read back with them, and a
  // polygon with vertices was always scheduled as the polygon. So the line
  // is raised for box polygons a document holds when it is reviewed.
  const polygon = (id, x, sides) => ({
    id, type: 'polygon', page: 1, x, y: 100, width: 180, height: 180, sides,
    color: '#ff0000', strokeColor: '#ff0000', fillColor: '#ffcc00', lineWidth: 1, opacity: 1,
  });
  const drawn = [polygon('hex', 100, 6), polygon('tri', 400, 3)];
  let doc = openDocument(drawn);
  assert.equal(reviewStoredAreas(doc).length, 2);
  assert.equal(pendingInDocument(doc).length, 0, 'not counted as flagged markups');
  assert.equal(pendingDocumentLine(doc).length, 2);
  assert.ok(doc.annotations.every((a) => a.valueChange.reason === 'polygon-bounding-box'));

  // Saved before it is acknowledged: the line is there again on reopen.
  const saved = await save(await blankPdf(), null, { keepDocument: true });
  assert.equal((await annotDicts(saved)).filter((d) => d.get(PDFName.of(VALUE_CHANGE_KEY))).length, 2);
  let models = await reopen(saved);
  // Read back with their vertices, as every version reads them.
  assert.ok(models.every((m) => m.type === 'polygon' && m.points.length === m.sides));
  doc = openDocument(models);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingDocumentLine(doc).length, 2);
  assert.equal(pendingInDocument(doc).length, 0);

  // Acknowledged once, saved: not shown again, also after another save.
  assert.equal(await acknowledgeDocumentLine(doc), 2);
  const quiet = await save(saved, models, { keepDocument: true });
  for (const bytes of [quiet, await save(quiet, await reopen(quiet))]) {
    const reread = openDocument(await reopen(bytes));
    assert.equal(reviewStoredAreas(reread).length, 0);
    assert.equal(pendingDocumentLine(reread).length, 0);
  }
  // A file of regular polygons from an earlier version raises nothing: its
  // schedule read the vertices then and reads them now.
  const earlier = openDocument(await reopen(await asEarlierVersion(await save(await blankPdf(), [polygon('old', 100, 5)]))));
  assert.equal(reviewStoredAreas(earlier).length, 0);
  assert.equal(pendingDocumentLine(earlier).length, 0);
  assert.equal((await annotDicts(await save(await blankPdf(), [polygon('new', 100, 5)])))[0].get(PDFName.of(AREA_RULE_KEY)), undefined);
});
