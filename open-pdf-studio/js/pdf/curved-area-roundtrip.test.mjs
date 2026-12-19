// A curved edge of an area markup, saved and reopened.
//
// An arc edge of an area is a quadratic Bézier (annotations/arc-points.js):
// its control point lies on the perpendicular through the middle of the
// chord, at bulge × chord from it. Two things went wrong in the file:
//
//   - a measured area wrote bare vertices: no arc flags, no bulges. It
//     reopened as the straight polygon, still showing the number of the
//     curved shape until it was next recalculated. It now keeps its curve
//     in /OPS_CurveV1 and writes the straight steps its number was measured
//     over to /Vertices (curved-area-compat.test.mjs has that form and the
//     earlier ones); a filled area keeps the parallel arc arrays;
//   - the appearance stream (what another PDF reader paints) of a measured
//     and of a filled area drew chords between the vertices, so the other
//     reader showed a straight shape where this editor shows a curve.
//
// The real saver and the real page read (PDF.js and the pdf-lib extraction)
// on generated pages: /Rotate 0, 90, 180 and 270, an offset CropBox, a
// /UserUnit, and a second save.
//
// The expected areas are worked by hand, not taken from the code: the area
// between a quadratic Bézier and its chord is bulge × chord² / 3, and the
// 16 straight steps the area is measured over fall short of that by exactly
// 1/256 of it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDocument, PDFName, PDFNumber, decodePDFRawStream, degrees } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { nettoVlakOppervlak } = await import('../annotations/vlak-ringen.js');
const { arcControlPoint } = await import('../annotations/arc-points.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');

console.log = () => {};
const N = (s) => PDFName.of(s);

/** One page 842 x 1191; `crop`: an offset CropBox. */
async function sheet({ rotation = 0, crop = false, userUnit = 1 } = {}) {
  const lib = await PDFDocument.create();
  const page = lib.addPage([842, 1191]);
  if (rotation) page.setRotation(degrees(rotation));
  if (crop) page.setCropBox(20, 30, 800, 1100);
  if (userUnit !== 1) page.node.set(N('UserUnit'), PDFNumber.of(userUnit));
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  state.documents = [{ id: `curved-${Math.random()}`, filePath: 'C:/curved/in.pdf', pdfDoc: {}, currentPage: 1, annotations,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/curved/out.pdf', { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

/** The models of page 1, and `toApp`: a point of the page as the file holds it, in the editor's coordinates. */
async function reopen(bytes) {
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, viewport, new Map(), colors);
      if (m) models.push(m);
    }
    return { models, toApp: (x, y) => viewport.convertToViewportPoint(x, y) };
  } finally {
    await task.destroy();
  }
}

/** The annotation dictionaries of page 1 of `bytes`. */
async function dicts(bytes) {
  const lib = await PDFDocument.load(bytes);
  return lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => lib.context.lookup(ref));
}

const numbers = (dict, key) => {
  const arr = dict.lookup(N(key));
  return arr instanceof PDFArray ? arr.asArray().map((v) => (v instanceof PDFArray ? v.asArray().map((w) => w.asNumber()) : v.asNumber())) : undefined;
};

/** The appearance of a markup: its operators, and its box in page coordinates. */
function appearance(dict) {
  const stream = dict.lookup(N('AP')).lookup(N('N'));
  const ops = new TextDecoder('latin1').decode(decodePDFRawStream(stream).decode());
  const bbox = stream.dict.lookup(N('BBox'), PDFArray).asArray().map((v) => v.asNumber());
  const matrix = stream.dict.lookup(N('Matrix'), PDFArray).asArray().map((v) => v.asNumber());
  const rect = dict.lookup(N('Rect'), PDFArray).asArray().map((v) => v.asNumber());
  // The form is laid over /Rect: its box, moved by its matrix, is /Rect at
  // (0, 0), so the operators are in page coordinates.
  assert.deepEqual(matrix, [1, 0, 0, 1, -bbox[0], -bbox[1]]);
  assert.deepEqual(bbox, rect);
  return { ops, bbox };
}

/**
 * The closed sub-paths of every path in `ops`, each a start point and its
 * edges ({ to, c1, c2 } for a curve), with the operator that painted it.
 */
