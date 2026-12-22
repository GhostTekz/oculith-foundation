// A curved measured area between versions of this editor, and in other
// programs.
//
// A measured area carries a number. An earlier version of this editor, and
// any other program, reads /Vertices (and this editor's /OPS_Holes) as
// straight edges. So a curved measured area writes there the shape its
// number was measured over (each curve as its 16 straight steps) and keeps
// its own vertices, arcs and bulges in /OPS_CurveV1 (saver/area-arcs.js):
//
//   - this version reads the curve back, bit for bit;
//   - an earlier version shows a polygon of many straight edges whose area
//     IS the stored number, and saves that polygon again;
//   - when /Vertices or /OPS_Holes no longer hold the steps of the kept
//     curve (another program or an earlier version changed the shape), the
//     file's polygon is the shape and the kept curve is dropped.
//
// Fixtures (fixtures/curved-area-*.pdf), generated on a blank 842 × 1191 page
// from the shapes below, never from a drawing:
//
//   before-arc-keys            saved by the version before the arc keys: a
//                              measured area as bare vertices, its number
//                              that of the curved shape
//   parallel-arc-keys          saved by the one version that wrote a measured
//                              area as bare vertices with /OPS_ArcFlags and
//                              /OPS_ArcBulges; a two-point ring comes first in
//                              /OPS_Holes
//   v1-resaved-by-older-editor a file of this version, opened and saved by
//                              the version before the arc keys, untouched
//   v1-moved-by-older-editor   the same, with one vertex of the polygon
//                              moved by 7 pt in that version
//   parallel-arc-keys-resaved-by-older-editor
//                              the parallel-arc-keys shapes (no two-point
//                              ring), opened and saved by the version before
//                              the arc keys
//
// The expected areas are worked by hand: the area between a quadratic Bézier
// and its chord is bulge × chord² / 3, and 16 straight steps measure 255/256
// of it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { PDFArray, PDFDocument, PDFHexString, PDFNumber, PDFString } from 'pdf-lib';
import {
  N, state, createAnnotation, sheet, save, saveAppended, reopen, dicts, numbers, pairs, text, appearanceOps, polygonArea,
} from './area-roundtrip.testhulp.mjs';

const { nettoVlakOppervlak } = await import('../annotations/vlak-ringen.js');
const { calculateArea, formatMeasurement, applyPageScale, reviewStoredAreas, recalculateAllMeasurements, syncCrossingLabels } = await import('../annotations/measurement.js');
const { slackCeiling } = await import('./saver/area-arcs.js');
const { pendingValueChange, pendingValueChanges, acknowledgeValueChange } = await import('../annotations/value-change.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');

const fixture = async (name) => new Uint8Array(await readFile(new URL(`./fixtures/${name}`, import.meta.url)));

// ── the shapes ─────────────────────────────────────────────────────────────
// A 180 pt square at (100, 200). A negative bulge on the edge into point 1
// bulges out of the square (more area).
const SIDE = 180;
const SEGMENT = (bulge, chord = SIDE) => (bulge * chord * chord) / 3;
const STEPS = 255 / 256;
const square = (arcs = {}, dx = 0) => [{ x: 100, y: 200 }, { x: 280, y: 200 }, { x: 280, y: 380 }, { x: 100, y: 380 }]
  .map((p, i) => ({ x: p.x + dx, y: p.y, ...(i in arcs ? { arc: true, bulge: arcs[i] } : {}) }));
// Out by 0.3 into point 1, in by 0.15 into point 3, the closing edge out by 0.6.
const MIXED = { 1: -0.3, 3: 0.15, 0: -0.6 };
const MIXED_STEPS = SIDE * SIDE + (SEGMENT(0.3) - SEGMENT(0.15) + SEGMENT(0.6)) * STEPS; // 40468.359375
const MIXED_CURVE = SIDE * SIDE + (SEGMENT(0.3) - SEGMENT(0.15) + SEGMENT(0.6)); // 40500
// A 72 pt square hole, one edge out of it by 0.3; a 30 pt one, one edge into it by 0.2.
const hole = (dx = 0) => [{ x: 150 + dx, y: 250 }, { x: 222 + dx, y: 250, arc: true, bulge: -0.3 }, { x: 222 + dx, y: 322 }, { x: 150 + dx, y: 322 }];
const HOLE = 72 * 72 + SEGMENT(0.3, 72) * STEPS; // 5700.375
const hole2 = (dx = 0) => [{ x: 230 + dx, y: 330 }, { x: 260 + dx, y: 330 }, { x: 260 + dx, y: 360 }, { x: 230 + dx, y: 360, arc: true, bulge: 0.2 }];
const HOLE2 = 30 * 30 - SEGMENT(0.2, 30) * STEPS; // 840.234375
// The fixtures' measured area: the mixed square with both holes.
const FIXTURE_VALUE = 33927.75;

/** A measured area with the number the editor measures for it on an uncalibrated page. */
function measured(points, holes, extra = {}) {
  const area = calculateArea(points, holes, 1);
  return createAnnotation({ type: 'measureArea', page: 1, subject: 'measured', points, ...(holes ? { holes } : {}),
    color: '#ff0000', strokeColor: '#ff0000', fillColor: '#ffcc00', lineWidth: 1,
    measureValue: area.value, measureUnit: area.unit, measureText: formatMeasurement(area), ...extra });
}
const filled = (points, holes, extra = {}) => createAnnotation({ type: 'filledArea', page: 1, subject: 'filled', points,
  ...(holes ? { holes } : {}), color: '#000000', strokeColor: '#000000', fillColor: '#88aacc', lineWidth: 1, ...extra });

/** Every number of a ring, to compare with ===: x, y, and the bulge of a curved edge. */
const exact = (ring) => ring.map((p) => [p.x, p.y, p.arc === true ? p.bulge : null]);
const exactRings = (m) => [exact(m.points), ...(m.holes || []).map(exact)];
const isCurved = (m) => [m.points, ...(m.holes || [])].some((ring) => ring.some((p) => 'arc' in p || 'bulge' in p));

/** The area of the polygons the standard keys of a measured area hold: /Vertices less the rings of /OPS_Holes. */
function fileArea(dict) {
  const outer = polygonArea(pairs(numbers(dict, 'Vertices')));
  return (numbers(dict, 'OPS_Holes') || []).reduce((a, ring) => a - polygonArea(pairs(ring)), outer);
}
const measuredDict = (list) => list.find((d) => text(d, 'OPS_Subtype') === 'measureArea');
const measuredModel = (models) => models.find((m) => m.type === 'measureArea');

/** `bytes` with the dictionary of its measured area changed by `change(dict, context)`. */
async function edited(bytes, change) {
  const lib = await PDFDocument.load(bytes);
  const all = lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => lib.context.lookup(ref));
  change(measuredDict(all), lib.context);
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

test('the hand-worked numbers used here', () => {
  assert.equal(MIXED_STEPS, 40468.359375);
  assert.equal(HOLE, 5700.375);
  assert.equal(HOLE2, 840.234375);
  assert.equal(MIXED_STEPS - HOLE - HOLE2, FIXTURE_VALUE);
  assert.ok(Math.abs(nettoVlakOppervlak(square(MIXED), [hole(), hole2()]) - FIXTURE_VALUE) < 1e-9);
});

// ── 1. what the standard keys hold ─────────────────────────────────────────

test('a curved measured area writes the shape of its number to /Vertices and /OPS_Holes', async () => {
  const source = measured(square(MIXED), [hole(), hole2()]);
  assert.ok(Math.abs(source.measureValue - FIXTURE_VALUE) < 1e-9, `measured ${source.measureValue}`);
  const [dict] = await dicts(await save(await sheet(), [source]));
  // 4 vertices and three curved edges of 16 steps: 4 + 3 × 15 points.
  assert.equal(numbers(dict, 'Vertices').length / 2, 49);
  assert.deepEqual(numbers(dict, 'OPS_Holes').map((ring) => ring.length / 2), [19, 19]);
  // The polygons a reader of the standard keys builds have the stored area,
  // to the rounding of sums of this size (measured: 0 to 2e-11 pt²)...
  const stored = dict.lookup(N('OPS_MeasureValue')).asNumber();
  assert.equal(stored, source.measureValue);
  assert.ok(Math.abs(fileArea(dict) - stored) <= 1e-9, `file polygons ${fileArea(dict)}, stored ${stored}`);
  // ...where the bare vertices, as written before, were 7611.75 pt² away.
  assert.equal(SIDE * SIDE - 72 * 72 - 30 * 30 - FIXTURE_VALUE, -7611.75);
  // The curve is in its own key; the parallel arrays of a filled area are not written.
  assert.ok(text(dict, 'OPS_CurveV1'), '/OPS_CurveV1');
  for (const key of ['OPS_ArcFlags', 'OPS_ArcBulges', 'OPS_HoleArcFlags', 'OPS_HoleArcBulges']) assert.equal(dict.get(N(key)), undefined, key);
  // The appearance still draws the curves themselves: 5 curved edges, filled and stroked.
  assert.equal((appearanceOps(dict).match(/ c$/gmu) || []).length, 10);
});

