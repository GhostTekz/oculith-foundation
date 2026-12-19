// Curved edges of an area markup: the cubic the appearance draws, the box
// that holds it, and the operators of a ring. Pure geometry, worked by hand.

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  arcCubic, arcExtremes, ringEdges, fileHoles, holeArc, withFileArcs, measuredAreaFile, measuredAreaRings,
  writeAreaCurve, readAreaCurve, CURVE_KEY,
} from './area-arcs.js';
import { buildFilledAreaAP, buildMeasureAreaAP } from './appearance-vectors.js';
import { vlakRect } from './utils.js';

const X = (x) => x;
const Y = (y) => y;

test('the cubic of an arc edge: control points two thirds of the way to the control point', () => {
  // (0, 0) to (90, 0) with bulge 0.4: the control point is (45, 36).
  const { c1, c2 } = arcCubic({ x: 0, y: 0 }, { x: 90, y: 0, arc: true, bulge: 0.4 });
  assert.deepEqual(c1, { x: 30, y: 24 });
  assert.deepEqual(c2, { x: 60, y: 24 });
  // The same curve: at a quarter of the way the quadratic stands at
  // (22.5, 13.5), and so does the cubic.
  const t = 0.25, u = 0.75;
  const cubicY = 3 * u * u * t * c1.y + 3 * u * t * t * c2.y;
  const cubicX = 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * 90;
  assert.ok(Math.abs(cubicX - 22.5) < 1e-12 && Math.abs(cubicY - 13.5) < 1e-12, `${cubicX}, ${cubicY}`);
});

test('the edges of a ring: into each point after the first, the closing edge last', () => {
  const ring = [{ x: 0, y: 0, arc: true, bulge: 0.2 }, { x: 10, y: 0 }, { x: 10, y: 10, arc: true, bulge: -0.1 }];
  assert.deepEqual(ringEdges(ring).map((e) => [e.from.x, e.from.y, e.to.x, e.to.y, e.arc]),
    [[0, 0, 10, 0, false], [10, 0, 10, 10, true], [10, 10, 0, 0, true]]);
});

test('where a curve reaches furthest: between two of the 16 straight steps', () => {
  // (0, 0) to (2400, 3200), a 4000 pt chord, bulge −0.9: control point
  // (4080, −560). x = 8160 t − 5760 t² is furthest at t = 17/24: 2890.
  // y = −1120 t + 4320 t² is lowest at t = 7/54: −1960/27.
  const ring = [{ x: 0, y: 0 }, { x: 2400, y: 3200, arc: true, bulge: -0.9 }, { x: 0, y: 3200 }];
  const found = arcExtremes(ring);
  assert.equal(found.length, 2);
  assert.ok(Math.abs(found[0].x - 2890) < 1e-9, `x ${found[0].x}`);
  assert.ok(Math.abs(found[1].y + 1960 / 27) < 1e-9, `y ${found[1].y}`);
  assert.deepEqual(arcExtremes(ring.map(({ x, y }) => ({ x, y }))), []);
  // The box of the markup holds them, with its 2 pt margin. Taken over the
  // 16 steps alone it ended at 2887.5 + 2: inside the curve.
  const rect = vlakRect({ points: ring }, X, Y, 2);
  assert.ok(Math.abs(rect[2] - 2892) < 1e-9, `right ${rect[2]}`);
  assert.ok(Math.abs(rect[1] - (-1960 / 27 - 2)) < 1e-9, `top ${rect[1]}`);
  assert.deepEqual([rect[0], rect[3]], [-2, 3202]);
  // A curved edge of a hole counts as well.
  const outer = [{ x: -100, y: -10 }, { x: 2500, y: -10 }, { x: 2500, y: 3300 }, { x: -100, y: 3300 }];
  assert.ok(Math.abs(vlakRect({ points: outer, holes: [ring] }, X, Y, 2)[1] - (-1960 / 27 - 2)) < 1e-9);
});