function paths(ops) {
  const out = [];
  let subs = [];
  let cur = null;
  for (const line of ops.split('\n')) {
    const t = line.trim().split(/\s+/);
    const op = t[t.length - 1];
    const n = t.slice(0, -1).map(Number);
    if (op === 'm') { cur = { start: { x: n[0], y: n[1] }, edges: [], closed: false }; subs.push(cur); }
    else if (op === 'l' && cur) cur.edges.push({ to: { x: n[0], y: n[1] } });
    else if (op === 'c' && cur) cur.edges.push({ c1: { x: n[0], y: n[1] }, c2: { x: n[2], y: n[3] }, to: { x: n[4], y: n[5] } });
    else if (op === 'h' && cur) cur.closed = true;
    else if (op === 'f' || op === 'S' || (op === 'n' && t[0] === 'W')) {
      if (subs.length) out.push({ paint: op === 'n' ? 'clip' : op, subs });
      subs = []; cur = null;
    }
  }
  return out;
}

const cubicAt = (a, e, t) => {
  const u = 1 - t;
  return {
    x: u * u * u * a.x + 3 * u * u * t * e.c1.x + 3 * u * t * t * e.c2.x + t * t * t * e.to.x,
    y: u * u * u * a.y + 3 * u * u * t * e.c1.y + 3 * u * t * t * e.c2.y + t * t * t * e.to.y,
  };
};
const quadAt = (a, cp, b, t) => {
  const u = 1 - t;
  return { x: u * u * a.x + 2 * u * t * cp.x + t * t * b.x, y: u * u * a.y + 2 * u * t * cp.y + t * t * b.y };
};

/**
 * The edges of ring `points` as the editor draws them (the edge into point i,
 * the closing edge into point 0 last), against one painted sub-path: every
 * curve of the file stands on the curve of the screen, at 9 places along it.
 */
function sameOutline(sub, points, toApp, label, tol = 0.01) {
  const n = points.length;
  assert.equal(sub.closed, true, `${label}: closed`);
  // The closing edge is written when it is a curve; a straight one is `h`.
  assert.ok(sub.edges.length === n || sub.edges.length === n - 1, `${label}: ${sub.edges.length} edges for ${n} points`);
  let from = sub.start;
  for (let k = 0; k < sub.edges.length; k++) {
    const a = points[k], b = points[(k + 1) % n];
    const edge = sub.edges[k];
    assert.equal(!!edge.c1, b.arc === true, `${label}: the edge into point ${(k + 1) % n} is ${b.arc ? 'a curve' : 'straight'}`);
    for (let s = 0; s <= 8; s++) {
      const t = s / 8;
      const file = edge.c1 ? cubicAt(from, edge, t) : { x: from.x + t * (edge.to.x - from.x), y: from.y + t * (edge.to.y - from.y) };
      const [fx, fy] = toApp(file.x, file.y);
      const screen = b.arc ? quadAt(a, arcControlPoint(a, b), b, t) : { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) };
      assert.ok(Math.hypot(fx - screen.x, fy - screen.y) <= tol,
        `${label}: edge into point ${(k + 1) % n} at ${t}: file (${fx}, ${fy}), screen (${screen.x}, ${screen.y})`);
    }
    from = edge.to;
  }
  if (sub.edges.length === n - 1) assert.notEqual(points[0].arc, true, `${label}: a curved closing edge is written`);
}

/** Every curve of `ops`, walked finely, lies inside `bbox`. */
function insideBox(ops, bbox, label) {
  for (const path of paths(ops)) {
    for (const sub of path.subs) {
      let from = sub.start;
      for (const edge of sub.edges) {
        if (edge.c1) {
          for (let s = 0; s <= 400; s++) {
            const p = cubicAt(from, edge, s / 400);
            assert.ok(p.x >= bbox[0] && p.x <= bbox[2] && p.y >= bbox[1] && p.y <= bbox[3],
              `${label}: the curve at (${p.x}, ${p.y}) is outside the box ${bbox}`);
          }
        }
        from = edge.to;
      }
    }
  }
}

// ── the shapes ─────────────────────────────────────────────────────────────
// A 180 pt square at (100, 200). The edge into point 1 runs along y = 200; a
// negative bulge on it bulges out of the square (more area).
const SIDE = 180;
const SEGMENT = (bulge, chord = SIDE) => (bulge * chord * chord) / 3;
const STEPS = 255 / 256; // what 16 straight steps measure of a segment
const square = (arcs = {}) => [{ x: 100, y: 200 }, { x: 280, y: 200 }, { x: 280, y: 380 }, { x: 100, y: 380 }]
  .map((p, i) => (i in arcs ? { ...p, arc: true, bulge: arcs[i] } : p));