test('the straight steps fall short of the drawn curve by bulge × chord² / 768 for each curved edge', async () => {
  // What another reader measures over /Vertices against what /AP draws:
  // 40468.359375 against 40500 pt² here, 31.640625 pt² (0.078 %). This is
  // the 16-step rule of the measurement itself, so the number agrees with
  // /Vertices exactly and with the drawn curve to this.
  const [dict] = await dicts(await save(await sheet(), [measured(square(MIXED))]));
  const steps = polygonArea(pairs(numbers(dict, 'Vertices')));
  const short = 0.75 * SIDE * SIDE / 768; // bulges 0.3 + 0.6 out, 0.15 in
  assert.equal(short, 31.640625);
  assert.ok(Math.abs(MIXED_CURVE - steps - short) <= 1e-9, `short by ${MIXED_CURVE - steps}`);
});

test('a straight measured area is written as it always was', async () => {
  const source = measured(square(), [hole().map(({ x, y }) => ({ x, y }))]);
  const [dict] = await dicts(await save(await sheet(), [source]));
  assert.equal(numbers(dict, 'Vertices').length / 2, 4);
  assert.deepEqual(numbers(dict, 'OPS_Holes').map((ring) => ring.length / 2), [4]);
  assert.equal(dict.get(N('OPS_CurveV1')), undefined);
});

// ── 1. this version reads the curve back ───────────────────────────────────

for (const rotation of [0, 90, 180, 270]) {
  for (const [crop, userUnit] of [[false, 1], [true, 2.5]]) {
    test(`a curved measured area comes back bit for bit (/Rotate ${rotation}${crop ? ', CropBox, /UserUnit 2.5' : ''}), and a second save writes the same`, async () => {
      // Coordinates that do not survive a rounding.
      const points = square(MIXED).map((p, i) => ({ ...p, x: p.x + 0.1 * (i + 1) + 1 / 3, y: p.y + 0.7 / (i + 1) }));
      const holes = [hole().map((p) => ({ ...p, x: p.x + 1 / 7, y: p.y + 0.3 })), hole2().map((p) => ({ ...p, y: p.y + 2 / 9 }))];
      const source = measured(points, holes);
      const first = await save(await sheet({ rotation, crop, userUnit }), [source]);
      const back = (await reopen(first)).models[0];
      assert.deepStrictEqual(exactRings(back), exactRings(source));
      assert.equal(back.measureValue, source.measureValue);
      assert.equal(back.measureText, source.measureText);
      assert.equal(nettoVlakOppervlak(back.points, back.holes), nettoVlakOppervlak(source.points, source.holes));
      const second = await save(first, [back]);
      const [a] = await dicts(first);
      const [b] = await dicts(second);
      for (const key of ['Vertices', 'OPS_Holes']) assert.deepEqual(numbers(b, key), numbers(a, key), key);
      assert.equal(text(b, 'OPS_CurveV1'), text(a, 'OPS_CurveV1'));
      assert.deepStrictEqual(exactRings((await reopen(second)).models[0]), exactRings(source));
    });
  }
}

test('without the kept exact values the page-space round trip alone is within 1e-12 pt, and a move of 1e-11 pt is seen', async () => {
  const points = square(MIXED).map((p, i) => ({ ...p, x: p.x + 0.1 * (i + 1) + 1 / 3, y: p.y + 0.7 / (i + 1) }));
  const source = measured(points, [hole()]);
  const bytes = await save(await sheet(), [source]);
  // Neither /OPS_ExactV1 nor the record's own exact copy: what the numbers
  // of the file give by themselves.
  const bare = await edited(bytes, (dict) => {
    dict.delete(N('OPS_ExactV1'));
    const record = JSON.parse(text(dict, 'OPS_CurveV1'));
    delete record.model;
    dict.set(N('OPS_CurveV1'), PDFString.of(JSON.stringify(record)));
  });
  const back = (await reopen(bare)).models[0];
  const furthest = (a, b) => Math.max(...a.flatMap((ring, i) => ring.flatMap((p, j) => [Math.abs(p[0] - b[i][j][0]), Math.abs(p[1] - b[i][j][1])])));
  const off = furthest(exactRings(back), exactRings(source));
  assert.ok(off <= 1e-12, `furthest coordinate ${off} pt`);
  assert.deepStrictEqual(exactRings(back).map((ring) => ring.map((v) => v[2])), exactRings(source).map((ring) => ring.map((v) => v[2])), 'bulges');
  // The control: the same comparison fails for a model 1e-11 pt away.
  const moved = exactRings(source);
  moved[0][2][0] += 1e-11;
  assert.ok(furthest(exactRings(back), moved) > 1e-12);
});

// ── 8. bulges ──────────────────────────────────────────────────────────────

for (const bulge of [1, -1, 1.5, -1.5, 1.3877787807814457e-17, 0.1 + 0.2, -0]) {
  test(`a bulge of ${Object.is(bulge, -0) ? '-0' : bulge} is kept exactly, with its area`, async () => {
    const source = measured(square({ 1: bulge }));
    const bytes = await save(await sheet(), [source]);
    const back = (await reopen(bytes)).models[0];
    assert.deepStrictEqual(exactRings(back), exactRings(source));
    assert.ok(Object.is(back.points[1].bulge, bulge), `bulge ${back.points[1].bulge}`);
    const [dict] = await dicts(bytes);
    assert.ok(Math.abs(fileArea(dict) - source.measureValue) <= 1e-9, `file ${fileArea(dict)}, stored ${source.measureValue}`);
    if (bulge !== 0) {
      // A positive bulge on this edge bends into the square.
      const worked = SIDE * SIDE - SEGMENT(bulge) * STEPS;
      assert.ok(Math.abs(source.measureValue - worked) <= 1e-9, `measured ${source.measureValue}, worked ${worked}`);
    }
  });
}

test('an arc edge with a bulge of 0 is kept as it is, and the file holds the shape the editor measures for it', async () => {
  // What a bulge of 0 measures is the measurement's own rule
  // (annotations/arc-points.js); the file follows it either way.
  const source = measured(square({ 1: 0, 3: -0.4 }));
  const bytes = await save(await sheet(), [source]);
  const [dict] = await dicts(bytes);
  assert.ok(Math.abs(fileArea(dict) - nettoVlakOppervlak(source.points, null)) <= 1e-9);
  const back = (await reopen(bytes)).models[0];
  assert.deepStrictEqual(exactRings(back), exactRings(source));
  assert.equal(back.points[1].arc, true);
  assert.equal(back.points[1].bulge, 0);
});

// ── 4. a bulge that is no finite number ────────────────────────────────────

for (const bulge of [NaN, Infinity, -Infinity]) {
  for (const make of [measured, filled]) {
    test(`a ${make === measured ? 'measured' : 'filled'} area with a bulge of ${bulge} is saved, that edge straight`, async () => {
      const points = square({ 1: bulge, 3: -0.4 });
      const holes = [hole().map((p) => (p.arc ? { ...p, bulge } : p))];
      const source = make === measured
        ? createAnnotation({ type: 'measureArea', page: 1, subject: 'measured', points, holes, color: '#ff0000', strokeColor: '#ff0000',
          lineWidth: 1, measureValue: 12.34, measureUnit: 'm²', measureText: '12.34 m²' })
        : filled(points, holes);
      const bytes = await save(await sheet(), [source]); // save() asserts the save succeeded
      const [dict] = await dicts(bytes);
      const { models } = await reopen(bytes);
      assert.equal(models.length, 1, 'the markup is kept');
      const back = models[0];
      assert.deepStrictEqual(exact(back.points), [[100, 200, null], [280, 200, null], [280, 380, null], [100, 380, -0.4]]);
      assert.deepStrictEqual(exact(back.holes[0]), [[150, 250, null], [222, 250, null], [222, 322, null], [150, 322, null]]);
      if (make === measured) {
        assert.equal(back.measureValue, 12.34, 'the stored value is not touched');
        assert.equal(back.measureText, '12.34 m²');
      } else {
        assert.deepEqual(numbers(dict, 'OPS_ArcBulges'), [0, 0, 0, -0.4]);
        assert.equal(dict.get(N('OPS_HoleArcBulges')), undefined, 'the hole has no curved edge left');
      }
      // The model in the drawing is not changed by saving it.
      assert.ok(Object.is(source.points[1].bulge, bulge) && source.points[1].arc === true);
    });
  }
}