test('the box of a straight area is the box of its vertices, as before', () => {
  const points = [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 90 }, { x: 10, y: 90 }];
  assert.deepEqual(vlakRect({ points }, X, Y, 2), [8, 18, 112, 92]);
});

test('the operators of a straight area are unchanged', () => {
  const points = [{ x: 10, y: 20 }, { x: 110, y: 20 }, { x: 110, y: 90 }, { x: 10, y: 90 }];
  const ring = '10 20 m\n110 20 l\n110 90 l\n10 90 l\nh\n';
  const built = buildFilledAreaAP({ points, X, Y, fillColorHex: '#ff0000', strokeColorHex: '#000000', lineWidth: 1 });
  assert.equal(built.content, `1 0 0 rg\n${ring}f\n0 0 0 RG\n1 w\n[] 0 d\n${ring}S\n`);
});

test('a curved closing edge, a curved hole and the hatch clip are written as curves', () => {
  // The closing edge (10, 90) to (10, 20) with bulge 0.3 on a 70 pt chord:
  // control point (10 + 21, 55) = (31, 55); c1 = (10, 90) + 2/3 (21, −35) =
  // (24, 66.667), c2 = (10, 20) + 2/3 (21, 35) = (24, 43.333).
  const points = [{ x: 10, y: 20, arc: true, bulge: 0.3 }, { x: 110, y: 20 }, { x: 110, y: 90 }, { x: 10, y: 90 }];
  const outer = '10 20 m\n110 20 l\n110 90 l\n10 90 l\n24 66.667 24 43.333 10 20 c\nh\n';
  // A hole the same way round as the outer ring is turned for the fill; its
  // outline is written as drawn. (60, 40) to (90, 40) with bulge 0.5:
  // control point (75, 55), c1 = (70, 50), c2 = (80, 50).
  const hole = [{ x: 60, y: 40 }, { x: 90, y: 40, arc: true, bulge: 0.5 }, { x: 90, y: 70 }, { x: 60, y: 70 }];
  const holeDrawn = '60 40 m\n70 50 80 50 90 40 c\n90 70 l\n60 70 l\nh\n';
  // Turned, the curve runs back from (90, 40) to (60, 40) as the closing edge.
  const holeTurned = '60 40 m\n60 70 l\n90 70 l\n90 40 l\n80 50 70 50 60 40 c\nh\n';
  for (const build of [buildFilledAreaAP, buildMeasureAreaAP]) {
    const { content } = build({ points, holes: [hole], X, Y, fillColorHex: '#ff0000', strokeColorHex: '#000000',
      lineWidth: 1, hatchPattern: 'ansi31', hatchColorHex: '#000000', text: '' });
    assert.ok(content.startsWith(`1 0 0 rg\n${outer}${holeTurned}f\n`), `fill:\n${content.slice(0, 200)}`);
    assert.ok(content.includes(`q\n${outer}${holeTurned}W n\n`), 'hatch clip');
    assert.ok(content.includes(`[] 0 d\n${outer}S\n${holeDrawn}S\n`), 'outline');
  }
});

// ── the rings of an area in the file ───────────────────────────────────────

test('a hole of fewer than three points is not a ring of the file', () => {
  const two = [{ x: 0, y: 0 }, { x: 1, y: 0 }];
  const three = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
  assert.deepEqual(fileHoles([two, three, null, []]), [three]);
  assert.deepEqual(fileHoles(undefined), []);
});

test('the arc of a hole point is found by the ring\'s place in the file, and only where the flags fit the ring', () => {
  const ring = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }];
  // The file held [two-point ring, ring]: the arc arrays count both.
  const extra = { holes: [ring], holeFileIndex: [1], opsHoleArcFlags: [[0, 1], [0, 0, 1]], opsHoleArcBulges: [[0, 0.9], [0, 0, -0.25]] };
  assert.deepEqual(holeArc(extra, 0, 2), { arc: true, bulge: -0.25 });
  assert.deepEqual(holeArc(extra, 0, 1), {});
  // Without the places (nothing was dropped) the rings count as they come.
  assert.deepEqual(holeArc({ holes: [ring], opsHoleArcFlags: [[0, 1, 0]] }, 0, 1), { arc: true, bulge: 0.3 });
  // Flags of another length than the ring are not this ring's.
  assert.deepEqual(holeArc({ holes: [ring], opsHoleArcFlags: [[0, 1, 0, 0]] }, 0, 1), {});
  assert.deepEqual(holeArc(null, 0, 0), {});
});

