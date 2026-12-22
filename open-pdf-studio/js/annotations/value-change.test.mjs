// A stored area an earlier rule got wrong is recalculated and flagged when
// its file is read; anything else is left exactly as filed (value-change.js,
// measurement.js reviewStoredAreas).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const {
  reviewStoredAreas, formatMeasurement, recalculateAllMeasurements, calculateArea, settleCommittedArea,
  shapeAreaText, APPROXIMATE_MARK, INVALID_AREA_TEXT,
} = await import('./measurement.js');
const { cloneAnnotation } = await import('./factory.js');
const { areaState } = await import('./area-rule.js');
const { outlineKey } = await import('./vlak-ringen.js');
const {
  acknowledgeAll, acknowledgeDocumentLine, acknowledgeOne, pendingDocumentLine, pendingInDocument,
} = await import('./value-change-notice.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { invalidateScaleRegionCache } = await import('./scale-region.js');
const {
  acknowledgeValueChange, normalizeValueChange, pendingValueChange, pendingValueChanges, valueChangeOf,
} = await import('./value-change.js');
const words = await import('./value-change-words.js');
const { plainT, polygonBoxLine, valueChangeReason } = words;

const PT_PER_FT = 18; // 1/4" = 1'-0"
const QUARTER_INCH = { pixelsPerUnit: PT_PER_FT, unit: 'ft' };
const rect = (x, y, w, h) => [
  { x: x * PT_PER_FT, y: y * PT_PER_FT }, { x: (x + w) * PT_PER_FT, y: y * PT_PER_FT },
  { x: (x + w) * PT_PER_FT, y: (y + h) * PT_PER_FT }, { x: x * PT_PER_FT, y: (y + h) * PT_PER_FT },
];

function open(annotations, measureScale = { pixelsPerUnit: PT_PER_FT, unit: 'ft' }) {
  state.documents = [{ id: `vc-${Math.random()}`, currentPage: 1, annotations, measureScale,
    selectedAnnotations: [], selectedAnnotation: null }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

// An area as a file holds it: geometry in page points, the value in ft².
function stored(id, points, holes, value) {
  return {
    id, type: 'measureArea', page: 1, points, ...(holes ? { holes } : {}),
    measureValue: value, measureUnit: 'ft²',
    measureText: formatMeasurement({ value, unit: 'ft²', calibrated: true }),
    pdfSource: { ref: '6 0 R', modelId: id }, // read from a file
  };
}

const overlapOld = () => stored('overlap', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 200);
const bowTieOld = () => stored('bow', [
  { x: 0, y: 0 }, { x: 4 * PT_PER_FT, y: 4 * PT_PER_FT }, { x: 0, y: 4 * PT_PER_FT }, { x: 4 * PT_PER_FT, y: 0 },
], null, 0);
const islandOld = () => stored('island', rect(0, 0, 12, 10), [rect(2, 2, 8, 6), rect(4, 3, 2, 2)], 72);

test('an overlap stored as 200 ft² is recalculated to 150 and flagged with the old value', () => {
  const area = overlapOld();
  const was = area.measureText;
  const doc = open([area]);
  const flagged = reviewStoredAreas(doc);
  assert.equal(flagged.length, 1);
  assert.ok(Math.abs(area.measureValue - 150) <= 1e-9, String(area.measureValue));
  assert.equal(area.measureUnit, 'ft²');
  assert.notEqual(area.measureText, was);
  assert.deepEqual(area.valueChange, {
    reason: 'overlap-union', from: 200, unit: 'ft²', text: was, to: area.measureValue, acknowledged: false, id: 'overlap',
  });
  assert.equal(pendingValueChange(area), area.valueChange);
});

test('a bow tie stored as 0 becomes 8 ft², and a lost island 72 becomes 76', () => {
  const bow = bowTieOld();
  const island = islandOld();
  const doc = open([bow, island]);
  assert.equal(reviewStoredAreas(doc).length, 2);
  assert.ok(Math.abs(bow.measureValue - 8) <= 1e-9);
  assert.equal(bow.valueChange.reason, 'self-crossing');
  assert.equal(bow.valueChange.from, 0);
  assert.ok(Math.abs(island.measureValue - 76) <= 1e-9);
  assert.equal(island.valueChange.reason, 'nested-island');
  assert.equal(island.valueChange.from, 72);
});

test('a second review flags nothing more, and an acknowledged area is not flagged again', () => {
  const doc = open([overlapOld()]);
  // Through the document, as the app reads and writes a markup.
  const area = doc.annotations[0];
  reviewStoredAreas(doc);
  const record = { ...area.valueChange };
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.deepEqual(area.valueChange, record);
  assert.equal(acknowledgeValueChange(area), true);
  assert.equal(pendingValueChange(area), null);
  assert.equal(area.valueChange.acknowledged, true, 'the record stays, acknowledged');
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
  assert.equal(acknowledgeValueChange(area), false);
});

test('areas that were right are untouched: no flag, the same object field for field', () => {
  const right = [
    stored('hole', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108),
    stored('apart', rect(0, 0, 12, 10), [rect(20, 0, 4, 3)], 132),
    stored('island-ok', rect(0, 0, 12, 10), [rect(2, 2, 8, 6), rect(4, 3, 2, 2)], 76),
    stored('edge', rect(0, 0, 10, 10), [rect(10, 0, 10, 10)], 200),
    stored('already', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 150),
  ];
  const before = JSON.stringify(right);
  const doc = open(right);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(JSON.stringify(right), before);
});

test('a value that cannot be told from an earlier total is left as the file has it, and remembered', () => {
  // The file's value was made at another scale (1:96): 200 ft² at 1:48 reads
  // 800. Neither the earlier total nor the corrected one at today's scale.
  const otherScale = stored('scale', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 800);
  // A value rounded for display by another writer: 199.99 is not 200.
  const rounded = stored('rounded', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)], 199.99);
  // Stored in another unit than the scale gives today.
  const unit = { ...overlapOld(), id: 'unit', measureUnit: 'm²', measureValue: 200 };
  // A simple area whose stored value has an off last digit keeps it.
  const lastBit = stored('bits', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108.00000000000003);
  const all = [otherScale, rounded, unit, lastBit];
  const before = JSON.stringify(all);
  const doc = open(all);
  assert.equal(reviewStoredAreas(doc).length, 0);
  // Nothing about any of them has changed: not a field.
  assert.equal(JSON.stringify(all), before);
  // The three whose outline the earlier rule read differently are flagged
  // when a recalculation gives them today's value; the plain one never is.
  recalculateAllMeasurements();
  assert.deepEqual(pendingValueChanges(doc.annotations).map((a) => [a.id, a.valueChange.from, a.valueChange.unit]),
    [['scale', 800, 'ft²'], ['rounded', 199.99, 'ft²'], ['unit', 200, 'm²']]);
  assert.ok(doc.annotations.slice(0, 3).every((a) => Math.abs(a.measureValue - 150) <= 1e-9));
  assert.equal(doc.annotations[3].valueChange, undefined);
});

test('a recalculation that comes before the review flags just the same', () => {
  // The scale under a sheet arrives and everything is recalculated before
  // the markups have been reviewed.
  const doc = open([overlapOld(), stored('plain', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 108)]);
  recalculateAllMeasurements();
  const [overlap, plain] = doc.annotations;
  assert.ok(Math.abs(overlap.measureValue - 150) <= 1e-9);
  assert.equal(overlap.valueChange.from, 200);
  assert.equal(overlap.valueChange.reason, 'overlap-union');
  assert.equal(plain.valueChange, undefined);
  // The review that follows adds nothing and takes nothing away.
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingValueChanges(doc.annotations).length, 1);
});

