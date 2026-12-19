// An arc saved and reopened is the same arc: type, centre, radius, both
// angles bit for bit, its id, its grips and what an edit does to it.
//
// What this replaces. The saver always wrote an arc as a /PolyLine of 37
// points along it with /OPS_Subtype arc and the arc in /OPS_CenterX,
// /OPS_CenterY, /OPS_Radius, /OPS_StartAngle, /OPS_EndAngle, but nothing
// read those keys back. Measured on the arc of the first test (centre
// 300.5, 400.25; radius 40.125; 0.25 to 1.75 rad) before the loader read
// them:
//   - it reopened as type 'polyline' with 37 points and no centre, radius or
//     angles; the 37 points were the saved ones exactly (the first off by 0);
//   - the shape drawn became 36 chords: 60.18314625 pt long where the arc is
//     60.1875 pt (0.0044 pt short), at most 0.01 pt inside the arc;
//   - an arc originally moved by its body alone. The polyline had
//     37, one per point, and a drag of one bent it at that point; the hit
//     test followed the chords;
//   - no length, radius or angle of a plain arc is shown anywhere, so no
//     shown number changed; /OPS_ExactV1 kept centre and radius, unread;
//   - the next save wrote it as an ordinary polyline and the arc keys were gone.
//
// The real saver and the real page read (PDF.js and the pdf-lib extraction)
// on generated pages: /Rotate 0, 90, 180 and 270, with an offset CropBox.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFArray, PDFDocument, PDFName, PDFNumber, PDFString, degrees } from 'pdf-lib';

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
const { arcKeys, arcOnShownPage, pointsFollowArc } = await import('./loader/arc-load.js');
const { isPointInsideAnnotation } = await import('../annotations/geometry.js');
const { getAnnotationHandles, findHandleAt } = await import('../annotations/handles.js');
const { applyMove, applyResize } = await import('../annotations/transforms.js');

console.log = () => {};
const N = (s) => PDFName.of(s);
const ARC_KEYS = ['OPS_CenterX', 'OPS_CenterY', 'OPS_Radius', 'OPS_StartAngle', 'OPS_EndAngle'];
const GEOMETRY = ['centerX', 'centerY', 'radius', 'startAngle', 'endAngle'];