// ── 3. a ring of fewer than three points ───────────────────────────────────

for (const make of [measured, filled]) {
  test(`the arcs of the holes of a ${make === measured ? 'measured' : 'filled'} area stay on their holes when a two-point ring comes first`, async () => {
    const twoPoints = [{ x: 120, y: 220 }, { x: 130, y: 220 }];
    const straight = [{ x: 230, y: 330 }, { x: 260, y: 330 }, { x: 260, y: 360 }, { x: 230, y: 360 }];
    const source = make(square(), [twoPoints, hole(), straight, hole2().map((p) => ({ ...p, x: p.x - 110 }))]);
    const bytes = await save(await sheet(), [source]);
    const back = (await reopen(bytes)).models[0];
    assert.deepStrictEqual(back.holes.map(exact), [exact(source.holes[1]), exact(source.holes[2]), exact(source.holes[3])]);
    // 180² less the 72 pt hole with its bulge, the 30 pt one, and the 30 pt
    // one with an edge bent in by 0.2: 32400 − 5700.375 − 900 − 840.234375.
    assert.ok(Math.abs(nettoVlakOppervlak(back.points, back.holes) - 24959.390625) <= 1e-9, `${nettoVlakOppervlak(back.points, back.holes)}`);
    assert.equal(nettoVlakOppervlak(source.points, source.holes), nettoVlakOppervlak(back.points, back.holes));
    const [dict] = await dicts(bytes);
    assert.equal(numbers(dict, 'OPS_Holes').length, 3, 'the two-point ring is not written');
  });
}

test('arc flags that do not fit their hole are not applied', async () => {
  // A filled area whose /OPS_HoleArcFlags has one flag too many for its ring.
  const bytes = await save(await sheet(), [filled(square(), [hole()])]);
  const lib = await PDFDocument.load(bytes);
  const dict = lib.context.lookup(lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray()[0]);
  dict.set(N('OPS_HoleArcFlags'), lib.context.obj([[0, 1, 0, 0, 1]]));
  const back = (await reopen(new Uint8Array(await lib.save({ useObjectStreams: false })))).models[0];
  assert.equal(isCurved({ points: [], holes: back.holes }), false);
  assert.equal(back.holes[0].length, 4);
});

// ── 1. the shape was changed outside this version ──────────────────────────

test('when /Vertices no longer hold the steps of the kept curve, the file polygon is the shape', async () => {
  const source = measured(square(MIXED), [hole()]);
  const bytes = await save(await sheet(), [source]);
  const moved = await edited(bytes, (dict, context) => {
    const v = numbers(dict, 'Vertices');
    v[10] += 0.001; // one coordinate of one step, by 1/1000 pt
    dict.set(N('Vertices'), context.obj(v));
  });
  const back = (await reopen(moved)).models[0];
  assert.equal(back.points.length, 49);
  assert.equal(back.holes[0].length, 19);
  assert.equal(isCurved(back), false, 'no curved edge: the polygon as the file holds it');
  // The stored value and its text are kept as the file holds them.
  assert.equal(back.measureValue, source.measureValue);
  assert.equal(back.measureText, source.measureText);
  // The next save writes that polygon and drops the curve that no longer fits.
  const [again] = await dicts(await save(moved, [back]));
  assert.equal(again.get(N('OPS_CurveV1')), undefined);
  assert.equal(numbers(again, 'Vertices').length / 2, 49);
});

test('a changed, added or removed ring of /OPS_Holes makes the kept curve stale as well', async () => {
  const bytes = await save(await sheet(), [measured(square(MIXED), [hole()])]);
  for (const change of [
    (rings) => { rings[0][3] += 0.5; },
    (rings) => { rings.push([230, 800, 260, 800, 260, 830]); },
    (rings) => { rings.pop(); },
  ]) {
    const other = await edited(bytes, (dict, context) => {
      const rings = numbers(dict, 'OPS_Holes');
      change(rings);
      if (rings.length) dict.set(N('OPS_Holes'), context.obj(rings.map((ring) => context.obj(ring))));
      else dict.delete(N('OPS_Holes'));
    });
    const back = (await reopen(other)).models[0];
    assert.equal(back.points.length, 49);
    assert.equal(isCurved(back), false);
  }
});

test('a change within the rounding of a page-space round trip is not a changed shape', async () => {
  const source = measured(square(MIXED), [hole()]);
  const bytes = await save(await sheet(), [source]);
  const rounded = await edited(bytes, (dict, context) => {
    dict.set(N('Vertices'), context.obj(numbers(dict, 'Vertices').map((v) => v + 1e-9)));
  });
  assert.deepStrictEqual(exactRings((await reopen(rounded)).models[0]), exactRings(source));
});

test('a record that is not whole is not used', async () => {
  const bytes = await save(await sheet(), [measured(square(MIXED))]);
  for (const record of ['{"v":2,"rings":[[[0,0],[1,0],[1,1]]]}', '{"v":1,"rings":[[[0,0],[1,0]]]}', 'not json', '{"v":1,"rings":[[[0,0],[1,0],[1,null,0.3]]]}']) {
    const other = await edited(bytes, (dict) => dict.set(N('OPS_CurveV1'), PDFString.of(record)));
    const back = (await reopen(other)).models[0];
    assert.equal(back.points.length, 49, record);
    assert.equal(isCurved(back), false, record);
  }
});

// ── 6b. the number beside a stale curve ────────────────────────────────────
// The kept curve no longer fits the polygon in the file: the stored number
// may still be the curve's. It is compared with the polygon when the file
// is opened (measurement.js reviewStoredAreas).

/** A document holding `annotations` as a file just read: no scale, the file's scales known. */
function opened(annotations, extra = {}) {
  state.documents = [{ id: `stale-${Math.random()}`, filePath: null, currentPage: 1, scale: 1, pdfDoc: { numPages: 1 }, viewMode: 'single',
    annotations, measureScale: null, detectedScale: null, selectedAnnotations: [], selectedAnnotation: null,
    undoStack: [], redoStack: [], savedUndoStackLength: 0, _eigenViewportsGelezen: true, ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

/** The markups as text, without the note that lives in memory only: what "nothing changed" compares. */
const filed = (annotations) => JSON.stringify(annotations.map(({ outlineNote: _note, ...rest }) => rest));

/** A scale that is in the file: a viewport over the whole sheet at `pixelsPerUnit` to the `unit`. */
const fileViewport = (pixelsPerUnit, unit) => ({ id: 'file-viewport', type: 'viewport', page: 1, x: 0, y: 0, width: 842, height: 1191, pixelsPerUnit, unit });

/**
 * The rounding bound worked from the file's own numbers, in the units of
 * /Vertices squared: with every coordinate written to `decimals` places each
 * is off by at most d = 10^-decimals / 2, and a ring's area by at most
 * d × (its perimeter measured as |dx| + |dy| per edge) + (its vertices) × d².
 */
function workedSlack(dict, decimals) {
  const d = 10 ** -decimals / 2;
  const rings = [numbers(dict, 'Vertices'), ...(numbers(dict, 'OPS_Holes') || [])].map(pairs);
  let slack = 0;
  for (const ring of rings) {
    let p1 = 0;
    ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]; p1 += Math.abs(b.x - a.x) + Math.abs(b.y - a.y); });
    slack += d * p1 + ring.length * d * d;
  }
  return slack;
}

/**
 * The fixture whose polygon an earlier version moved one vertex of, and the
 * area of that polygon worked from the file's own numbers: the stored
 * number was measured before the move, and moving one vertex by 7 pt along
 * x changes a polygon's area by 7 × the difference in y of its two
 * neighbours / 2.
 */
