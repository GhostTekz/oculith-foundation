// A two-point calibration keeps how it was made, and every check against a
// second known dimension, in the page scale and in the saved PDF; the
// /Measure dictionary is the same as without the record, and a check never
// changes the scale.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDocument, PDFName } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { leesPdfViewports } = await import('./pdf-viewports.js');
const { paginaSchaal } = await import('../annotations/schaal-op-punt.js');
const { applyPageScale, recordCalibrationCheck } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { initialSetScaleForm, setScaleCommit } = await import('../annotations/set-scale-form.js');
const {
  CALIBRATION_KEY, calibrationFromJson, calibrationRecord, calibrationSummaryText, calibrationToJson,
  checkRecord, disagreementText, scaleWithCheck, validCalibration,
} = await import('../annotations/calibration-record.js');
const undoManager = await import('../core/undo-manager.js');

// A picked distance of 300 pt (4.1667 in on paper) typed as 16'-8" (16.6667 ft): 1:48.
const PICKED = [{ x: 100.25, y: 200.5 }, { x: 400.25, y: 200.5 }];
const AT = '2026-12-04T09:30:00.000Z';

function openDocument(extra = {}) {
  state.documents = [{ id: `calibration-${Math.random()}`, filePath: '/drawings/input.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations: [], measureScale: null,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, selectedAnnotations: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function save(bytes) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  assert.equal(await savePDF('/drawings/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

const ownVp = (lib) => {
  const arr = lib.getPages()[0].node.lookup(PDFName.of('VP'));
  if (!(arr instanceof PDFArray)) return null;
  return Array.from({ length: arr.size() }, (_, i) => arr.lookup(i))
    .find(d => d.lookup(PDFName.of('OPS_PageScale'))?.asBoolean?.() === true) || null;
};

function calibratedCommit({ realText = `16'-8"`, at = AT, operator = 'Site Engineer' } = {}) {
  const form = initialSetScaleForm({ referencePixelLength: 300, referencePoints: PICKED }, null, [], { system: 'imperial' });
  form.realText = realText;
  return setScaleCommit(form, { pageNum: 1, pageCount: 1, operator, at });
}

test('Set Scale from a pick records the method, points, length, units, operator and time', () => {
  const result = calibratedCommit();
  assert.ok(result.scaleData, JSON.stringify(result));
  const cal = result.scaleData.calibration;
  assert.equal(cal.method, 'two-point');
  assert.deepEqual(cal.points, PICKED);
  assert.equal(cal.pickedPt, 300);
  assert.equal(cal.paperUnit, 'in');
  assert.ok(Math.abs(cal.paperValue - 300 / 72) < 1e-15, 'the exact picked length, not the 4-decimal field');
  assert.ok(Math.abs(cal.known - 50 / 3) < 1e-12);
  assert.equal(cal.unit, 'ft');
  assert.equal(cal.by, 'Site Engineer');
  assert.equal(cal.at, AT);
  // 300 pt for 16.6667 ft: exactly 18 pt per foot (1:48), not the rounded 4.1667 in.
  assert.ok(Math.abs(result.scaleData.pixelsPerUnit - 18) < 1e-12, String(result.scaleData.pixelsPerUnit));
  assert.equal(result.scaleData.method, 'reference');
});

test('an edited paper length uses the typed value; a ratio scale has no record', () => {
  const form = initialSetScaleForm({ referencePixelLength: 300, referencePoints: PICKED }, null, [], { system: 'imperial' });
  form.realText = '16';
  form.paperText = '4';
  const typed = setScaleCommit(form, { pageNum: 1, pageCount: 1, operator: 'A', at: AT });
  assert.equal(typed.scaleData.calibration.paperValue, 4);
  assert.ok(Math.abs(typed.scaleData.pixelsPerUnit - 18) < 1e-12);
  const plain = setScaleCommit(initialSetScaleForm({}, null, [], { system: 'metric' }), { pageNum: 1, pageCount: 1 });
  assert.equal(plain.scaleData.calibration, undefined);
});

test('a short reference no longer loses more than 0.01 % to the rounded paper field', () => {
  // 7.3 pt picked (0.10139 in); the field shows 0.1014 in: 0.01 % off on its own.
  const form = initialSetScaleForm({ referencePixelLength: 7.3, referencePoints: [{ x: 0, y: 0 }, { x: 7.3, y: 0 }] }, null, [], { system: 'imperial' });
  form.realText = '1';
  const { scaleData } = setScaleCommit(form, { pageNum: 1, pageCount: 1 });
  assert.ok(Math.abs(scaleData.pixelsPerUnit - 7.3) < 1e-12, String(scaleData.pixelsPerUnit));
});

test('a check gives the disagreement in per cent and as a length, and never adjusts the scale', () => {
  const scale = { pixelsPerUnit: 18, unit: 'ft' };
  // 181 pt is 10.0556 ft at 18 pt/ft; the known dimension is 10 ft.
  const check = checkRecord({ points: [{ x: 0, y: 0 }, { x: 181, y: 0 }], pickedPt: 181, scale, known: 10, unit: 'ft', by: 'B', at: AT });
  assert.ok(Math.abs(check.measured - 181 / 18) < 1e-12);
  assert.ok(Math.abs(check.errorPct - 5 / 9) < 1e-9, String(check.errorPct));
  assert.ok(Math.abs(check.difference - 1 / 18) < 1e-12);
  assert.equal(disagreementText(check), '+0.56 % (+0.055556 ft)');
  // In another unit: 3048 mm known, the scale says 10.0556 ft.
  const mm = checkRecord({ points: check.points, pickedPt: 181, scale, known: 3048, unit: 'mm' });
  assert.ok(Math.abs(mm.difference - (181 / 18 * 304.8 - 3048)) < 1e-9);
  assert.equal(checkRecord({ points: check.points, pickedPt: 181, scale, known: 0, unit: 'ft' }), null);

  const { scaleData } = calibratedCommit();
  const checked = scaleWithCheck(scaleData, check);
  assert.equal(checked.pixelsPerUnit, scaleData.pixelsPerUnit, 'a check never changes the scale');
  assert.equal(checked.calibration.checks.length, 1);
  assert.equal(scaleData.calibration.checks, undefined, 'the earlier scale object is not changed');
  assert.match(calibrationSummaryText(checked.calibration), /^Calibrated on two points: 16\.667 ft, by Site Engineer, 2026-12-04\. Last check: \+0\.56 %/u);
  assert.equal(scaleWithCheck({ pixelsPerUnit: 18, unit: 'ft' }, check), null, 'no record, nothing to keep it with');
});

test('records are sanitised when read', () => {
  const { scaleData } = calibratedCommit();
  const json = calibrationToJson(scaleData.calibration);
  assert.deepEqual(calibrationFromJson(json), validCalibration(scaleData.calibration));
  assert.equal(calibrationFromJson('{"v":2}'), null);
  assert.equal(calibrationFromJson('not json'), null);
  assert.equal(validCalibration({ ...scaleData.calibration, points: [{ x: 1, y: NaN }, { x: 2, y: 2 }] }), null);
  const long = validCalibration({ ...scaleData.calibration, by: 'x'.repeat(5000) });
  assert.equal(long.by.length, 200);
  assert.equal(calibrationRecord({ points: PICKED, pickedPt: 300, paperValue: 1, paperUnit: 'in', known: 1, unit: 'yd' }), null);
});

test('the record survives save and reopen beside an identical /Measure dictionary', async () => {
  const src = await PDFDocument.create();
  src.addPage([1224, 792]);
  const bytes = await src.save();
  // Without a record: the viewport as before, no new key.
  openDocument();
  const { scaleData } = calibratedCommit();
  const { calibration, ...plainScale } = scaleData;
  applyPageScale(plainScale, [1]);
  const plainLib = await PDFDocument.load(await save(bytes));
  const plainVp = ownVp(plainLib);
  assert.equal(plainVp.get(PDFName.of(CALIBRATION_KEY)), undefined, 'no record, no key');

  // With a record and a check.
  const doc = openDocument();
  applyPageScale(scaleData, [1]);
  const check = checkRecord({ points: [{ x: 10, y: 10 }, { x: 10, y: 190 }], pickedPt: 180, scale: scaleData,
    known: 10, unit: 'ft', by: 'Checker', at: AT });
  const ppuBefore = doc.pageScales[1].pixelsPerUnit;
  assert.equal(recordCalibrationCheck(1, check), true);
  assert.equal(doc.pageScales[1].pixelsPerUnit, ppuBefore);
  assert.equal(doc.pageScales[1].calibration.checks.length, 1);
  const lib = await PDFDocument.load(await save(bytes));
  const vp = ownVp(lib);
  assert.ok(vp.get(PDFName.of(CALIBRATION_KEY)), 'the record is written');
  // The /Measure dictionary is byte for byte the one written without the record.
  const measureText = (d) => d.lookup(PDFName.of('Measure')).toString();
  assert.equal(measureText(vp), measureText(plainVp));

  const reopened = { annotations: [], pdfViewports: leesPdfViewports(lib), measureScale: null };
  const back = paginaSchaal(reopened, 1);
  assert.deepEqual(back.calibration, validCalibration(doc.pageScales[1].calibration));
  // /Measure /X /C is written to 10 significant digits (as before this record).
  assert.ok(Math.abs(back.pixelsPerUnit - ppuBefore) < 1e-9 * ppuBefore);
  const plainBack = paginaSchaal({ annotations: [], pdfViewports: leesPdfViewports(plainLib), measureScale: null }, 1);
  assert.equal(plainBack.calibration, undefined);
  const { calibration: _c, ...backWithout } = back;
  assert.deepEqual(backWithout, plainBack, 'apart from the record, the scale reads back identically');

  // A check on the reopened scale (no own page-scale key yet) is kept too.
  openDocument({ pdfViewports: reopened.pdfViewports });
  assert.equal(recordCalibrationCheck(1, check), true);
  assert.equal(state.documents[0].pageScales[1].calibration.checks.length, 2);
});

test('keeping a check is one undo step', async () => {
  const doc = openDocument();
  const { scaleData } = calibratedCommit();
  applyPageScale(scaleData, [1]);
  const check = checkRecord({ points: PICKED, pickedPt: 300, scale: scaleData, known: 16.6, unit: 'ft', at: AT });
  assert.equal(recordCalibrationCheck(1, check), true);
  assert.equal(doc.pageScales[1].calibration.checks.length, 1);
  await undoManager.undo();
  assert.equal(doc.pageScales[1].calibration.checks, undefined);
  await undoManager.redo();
  assert.equal(doc.pageScales[1].calibration.checks.length, 1);
});