// Out by 0.3 into point 1, in by 0.15 into point 3, the closing edge out by
// 0.6; the edge into point 2 is straight.
const MIXED = { 1: -0.3, 3: 0.15, 0: -0.6 };
const MIXED_AREA = SIDE * SIDE + (SEGMENT(0.3) - SEGMENT(0.15) + SEGMENT(0.6)) * STEPS;
// A 72 pt square hole, one edge bulged out of it by 0.3.
const hole = () => [{ x: 150, y: 250 }, { x: 222, y: 250, arc: true, bulge: -0.3 }, { x: 222, y: 322 }, { x: 150, y: 322 }];
const HOLE_AREA = 72 * 72 + SEGMENT(0.3, 72) * STEPS;

const measured = (extra = {}) => createAnnotation({ type: 'measureArea', page: 1, subject: 'measured', points: square(MIXED),
  color: '#ff0000', strokeColor: '#ff0000', fillColor: '#ffcc00', lineWidth: 1,
  measureText: '12.34 m²', measureValue: 12.34, measureUnit: 'm²', ...extra });
const filled = (extra = {}) => createAnnotation({ type: 'filledArea', page: 1, subject: 'filled', points: square(MIXED),
  color: '#000000', strokeColor: '#000000', fillColor: '#88aacc', lineWidth: 1, ...extra });

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;
const arcsOf = (ring) => ring.map((p) => (p.arc ? p.bulge : null));

function sameRing(back, from, label, tol = 1e-6) {
  assert.equal(back.length, from.length, `${label}: point count`);
  back.forEach((p, i) => {
    assert.ok(near(p.x, from[i].x, tol) && near(p.y, from[i].y, tol), `${label}: point ${i} (${p.x}, ${p.y}) is (${from[i].x}, ${from[i].y})`);
  });
  assert.deepEqual(arcsOf(back), arcsOf(from), `${label}: which edges are curved, and their bulges`);
}

test('the hand-worked areas of the shapes used here', () => {
  // 180² + (0.3 − 0.15 + 0.6) × 180² / 3 × 255/256 = 32400 + 8100 × 255/256.
  assert.ok(near(MIXED_AREA, 32400 + 8100 * 255 / 256, 1e-9));
  assert.ok(near(nettoVlakOppervlak(square(MIXED), null), MIXED_AREA, 1e-6), `mixed ${nettoVlakOppervlak(square(MIXED), null)}`);
  assert.ok(near(nettoVlakOppervlak(square(), [hole()]), SIDE * SIDE - HOLE_AREA, 1e-6));
  // The straight shapes are far off: 32400 against 40468.36 pt².
  assert.equal(near(nettoVlakOppervlak(square(), null), MIXED_AREA, 1000), false);
});

test('a measured area keeps its curved edges through save and reopen', async () => {
  const source = measured();
  const bytes = await save(await sheet(), [source]);
  const [dict] = await dicts(bytes);
  // The curve itself in /OPS_CurveV1: three curved edges, each with its bulge.
  const record = JSON.parse(dict.lookup(N('OPS_CurveV1')).decodeText());
  assert.deepEqual(record.rings[0].map((v) => (v.length === 3 ? v[2] : null)), [-0.6, -0.3, null, 0.15]);
  const { models } = await reopen(bytes);
  assert.equal(models.length, 1);
  const back = models[0];
  assert.equal(back.type, 'measureArea');
  sameRing(back.points, source.points, 'measured');
  assert.ok(near(nettoVlakOppervlak(back.points, back.holes), MIXED_AREA, 1e-6), `area ${nettoVlakOppervlak(back.points, back.holes)} is ${MIXED_AREA}`);
  assert.equal(back.measureText, '12.34 m²');
  assert.equal(back.measureValue, 12.34);
});

test('a filled area keeps its curved edges through save and reopen', async () => {
  const source = filled();
  const bytes = await save(await sheet(), [source]);
  const [dict] = await dicts(bytes);
  assert.deepEqual(numbers(dict, 'OPS_ArcFlags'), [1, 1, 0, 1]);
  assert.deepEqual(numbers(dict, 'OPS_ArcBulges'), [-0.6, -0.3, 0, 0.15]);
  const back = (await reopen(bytes)).models[0];
  assert.equal(back.type, 'filledArea');
  sameRing(back.points, source.points, 'filled');
  assert.ok(near(nettoVlakOppervlak(back.points, back.holes), MIXED_AREA, 1e-6));
});