test('an area drawn in this session is never flagged, whatever recalculates it', () => {
  const drawn = { ...overlapOld(), id: 'drawn', measureValue: 150, measureText: '150.00 ft²' };
  delete drawn.pdfSource;
  const doc = open([drawn]);
  doc.measureScale = { pixelsPerUnit: 9, unit: 'ft' };
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  assert.ok(Math.abs(doc.annotations[0].measureValue - 600) <= 1e-9);
  assert.equal(doc.annotations[0].valueChange, undefined);
});

// ── Flagged whenever the value changes, not only when the file is read ──────

test('stored 200 ft², read with no scale: nothing changes; when the scale is set it becomes 150 and is flagged', () => {
  const area = overlapOld();
  const doc = open([area]);
  doc.measureScale = null; // no scale resolved yet: today's value would be in pt²
  invalidateScaleRegionCache();
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(doc.annotations[0].measureValue, 200);
  assert.equal(doc.annotations[0].measureText, '200.00 ft²');
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
  // The scale is set and every measurement recalculated.
  doc.measureScale = QUARTER_INCH;
  invalidateScaleRegionCache();
  recalculateAllMeasurements();
  const now = doc.annotations[0];
  assert.ok(Math.abs(now.measureValue - 150) <= 1e-9, String(now.measureValue));
  assert.deepEqual({ ...now.valueChange }, {
    reason: 'overlap-union', from: 200, unit: 'ft²', text: '200.00 ft²', to: now.measureValue, acknowledged: false, id: 'overlap',
  });
  assert.equal(pendingValueChanges(doc.annotations).length, 1);
  // Recalculated again: one record, not two, and no new one once acknowledged.
  recalculateAllMeasurements();
  assert.equal(doc.annotations[0].valueChange.from, 200);
  assert.equal(acknowledgeValueChange(doc.annotations[0]), true);
  recalculateAllMeasurements();
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
});