/** One page 842 x 1191 with /Rotate `rotation`; `crop`: an offset CropBox. */
async function sheet(rotation = 0, crop = false) {
  const lib = await PDFDocument.create();
  const page = lib.addPage([842, 1191]);
  if (rotation) page.setRotation(degrees(rotation));
  if (crop) page.setCropBox(20, 30, 800, 1100);
  return new Uint8Array(await lib.save({ useObjectStreams: false }));
}

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  state.documents = [{ id: `arc-${Math.random()}`, filePath: 'C:/arc/in.pdf', pdfDoc: {}, currentPage: 1, annotations,
    pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
  assert.equal(await savePDF('C:/arc/out.pdf', { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  try {
    const page = await pdf.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const models = [];
    for (const a of await page.getAnnotations()) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m) models.push(m);
    }
    return models;
  } finally {
    await task.destroy();
  }
}

/** The annotation dictionaries of page 1 of `bytes`, and the document to save again. */
async function dicts(bytes) {
  const lib = await PDFDocument.load(bytes);
  const list = lib.getPages()[0].node.lookup(N('Annots'), PDFArray).asArray().map((ref) => lib.context.lookup(ref));
  return { lib, list, out: async () => new Uint8Array(await lib.save({ useObjectStreams: false })) };
}

const arcs = () => [
  // Known geometry: centre (300.5, 400.25), radius 40.125, from 0.25 to 1.75 rad: 60.1875 pt of arc.
  createAnnotation({ type: 'arc', page: 1, subject: 'known', centerX: 300.5, centerY: 400.25, radius: 40.125,
    startAngle: 0.25, endAngle: 1.75, lineWidth: 1, color: '#000000' }),
  // Values a rounding would not keep, an arc that runs through angle zero.
  createAnnotation({ type: 'arc', page: 1, subject: 'awkward', centerX: 150.1 + 0.2, centerY: 700 / 3, radius: 87.00000000000001,
    startAngle: 5.759586531581287, endAngle: 0.5235987755982988, lineWidth: 0.35, color: '#2563EB', opacity: 0.6 }),
];

const sameArc = (back, from, label) => {
  assert.equal(back?.type, 'arc', `${label}: an arc again`);
  for (const key of GEOMETRY) assert.ok(Object.is(back[key], from[key]), `${label}: ${key} ${back[key]} is ${from[key]}`);
  assert.equal(back.id, from.id, `${label}: its id`);
  assert.equal(back.points, undefined, `${label}: no points of a polyline`);
};

test('what the saver writes for an arc: a /PolyLine of 37 points, /OPS_Subtype arc and the five arc keys', async () => {
  const [known] = arcs();
  const { list } = await dicts(await save(await sheet(), [known]));
  assert.equal(list.length, 1);
  const d = list[0];
  assert.equal(d.get(N('Subtype')), N('PolyLine'));
  assert.equal(d.lookup(N('OPS_Subtype')).decodeText(), 'arc');
  assert.equal(d.lookup(N('Vertices'), PDFArray).size(), 74);
  assert.deepEqual(ARC_KEYS.map((key) => d.lookup(N(key), PDFNumber).asNumber()), [300.5, 400.25, 40.125, 0.25, 1.75]);
  // The model's own numbers, for the pages where the keys above went through a turn.
  const exact = JSON.parse(d.lookup(N('OPS_ExactV1')).decodeText());
  assert.deepEqual(GEOMETRY.map((key) => exact[key]), [300.5, 400.25, 40.125, 0.25, 1.75]);
  // On a page with /Rotate 90 the keys are in the page as it lies in the file.
  const turned = (await dicts(await save(await sheet(90), [arcs()[0]]))).list[0];
  assert.deepEqual(ARC_KEYS.slice(0, 3).map((key) => turned.lookup(N(key), PDFNumber).asNumber()), [400.25, 1191 - 300.5, 40.125]);
  assert.equal(turned.lookup(N('OPS_StartAngle'), PDFNumber).asNumber(), 0.25 - Math.PI / 2);
});

for (const rotation of [0, 90, 180, 270]) {
  for (const crop of [false, true]) {
    test(`saved and reopened on a page with /Rotate ${rotation}${crop ? ' and an offset CropBox' : ''}: the same arcs, bit for bit, also after a second save`, async () => {
      const source = arcs();
      const first = await save(await sheet(rotation, crop), source);
      const back = await reopen(first);
      assert.equal(back.length, source.length);
      for (const from of source) sameArc(back.find((m) => m.subject === from.subject), from, from.subject);
      const awkward = back.find((m) => m.subject === 'awkward');
      assert.equal(awkward.centerX, 150.1 + 0.2);
      assert.equal(awkward.centerY, 700 / 3);
      assert.equal(awkward.lineWidth, 0.35);
      assert.equal(awkward.opacity, 0.6);
      assert.equal(String(awkward.strokeColor).toLowerCase(), '#2563eb');
      // Saved again from what was read: the same file content for the arc, and the same arc back.
      const second = await save(first, back);
      const again = await reopen(second);
      for (const from of source) sameArc(again.find((m) => m.subject === from.subject), from, `${from.subject}, second save`);
      const keysOf = async (bytes) => (await dicts(bytes)).list.map((d) => ARC_KEYS.map((key) => d.lookup(N(key), PDFNumber).asNumber()));
      assert.deepEqual(await keysOf(second), await keysOf(first));
    });
  }
}

test('a page with a user unit of 2 and /Rotate 270: the same arcs, bit for bit', async () => {
  const lib = await PDFDocument.create();
  const page = lib.addPage([842, 1191]);
  page.setRotation(degrees(270));
  page.node.set(N('UserUnit'), PDFNumber.of(2));
  const source = arcs();
  const back = await reopen(await save(new Uint8Array(await lib.save({ useObjectStreams: false })), source));
  for (const from of source) sameArc(back.find((m) => m.subject === from.subject), from, from.subject);
});

test('reopened, it behaves as the arc that was drawn: grips, hit test, and a move', async () => {
  const [known] = arcs();
  const [back] = await reopen(await save(await sheet(), [known]));
  sameArc(back, known, 'known');
  assert.deepEqual(getAnnotationHandles(back), getAnnotationHandles(known), 'the grips of the arc');
  // The grips of an arc, not one per point of a polyline along it.
  const asPolyline = createAnnotation({ type: 'polyline', page: 1, points: Array.from({ length: 37 }, (_, i) => {
    const angle = 0.25 + 1.5 * i / 36;
    return { x: 300.5 + 40.125 * Math.cos(angle), y: 400.25 + 40.125 * Math.sin(angle) };
  }) });
  assert.equal(getAnnotationHandles(asPolyline).filter((h) => h.type === 'polyline_node').length, 37);
  assert.deepEqual(getAnnotationHandles(back).map(h => h.nodeIndex), [0, 1, 2], 'start, bend and end');
  // On the arc at its middle (1 rad): hit; at its centre: not.
  const on = (angle, r = 40.125) => [300.5 + r * Math.cos(angle), 400.25 + r * Math.sin(angle)];
  for (const model of [known, back]) {
    assert.equal(isPointInsideAnnotation(...on(1), model), true);
    assert.equal(isPointInsideAnnotation(300.5, 400.25, model), false, 'not at its centre');
  }
  // A move shifts the centre and nothing else; saved and reopened it is there, exactly.
  applyMove(back, 12.5, -7.25);
  assert.deepEqual(GEOMETRY.map((key) => back[key]), [313, 393, 40.125, 0.25, 1.75]);
  const [moved] = await reopen(await save(await sheet(), [back]));
  assert.deepEqual([moved.type, ...GEOMETRY.map((key) => moved[key])], ['arc', 313, 393, 40.125, 0.25, 1.75]);
  // Bend the reopened arc, then verify the edited curve through a second save.
  const before = { ...moved };
  applyResize(moved, 'polyline_node_1', 3, 5, before);
  assert.notEqual(moved.radius, before.radius);
  const [bent] = await reopen(await save(await sheet(), [moved]));
  sameArc(bent, moved, 'edited bend');
  assert.equal(getAnnotationHandles(bent).length, 3);
});

// The three grips bend the arc; everywhere else on it is its body, and a drag
// there is a move. A move changes the centre and nothing else, on any page.
const sweepOf = (arc) => (((arc.endAngle - arc.startAngle) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const onArcAt = (arc, share) => {
  const angle = arc.startAngle + sweepOf(arc) * share;
  return [arc.centerX + arc.radius * Math.cos(angle), arc.centerY + arc.radius * Math.sin(angle)];
};

test('a press on the arc takes a grip at its start, bend and end only: between them it is the body', () => {
  for (const arc of arcs()) {
    assert.deepEqual([0, 0.5, 1].map((share) => findHandleAt(...onArcAt(arc, share), arc)),
      ['polyline_node_0', 'polyline_node_1', 'polyline_node_2'], arc.subject);
    for (const share of [0.25, 0.75]) {
      assert.equal(findHandleAt(...onArcAt(arc, share), arc), null, `${arc.subject}: no grip at ${share} of the sweep`);
      assert.equal(isPointInsideAnnotation(...onArcAt(arc, share), arc), true, `${arc.subject}: the arc itself at ${share} of the sweep`);
    }
  }
});

for (const rotation of [0, 90, 180, 270]) {
  test(`moved by its body on a page with /Rotate ${rotation}: the centre by the move, radius and both angles bit for bit, also saved and reopened`, async () => {
    const page = await sheet(rotation);
    const back = await reopen(await save(page, arcs()));
    const [dx, dy] = [159.59798994974878, 119.69849246231158]; // a drag of 80 by 60 px at a zoom of 0.50126
    const want = new Map();
    for (const arc of back) {
      const before = { ...arc };
      applyMove(arc, dx, dy);
      assert.ok(Object.is(arc.centerX, before.centerX + dx) && Object.is(arc.centerY, before.centerY + dy), `${arc.subject}: the centre by the move`);
      for (const key of ['radius', 'startAngle', 'endAngle']) assert.ok(Object.is(arc[key], before[key]), `${arc.subject}: ${key} ${arc[key]} is ${before[key]}`);
      assert.equal(arc.points, undefined);
      want.set(arc.subject, { ...arc });
    }
    const moved = await reopen(await save(page, back));
    assert.equal(moved.length, back.length);
    for (const [subject, from] of want) sameArc(moved.find((m) => m.subject === subject), from, `${subject}, moved, /Rotate ${rotation}`);
    // And a second save of what was read: still the moved arc.
    const again = await reopen(await save(page, moved));
    for (const [subject, from] of want) sameArc(again.find((m) => m.subject === subject), from, `${subject}, moved, second save`);
  });
}

test('a file as the released versions saved it: the keys, and /OPS_ExactV1 without the angles or not at all', async () => {
  for (const rotation of [0, 90, 180, 270]) {
    const source = arcs();
    const saved = await save(await sheet(rotation), source);
    for (const exact of ['centre and radius only', 'none']) {
      const file = await dicts(saved);
      for (const d of file.list) {
        if (exact === 'none') { d.delete(N('OPS_ExactV1')); continue; }
        const kept = JSON.parse(d.lookup(N('OPS_ExactV1')).decodeText());
        delete kept.startAngle; delete kept.endAngle;
        d.set(N('OPS_ExactV1'), PDFString.of(JSON.stringify(kept)));
      }
      const back = await reopen(await file.out());
      for (const from of source) {
        const m = back.find((a) => a.subject === from.subject);
        const label = `/Rotate ${rotation}, exact values: ${exact}, ${from.subject}`;
        assert.equal(m?.type, 'arc', label);
        assert.equal(m.id, from.id);
        if (rotation === 0) {
          // No turn: the keys hold the model's numbers as they were.
          for (const key of GEOMETRY) assert.ok(Object.is(m[key], from[key]), `${label}: ${key}`);
        } else {
          // Turned back through page space: within rounding (the centre and radius exactly where /OPS_ExactV1 kept them).
          for (const key of GEOMETRY) assert.ok(Math.abs(m[key] - from[key]) <= 1e-9, `${label}: ${key} ${m[key]} vs ${from[key]}`);
          if (exact !== 'none') for (const key of ['centerX', 'centerY', 'radius']) assert.ok(Object.is(m[key], from[key]), `${label}: ${key} exactly`);
        }
      }
    }
  }
});

test('a polyline without the arc keys stays the polyline it is: nothing is guessed from its points', async () => {
  const [known] = arcs();
  const saved = await save(await sheet(), [known]);
  const variants = {
    'no arc keys, /OPS_Subtype arc kept': (d) => ARC_KEYS.forEach((key) => d.delete(N(key))),
    'no arc keys, no /OPS_Subtype': (d) => { ARC_KEYS.forEach((key) => d.delete(N(key))); d.delete(N('OPS_Subtype')); },
    'four of the five keys': (d) => d.delete(N('OPS_EndAngle')),
    'a radius that is none': (d) => d.set(N('OPS_Radius'), PDFNumber.of(0)),
    'the keys on another kind': (d) => d.delete(N('OPS_Subtype')),
  };
  for (const [name, change] of Object.entries(variants)) {
    const file = await dicts(saved);
    change(file.list[0]);
    const [back] = await reopen(await file.out());
    assert.equal(back.type, 'polyline', name);
    assert.equal(back.points.length, 37, `${name}: its 37 points`);
    assert.equal(back.centerX, undefined, name);
    assert.equal(back.id, known.id, `${name}: its id`);
    // The points are those of the file: the first is the arc's start as it was saved.
    assert.ok(Math.hypot(back.points[0].x - (300.5 + 40.125 * Math.cos(0.25)), back.points[0].y - (400.25 + 40.125 * Math.sin(0.25))) < 1e-9, name);
  }
});

test('an arc another program moved or reshaped, keys left behind: what the file shows, not the stale arc', async () => {
  const [known] = arcs();
  const saved = await save(await sheet(), [known]);
  // Moved 50 pt to the right: every vertex and the rect, the keys untouched.
  const moved = await dicts(saved);
  const vertices = moved.list[0].lookup(N('Vertices'), PDFArray);
  for (let i = 0; i < vertices.size(); i += 2) vertices.set(i, PDFNumber.of(vertices.lookup(i, PDFNumber).asNumber() + 50));
  const rect = moved.list[0].lookup(N('Rect'), PDFArray);
  for (const i of [0, 2]) rect.set(i, PDFNumber.of(rect.lookup(i, PDFNumber).asNumber() + 50));
  const [back] = await reopen(await moved.out());
  assert.equal(back.type, 'polyline');
  assert.ok(Math.abs(back.points[0].x - (350.5 + 40.125 * Math.cos(0.25))) < 1e-9, 'where the file has it');
  // One vertex pulled off the arc.
  const bent = await dicts(saved);
  const list = bent.list[0].lookup(N('Vertices'), PDFArray);
  list.set(36, PDFNumber.of(list.lookup(36, PDFNumber).asNumber() + 3));
  assert.equal((await reopen(await bent.out()))[0].type, 'polyline');
});

test('the reading of the keys: all five or none, turned back for the page as shown, and checked against the points', () => {
  assert.deepEqual(arcKeys({ centerX: 1, centerY: 2, radius: 3, startAngle: 0, endAngle: 1 }), { centerX: 1, centerY: 2, radius: 3, startAngle: 0, endAngle: 1 });
  assert.equal(arcKeys({ centerX: 1, centerY: 2, radius: 3, startAngle: 0 }), null);
  assert.equal(arcKeys({ centerX: 1, centerY: 2, radius: -3, startAngle: 0, endAngle: 1 }), null);
  assert.equal(arcKeys({ centerX: NaN, centerY: 2, radius: 3, startAngle: 0, endAngle: 1 }), null);
  assert.equal(arcKeys(null), null);
  // The saver's turn of a shown point (x, y) on a page 842 x 1191: /Rotate 90 gives (y, 1191 - x), shown as 1191 wide.
  const keys = { centerX: 400.25, centerY: 1191 - 300.5, radius: 40.125, startAngle: 0.25 - Math.PI / 2, endAngle: 1.75 - Math.PI / 2 };
  const shown = arcOnShownPage(keys, 90, 1191, 842);
  assert.deepEqual([shown.centerX, shown.centerY, shown.radius], [300.5, 400.25, 40.125]);
  assert.ok(Math.abs(shown.startAngle - 0.25) < 1e-15 && Math.abs(shown.endAngle - 1.75) < 1e-15);
  assert.deepEqual(arcOnShownPage({ centerX: 5, centerY: 6, radius: 1, startAngle: 0, endAngle: 1 }, 0, 100, 200),
    { centerX: 5, centerY: 6, radius: 1, startAngle: 0, endAngle: 1 });
  const arc = { centerX: 0, centerY: 0, radius: 10, startAngle: 0, endAngle: Math.PI / 2 };
  const along = Array.from({ length: 37 }, (_, i) => ({ x: 10 * Math.cos((Math.PI / 2) * i / 36), y: 10 * Math.sin((Math.PI / 2) * i / 36) }));
  assert.equal(pointsFollowArc(along, arc), true);
  assert.equal(pointsFollowArc(along.map((p) => ({ x: p.x + 0.01, y: p.y })), arc), false);
  assert.equal(pointsFollowArc(along.slice().reverse(), arc), false, 'the other way round is another arc');
  assert.equal(pointsFollowArc([], arc), false);
});