for (const make of [measured, filled]) {
  test(`a curved edge of a hole in a ${make === measured ? 'measured' : 'filled'} area is kept`, async () => {
    const source = make({ points: square(), holes: [hole()] });
    const bytes = await save(await sheet(), [source]);
    const [dict] = await dicts(bytes);
    assert.equal(numbers(dict, 'OPS_ArcFlags'), undefined, 'no arc keys for a straight outer ring');
    if (make === filled) {
      assert.deepEqual(numbers(dict, 'OPS_HoleArcFlags'), [[0, 1, 0, 0]]);
      assert.deepEqual(numbers(dict, 'OPS_HoleArcBulges'), [[0, -0.3, 0, 0]]);
    } else {
      const record = JSON.parse(dict.lookup(N('OPS_CurveV1')).decodeText());
      assert.deepEqual(record.rings.map((ring) => ring.map((v) => (v.length === 3 ? v[2] : null))),
        [[null, null, null, null], [null, -0.3, null, null]]);
    }
    const back = (await reopen(bytes)).models[0];
    sameRing(back.points, source.points, 'outer ring');
    assert.equal(back.holes.length, 1);
    sameRing(back.holes[0], source.holes[0], 'hole');
    assert.ok(near(nettoVlakOppervlak(back.points, back.holes), SIDE * SIDE - HOLE_AREA, 1e-6));
  });
}

test('a straight area writes no arc keys and reopens as before', async () => {
  for (const make of [measured, filled]) {
    const source = make({ points: square(), holes: [hole().map(({ x, y }) => ({ x, y }))] });
    const bytes = await save(await sheet(), [source]);
    const [dict] = await dicts(bytes);
    for (const key of ['OPS_ArcFlags', 'OPS_ArcBulges', 'OPS_HoleArcFlags', 'OPS_HoleArcBulges', 'OPS_CurveV1']) assert.equal(dict.get(N(key)), undefined, key);
    const { ops } = appearance(dict);
    assert.equal(/ c$/mu.test(ops), false, 'straight edges only');
    const back = (await reopen(bytes)).models[0];
    sameRing(back.points, source.points, 'outer ring');
    assert.equal(back.points.some((p) => 'arc' in p || 'bulge' in p), false);
    assert.equal(back.holes[0].some((p) => 'arc' in p || 'bulge' in p), false);
  }
});

test('the appearance draws the curve: a cubic with its control points two thirds of the way to the control point', async () => {
  // One curved edge: (100, 200) to (280, 200), bulged out by 0.3. Its control
  // point is (190, 146): 0.3 × 180 = 54 above the middle of the chord. On an
  // unrotated 1191 pt page y is 1191 − y: (100, 991), (190, 1045), (280, 991).
  // The cubic: c1 = a + 2/3 (cp − a) = (160, 1027), c2 = b + 2/3 (cp − b) = (220, 1027).
  for (const make of [measured, filled]) {
    const source = make({ points: square({ 1: -0.3 }), hatchPattern: 'ansi31', hatchColor: '#333333' });
    const [dict] = await dicts(await save(await sheet(), [source]));
    const { ops, bbox } = appearance(dict);
    const painted = paths(ops);
    assert.deepEqual(painted.map((p) => p.paint), ['f', 'clip', 'S'], 'fill, hatch clip, outline');
    for (const path of painted) {
      const [sub] = path.subs;
      assert.deepEqual(sub.start, { x: 100, y: 991 });
      assert.deepEqual(sub.edges[0], { c1: { x: 160, y: 1027 }, c2: { x: 220, y: 1027 }, to: { x: 280, y: 991 } }, path.paint);
      assert.deepEqual(sub.edges.slice(1).map((e) => e.to), [{ x: 280, y: 811 }, { x: 100, y: 811 }]);
    }
    // The curve tops out at y = 991 + 27 (half the control offset), outside
    // the box of the vertices; the appearance box holds it.
    assert.ok(bbox[3] >= 1018, `box ${bbox}`);
    insideBox(ops, bbox, source.subject);
  }
});

test('the appearance of a curved hole, and of every ring of the outline, is the curve', async () => {
  for (const make of [measured, filled]) {
    const source = make({ holes: [hole()], hatchPattern: 'ansi31' });
    const bytes = await save(await sheet(), [source]);
    const [dict] = await dicts(bytes);
    const { ops, bbox } = appearance(dict);
    const { toApp } = await reopen(bytes);
    const painted = paths(ops);
    // Fill and clip: both rings in one path. Outline: a path per ring.
    assert.deepEqual(painted.map((p) => `${p.paint}${p.subs.length}`), ['f2', 'clip2', 'S1', 'S1']);
    for (const path of painted.slice(0, 2)) {
      sameOutline(path.subs[0], source.points, toApp, `${source.subject} ${path.paint} outer`);
      // The hole runs against the outer ring in a fill; either way round it
      // is the same curve.
      const curves = path.subs[1].edges.filter((e) => e.c1).length;
      assert.equal(curves, 1, 'the hole has its one curved edge');
    }
    sameOutline(painted[2].subs[0], source.points, toApp, `${source.subject} outline`);
    sameOutline(painted[3].subs[0], source.holes[0], toApp, `${source.subject} hole outline`);
    insideBox(ops, bbox, source.subject);
  }
});