test('stored 18.58 m² on a sheet scaled in feet: flagged when the recalculation replaces it', () => {
  // 200 ft² as an earlier session showed it in metres.
  const area = { ...overlapOld(), id: 'metric', measureValue: 18.58, measureUnit: 'm²', measureText: '18.58 m²' };
  const doc = open([area]);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(doc.annotations[0].measureText, '18.58 m²');
  recalculateAllMeasurements();
  const now = doc.annotations[0];
  assert.ok(Math.abs(now.measureValue - 150) <= 1e-9);
  assert.equal(now.measureUnit, 'ft²');
  assert.equal(now.valueChange.from, 18.58);
  assert.equal(now.valueChange.unit, 'm²');
  assert.equal(now.valueChange.text, '18.58 m²');
  assert.equal(now.valueChange.reason, 'overlap-union');
  assert.equal(pendingValueChanges(doc.annotations).length, 1);
});

test('a plain area recalculated at a new scale is not flagged: only an outline an earlier rule read differently', () => {
  const plain = stored('plain', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)], 432); // made at 1:96
  const doc = open([plain]);
  assert.equal(reviewStoredAreas(doc).length, 0);
  recalculateAllMeasurements();
  assert.ok(Math.abs(doc.annotations[0].measureValue - 108) <= 1e-9);
  assert.equal(doc.annotations[0].valueChange, undefined);
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
});

test('a sliver of overlap the label does not show is recalculated without a flag', () => {
  // Two 10 * 10 ft parts overlapping by 0.0036 pt: 200 ft² and 199.9998 ft²
  // both read "200.00 ft²".
  const second = rect(10, 0, 10, 10).map((p) => ({ x: p.x - 0.0036, y: p.y }));
  const area = stored('sliver', rect(0, 0, 10, 10), [second], 200);
  const doc = open([area]);
  assert.equal(reviewStoredAreas(doc).length, 0);
  const now = doc.annotations[0];
  assert.ok(now.measureValue < 200 && now.measureValue > 199.995, String(now.measureValue));
  assert.equal(now.measureText, '200.00 ft²');
  assert.equal(now.valueChange, undefined);
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
  // Control: an overlap the label does show (0.036 pt wide, 0.02 ft²) is flagged.
  const wider = rect(10, 0, 10, 10).map((p) => ({ x: p.x - 0.036, y: p.y }));
  const shown = open([stored('shown', rect(0, 0, 10, 10), [wider], 200)]);
  assert.equal(reviewStoredAreas(shown).length, 1);
  assert.equal(shown.annotations[0].measureText, '199.98 ft²');
});

test('an outline that crosses itself and overlaps another part names both causes', () => {
  const bow = [{ x: 0, y: 0 }, { x: 4 * PT_PER_FT, y: 4 * PT_PER_FT }, { x: 0, y: 4 * PT_PER_FT }, { x: 4 * PT_PER_FT, y: 0 }];
  // ring sum: the bow tie cancels to 0, plus the 8 * 4 part = 32; today 33.
  const area = stored('both', bow, [rect(1, 0, 8, 4)], 32);
  const doc = open([area]);
  assert.equal(reviewStoredAreas(doc).length, 1);
  assert.ok(Math.abs(doc.annotations[0].measureValue - 33) <= 1e-9);
  assert.equal(doc.annotations[0].valueChange.reason, 'self-crossing+overlap-union');
  const t = plainT(null);
  assert.equal(valueChangeReason(t, 'self-crossing+overlap-union'),
    'The outline crosses itself, and part of it was left out. Overlapping parts were counted twice.');
});

