// Exact entry of measured points (measured-points.js, the Properties pane on
// a tablet): a typed coordinate is stored exactly, the measurement follows,
// and a save and reopen gives the same point and the same shown value.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('./factory.js');
const { savePDF } = await import('../pdf/saver.js');
const { convertPdfAnnotation } = await import('../pdf/loader/annotation-converter.js');
const { extractAnnotationColors } = await import('../pdf/loader/color-extraction.js');
const { recalculateAllMeasurements, measurementScaleOf } = await import('./measurement.js');
const { invalidateScaleRegionCache, pixelsPerUnitFor } = await import('./scale-region.js');
const { refreshMeasuredValue } = await import('./transforms.js');
const {
  hasMeasuredPoints, measuredPoints, placeMeasuredPoint, coordPrecision, coordStep, formatCoord, parseCoord, toCoord, fromCoord,
} = await import('./measured-points.js');

// 1:100 in metres, shown to the millimetre.
const METRIC = { pixelsPerUnit: pixelsPerUnitFor('1:100', 'm'), unit: 'm', method: 'ratio', scaleRatio: '1:100', precision: 3 };

function openDocument(annotations = [], pageScales = { 1: { ...METRIC } }) {
  state.documents = [{ id: `points-${Math.random()}`, filePath: '/drawings/input.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, annotations, measureScale: null, pageScales, pageRotations: {},
    _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureDisplayUnit = 'auto';
  state.preferences.measureDualUnits = false;
  invalidateScaleRegionCache();
  return state.documents[0];
}

async function save(bytes, doc) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_path, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_path, data) => { saved = data; return true; },
  } };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('/drawings/output.pdf', { zonderHandtekeningVraag: true }), true);
  return saved;
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m && m.type?.startsWith('measure')) models.push(m);
    }
    return models;
  } finally {
    await task.destroy();
  }
}

// The coordinate scale the pane uses for a measurement (TabletPropertiesPane coordScale).
function scaleOf(a) {
  const sc = measurementScaleOf(a).scale;
  return { k: sc.pixelsPerUnit, unit: sc.unit, precision: coordPrecision(sc.unit, sc.precision, a.measurePrecision) };
}

// What typing `text` into point i's `axis` field does (TabletPropertiesPane commit).
function enter(a, i, axis, text, origin = { x: 0, y: 0 }) {
  const sc = scaleOf(a);
  const v = parseCoord(text, sc.unit);
  assert.notEqual(v, null, `"${text}" reads as a number`);
  const p = measuredPoints(a)[i];
  const next = { ...p, [axis]: fromCoord(v, origin[axis], sc.k) };
  assert.equal(placeMeasuredPoint(a, i, next.x, next.y), true);
  refreshMeasuredValue(a);
  return v;
}

const shownOf = (a, i, origin = { x: 0, y: 0 }) => {
  const sc = scaleOf(a);
  const c = toCoord(measuredPoints(a)[i], origin, sc.k);
  return [formatCoord(c.x, sc.unit, sc.precision), formatCoord(c.y, sc.unit, sc.precision)];
};

test('typing and reading coordinates: decimals, comma, minus, feet-inches', () => {
  assert.equal(parseCoord('12.345', 'm'), 12.345);
  assert.equal(parseCoord('12,345', 'm'), 12.345);
  assert.equal(parseCoord('−3.5 m', 'm'), -3.5);
  assert.equal(parseCoord('0', 'mm'), 0);
  assert.equal(parseCoord('abc', 'm'), null);
  assert.equal(parseCoord("10'-6 1/2\"", 'ft'), 10 + 6.5 / 12);
  assert.equal(parseCoord("-2'", 'ft'), -2);
  assert.equal(formatCoord(12.345, 'm', 3), '12.345');
  assert.equal(formatCoord(-0.0001, 'm', 2), '0.00');
  assert.equal(formatCoord(10 + 6.5 / 12, 'ft', 'fi16'), "10'-6 1/2\"");
  // Steps: one shown unit of the precision.
  assert.equal(coordStep('m', 3), 0.001);
  assert.equal(coordStep('mm', 0), 1);
  assert.equal(coordStep('ft', 'fi16'), 1 / 192);
  assert.equal(coordStep('in', 'f8'), 1 / 8);
  // Precision: the scale's, else imperial feet-inches, else the measurement's, else the unit's.
  assert.equal(coordPrecision('m', 3, 2), 3);
  assert.equal(coordPrecision('ft', undefined, 2), 'fi16');
  assert.equal(coordPrecision('mm', undefined, undefined), 0);
  assert.equal(coordPrecision('pt', undefined, undefined), 2);
});

test('a Length: the measured points (leaders) move; the dimension line keeps its offset', () => {
  const a = createAnnotation({ type: 'measureDistance', page: 1, startX: 100, startY: 282, endX: 400, endY: 282,
    leaderStartX: 100, leaderStartY: 300, leaderEndX: 400, leaderEndY: 300 });
  openDocument([a]);
  recalculateAllMeasurements();
  assert.equal(hasMeasuredPoints(a), true);
  assert.deepEqual(measuredPoints(a), [{ x: 100, y: 300 }, { x: 400, y: 300 }]);
  assert.equal(placeMeasuredPoint(a, 1, 400, 500), true);
  // Vertical now: the dimension line runs 18 pt beside it, on the same side.
  assert.deepEqual([a.leaderEndX, a.leaderEndY], [400, 500]);
  const off = Math.hypot(a.startX - a.leaderStartX, a.startY - a.leaderStartY);
  assert.ok(Math.abs(off - 18) < 1e-9);
  assert.ok(Math.abs(Math.hypot(a.endX - a.startX, a.endY - a.startY) - Math.hypot(300, 200)) < 1e-9);
  // Without leaders, the dimension line's ends are the measured points.
  const b = createAnnotation({ type: 'measureDistance', page: 1, startX: 10, startY: 20, endX: 30, endY: 40 });
  delete b.leaderStartX; delete b.leaderStartY; delete b.leaderEndX; delete b.leaderEndY;
  assert.equal(placeMeasuredPoint(b, 0, 11.5, 21.25), true);
  assert.deepEqual([b.startX, b.startY], [11.5, 21.25]);
});