test('an area whose curved edge has a bulge that is no finite number is saved with that edge straight', () => {
  const fine = { type: 'measureArea', points: [{ x: 0, y: 0 }, { x: 9, y: 0, arc: true, bulge: 0.2 }, { x: 9, y: 9, arc: true }] };
  assert.equal(withFileArcs(fine), fine, 'nothing to mend: the same object');
  const line = { type: 'line', points: [{ x: 0, y: 0, arc: true, bulge: NaN }] };
  assert.equal(withFileArcs(line), line, 'only areas');
  for (const bulge of [NaN, Infinity, -Infinity]) {
    const ann = { type: 'filledArea', id: 'a', points: [{ x: 0, y: 0 }, { x: 9, y: 0, arc: true, bulge }, { x: 9, y: 9, arc: true, bulge: 0.2 }],
      holes: [[{ x: 1, y: 1 }, { x: 2, y: 1, arc: true, bulge }, { x: 2, y: 2 }]] };
    const mended = withFileArcs(ann);
    assert.deepStrictEqual(mended.points, [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9, arc: true, bulge: 0.2 }]);
    assert.deepStrictEqual(mended.holes, [[{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 2 }]]);
    assert.equal(mended.id, 'a');
    assert.ok(Object.is(ann.points[1].bulge, bulge), 'the model itself is not changed');
  }
});

test('the standard rings of a measured area: each curve as its 16 steps, worked for one edge', () => {
  // (0, 0) to (160, 0) with bulge 0.5: control point (80, 80). Step k stands
  // at x = 10 k, y = 160 t (1 − t) with t = k / 16: (10, 9.375), (80, 40).
  const ann = { points: [{ x: 0, y: 0 }, { x: 160, y: 0, arc: true, bulge: 0.5 }, { x: 160, y: 100 }, { x: 0, y: 100 }],
    holes: [[{ x: 1, y: 1 }, { x: 2, y: 1 }], [{ x: 20, y: 50 }, { x: 40, y: 50 }, { x: 40, y: 70 }]] };
  const file = measuredAreaFile(ann);
  assert.equal(file.outer.length, 19);
  assert.deepEqual(file.outer[1], { x: 10, y: 9.375 });
  assert.deepEqual(file.outer[8], { x: 80, y: 40 });
  assert.deepEqual(file.outer[16], { x: 160, y: 0 });
  assert.deepEqual(file.holes, [ann.holes[1]]);
  // A straight area: its own rings.
  const straight = { points: ann.points.map(({ x, y }) => ({ x, y })) };
  assert.equal(measuredAreaFile(straight).outer, straight.points);
});