test('a cut-out entered twice, stored as 108, becomes 96 and says a part and a cut-out were mixed up', () => {
  const area = stored('twice', rect(0, 0, 10, 10), [rect(2, 2, 2, 2), rect(2, 2, 2, 2)], 108);
  const doc = open([area]);
  assert.equal(reviewStoredAreas(doc).length, 1);
  assert.ok(Math.abs(doc.annotations[0].measureValue - 96) <= 1e-9);
  assert.ok(doc.annotations[0].valueChange.reason.split('+').includes('ring-roles'));
});

// ── Copies, and undoing an acknowledgement ──────────────────────────────────

test('a pasted copy of a flagged area starts with no pending record', () => {
  const doc = open([overlapOld()]);
  reviewStoredAreas(doc);
  const original = doc.annotations[0];
  assert.ok(pendingValueChange(original));
  // What paste does (clipboard.js): a clone with an id of its own.
  const copy = cloneAnnotation(original);
  copy.id = 'pasted';
  doc.annotations.push(copy);
  assert.equal(pendingValueChange(doc.annotations[1]), null);
  assert.equal(pendingValueChanges(doc.annotations).length, 1);
  assert.ok(Math.abs(doc.annotations[1].measureValue - 150) <= 1e-9, 'the copy holds the corrected value');
  // A review does not flag the copy either, and drops the record that is not its own.
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingValueChanges(doc.annotations).length, 1);
  // The history's snapshot of the original (the same clone, the same id) keeps its record.
  assert.ok(pendingValueChange(cloneAnnotation(original)));
});

test('acknowledging is one step in the history: undo brings the flag back, redo acknowledges again', async () => {
  const doc = open([overlapOld(), bowTieOld()]);
  reviewStoredAreas(doc);
  assert.equal(pendingInDocument(doc).length, 2);
  assert.equal(await acknowledgeOne(doc.annotations[0], doc), true);
  assert.equal(pendingInDocument(doc).length, 1);
  await undo();
  assert.equal(pendingInDocument(doc).length, 2, 'undo: pending again');
  assert.ok(Math.abs(doc.annotations[0].measureValue - 150) <= 1e-9, 'the corrected value stays');
  await redo();
  assert.equal(pendingInDocument(doc).length, 1);
  assert.equal(await acknowledgeAll(doc), 1);
  assert.equal(pendingInDocument(doc).length, 0);
  await undo();
  assert.equal(pendingInDocument(doc).length, 1);
});

// ── An outline that cannot be measured exactly ──────────────────────────────

function scribble(count) {
  let seed = 7;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  return Array.from({ length: count }, () => ({ x: 60 + rnd() * 600, y: 60 + rnd() * 400 }));
}

test('an outline too heavy to measure exactly is marked approximate in its label and its state, never stored as exact', () => {
  const outline = scribble(1000);
  const area = calculateArea(outline, undefined, 1);
  assert.equal(area.approximate, true);
  assert.ok(formatMeasurement(area).startsWith(APPROXIMATE_MARK), formatMeasurement(area));
  const model = { id: 'heavy', type: 'measureArea', page: 1, points: outline,
    measureValue: area.value, measureUnit: area.unit, measureText: formatMeasurement(area) };
  assert.equal(areaState(model), 'approximate');
  // A recalculation keeps the mark.
  const doc = open([model]);
  recalculateAllMeasurements();
  assert.ok(doc.annotations[0].measureText.startsWith(APPROXIMATE_MARK), doc.annotations[0].measureText);
  // Read from a file: not skipped and forgotten. It is not flagged as a
  // corrected value (there is none), its state says approximate, and a label
  // without the mark gets it when the edit or the open settles.
  doc.annotations[0].measureText = doc.annotations[0].measureText.slice(APPROXIMATE_MARK.length);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(settleCommittedArea(doc.annotations[0], doc), 'approximate');
  assert.ok(doc.annotations[0].measureText.startsWith(APPROXIMATE_MARK));
  // The desktop engine measured it: no mark, the engine's total (kept with
  // the outline it was measured over, vlak-ringen.js engineTotal).
  doc.annotations[0].enginePixels = 18 * 18 * 123;
  assert.equal(areaState(doc.annotations[0]), 'approximate', 'a total with no outline is not this outline\'s');
  doc.annotations[0].engineOutline = outlineKey(doc.annotations[0].points, doc.annotations[0].holes);
  assert.equal(areaState(doc.annotations[0]), null);
  assert.equal(settleCommittedArea(doc.annotations[0], doc), null);
  assert.equal(doc.annotations[0].measureText, '123.00 ft²');
});