async function movedFixture() {
  const bytes = await fixture('curved-area-v1-moved-by-older-editor.pdf');
  const dict = measuredDict(await dicts(bytes));
  const v = pairs(numbers(dict, 'Vertices'));
  const shift = 7 * Math.abs(v[6].y - v[4].y) / 2;
  const worked = fileArea(dict);
  assert.equal(shift, 17.71875, "the move changes the area by far more than a label rounds away");
  assert.ok(Math.abs(Math.abs(worked - FIXTURE_VALUE) - shift) <= 1e-9, `polygon ${worked}, stored ${FIXTURE_VALUE}, move ${shift}`);
  return { bytes, worked };
}

test('a measured area whose kept curve is stale is recalculated and flagged on open', async () => {
  const { bytes, worked } = await movedFixture();
  const doc = opened((await reopen(bytes)).models);
  const area = measuredModel(doc.annotations);
  // As read: the file's polygon with the file's number.
  assert.equal(area.measureValue, FIXTURE_VALUE);
  assert.equal(area.measureText, 'Scale not set · 33927.75 pt²');
  assert.equal(pendingValueChange(area), null);
  const rings = JSON.stringify(exactRings(area));
  const fillBefore = JSON.stringify(doc.annotations.find((m) => m.type === 'filledArea'));

  const flagged = reviewStoredAreas(doc);
  assert.equal(flagged.length, 1);
  assert.equal(flagged[0].id, area.id);
  // The number is the polygon's now, and the markup says what it was.
  assert.ok(Math.abs(area.measureValue - worked) <= 1e-9, `recalculated ${area.measureValue}, worked ${worked}`);
  assert.equal(area.measureUnit, 'pt²');
  assert.equal(area.measureText, formatMeasurement({ value: worked, unit: 'pt²', calibrated: false }));
  const record = pendingValueChange(area);
  assert.ok(record, 'flagged');
  assert.equal(record.reason, 'curve-stale');
  assert.equal(record.from, FIXTURE_VALUE);
  assert.equal(record.unit, 'pt²');
  assert.equal(record.text, 'Scale not set · 33927.75 pt²');
  assert.equal(record.to, area.measureValue);
  // The shape is the file's, untouched, and so is the markup beside it.
  assert.equal(JSON.stringify(exactRings(area)), rings);
  assert.equal(isCurved(area), false);
  assert.equal(JSON.stringify(doc.annotations.find((m) => m.type === 'filledArea')), fillBefore);
  // A second look flags nothing more.
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(pendingValueChanges(doc.annotations).length, 1);

  // Saved: the corrected number with its record, the stale curve gone, no
  // note left for a later open.
  const saved = await save(bytes, [...doc.annotations]);
  const dict = measuredDict(await dicts(saved));
  assert.ok(Math.abs(dict.lookup(N('OPS_MeasureValue')).asNumber() - worked) <= 1e-9);
  assert.equal(JSON.parse(text(dict, 'OPS_ValueChangeV1')).reason, 'curve-stale');
  assert.equal(dict.get(N('OPS_CurveV1')), undefined);
  assert.equal(dict.get(N('OPS_OutlineNoteV1')), undefined);
  // Reopened: still flagged, nothing recalculated again; acknowledged, quiet over a save.
  const again = opened((await reopen(saved)).models);
  assert.equal(reviewStoredAreas(again).length, 0);
  const pending = pendingValueChanges(again.annotations);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].valueChange.from, FIXTURE_VALUE);
  assert.ok(Math.abs(pending[0].measureValue - worked) <= 1e-9);
  assert.equal(acknowledgeValueChange(pending[0]), true);
  const quiet = opened((await reopen(await save(saved, [...again.annotations]))).models);
  assert.equal(reviewStoredAreas(quiet).length, 0);
  assert.equal(pendingValueChanges(quiet.annotations).length, 0);
  assert.ok(Math.abs(measuredModel(quiet.annotations).measureValue - worked) <= 1e-9);
});

test('a stale curve beside the number of its polygon changes nothing', async () => {
  // The earlier version moved the vertex and measured again: the number in
  // the file is the polygon's.
  const { bytes, worked } = await movedFixture();
  const consistent = await edited(bytes, (dict, context) => dict.set(N('OPS_MeasureValue'), context.obj(worked)));
  const doc = opened((await reopen(consistent)).models);
  const before = filed(doc.annotations);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.equal(filed(doc.annotations), before);
  // The note is closed on the markup itself.
  assert.equal('outlineNote' in measuredModel(doc.annotations), false);
  // Settled: a later recalculation gives the same number, without a flag.
  recalculateAllMeasurements();
  assert.equal(pendingValueChanges(doc.annotations).length, 0);
  assert.ok(Math.abs(measuredModel(doc.annotations).measureValue - worked) <= 1e-9);
  // And its save leaves no note.
  const dict = measuredDict(await dicts(await save(consistent, [...doc.annotations])));
  assert.equal(dict.get(N('OPS_OutlineNoteV1')), undefined);
  assert.equal(dict.get(N('OPS_ValueChangeV1')), undefined);
});

test('a stale curve that cannot be compared stays as filed, is noted in the file, and is flagged by the recalculation that replaces it', async () => {
  const { bytes, worked } = await movedFixture();
  // The sheet has a scale in feet; the number in the file is in points.
  const FEET = { pixelsPerUnit: 18, unit: 'ft' };
  for (const extra of [{ measureScale: FEET }, { _eigenViewportsGelezen: false }]) {
    const doc = opened((await reopen(bytes)).models, extra);
    const before = JSON.stringify(doc.annotations);
    assert.equal(reviewStoredAreas(doc).length, 0, JSON.stringify(extra));
    assert.equal(JSON.stringify(doc.annotations), before, 'nothing about it changes on open');
  }
  const doc = opened((await reopen(bytes)).models, { measureScale: FEET });
  assert.equal(reviewStoredAreas(doc).length, 0);
  // Saved as it is: the number as filed, the stale curve dropped, the note kept.
  const saved = await save(bytes, [...doc.annotations], { measureScale: FEET });
  const dict = measuredDict(await dicts(saved));
  assert.equal(dict.lookup(N('OPS_MeasureValue')).asNumber(), FIXTURE_VALUE);
  assert.equal(dict.get(N('OPS_CurveV1')), undefined);
  // A vertex of this polygon was moved 7 pt, far past the rounding of its
  // decimals: the shape was changed, not rounded, so no rounding slack is
  // carried and the number is compared with the arithmetic bound alone.
  const note = JSON.parse(text(dict, 'OPS_OutlineNoteV1'));
  assert.equal(note.reason, 'curve-stale');
  assert.equal(note.value, FIXTURE_VALUE);
  assert.deepEqual(Object.keys(note).sort(), ['reason', 'value']);
  assert.equal(dict.get(N('OPS_ValueChangeV1')), undefined);

  // Reopened where it can be compared: flagged then.
  const later = opened((await reopen(saved)).models);
  assert.equal(reviewStoredAreas(later).length, 1);
  const first = measuredModel(later.annotations);
  assert.equal(pendingValueChange(first).reason, 'curve-stale');
  assert.equal(pendingValueChange(first).from, FIXTURE_VALUE);
  assert.ok(Math.abs(first.measureValue - worked) <= 1e-9);

  // Or recalculated before that (the scale of the sheet is set again):
  // flagged by that recalculation, with the number it replaced.
  const rescaled = opened((await reopen(saved)).models, { measureScale: FEET });
  assert.equal(reviewStoredAreas(rescaled).length, 0);
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  const second = measuredModel(rescaled.annotations);
  assert.equal(second.measureUnit, 'mm²');
  assert.ok(Math.abs(second.measureValue - worked / 4) <= 1e-9, `at 2 pt to the mm: ${second.measureValue}, worked ${worked / 4}`);
  const record = pendingValueChange(second);
  assert.ok(record, 'flagged by the recalculation');
  assert.equal(record.reason, 'curve-stale');
  assert.equal(record.from, FIXTURE_VALUE);
  assert.equal(record.text, 'Scale not set · 33927.75 pt²');
});