test('an entered coordinate is stored exactly, and a save and reopen keeps it', async () => {
  const len = createAnnotation({ type: 'measureDistance', page: 1, startX: 101.123456789, startY: 182.98765, endX: 433.31415, endY: 182.98765,
    leaderStartX: 101.123456789, leaderStartY: 200.98765, leaderEndX: 433.31415, leaderEndY: 200.98765 });
  const area = createAnnotation({ type: 'measureArea', page: 1,
    points: [{ x: 120.111111, y: 480.222222 }, { x: 333.333333, y: 470.777777 }, { x: 350.123123, y: 640.456456 }, { x: 140.987987, y: 655.555555 }] });
  const poly = createAnnotation({ type: 'measurePerimeter', page: 1, points: [{ x: 60.54321, y: 700.01234 }, { x: 260.98765, y: 710.33333 }] });
  const doc = openDocument([len, area, poly]);
  recalculateAllMeasurements();
  const k = METRIC.pixelsPerUnit;

  // Length, point 2: x = 12.345 m from the page's top left.
  enter(len, 1, 'x', '12.345');
  assert.equal(len.leaderEndX, 12.345 * k, 'stored as origin + value x points-per-unit, not rounded');
  assert.deepEqual(shownOf(len, 1)[0], '12.345');
  // Relative to point 1: point 2's y 2.5 m below it.
  const p1 = measuredPoints(len)[0];
  enter(len, 1, 'y', '2.5', p1);
  assert.equal(len.leaderEndY, p1.y + 2.5 * k);
  assert.deepEqual(shownOf(len, 1, p1), [formatCoord((len.leaderEndX - p1.x) / k, 'm', 3), '2.500']);
  // The measurement follows the points.
  const expected = Math.hypot(len.leaderEndX - len.leaderStartX, len.leaderEndY - len.leaderStartY) / k;
  assert.ok(Math.abs(len.measureValue - expected) < 1e-12);

  // Area, point 3; polylength, point 1, a negative-free value with a comma.
  enter(area, 2, 'x', '11.111');
  enter(area, 2, 'y', '22.222');
  assert.deepEqual([area.points[2].x, area.points[2].y], [11.111 * k, 22.222 * k]);
  enter(poly, 0, 'x', '1,999');
  assert.equal(poly.points[0].x, 1.999 * k);

  const shownBefore = [shownOf(len, 0), shownOf(len, 1), ...[0, 1, 2, 3].map((i) => shownOf(area, i)), shownOf(poly, 0)];
  const valuesBefore = [len.measureValue, area.measureValue, poly.measureValue];
  const pointsBefore = [measuredPoints(len), measuredPoints(area), measuredPoints(poly)];

  const source = await PDFDocument.create();
  source.addPage([842, 1191]);
  const bytes = await save(await source.save(), doc);
  const back = await reopen(bytes);
  const byType = (t) => back.find((m) => m.type === t);
  const rl = byType('measureDistance'), ra = byType('measureArea'), rp = byType('measurePerimeter');
  assert.ok(rl && ra && rp, 'all three reopen');
  openDocument([rl, ra, rp]);
  recalculateAllMeasurements();
  // Same points (the file keeps 6 decimals of a point), same shown coordinates, same values.
  let worst = 0;
  [measuredPoints(rl), measuredPoints(ra), measuredPoints(rp)].forEach((pts, j) => {
    assert.equal(pts.length, pointsBefore[j].length);
    pts.forEach((p, i) => { worst = Math.max(worst, Math.abs(p.x - pointsBefore[j][i].x), Math.abs(p.y - pointsBefore[j][i].y)); });
  });
  assert.ok(worst <= 1e-6, `reopened points within 1e-6 pt (${worst})`);
  const shownAfter = [shownOf(rl, 0), shownOf(rl, 1), ...[0, 1, 2, 3].map((i) => shownOf(ra, i)), shownOf(rp, 0)];
  assert.deepEqual(shownAfter, shownBefore);
  [rl.measureValue, ra.measureValue, rp.measureValue].forEach((v, i) => {
    assert.ok(Math.abs(v - valuesBefore[i]) <= 1e-6 * Math.max(1, Math.abs(valuesBefore[i])), `value ${i}: ${v} vs ${valuesBefore[i]}`);
  });
  console.log(`[measured points] save and reopen: worst point displacement ${worst.toExponential(2)} pt`);
});

test('runs are not entered here; a markup without two points has none', () => {
  assert.equal(hasMeasuredPoints(createAnnotation({ type: 'measurePerimeter', page: 1, measureKind: 'raceway', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] })), false);
  assert.equal(hasMeasuredPoints({ type: 'box', x: 0, y: 0, width: 5, height: 5 }), false);
  assert.equal(hasMeasuredPoints({ type: 'measureArea', points: [{ x: 1, y: 1 }] }), false);
});