test('while the pointer moves a heavy outline shows its quick sum, marked; the committed one is measured', () => {
  const outline = scribble(200);
  const live = calculateArea(outline, undefined, 1, null, { live: true });
  assert.equal(live.approximate, true);
  assert.ok(formatMeasurement(live).startsWith(APPROXIMATE_MARK));
  const committed = calculateArea(outline, undefined, 1);
  assert.equal(committed.approximate, undefined);
  assert.equal(formatMeasurement(committed).startsWith(APPROXIMATE_MARK), false);
  assert.notEqual(committed.value, live.value);
  // A label left by a drag is replaced when the edit is committed.
  const model = { id: 'dragged', type: 'measureArea', page: 1, points: outline,
    measureValue: live.value, measureUnit: live.unit, measureText: formatMeasurement(live) };
  const doc = open([model]);
  assert.equal(settleCommittedArea(doc.annotations[0], doc), null);
  assert.equal(doc.annotations[0].measureText, formatMeasurement(committed));
  assert.equal(doc.annotations[0].measureValue, committed.value);
});

test('an outline with a point at infinity shows that it is not valid, not a number', () => {
  const outline = [...rect(0, 0, 10, 10).slice(0, 2), { x: Infinity, y: 100 }, ...rect(0, 0, 10, 10).slice(2)];
  const area = calculateArea(outline, undefined, 1);
  assert.equal(area.invalid, true);
  assert.equal(formatMeasurement(area), INVALID_AREA_TEXT);
  const model = { id: 'inf', type: 'measureArea', page: 1, points: outline, measureValue: 100, measureUnit: 'ft²', measureText: '100.00 ft²' };
  assert.equal(areaState(model), 'invalid');
  const doc = open([model]);
  assert.equal(settleCommittedArea(doc.annotations[0], doc), 'invalid');
  assert.equal(doc.annotations[0].measureText, INVALID_AREA_TEXT);
  assert.equal(doc.annotations[0].measureValue, 0);
});

// ── Shapes whose area the schedules read from their geometry ────────────────

const shape = (type, id, points, holes) => ({ id, type, page: 1, points, ...(holes ? { holes } : {}) });

test('a filled area, a polygon and a cloud whose scheduled area changes are flagged with both figures', () => {
  const doc = open([
    shape('filledArea', 'fill', rect(0, 0, 10, 10), [rect(5, 0, 10, 10)]),
    shape('polygon', 'poly', [{ x: 0, y: 0 }, { x: 72, y: 72 }, { x: 0, y: 72 }, { x: 72, y: 0 }]),
    shape('cloudPolyline', 'cloud', rect(0, 0, 12, 10), [rect(4, 3, 4, 3), rect(4, 3, 4, 3)]),
    shape('filledArea', 'plain', rect(0, 0, 12, 10), [rect(4, 3, 4, 3)]),
  ]);
  const before = JSON.stringify(doc.annotations[3]);
  const flagged = reviewStoredAreas(doc);
  assert.deepEqual(flagged.map((a) => a.id), ['fill', 'poly', 'cloud']);
  const [fill, poly, cloud, plain] = doc.annotations;
  assert.equal(fill.valueChange.reason, 'overlap-union');
  assert.equal(fill.valueChange.text, '200.00 ft²');
  assert.equal(shapeAreaText(fill, doc), '150.00 ft²');
  assert.ok(Math.abs(fill.valueChange.from - 200 * 18 * 18) <= 1e-6, 'earlier area in page units');
  assert.ok(Math.abs(fill.valueChange.to - 150 * 18 * 18) <= 1e-6);
  assert.equal(poly.valueChange.reason, 'self-crossing');
  assert.equal(poly.valueChange.text, '0.00 ft²');
  assert.equal(shapeAreaText(poly, doc), '8.00 ft²');
  assert.ok(cloud.valueChange.reason.split('+').includes('ring-roles'));
  assert.equal(cloud.valueChange.text, '144.00 ft²'); // 120 + 12 + 12: each copy read as an island in the other
  assert.equal(shapeAreaText(cloud, doc), '108.00 ft²');
  assert.equal(JSON.stringify(plain), before, 'a shape the earlier rule read the same is untouched');
  assert.equal(pendingInDocument(doc).length, 3);
  // The scale under it changing does not unflag it: the record is in page units.
  doc.measureScale = { pixelsPerUnit: 9, unit: 'ft' };
  invalidateScaleRegionCache();
  assert.equal(pendingInDocument(doc).length, 3);
  // Its outline edited: the record no longer speaks for it.
  fill.points = rect(0, 0, 10, 10).map((p) => ({ x: p.x - 18, y: p.y }));
  assert.equal(pendingValueChange(fill), null);
});