test('a note beside another number than the one it was written for says nothing', async () => {
  const { bytes, worked } = await movedFixture();
  const doc = opened((await reopen(bytes)).models, { measureScale: { pixelsPerUnit: 18, unit: 'ft' } });
  reviewStoredAreas(doc);
  const noted = await save(bytes, [...doc.annotations], { measureScale: { pixelsPerUnit: 18, unit: 'ft' } });
  // A writer that does not know the key measured the polygon again and carried the note along.
  const measuredAgain = await edited(noted, (dict, context) => dict.set(N('OPS_MeasureValue'), context.obj(worked + 5)));
  const back = opened((await reopen(measuredAgain)).models);
  assert.equal(reviewStoredAreas(back).length, 0);
  assert.equal(measuredModel(back.annotations).measureValue, worked + 5);
  recalculateAllMeasurements();
  assert.equal(pendingValueChanges(back.annotations).length, 0);
  // A note that is not whole is not used either.
  for (const note of ['{"reason":"other","value":33927.75}', '{"reason":"curve-stale"}', 'not json']) {
    const other = await edited(noted, (dict) => dict.set(N('OPS_OutlineNoteV1'), PDFString.of(note)));
    assert.equal(measuredModel((await reopen(other)).models).outlineNote, undefined, note);
  }
});

// ── 6b-1. only at a scale that is the file's own ───────────────────────────

test('a stale curve is not judged at a scale this machine supplies', async () => {
  // A curved area with a hole measured at 2 pt to the millimetre, with no
  // scale in the file; then another program moves one vertex by 7 pt.
  const source = measured(square(MIXED), [hole()]);
  const POINTS = MIXED_STEPS - HOLE; // 34767.984375 pt²
  assert.equal(source.measureValue, POINTS);
  const MADE = POINTS / 4; // 8691.99609375 mm²
  Object.assign(source, { measureValue: MADE, measureUnit: 'mm²', measureText: formatMeasurement({ value: MADE, unit: 'mm²', calibrated: true }) });
  const moved = await edited(await save(await sheet(), [source]), (dict) => {
    const v = dict.lookup(N('Vertices'), PDFArray);
    v.set(40, PDFNumber.of(v.lookup(40).asNumber() + 7));
  });
  const worked = fileArea(measuredDict(await dicts(moved))); // the polygon in the file, pt²
  assert.ok(Math.abs(worked - POINTS) > 10, `the move changed the polygon by ${worked - POINTS} pt²`);

  // Scales that are not the file's: the preference, the document-wide scale
  // kept beside the file's path, a sheet scale migrated from it, at the
  // scale it was made at or at another. Nothing is compared, nothing changes.
  const MM4 = { pixelsPerUnit: 4, unit: 'mm' };
  const MM2 = { pixelsPerUnit: 2, unit: 'mm' };
  const machines = [
    ['a preference of 4 pt/mm', {}, MM4],
    ['a preference of 2 pt/mm', {}, MM2],
    ['a document scale of 4 pt/mm', { measureScale: MM4 }, null],
    ['a migrated sheet scale of 4 pt/mm', { pageScales: { 1: { ...MM4, method: 'legacy' } } }, null],
    ['a scale bar on another sheet', { extraAnnotations: [{ id: 'bar', type: 'scaleBar', page: 2, ...MM4 }] }, null],
  ];
  try {
    for (const [name, { extraAnnotations = [], ...extra }, preference] of machines) {
      const doc = opened([...(await reopen(moved)).models, ...extraAnnotations], extra);
      state.preferences.measureScale = preference;
      const area = measuredModel(doc.annotations);
      const before = JSON.stringify(doc.annotations);
      assert.equal(reviewStoredAreas(doc).length, 0, name);
      assert.equal(JSON.stringify(doc.annotations), before, `${name}: nothing changes`);
      assert.equal(area.measureValue, MADE, name);
      assert.equal(area.outlineNote.value, MADE, `${name}: the note stays open`);
      assert.equal(pendingValueChange(area), null, name);
    }
    // The file's own scale (a viewport over the sheet), whatever the machine
    // prefers: compared at it, recalculated to the polygon's area, flagged.
    for (const preference of [null, MM4]) {
      const doc = opened([fileViewport(2, 'mm'), ...(await reopen(moved)).models]);
      state.preferences.measureScale = preference;
      assert.equal(reviewStoredAreas(doc).length, 1);
      const area = measuredModel(doc.annotations);
      assert.equal(area.measureUnit, 'mm²');
      assert.ok(Math.abs(area.measureValue - worked / 4) <= 1e-9, `${area.measureValue}, worked ${worked / 4}`);
      assert.equal(pendingValueChange(area).from, MADE);
      assert.equal(pendingValueChange(area).reason, 'curve-stale');
    }
  } finally {
    state.preferences.measureScale = null;
  }
});

// ── 6b-2. never a silent change, never a change within the bound ───────────

/** The moved fixture with `value` as its stored number and the label that value has. */
async function movedWithValue(bytes, value) {
  return edited(bytes, (dict, context) => {
    dict.set(N('OPS_MeasureValue'), context.obj(value));
    dict.set(N('Contents'), PDFHexString.fromText(formatMeasurement({ value, unit: 'pt²', calibrated: false })));
  });
}

test('a stored value that is not the polygon\'s is flagged even when its label reads the same', async () => {
  const { bytes, worked } = await movedFixture();
  // A thousandth of a pt² off: far past the bound, below what two decimals show.
  const off = worked + 0.001;
  const file = await movedWithValue(bytes, off);
  for (const atOpen of [true, false]) {
    // Compared on open; or not comparable then (the file's scales not read
    // yet) and replaced by a recalculation later.
    const doc = opened((await reopen(file)).models, atOpen ? {} : { _eigenViewportsGelezen: false });
    const area = measuredModel(doc.annotations);
    const label = area.measureText;
    assert.equal(area.measureValue, off);
    const flagged = reviewStoredAreas(doc).length;
    if (!atOpen) {
      assert.equal(flagged, 0);
      assert.equal(area.measureValue, off, 'as filed until it is recalculated');
      recalculateAllMeasurements();
    } else {
      assert.equal(flagged, 1);
    }
    assert.ok(Math.abs(area.measureValue - worked) <= 1e-9, `recalculated ${area.measureValue}`);
    const record = pendingValueChange(area);
    assert.ok(record, `flagged (${atOpen ? 'on open' : 'by the recalculation'})`);
    assert.equal(record.from, off);
    assert.equal(record.reason, 'curve-stale');
    // The label reads what it read before: only the record says the value changed.
    assert.equal(area.measureText, label);
    assert.equal(record.text, label);
  }
});

test('a stored value within the bound of the polygon\'s area stays exactly as filed', async () => {
  const { bytes, worked } = await movedFixture();
  // 1e-5 pt² off: inside the arithmetic bound of a 34000 pt² area (1e-6 + 1e-9 × area).
  const near = worked + 1e-5;
  assert.notEqual(near, worked);
  const file = await movedWithValue(bytes, near);
  const doc = opened((await reopen(file)).models);
  const area = measuredModel(doc.annotations);
  const before = filed(doc.annotations);
  assert.equal(reviewStoredAreas(doc).length, 0);
  assert.ok(Object.is(area.measureValue, near), `the stored value is untouched: ${area.measureValue}`);
  assert.equal(filed(doc.annotations), before);
  assert.equal(pendingValueChange(area), null);
  const dict = measuredDict(await dicts(await save(file, [...doc.annotations])));
  assert.ok(Object.is(dict.lookup(N('OPS_MeasureValue')).asNumber(), near), 'and is saved as it was');
  assert.equal(dict.get(N('OPS_ValueChangeV1')), undefined);
  assert.equal(dict.get(N('OPS_OutlineNoteV1')), undefined);
});

// ── 6b-3. a polygon another writer saved with fewer decimals ───────────────
// The shape was not changed, only written shorter. Past the rounding of a
// page-space round trip the kept curve no longer fits, and the polygon's
// area lies a little off the stored number: by no more than the bound that
// follows from the decimals in the file (saver/area-arcs.js roundingSlack).

/** `bytes` with every number of /Vertices and /OPS_Holes of its measured area rounded to `decimals` places. */
async function rewrittenWith(bytes, decimals, more = () => {}) {
  const round = (x) => Number(x.toFixed(decimals));
  return edited(bytes, (dict, context) => {
    const rewrite = (arr) => { for (let i = 0; i < arr.size(); i++) arr.set(i, PDFNumber.of(round(arr.lookup(i).asNumber()))); };
    rewrite(dict.lookup(N('Vertices'), PDFArray));
    for (const ring of dict.lookup(N('OPS_Holes'), PDFArray).asArray()) rewrite(ring);
    more(dict, context);
  });
}

// Coordinates that do not end on a short decimal.
const awkwardRing = (ring) => ring.map((p, i) => ({ ...p, x: p.x + 0.123456789 + i / 7, y: p.y + 0.987654321 - i / 11 }));

