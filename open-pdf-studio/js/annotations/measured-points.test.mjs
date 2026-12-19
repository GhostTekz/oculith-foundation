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
  // A decimal comma is read. Three digits behind it are a thousands group
  // where the region's mark is a point: refused there, never read as 12.345.
  assert.equal(parseCoord('12,345', 'm', { decimal: ',' }), 12.345);
  assert.equal(parseCoord('12,345', 'm', { decimal: 'either' }), 12.345);
  assert.equal(parseCoord('12,345', 'm', { decimal: '.' }), null);
  assert.equal(parseCoord('12,34', 'm', { decimal: '.' }), 12.34);
  assert.equal(parseCoord('0,125', 'm', { decimal: '.' }), 0.125, 'no thousands group follows a lone 0');
  assert.equal(parseCoord('1,234', 'ft', { decimal: '.' }), null, 'not 1.234 ft');
  assert.equal(parseCoord('1,234 ft', 'in', { decimal: '.' }), null, 'not 14.808 in');
  assert.equal(parseCoord('1.234', 'm', { decimal: ',' }), null, 'the same group where the mark is a comma');
  assert.equal(parseCoord('−3.5 m', 'm'), -3.5);
  assert.equal(parseCoord('0', 'mm'), 0);
  assert.equal(parseCoord('abc', 'm'), null);
  assert.equal(parseCoord("10'-6 1/2\"", 'ft'), 10 + 6.5 / 12);
  assert.equal(parseCoord("-2'", 'ft'), -2);
  // A length with another unit is converted, never taken as the field's unit.
  assert.equal(parseCoord('6 in', 'ft'), 0.5, 'not 6 ft');
  assert.equal(parseCoord('10 ft', 'in'), 120, 'not 10 in');
  assert.equal(parseCoord('150 cm', 'm'), 1.5, 'not 150 m');
  assert.equal(parseCoord('2 m', 'mm'), 2000, 'not 2 mm');
  assert.equal(parseCoord('-254 mm', 'in'), -10);
  assert.equal(parseCoord('3 pt', 'mm'), null, 'page points are no length of the drawing');
  assert.equal(parseCoord('3 mm', 'pt'), null);
  assert.equal(parseCoord('3 pt', 'pt'), 3);
  assert.equal(parseCoord('12 6', 'ft'), 12.5, 'the two bare numbers of a field in feet');
  assert.equal(parseCoord('12 6', 'm'), null);
  assert.equal(parseCoord("12' 6\" 3", 'ft'), null);
  // The sign belongs to the whole length; a second one is no number.
  assert.equal(parseCoord('-6"', 'in'), -6);
  assert.equal(parseCoord("-1' 6\"", 'ft'), -1.5);
  assert.equal(parseCoord('--6"', 'in'), null);
  assert.equal(parseCoord('- -6', 'in'), null);
  assert.equal(parseCoord("0'", 'ft'), 0);
  assert.ok(Object.is(parseCoord('-0', 'mm'), 0), 'no negative zero');
  // Decimal feet are the typed decimal, and a number written with a space is no feet and inches.
  assert.equal(parseCoord("0.10'", 'ft'), 0.1);
  assert.equal(parseCoord('1 000', 'ft'), null, 'not 1 ft');
  assert.equal(parseCoord('1\u202f000', 'ft'), null);
  assert.equal(parseCoord('12 006', 'ft'), null, 'not 12.5 ft');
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
  // (1,9995: four digits behind the comma cannot be a thousands group in any region.)
  enter(poly, 0, 'x', '1,9995');
  assert.equal(poly.points[0].x, 1.9995 * k);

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

test('a markup without two points has none; a box has none', () => {
  assert.equal(hasMeasuredPoints({ type: 'box', x: 0, y: 0, width: 5, height: 5 }), false);
  assert.equal(hasMeasuredPoints({ type: 'measureArea', points: [{ x: 1, y: 1 }] }), false);
  assert.equal(hasMeasuredPoints({ type: 'measurePerimeter', measureKind: 'raceway', points: [{ x: 1, y: 1 }] }), false);
});