test('regular polygons that were scheduled as their box: one line for the document, not flagged markups', async () => {
  const hexagon = { id: 'hex', type: 'polygon', page: 1, x: 100, y: 100, width: 180, height: 180, sides: 6 };
  const square = { id: 'sq', type: 'polygon', page: 1, x: 400, y: 100, width: 180, height: 180, sides: 4 };
  const doc = open([hexagon, square, overlapOld()]);
  assert.equal(reviewStoredAreas(doc).length, 3);
  assert.equal(doc.annotations[0].valueChange.reason, 'polygon-bounding-box');
  assert.equal(doc.annotations[0].valueChange.from, 180 * 180);
  assert.ok(doc.annotations[0].valueChange.to < 180 * 180 * 0.7, 'the hexagon, not its box');
  // The bar counts one flagged markup (the overlap); the polygons are their own line.
  assert.equal(pendingInDocument(doc).length, 1);
  assert.equal(pendingDocumentLine(doc).length, 2);
  assert.equal(polygonBoxLine(plainT(null)), 'Regular polygon areas are now the polygon, not its bounding box.');
  assert.equal(await acknowledgeAll(doc), 1);
  assert.equal(pendingDocumentLine(doc).length, 2, 'acknowledging the markups leaves the line');
  assert.equal(await acknowledgeDocumentLine(doc), 2);
  assert.equal(pendingDocumentLine(doc).length, 0);
  assert.equal(reviewStoredAreas(doc).length, 0, 'not raised again in this session');
});

test('an uncalibrated sheet compares in page units', () => {
  const area = { id: 'raw', type: 'measureArea', page: 1,
    points: rect(0, 0, 10, 10), holes: [rect(5, 0, 10, 10)],
    measureValue: 200 * 324, measureUnit: 'pt²', measureText: 'Scale not set · 64800 pt²',
    pdfSource: { ref: '6 0 R', modelId: 'raw' } };
  const doc = open([area], null);
  assert.equal(reviewStoredAreas(doc).length, 1);
  assert.ok(Math.abs(area.measureValue - 150 * 324) <= 1e-6);
  assert.equal(area.valueChange.text, 'Scale not set · 64800 pt²');
});

test('another program\'s measurement and an area with no stored value are passed by', () => {
  const foreign = { ...overlapOld(), id: 'ext', extMeasure: { unit: 'ft' } };
  const noValue = { ...overlapOld(), id: 'none', measureValue: undefined };
  const doc = open([foreign, noValue]);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(foreign.measureValue, 200);
});

test('a record stops applying once the markup reads another value', () => {
  const doc = open([overlapOld()]);
  const area = doc.annotations[0];
  reviewStoredAreas(doc);
  area.measureValue = 99; // the outline was edited
  assert.equal(valueChangeOf(area), null);
  assert.equal(pendingValueChange(area), null);
  // The next read of the file drops the stale record.
  reviewStoredAreas(doc);
  assert.equal(area.valueChange, undefined);
});

test('a volume on a flagged area is rebuilt from the corrected area', () => {
  const area = { ...overlapOld(), measureKind: 'volume', measureDepth: 2, measureDepthUnit: 'ft' };
  const doc = open([area]);
  assert.equal(reviewStoredAreas(doc).length, 1);
  assert.ok(Math.abs(area.measureValue - 150) <= 1e-9);
  assert.ok(Math.abs(area.measureVolumeValue - 300) <= 1e-9, String(area.measureVolumeValue));
});