for (const page of [{}, { rotation: 90, crop: true, userUnit: 2 }]) {
  const where = page.userUnit ? ' (/Rotate 90, CropBox, /UserUnit 2)' : '';
  const unit2 = (page.userUnit || 1) ** 2; // the editor's pt² to one page unit squared

  // On the plain sheet four decimals are within the rounding of a round
  // trip (one part in a million of a coordinate of a few hundred). On the
  // other sheet the coordinates are smaller and worth two points each, so
  // four decimals already fall outside it and are bounded like three.
  if (!page.userUnit) test('four decimals are within the rounding of a round trip: the curve comes back', async () => {
    const source = measured(awkwardRing(square(MIXED)), [awkwardRing(hole()), awkwardRing(hole2())]);
    const file = await rewrittenWith(await save(await sheet(page), [source]), 4);
    const doc = opened((await reopen(file)).models);
    const area = measuredModel(doc.annotations);
    assert.equal(isCurved(area), true);
    assert.equal(area.outlineNote, undefined);
    const before = JSON.stringify(doc.annotations);
    assert.equal(reviewStoredAreas(doc).length, 0);
    assert.equal(JSON.stringify(doc.annotations), before);
    assert.equal(area.measureValue, source.measureValue);
  });

  for (const decimals of page.userUnit ? [4, 3, 2] : [3, 2]) {
    test(`${decimals} decimals: the polygon is read as filed, and its stored value is left alone within the bound of that rounding${where}`, async () => {
      const source = measured(awkwardRing(square(MIXED)), [awkwardRing(hole()), awkwardRing(hole2())]);
      const file = await rewrittenWith(await save(await sheet(page), [source]), decimals);
      const dict = measuredDict(await dicts(file));
      // Worked from the file: the bound, and the polygon's area; both in the editor's pt².
      const slack = workedSlack(dict, decimals) * unit2;
      const polygon = fileArea(dict) * unit2;
      const apart = Math.abs(polygon - source.measureValue);
      assert.ok(apart <= slack, `the polygon is ${apart} pt² from the stored value, the bound is ${slack}`);
      if (decimals <= 3) assert.ok(apart > 1e-3, `and further than arithmetic alone allows: ${apart}`);

      const doc = opened((await reopen(file)).models);
      const area = measuredModel(doc.annotations);
      assert.equal(isCurved(area), false, 'the kept curve no longer fits');
      assert.ok(Math.abs(area.outlineNote.slack - slack) <= 1e-9 * slack, `slack ${area.outlineNote.slack}, worked ${slack}`);
      const before = filed(doc.annotations);
      assert.equal(reviewStoredAreas(doc).length, 0);
      assert.ok(Object.is(area.measureValue, source.measureValue), 'the stored value is untouched');
      assert.equal(area.measureText, source.measureText);
      assert.equal(filed(doc.annotations), before);
      assert.equal(pendingValueChange(area), null);
      // A later recalculation gives the polygon's area, which is the same
      // number within the bound: no flag.
      recalculateAllMeasurements();
      assert.equal(pendingValueChanges(doc.annotations).length, 0);
      const saved = measuredDict(await dicts(await save(file, [...opened((await reopen(file)).models).annotations])));
      assert.equal(saved.get(N('OPS_ValueChangeV1')), undefined);
    });
  }

  test(`two decimals, the stored value just outside the bound: flagged; just inside: left alone${where}`, async () => {
    const source = measured(awkwardRing(square(MIXED)), [awkwardRing(hole()), awkwardRing(hole2())]);
    const first = await save(await sheet(page), [source]);
    const plain = measuredDict(await dicts(await rewrittenWith(first, 2)));
    const slack = workedSlack(plain, 2) * unit2;
    const polygon = fileArea(plain) * unit2;
    const withValue = (value) => rewrittenWith(first, 2, (dict, context) => dict.set(N('OPS_MeasureValue'), context.obj(value)));
    // 5 % past the bound (the arithmetic bound beside it is below 1e-3 of it).
    const outside = polygon + slack * 1.05;
    const out = opened((await reopen(await withValue(outside))).models);
    assert.equal(reviewStoredAreas(out).length, 1);
    const flagged = measuredModel(out.annotations);
    assert.equal(pendingValueChange(flagged).reason, 'curve-stale');
    assert.equal(pendingValueChange(flagged).from, outside);
    assert.ok(Math.abs(flagged.measureValue - polygon) <= 1e-6, `recalculated ${flagged.measureValue}, the polygon is ${polygon}`);
    // 5 % inside it.
    const inside = polygon + slack * 0.95;
    const within = opened((await reopen(await withValue(inside))).models);
    assert.equal(reviewStoredAreas(within).length, 0);
    assert.ok(Object.is(measuredModel(within.annotations).measureValue, inside));
    assert.equal(pendingValueChange(measuredModel(within.annotations)), null);
  });
}

// ── 6b-5. the rounding bound is only for rounding ──────────────────────────

test('a polygon rounded and also changed: the rounding bound is not used, the number is compared with arithmetic alone', async () => {
  const source = measured(awkwardRing(square(MIXED)), [awkwardRing(hole()), awkwardRing(hole2())]);
  const first = await save(await sheet(), [source]);
  // Every coordinate to two decimals (d = 0.005 pt), and one of them moved
  // 0.03 pt further: past what that rounding can do.
  const file = await rewrittenWith(first, 2, (dict, context) => {
    const v = numbers(dict, 'Vertices');
    v[10] = Number((v[10] + 0.03).toFixed(2));
    dict.set(N('Vertices'), context.obj(v));
  });
  const dict = measuredDict(await dicts(file));
  const slack = workedSlack(dict, 2);
  const polygon = fileArea(dict);
  const apart = Math.abs(polygon - source.measureValue);
  // Within the bound the decimals alone would give: before, it was passed by.
  assert.ok(apart <= slack, `the polygon is ${apart} pt² from the stored value, the rounding bound is ${slack}`);
  assert.ok(apart > 1e-3, `far past the arithmetic bound: ${apart}`);
  const doc = opened((await reopen(file)).models);
  const area = measuredModel(doc.annotations);
  assert.equal(area.outlineNote.slack, undefined, 'no rounding slack for a changed shape');
  assert.equal(reviewStoredAreas(doc).length, 1);
  assert.ok(Math.abs(area.measureValue - polygon) <= 1e-6, `recalculated ${area.measureValue}, the polygon is ${polygon}`);
  assert.equal(pendingValueChange(area).reason, 'curve-stale');
  assert.equal(pendingValueChange(area).from, source.measureValue);
});

test('a slack read from the file is held to the rounding of whole page units', async () => {
  const { bytes, worked } = await movedFixture();
  // Noted where it could not be compared (a scale this machine supplies).
  const FEET = { pixelsPerUnit: 18, unit: 'ft' };
  const noted = await save(bytes, [...opened((await reopen(bytes)).models, { measureScale: FEET }).annotations], { measureScale: FEET });
  const polygon = measuredModel(opened((await reopen(noted)).models).annotations);
  const ceiling = slackCeiling([polygon.points, ...(polygon.holes || [])]);
  // Worked: d = 0.5 pt on every coordinate of the 49 + 19 + 4 points.
  assert.ok(ceiling > 17.71875, `the ceiling ${ceiling} is wider than the 7 pt move`);
  for (const [name, factor, flagged] of [['just past the ceiling', 1.05, 1], ['just inside it', 0.95, 0]]) {
    const value = worked + ceiling * factor;
    const hostile = await edited(noted, (dict, context) => {
      dict.set(N('OPS_MeasureValue'), context.obj(value));
      dict.set(N('OPS_OutlineNoteV1'), PDFString.of(JSON.stringify({ reason: 'curve-stale', value, slack: 1e12 })));
    });
    const doc = opened((await reopen(hostile)).models);
    const area = measuredModel(doc.annotations);
    assert.ok(Math.abs(area.outlineNote.slack - ceiling) <= 1e-9 * ceiling, `${name}: slack ${area.outlineNote.slack}, ceiling ${ceiling}`);
    assert.equal(reviewStoredAreas(doc).length, flagged, name);
    if (flagged) assert.ok(Math.abs(area.measureValue - worked) <= 1e-9, `${name}: recalculated ${area.measureValue}`);
    else assert.equal(area.measureValue, value, `${name}: as filed`);
  }
});