test('the curve record: written exactly, read back, and refused when it is not whole', async () => {
  const { PDFDocument, PDFName, PDFString } = await import('pdf-lib');
  const lib = await PDFDocument.create();
  const dict = lib.context.obj({});
  const ann = { points: [{ x: 0.1 + 0.2, y: 0 }, { x: 160, y: 0, arc: true, bulge: -0 }, { x: 160, y: 100, arc: true }, { x: 0, y: 100, arc: true, bulge: 1e-21 }] };
  // Page space here: y up on a 1000 pt sheet.
  writeAreaCurve(dict, ann, ann, (x) => x, (y) => 1000 - y);
  const written = dict.get(PDFName.of(CURVE_KEY)).decodeText();
  assert.equal(written, '{"v":1,"rings":[[[0.30000000000000004,1000],[160,1000,-0],[160,900,0.3],[0,900,1e-21]]],'
    + '"model":[[[0.30000000000000004,0],[160,0],[160,100],[0,100]]]}');
  const curve = readAreaCurve(dict.get(PDFName.of(CURVE_KEY)));
  assert.ok(Object.is(curve.rings[0][1].bulge, -0), 'the sign of a negative zero');
  assert.deepEqual(curve.rings[0][2], { x: 160, y: 900, arc: true, bulge: 0.3 });
  assert.deepEqual(curve.model, [[[0.30000000000000004, 0], [160, 0], [160, 100], [0, 100]]]);
  // A straight area writes none.
  const none = lib.context.obj({});
  writeAreaCurve(none, { points: ann.points.map(({ x, y }) => ({ x, y })) }, null, (x) => x, (y) => y);
  assert.equal(none.get(PDFName.of(CURVE_KEY)), undefined);
  for (const text of ['', '[]', '{"v":1}', '{"v":1,"rings":[]}', '{"v":1,"rings":[[[0,0],[1,1]]]}', '{"v":1,"rings":[[[0,0],[1,1],[2,"3"]]]}',
    '{"v":1,"rings":[[[0,0],[1,1],[2,3,4,5]]]}', '{"v":3,"rings":[[[0,0],[1,1],[2,3]]]}']) {
    assert.equal(readAreaCurve(PDFString.of(text)), null, text);
  }
  assert.equal(readAreaCurve(PDFName.of('x')), null);
  // A model list that does not fit the rings is left out; the rings stand.
  assert.equal(readAreaCurve(PDFString.of('{"v":1,"rings":[[[0,0],[1,1],[2,3]]],"model":[[[0,0]]]}')).model, null);
});

test('the rings read for a measured area: the kept curve, the file polygon when it no longer fits, or the parallel arrays', () => {
  const toApp = (x, y) => [x, 1000 - y];
  const drawn = [{ x: 0, y: 0 }, { x: 160, y: 0, arc: true, bulge: 0.5 }, { x: 160, y: 100 }, { x: 0, y: 100 }];
  const steps = measuredAreaFile({ points: drawn }).outer;
  const curve = { rings: [drawn.map((p) => ({ ...p, y: 1000 - p.y }))], model: [drawn.map((p) => [p.x, p.y])] };
  const fits = measuredAreaRings(steps.map((p) => ({ ...p })), { opsCurve: curve }, toApp);
  assert.deepStrictEqual(fits, { points: drawn, holes: null, stale: false });
  // One step moved by 1/100 pt.
  const other = steps.map((p) => ({ ...p }));
  other[8].y += 0.01;
  const stale = measuredAreaRings(other, { opsCurve: curve, opsArcFlags: other.map(() => 1) }, toApp);
  assert.equal(stale.stale, true);
  assert.equal(stale.points, other);
  assert.equal(stale.points.some((p) => p.arc), false, 'no arcs from any key on a polygon that was changed');
  // A hole the file has and the record does not.
  const hole = [{ x: 20, y: 950 }, { x: 40, y: 950 }, { x: 40, y: 930 }];
  assert.equal(measuredAreaRings(steps.map((p) => ({ ...p })), { opsCurve: curve, holes: [hole] }, toApp).stale, true);
  // No record: the parallel arrays of the one version that wrote them.
  const bare = drawn.map(({ x, y }) => ({ x, y }));
  const arrays = measuredAreaRings(bare, { opsArcFlags: [0, 1, 0, 0], opsArcBulges: [0, 0.5, 0, 0], holes: [hole],
    opsHoleArcFlags: [[0, 0, 1]], opsHoleArcBulges: [[0, 0, -0.2]] }, toApp);
  assert.deepStrictEqual(arrays.points, drawn);
  assert.deepStrictEqual(arrays.holes, [[{ x: 20, y: 50 }, { x: 40, y: 50 }, { x: 40, y: 70, arc: true, bulge: -0.2 }]]);
});
