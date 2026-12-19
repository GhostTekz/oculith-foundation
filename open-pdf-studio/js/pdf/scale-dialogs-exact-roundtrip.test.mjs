// A scale calibrated by typing a real length is kept exactly through
// save, reopen and a second save: real PDF bytes through the real saver,
// reopened with the real readers, measured with the app's scale chain.
//
// Tolerance as in annotations/scale-dialogs-exact.test.mjs: whole page
// points and exact typed lengths leave float rounding only, 4e-15 relative
// for a length and 8e-15 for an area. The stored scale itself must come
// back as the same text, so the reading after reopen is the reading before.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { leesPdfViewports } = await import('./pdf-viewports.js');
const { leesEigenViewports } = await import('./viewports-vp.js');
const { calculateArea, calculateDistance } = await import('../annotations/measurement.js');
const { createScaleRegion, invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { chosenScaleString, measuredScaleChoice } = await import('../annotations/scale-from-measurement.js');
const { initialViewportForm, viewportValuesFromForm } = await import('../annotations/viewport-scale-form.js');
const nv = await import('../annotations/named-viewports.js');

const LENGTH_TOL = 4e-15;
const AREA_TOL = 8e-15;
const reads = (actual, expected, rel, msg) =>
  assert.ok(Math.abs(actual - expected) <= rel * Math.abs(expected), `${msg}: ${actual} is not ${expected} within ${rel} relative`);

function openDocument(extra = {}) {
  state.documents = [{ id: `scale-exact-rt-${Math.random()}`, filePath: 'C:/vp/input.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, scale: 1, viewMode: 'single', annotations: [], measureScale: null,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  state.currentTool = 'select';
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
  assert.equal(await savePDF('C:/vp/output.pdf', { zonderHandtekeningVraag: true }), true);
  assert.ok(saved, 'the saver wrote PDF bytes');
  return saved;
}

/** Reopen as the loader does: PDF viewports, then the app's own viewports into the model. */
async function reopen(bytes) {
  const lib = await PDFDocument.load(bytes);
  const doc = openDocument({ pdfViewports: leesPdfViewports(lib) });
  doc._eigenViewportsGelezen = false;
  nv.neemEigenViewportsOver(doc, leesEigenViewports(lib));
  invalidateScaleRegionCache();
  return doc;
}

async function blankPage() {
  const src = await PDFDocument.create();
  src.addPage([1224, 792]);
  return src.save();
}

const viewportOf = (doc) => doc.annotations.find((a) => a.type === 'scaleRegion');

// Legs 144 and 108 points, hypotenuse 180, 7776 square points.
const A = { x: 100, y: 100 };
const B = { x: 244, y: 100 };
const C = { x: 244, y: 208 };
function assertTriangle([ab, bc, ca, area], unit, msg) {
  const side = (p, q) => calculateDistance(p.x, p.y, q.x, q.y, 1);
  assert.equal(side(A, B).unit, unit, `${msg}: unit`);
  reads(side(A, B).value, ab, LENGTH_TOL, `${msg}: 144 pt side`);
  reads(side(B, C).value, bc, LENGTH_TOL, `${msg}: 108 pt side`);
  reads(side(C, A).value, ca, LENGTH_TOL, `${msg}: 180 pt side`);
  reads(calculateArea([A, B, C], [], 1).value, area, AREA_TOL, `${msg}: area`);
}

test('Real length: 72 pt calibrated as 2500 mm reads 2500 mm after save, reopen and a second save', async () => {
  const doc = openDocument();
  const ann = createScaleRegion({ page: 1, x: 50, y: 50, width: 500, height: 400, scaleString: '1:100', units: 'mm', label: 'Plan' });
  doc.annotations.push(ann);
  // What Real length's Apply stores on the viewport.
  ann.scaleString = chosenScaleString(measuredScaleChoice(72, 2500, 'mm'), false);
  ann.units = 'mm';
  invalidateScaleRegionCache();
  const stored = ann.scaleString;
  assert.equal(stored, '1:98.4251968503937');
  reads(calculateDistance(100, 100, 172, 100, 1).value, 2500, LENGTH_TOL, 'before saving');

  const first = await save(await blankPage());
  const once = await reopen(first);
  assert.equal(viewportOf(once).scaleString, stored, 'the ratio after the first save');
  assert.equal(viewportOf(once).units, 'mm');
  reads(calculateDistance(100, 100, 172, 100, 1).value, 2500, LENGTH_TOL, 'after reopen');

  const second = await save(first);
  const twice = await reopen(second);
  assert.equal(viewportOf(twice).scaleString, stored, 'the ratio after the second save');
  reads(calculateDistance(100, 100, 172, 100, 1).value, 2500, LENGTH_TOL, 'after the second save');
  assert.equal(twice.annotations.filter((a) => a.type === 'scaleRegion').length, 1, 'no duplicate viewport');
});

test('the triangle calibrated by typing 8 ft keeps 8 / 6 / 10 ft and 24 ft2 through two saves and a rename', async () => {
  const doc = openDocument();
  const ann = createScaleRegion({ page: 1, x: 50, y: 50, width: 500, height: 400, scaleString: '1:100', units: 'mm', label: 'Plan' });
  doc.annotations.push(ann);
  invalidateScaleRegionCache();
  // Apply Scale to Viewport, Calibrate: the 144 pt side, typed as 8 ft.
  const picked = initialViewportForm({ initial: { label: 'Plan', form: initialViewportForm({}, ann, null) }, pickedPoints: 144 }, ann, null);
  const values = viewportValuesFromForm({ ...picked, realText: '8', realUnit: 'ft' }, 'Plan', null, { decimal: '.' });
  assert.equal(nv.pasViewportToe(ann.id, values).ok, true);
  assertTriangle([8, 6, 10, 24], 'ft', 'calibrated');
  const stored = ann.scaleString;

  const first = await save(await blankPage());
  const once = await reopen(first);
  assert.equal(viewportOf(once).scaleString, stored);
  assertTriangle([8, 6, 10, 24], 'ft', 'after reopen');

  // Open the dialog on the reopened viewport, change only the name, Apply.
  const vp = viewportOf(once);
  const opened = { region: JSON.parse(JSON.stringify(vp)), form: initialViewportForm({}, vp, null) };
  const renamed = viewportValuesFromForm(opened.form, 'Level 1', opened, { decimal: '.' });
  assert.equal(nv.pasViewportToe(vp.id, renamed).ok, true);
  assert.equal(vp.scaleString, stored, 'the rename left the ratio');

  const second = await save(first);
  const twice = await reopen(second);
  assert.equal(viewportOf(twice).scaleString, stored);
  assert.equal(viewportOf(twice).label, 'Level 1');
  assertTriangle([8, 6, 10, 24], 'ft', 'after the second save');
});

test('a ratio with every digit a number can hold comes back as the same text', async () => {
  const doc = openDocument();
  // 143.7 pt typed as 8 ft: no short decimal.
  const scaleString = chosenScaleString(measuredScaleChoice(143.7, 8, 'ft'), false);
  doc.annotations.push(createScaleRegion({ page: 1, x: 50, y: 50, width: 500, height: 400, scaleString, units: 'ft', label: 'Plan' }));
  invalidateScaleRegionCache();
  const before = calculateDistance(100, 100, 243.7, 100, 1).value;
  reads(before, 8, LENGTH_TOL, 'before saving');
  const first = await save(await blankPage());
  const second = await save(first);
  const twice = await reopen(second);
  assert.equal(viewportOf(twice).scaleString, scaleString);
  assert.equal(calculateDistance(100, 100, 243.7, 100, 1).value, before, 'the same reading, bit for bit');
});