test('rings within the reach of the rounding of each other: the rounding bound is not used', async () => {
  const OFF = 0.123456789;
  const rect = (x0, y0, x1, y1) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }]
    .map((p) => ({ x: p.x + OFF, y: p.y + OFF }));
  const outer = square(MIXED).map((p) => ({ ...p, x: p.x + OFF, y: p.y + OFF }));
  for (const [gap, flagged] of [[0.008, 1], [0.5, 0]]) {
    // Two cut-outs side by side, `gap` pt apart; two decimals move a point by up to 0.005 pt on each axis.
    const source = measured(outer, [rect(150, 250, 200, 300), rect(200 + gap, 250, 240, 300)]);
    const file = await rewrittenWith(await save(await sheet(), [source]), 2);
    const dict = measuredDict(await dicts(file));
    const apart = Math.abs(fileArea(dict) - source.measureValue);
    assert.ok(apart > 1e-4 && apart <= workedSlack(dict, 2), `gap ${gap}: ${apart}`);
    const doc = opened((await reopen(file)).models);
    const area = measuredModel(doc.annotations);
    assert.ok(area.outlineNote.slack > 0, `gap ${gap}: the curve's steps, rounded`);
    assert.equal(reviewStoredAreas(doc).length, flagged, `gap ${gap}`);
    if (!flagged) assert.ok(Object.is(area.measureValue, source.measureValue), 'apart: as filed');
    else assert.equal(pendingValueChange(area).reason, 'curve-stale');
  }
});

test('a number under two file scales: the review and the crossing marks give the same result in either order', async () => {
  const { bytes: moved } = await movedFixture();
  // Its number as measured at 2 pt to the millimetre: comparable in mm² under either scale.
  const MADE = FIXTURE_VALUE / 4;
  const bytes = await edited(moved, (dict, context) => {
    dict.set(N('OPS_MeasureValue'), context.obj(MADE));
    dict.set(N('OPS_MeasureUnit'), PDFHexString.fromText('mm²'));
  });
  // The area spans x 46 to 280: under both viewports of the file, none chosen.
  const left = { id: 'vp-left', type: 'viewport', page: 1, x: 0, y: 0, width: 190, height: 1191, pixelsPerUnit: 2, unit: 'mm' };
  const right = { id: 'vp-right', type: 'viewport', page: 1, x: 190, y: 0, width: 652, height: 1191, pixelsPerUnit: 4, unit: 'mm' };
  const run = async (first) => {
    const doc = opened([left, right, ...(await reopen(bytes)).models]);
    if (first === 'marks') { syncCrossingLabels(doc); reviewStoredAreas(doc); } else { reviewStoredAreas(doc); syncCrossingLabels(doc); }
    const { id: _id, measureFiled: _filed, ...area } = JSON.parse(JSON.stringify(measuredModel(doc.annotations)));
    return area;
  };
  const marksFirst = await run('marks');
  const reviewFirst = await run('review');
  // Before, the review on its own recalculated it (8477.51) and flagged it,
  // and after the marks it was passed by as the file's own value.
  assert.equal(marksFirst.measureValue, MADE, 'as filed');
  assert.equal(marksFirst.valueChange, undefined, 'not flagged');
  assert.deepEqual(reviewFirst, marksFirst);
});

// ── 6b-4. undo ─────────────────────────────────────────────────────────────

test('undoing the recalculation that was flagged brings back the filed value with its open note; redo flags it again', async () => {
  const { bytes, worked } = await movedFixture();
  // Not comparable on open: a scale this machine supplies.
  const doc = opened((await reopen(bytes)).models, { measureScale: { pixelsPerUnit: 18, unit: 'ft' } });
  assert.equal(reviewStoredAreas(doc).length, 0);
  const area = () => measuredModel(state.documents[0].annotations);
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  assert.ok(Math.abs(area().measureValue - worked / 4) <= 1e-9);
  assert.equal(pendingValueChange(area()).from, FIXTURE_VALUE);
  assert.equal('outlineNote' in area(), false, 'the note is closed with the recalculation');
  await undo();
  assert.equal(area().measureValue, FIXTURE_VALUE, 'undo: the filed value');
  assert.equal(area().measureUnit, 'pt²');
  assert.equal(pendingValueChange(area()), null);
  assert.equal(area().outlineNote.value, FIXTURE_VALUE, 'and its note, open again');
  await redo();
  assert.ok(Math.abs(area().measureValue - worked / 4) <= 1e-9);
  assert.equal(pendingValueChange(area()).from, FIXTURE_VALUE, 'redo: flagged again');
});

test('a note closed on open is not opened again by an undo', async () => {
  // The stored value is the polygon's: the note is closed when the file is read.
  const { bytes, worked } = await movedFixture();
  const consistent = await edited(bytes, (dict, context) => dict.set(N('OPS_MeasureValue'), context.obj(worked)));
  opened((await reopen(consistent)).models);
  const area = () => measuredModel(state.documents[0].annotations);
  assert.equal(reviewStoredAreas(state.documents[0]).length, 0);
  assert.equal('outlineNote' in area(), false);
  // A scale is set and taken back, and set again.
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  assert.equal(pendingValueChanges(state.documents[0].annotations).length, 0);
  await undo();
  assert.equal(area().measureValue, worked, 'undo: the value as it was');
  assert.equal('outlineNote' in area(), false, 'no note comes back with it');
  applyPageScale({ pixelsPerUnit: 3, unit: 'in' }, [1]);
  assert.ok(Math.abs(area().measureValue - worked / 9) <= 1e-9);
  assert.equal(pendingValueChanges(state.documents[0].annotations).length, 0, 'and nothing is flagged');
});

// ── 6c. a curve that was never kept ────────────────────────────────────────
// Before the arc keys a curved measured area was saved as its bare vertices
// with the number of the curved shape, and the same is left of an area with
// the parallel arc keys after that version saved it. Nothing in such a file
// holds the curve, and a number that is not the area of its outline has
// other causes as well (a scale that is not in the file, another program's
// value). So it is read as it is filed and is not flagged: this records
// that limit, it does not approve of it.

for (const name of ['curved-area-before-arc-keys.pdf', 'curved-area-parallel-arc-keys-resaved-by-older-editor.pdf']) {
  test(`${name}: a curve that is not in the file cannot be told, so the area is left as filed`, async () => {
    const bytes = await fixture(name);
    const dict = measuredDict(await dicts(bytes));
    for (const key of ['OPS_CurveV1', 'OPS_ArcFlags', 'OPS_ArcBulges', 'OPS_HoleArcFlags', 'OPS_HoleArcBulges']) assert.equal(dict.get(N(key)), undefined, key);
    assert.equal(numbers(dict, 'Vertices').length / 2, 4, 'bare vertices');
    // The straight shape in the file: 180² less holes of 72² and 30².
    assert.equal(fileArea(dict), 180 * 180 - 72 * 72 - 30 * 30);
    assert.equal(dict.lookup(N('OPS_MeasureValue')).asNumber(), FIXTURE_VALUE);
    const doc = opened((await reopen(bytes)).models);
    const area = measuredModel(doc.annotations);
    assert.equal(area.outlineNote, undefined);
    const before = JSON.stringify(doc.annotations);
    assert.equal(reviewStoredAreas(doc).length, 0);
    assert.equal(JSON.stringify(doc.annotations), before);
    assert.equal(area.measureValue, FIXTURE_VALUE);
    assert.equal(isCurved(area), false);
  });
}

// ── 1. earlier versions ────────────────────────────────────────────────────

test('a file of this version saved again by an earlier version: its polygon has the stored area, and the curve comes back exactly', async () => {
  const bytes = await fixture('curved-area-v1-resaved-by-older-editor.pdf');
  // What the earlier version wrote: the polygon of 49 points and the rings
  // of 19, the stored number, and the key it does not know, carried along.
  const dict = measuredDict(await dicts(bytes));
  assert.equal(numbers(dict, 'Vertices').length / 2, 49);
  assert.deepEqual(numbers(dict, 'OPS_Holes').map((ring) => ring.length / 2), [19, 19]);
  assert.equal(dict.lookup(N('OPS_MeasureValue')).asNumber(), FIXTURE_VALUE);
  assert.ok(Math.abs(fileArea(dict) - FIXTURE_VALUE) <= 1e-9, `the earlier version's polygon measures ${fileArea(dict)}`);
  assert.ok(text(dict, 'OPS_CurveV1'));
  // This version: the curved model, bit for bit.
  const { models } = await reopen(bytes);
  assert.equal(models.length, 2, 'both markups are kept');
  const back = measuredModel(models);
  assert.deepStrictEqual(exactRings(back), [exact(square(MIXED)), exact(hole()), exact(hole2())]);
  assert.equal(back.measureValue, FIXTURE_VALUE);
  assert.equal(nettoVlakOppervlak(back.points, back.holes), FIXTURE_VALUE);
  // The filled area beside it kept its arcs through the earlier version too.
  const fill = models.find((m) => m.type === 'filledArea');
  assert.deepStrictEqual(exactRings(fill), [exact(square(MIXED, 300)), exact(hole(300)), exact(hole2(300))]);
});