test('a long, deep curve stays inside the appearance box', async () => {
  // A 4000 pt chord from (100, 300) to (2500, 3500), bulged out by 0.9. Its
  // control point is (4180, −260), so x runs 100 + 8160 t − 5760 t²: furthest
  // at t = 17/24, between two of the 16 straight steps, at x = 2990. The
  // steps reach 2987.5, and the 2 pt margin round the box of the steps ends
  // at 2989.5: short of the curve.
  const points = [{ x: 100, y: 300 }, { x: 2500, y: 3500, arc: true, bulge: -0.9 }, { x: 100, y: 3500 }];
  for (const make of [measured, filled]) {
    const [dict] = await dicts(await save(await sheet(), [make({ points })]));
    const { ops, bbox } = appearance(dict);
    assert.equal(paths(ops).every((p) => p.subs[0].edges.filter((e) => e.c1).length === 1), true);
    assert.ok(near(bbox[2], 2992, 1e-9), `the box ends 2 pt past the curve: ${bbox[2]}`);
    insideBox(ops, bbox, 'deep');
  }
});

for (const rotation of [0, 90, 180, 270]) {
  for (const crop of [false, true]) {
    for (const userUnit of [1, 2]) {
      const where = `/Rotate ${rotation}${crop ? ', an offset CropBox' : ''}${userUnit !== 1 ? `, /UserUnit ${userUnit}` : ''}`;
      test(`curved areas on a page with ${where}: the same shape, number and appearance after one save and after two`, async () => {
        const source = [measured({ holes: [hole()] }), filled({ holes: [hole()] })];
        const first = await save(await sheet({ rotation, crop, userUnit }), source);
        const one = await reopen(first);
        const second = await save(first, one.models);
        const two = await reopen(second);
        const shown = [];
        for (const [label, bytes, opened] of [['first save', first, one], ['second save', second, two]]) {
          assert.equal(opened.models.length, 2, label);
          const list = await dicts(bytes);
          for (const from of source) {
            const back = opened.models.find((m) => m.subject === from.subject);
            const at = `${label}, ${from.subject}`;
            assert.equal(back?.type, from.type, at);
            sameRing(back.points, from.points, `${at}, outer ring`, 0.01);
            sameRing(back.holes[0], from.holes[0], `${at}, hole`, 0.01);
            const area = nettoVlakOppervlak(back.points, back.holes);
            assert.ok(near(area, MIXED_AREA - HOLE_AREA, 0.5), `${at}: area ${area} is ${MIXED_AREA - HOLE_AREA}`);
            if (from.type === 'measureArea') {
              assert.equal(back.measureText, '12.34 m²', at);
              assert.equal(back.measureValue, 12.34, at);
            }
            const dict = list.find((d) => d.lookup(N('OPS_Subtype')).decodeText() === from.type);
            const { ops, bbox } = appearance(dict);
            const outline = paths(ops).filter((p) => p.paint === 'S');
            sameOutline(outline[0].subs[0], from.points, opened.toApp, `${at}, appearance`, 0.01);
            sameOutline(outline[1].subs[0], from.holes[0], opened.toApp, `${at}, appearance of the hole`, 0.01);
            sameOutline(paths(ops)[0].subs[0], from.points, opened.toApp, `${at}, filled appearance`, 0.01);
            insideBox(ops, bbox, at);
            shown.push({ at, area, points: JSON.stringify(back.points), holes: JSON.stringify(back.holes), ops });
          }
        }
        // The second save changes nothing: the same points to the last bit,
        // the same area, the same operators.
        for (let i = 0; i < source.length; i++) {
          const a = shown[i], b = shown[i + source.length];
          assert.equal(b.points, a.points, `${b.at}: points`);
          assert.equal(b.holes, a.holes, `${b.at}: hole points`);
          assert.equal(b.area, a.area, `${b.at}: area`);
          assert.equal(b.ops, a.ops, `${b.at}: appearance operators`);
        }
      });
    }
  }
}