// ── Runs (conduit, tray, pipe): their points listed and entered ──

const { createRacewayAnnotation } = await import('../tools/raceway/raceway-creator.js');
const { racewayGeometry } = await import('./raceway.js');
const { coordScale, enterMeasuredPoint, moveMeasuredPoint, steppedCoord } = await import('./measured-points-entry.js');
const undo = await import('../core/undo-manager.js');

// 1/4" = 1'-0": 18 points to the foot.
const QUARTER_INCH = { pixelsPerUnit: 18, unit: 'ft', method: 'ratio', scaleRatio: '1:48' };

function openRuns(annotations) {
  const doc = openDocument(annotations, { 1: { ...QUARTER_INCH } });
  Object.assign(doc, { undoStack: [], redoStack: [], savedUndoStackLength: 0, selectedAnnotations: [], selectedAnnotation: null,
    viewMode: 'single', scale: 1, modified: false });
  recalculateAllMeasurements();
  return doc;
}

// A 3/4" EMT run of four points with values no rounding would keep: east,
// a pull box on its second point, south, an elbow, east again. And a
// straight basket tray of 15 ft.
const conduitRun = () => createRacewayAnnotation([{ x: 60.123456789, y: 60.5 }, { x: 420.3333333333333, y: 60.5 },
  { x: 420.3333333333333, y: 240.1 + 0.2 }, { x: 600.5, y: 240.1 + 0.2 }],
  { kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4', marks: { 1: 'pull' } }, 1);
const trayRun = () => createRacewayAnnotation([{ x: 60, y: 540 }, { x: 330, y: 540 }], { kind: 'tray', trayStyle: 'basket', widthIn: 12, railIn: 2 }, 1);

test('a run lists its points exactly as stored, and listing them changes nothing', () => {
  const run = conduitRun();
  const tray = trayRun();
  const doc = openRuns([run, tray]);
  assert.equal(hasMeasuredPoints(run), true);
  assert.equal(hasMeasuredPoints(tray), true);
  const stored = JSON.stringify(doc.annotations);
  const listed = measuredPoints(run);
  assert.equal(listed.length, 4);
  listed.forEach((p, i) => {
    assert.ok(Object.is(p.x, run.points[i].x) && Object.is(p.y, run.points[i].y), `point ${i + 1} is the stored corner`);
  });
  assert.equal(listed[0].x, 60.123456789);
  assert.equal(listed[1].x, 420.3333333333333);
  assert.equal(listed[2].y, 240.1 + 0.2);
  assert.equal(listed[3].x, 600.5);
  // What the section shows: feet and inches from the page's top left, at the scale under the run.
  const sc = coordScale(run);
  assert.deepEqual([sc.k, sc.unit], [18, 'ft']);
  const shown = listed.map((p) => { const c = toCoord(p, { x: 0, y: 0 }, sc.k); return [formatCoord(c.x, sc.unit, sc.precision), formatCoord(c.y, sc.unit, sc.precision)]; });
  assert.equal(shown.length, 4);
  assert.ok(shown.flat().every((text) => typeof text === 'string' && text.length > 0));
  // The tray: 60 pt and 330 pt from the left are 3'-4" and 18'-4"; 540 pt down is 30'-0".
  const trayShown = measuredPoints(tray).map((p) => { const c = toCoord(p, { x: 0, y: 0 }, 18); return [formatCoord(c.x, 'ft', sc.precision), formatCoord(c.y, 'ft', sc.precision)]; });
  assert.deepEqual(trayShown.map(([x]) => parseCoord(x, 'ft')), [60 / 18, 330 / 18].map((v) => parseCoord(formatCoord(v, 'ft', sc.precision), 'ft')));
  assert.ok(Math.abs(parseCoord(trayShown[0][0], 'ft') - 10 / 3) < 1 / 96, `3'-4" (${trayShown[0][0]})`);
  assert.equal(parseCoord(trayShown[0][1], 'ft'), 30);
  // Nothing was written: not a point, not a value, not an undo step.
  assert.equal(JSON.stringify(doc.annotations), stored);
  assert.equal(doc.undoStack.length, 0);
  assert.equal(doc.modified, false);
});

test('a run point entered: stored exactly there, the other points and the marks stay, length and fittings follow, one undo step', async () => {
  const run = conduitRun();
  const tray = trayRun();
  const doc = openRuns([run, tray]);
  const before = JSON.parse(JSON.stringify(run));
  // An elbow at the third point, a pull box (no bend) at the second.
  const fittingsOf = (r) => Object.fromEntries(r.measureFittings.map((f) => [f.angle, f.count]));
  assert.deepEqual(fittingsOf(run), { 90: 1, pull: 1 });

  // The tray's second point 20 ft from its first: 360 pt further, a 20 ft tray.
  assert.equal(tray.measureValue, 15);
  assert.equal(enterMeasuredPoint(tray, 1, 'x', "20'", measuredPoints(tray)[0]), true);
  assert.equal(tray.points[1].x, 60 + 20 * 18);
  assert.equal(tray.points[1].x, 420);
  assert.equal(tray.points[1].y, 540, 'the other coordinate is untouched');
  assert.deepEqual(tray.points[0], { x: 60, y: 540 });
  assert.equal(tray.measureValue, 20);
  assert.match(tray.measureText, /^20'-0"/);
  assert.equal(doc.undoStack.length, 1, 'one undo step');

  // The conduit's last point: 40'-6" from the left of the page (729 pt), typed in feet and inches.
  assert.equal(enterMeasuredPoint(run, 3, 'x', `40'-6"`), true);
  assert.equal(run.points[3].x, 40.5 * 18);
  assert.equal(run.points[3].x, 729);
  assert.ok(Object.is(run.points[3].y, before.points[3].y), 'y of the entered point as stored');
  assert.deepEqual(run.points.slice(0, 3), before.points.slice(0, 3), 'the other points as stored');
  assert.deepEqual(run.raceway.marks, { 1: 'pull' }, 'the pull box stays on point 2');
  assert.deepEqual(run.raceway, before.raceway);
  assert.equal(run.id, before.id);
  // The developed length is that of the new corners (the elbow at point 3 included), in feet.
  const geometry = racewayGeometry(run.points, run.raceway, run.measurePxPerIn);
  assert.ok(Math.abs(run.measureValue - geometry.developedPx / 18) < 1e-9);
  const legs = ((420.3333333333333 - 60.123456789) + (240.1 + 0.2 - 60.5) + (729 - 420.3333333333333)) / 18;
  assert.ok(run.measureValue < legs && run.measureValue > legs - 0.5, `${run.measureValue} ft: the three legs (${legs}) less the elbow's corner`);
  assert.ok(Math.abs(run.measureValue - before.measureValue - (729 - 600.5) / 18) < 1e-9, 'longer by what the point moved: 128.5 pt, 7.1389 ft');
  assert.deepEqual(fittingsOf(run), { 90: 1, pull: 1 });
  // Its box follows its points.
  assert.equal(run.x + run.width, 729);

  // The last point moved off the square (as far down as across): the elbow at point 3 becomes a 45.
  const across = 729 - 420.3333333333333;
  assert.equal(moveMeasuredPoint(run, 3, 'y', run.points[2].y + across), true);
  assert.deepEqual(fittingsOf(run), { 45: 1, pull: 1 });
  assert.equal(doc.undoStack.length, 3);

  // Undo, step by step, gives every stored value back exactly.
  await undo.undo();
  await undo.undo();
  const back = doc.annotations.find((a) => a.id === before.id);
  const plain = (v) => JSON.parse(JSON.stringify(v));
  assert.deepEqual(plain(back.points), before.points);
  assert.equal(back.measureValue, before.measureValue);
  assert.equal(back.measureText, before.measureText);
  assert.deepEqual(plain(back.measureFittings), before.measureFittings);
  assert.equal(doc.undoStack.length, 1, 'the tray\'s step is left');
});

test('a run point: text that is no coordinate, a locked run and a point that is already there move nothing', () => {
  const run = conduitRun();
  const doc = openRuns([run]);
  const stored = JSON.stringify(run);
  assert.equal(enterMeasuredPoint(run, 1, 'x', 'abc'), false);
  assert.equal(enterMeasuredPoint(run, 7, 'x', '10'), false, 'no such point');
  assert.equal(moveMeasuredPoint(run, 1, 'x', run.points[1].x), false, 'already there');
  assert.equal(moveMeasuredPoint(run, 1, 'z', 5), false);
  const wasLocked = run.locked;
  run.locked = true;
  assert.equal(enterMeasuredPoint(run, 1, 'x', '10'), false);
  run.locked = wasLocked;
  assert.equal(JSON.stringify(run), stored);
  assert.equal(doc.undoStack.length, 0);
});

test('steps count from the stored value: plus then minus gives it back exactly', () => {
  const run = conduitRun();
  openRuns([run]);
  const base = run.points[0].x; // 60.123456789
  const up = steppedCoord(run, base, 1);
  assert.ok(up > base);
  assert.equal(moveMeasuredPoint(run, 0, 'x', up), true);
  assert.equal(run.points[0].x, up);
  assert.equal(steppedCoord(run, base, 0), base);
  assert.equal(moveMeasuredPoint(run, 0, 'x', steppedCoord(run, base, 0)), true);
  assert.ok(Object.is(run.points[0].x, 60.123456789));
});

test('a run saved and reopened lists the same points, and an entered point survives the save', async () => {
  const run = conduitRun();
  const doc = openRuns([run]);
  enterMeasuredPoint(run, 3, 'x', `40'-6"`);
  const listed = measuredPoints(run);
  const source = await PDFDocument.create();
  source.addPage([842, 1191]);
  const bytes = await save(await source.save(), doc);
  const back = (await reopen(bytes)).find((m) => m.measureKind === 'raceway');
  assert.ok(back, 'the run reopens as a run');
  assert.equal(hasMeasuredPoints(back), true);
  const reopened = openRuns([back]);
  const stored = JSON.stringify(back);
  const again = measuredPoints(back);
  assert.equal(again.length, 4);
  again.forEach((p, i) => {
    assert.ok(Math.abs(p.x - listed[i].x) <= 1e-6 && Math.abs(p.y - listed[i].y) <= 1e-6, `point ${i + 1} within 1e-6 pt`);
    assert.ok(Object.is(p.x, back.points[i].x) && Object.is(p.y, back.points[i].y), 'listed as the file gave it');
  });
  assert.ok(Math.abs(again[3].x - 729) <= 1e-6);
  assert.deepEqual(back.raceway.marks, { 1: 'pull' });
  // Listing after the open wrote nothing.
  assert.equal(JSON.stringify(back), stored);
  assert.equal(reopened.undoStack.length, 0);
});

// ── One section for the desktop panel and the tablet pane ──

test('the desktop Properties panel and the tablet pane mount the same measured-points entry', async () => {
  const { readFileSync } = await import('node:fs');
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const section = read('solid/components/properties-panel/MeasuredPointsSection.jsx');
  assert.match(section, /export default function MeasuredPointsSection\(\)/);
  assert.match(section, /export function MeasuredPointsTablet\(\)/);
  assert.equal(section.match(/const m = useMeasuredPoints\(\);/g).length, 2, 'both layouts use the one state and behaviour');
  assert.match(section, /from '..\/..\/..\/annotations\/measured-points-entry.js'/);
  // Desktop: in the Properties panel, not on a tablet (which has it in its own pane).
  assert.match(read('solid/components/properties-panel/PropertiesPanel.jsx'), /<Show when=\{!isTabletLayout\(\)\}><MeasuredPointsSection \/><\/Show>/);
  const pane = read('solid/components/tablet/TabletPropertiesPane.jsx');
  assert.match(pane, /<MeasuredPointsTablet \/>/);
  assert.equal(/placeMeasuredPoint|recordModify/.test(pane), false, 'the pane has no entry code of its own');
});