test('a file of this version whose polygon an earlier version changed: the changed polygon, straight', async () => {
  const bytes = await fixture('curved-area-v1-moved-by-older-editor.pdf');
  const back = measuredModel((await reopen(bytes)).models);
  assert.equal(back.points.length, 49);
  assert.equal(isCurved(back), false);
  assert.deepEqual(back.holes.map((ring) => ring.length), [19, 19]);
  // Point 5 was moved 7 pt to the right there: it is where that version put it.
  const original = (await reopen(await save(await sheet(), [measured(square(MIXED), [hole(), hole2()])]))).models[0];
  const dictNow = measuredDict(await dicts(await save(bytes, [back])));
  assert.equal(dictNow.get(N('OPS_CurveV1')), undefined, 'the stale curve is dropped on the next save');
  const stepsOfOriginal = pairs(numbers((await dicts(await save(await sheet(), [original])))[0], 'Vertices'));
  const [x5] = [pairs(numbers(dictNow, 'Vertices'))[5].x];
  assert.ok(Math.abs(x5 - (stepsOfOriginal[5].x + 7)) <= 1e-9, `point 5 at ${x5}`);
});

test('a curved measured area from before the arc keys loads as its file holds it: straight, with its stored number', async () => {
  const back = measuredModel((await reopen(await fixture('curved-area-before-arc-keys.pdf'))).models);
  assert.deepStrictEqual(exact(back.points), exact(square()));
  assert.equal(isCurved(back), false);
  assert.equal(back.measureValue, FIXTURE_VALUE);
});

test('a measured area with the parallel arc keys reads exactly, a two-point ring before its holes included', async () => {
  const bytes = await fixture('curved-area-parallel-arc-keys.pdf');
  const dict = measuredDict(await dicts(bytes));
  assert.equal(numbers(dict, 'Vertices').length / 2, 4, 'bare vertices');
  assert.deepEqual(numbers(dict, 'OPS_ArcBulges'), [-0.6, -0.3, 0, 0.15]);
  assert.deepEqual(numbers(dict, 'OPS_Holes').map((ring) => ring.length / 2), [2, 4, 4]);
  const { models } = await reopen(bytes);
  for (const [m, dx] of [[measuredModel(models), 0], [models.find((x) => x.type === 'filledArea'), 300]]) {
    assert.deepStrictEqual(exactRings(m), [exact(square(MIXED, dx)), exact(hole(dx)), exact(hole2(dx))], m.type);
  }
  assert.equal(measuredModel(models).measureValue, FIXTURE_VALUE);
  // Saved by this version it takes the new form, with the same model.
  const again = await save(bytes, models);
  const now = measuredDict(await dicts(again));
  assert.equal(numbers(now, 'Vertices').length / 2, 49);
  assert.equal(now.get(N('OPS_ArcFlags')), undefined);
  assert.ok(Math.abs(fileArea(now) - FIXTURE_VALUE) <= 1e-9);
  assert.deepStrictEqual(exactRings(measuredModel((await reopen(again)).models)), [exact(square(MIXED)), exact(hole()), exact(hole2())]);
});

// ── 8. recalculation after reopening ───────────────────────────────────────

test('a reopened curved area recalculates to the worked value under a page scale and inside a viewport with its own', async () => {
  const bytes = await save(await sheet(), [measured(square(MIXED), [hole()])]);
  const back = (await reopen(bytes)).models[0];
  const open = (annotations) => {
    state.documents = [{ id: `scale-${Math.random()}`, currentPage: 1, scale: 1, pdfDoc: { numPages: 1 }, viewMode: 'single',
      annotations, measureScale: null, detectedScale: null, selectedAnnotations: [], selectedAnnotation: null,
      undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
    state.activeDocumentIndex = 0;
    state.preferences.measureScale = null;
    invalidateScaleRegionCache();
  };
  const POINTS = MIXED_STEPS - HOLE; // 34767.984375 pt²
  // The page calibrated at 2 pt to the millimetre: a quarter as many mm².
  open([back]);
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  assert.equal(back.measureUnit, 'mm²');
  assert.ok(Math.abs(back.measureValue - POINTS / 4) <= 1e-9, `page scale: ${back.measureValue}, worked ${POINTS / 4}`);
  assert.equal(POINTS / 4, 8691.99609375);
  // A viewport over the area at 3 pt to the inch wins over the page: a ninth.
  const viewport = { id: 'vp', type: 'viewport', page: 1, x: 0, y: 0, width: 600, height: 600, pixelsPerUnit: 3, unit: 'in' };
  open([viewport, back]);
  applyPageScale({ pixelsPerUnit: 2, unit: 'mm' }, [1]);
  assert.equal(back.measureUnit, 'in²');
  assert.ok(Math.abs(back.measureValue - POINTS / 9) <= 1e-9, `viewport: ${back.measureValue}, worked ${POINTS / 9}`);
  // The straight polygon through the vertices would give 27216 / 9 = 3024.
  assert.ok(Math.abs(back.measureValue - 3024) > 800);
});

// ── 8. the appended save ───────────────────────────────────────────────────

test('the appended save writes an edited curve, and takes the key away when the curves are gone', async () => {
  const first = await save(await sheet({ rotation: 90, crop: true, userUnit: 2 }), [measured(square(MIXED), [hole(), hole2()]), filled(square(MIXED, 300), [hole(300)])]);
  const { models } = await reopen(first);
  for (const m of models) {
    m.points[2].arc = true;
    m.points[2].bulge = 0.45;
    m.holes[0][3].arc = true;
    m.holes[0][3].bulge = -1;
  }
  const want = models.map(exactRings);
  const second = await saveAppended(first, models);
  assert.equal((Buffer.from(second).toString('latin1').match(/%%EOF/gu) || []).length, 2, 'one revision after the file');
  assert.deepStrictEqual(Buffer.from(second.subarray(0, first.length)), Buffer.from(first), 'the file before it is untouched');
  const again = await reopen(second);
  assert.deepStrictEqual(again.models.map(exactRings), want);
  const dict = measuredDict(await dicts(second));
  assert.equal(numbers(dict, 'Vertices').length / 2, 4 + 4 * 15);
  // Every curve taken away: straight rings, and no curve key left behind.
  for (const m of again.models) for (const p of [...m.points, ...m.holes.flat()]) { delete p.arc; delete p.bulge; }
  const third = await saveAppended(second, again.models);
  for (const d of await dicts(third)) {
    for (const key of ['OPS_CurveV1', 'OPS_ArcFlags', 'OPS_ArcBulges', 'OPS_HoleArcFlags', 'OPS_HoleArcBulges']) assert.equal(d.get(N(key)), undefined, key);
    assert.equal(numbers(d, 'Vertices').length / 2, 4);
    assert.equal(/ c$/mu.test(appearanceOps(d)), false);
  }
  assert.equal((await reopen(third)).models.some(isCurved), false);
});

// ── 5. the vertices of holes ───────────────────────────────────────────────

for (const make of [measured, filled]) {
  test(`the holes of a ${make === measured ? 'measured' : 'filled'} area come back bit for bit from the first save, straight or curved`, async () => {
    // 120.7 on this sheet comes back from page space as 120.70000000000005.
    const awkward = (ring) => ring.map((p, i) => ({ ...p, x: p.x + 0.7 + i / 3, y: p.y + 0.7 }));
    for (const holes of [[awkward(hole()), awkward(hole2())], [awkward(hole()).map(({ x, y }) => ({ x, y }))]]) {
      for (const page of [{}, { rotation: 270, crop: true, userUnit: 2.5 }]) {
        const source = make(square(), holes);
        const back = (await reopen(await save(await sheet(page), [source]))).models[0];
        assert.deepStrictEqual(exactRings(back), exactRings(source));
      }
    }
  });
}