test('a record from a file is taken only when it is well formed', () => {
  assert.equal(normalizeValueChange(null), null);
  assert.equal(normalizeValueChange({ reason: 'made-up', from: 1, to: 2 }), null);
  assert.equal(normalizeValueChange({ reason: 'overlap-union', from: 'x', to: 2 }), null);
  assert.deepEqual(normalizeValueChange({ reason: 'overlap-union', from: 1, to: 2, extra: true, acknowledged: 'yes' }),
    { reason: 'overlap-union', from: 1, unit: '', text: '', to: 2, acknowledged: false });
});

test('the words name the count, the old value and the reason, in English without a translator', () => {
  const t = words.plainT(null);
  assert.equal(words.valueChangeSummary(t, 1),
    '1 area was recalculated. It shows the value it had until you acknowledge it. Save to keep the new value.');
  assert.match(words.valueChangeSummary(t, 3), /^3 areas were recalculated\./u);
  assert.equal(words.valueChangeNote(t, { text: '200.00 ft²' }), 'Value changed from 200.00 ft²');
  assert.equal(words.valueChangeStep(t, { index: 2, count: 5, from: '200.00 ft²', to: '150.00 ft²', reason: 'overlap-union' }),
    '2 of 5: 200.00 ft² is now 150.00 ft². Overlapping parts were counted twice.');
  assert.match(words.valueChangeTotalsNote(t, 2), /2 recalculated areas/u);
});

test('the English locale file holds every key the words ask for', async () => {
  const fs = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const common = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../i18n/locales/en/common.json', import.meta.url)), 'utf8'));
  const asked = [];
  const t = (key, options = {}) => { asked.push([key, options]); return ''; };
  words.valueChangeSummary(t, 2); words.valueChangeNote(t, {}); words.valueChangeTotalsNote(t, 2);
  words.valueChangeStep(t, { reason: 'self-crossing' }); words.valueChangeReason(t, 'nested-island');
  words.valueChangeReason(t, 'overlap-union'); words.selfCrossingDrawn(t); words.valueChangeActions(t);
  words.valueChangeReason(t, 'ring-roles'); words.valueChangeReason(t, 'curve-stale');
  for (const [key, options] of asked) {
    const leaf = key.split('.').reduce((node, part) => node?.[part], common);
    if (options.defaultValue_other !== undefined) {
      const parent = key.split('.').slice(0, -1).reduce((node, part) => node?.[part], common);
      const name = key.split('.').at(-1);
      assert.equal(parent[`${name}_one`], options.defaultValue_one, key);
      assert.equal(parent[`${name}_other`], options.defaultValue_other, key);
    } else {
      assert.equal(leaf, options.defaultValue, key);
    }
  }
  assert.ok(asked.length >= 14);
});

test('a notice only opens store objects with a record and keeps the live targets in sheet order', async () => {
  const { $RAW } = await import('solid-js/store');
  const rows = Array.from({ length: 16000 }, (_, i) => ({ id: String(i), type: 'circle' }));
  const live = new Map();
  for (const i of [20, 1200, 4000, 12000, 14000]) {
    const record = { id: String(i), reason: i === 1200 ? 'polygon-bounding-box' : 'area-rule',
      from: 12, to: 10, acknowledged: i === 4000 };
    rows[i] = { id: String(i), type: 'measureArea', measureValue: i === 12000 ? 11 : 10, valueChange: record };
    live.set(i, new Proxy(rows[i], {}));
  }
  const annotations = new Proxy(rows, {
    get(target, key) {
      if (key === $RAW) return target;
      if (typeof key === 'string' && /^\d+$/.test(key)) {
        assert.ok(live.has(Number(key)), 'an unflagged slot should stay raw');
        return live.get(Number(key));
      }
      return target[key];
    },
  });
  const doc = { annotations };
  const list = pendingInDocument(doc);
  assert.equal(list.length, 2);
  assert.equal(list[0], live.get(20));
  assert.equal(list[1], live.get(14000));
  assert.equal(pendingDocumentLine(doc)[0], live.get(1200));
  list[0].valueChange.acknowledged = true;
  assert.equal(pendingInDocument(doc).length, 1);
  assert.equal(pendingDocumentLine(doc).length, 1);
});
