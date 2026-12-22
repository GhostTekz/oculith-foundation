import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { classifiedRings, refineMeasureArea, refineOffset, refineShapeArea, scheduleAreaRefine } = await import('./geos-area.js');

function openBarePage() {
  state.documents = [{ id: 'geos-area', currentPage: 1, annotations: [], measureScale: null }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
}

const square = (x, y, size) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

// A star drawn in one stroke through 201 points, each joined to the one
// almost opposite: about 20,000 crossings, more than the built-in routine
// takes on, so it answers with the sum of the rings, marked inexact. The
// engine is asked only for such an outline (an outline the built-in
// routine measures exactly keeps its number: see below).
const star = (cx, cy, r, n = 201) => Array.from({ length: n }, (_, i) => {
  const a = (2 * Math.PI * ((i * ((n - 1) / 2)) % n)) / n;
  return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
});

test('a ring inside the outer ring is a hole, and a ring beside it is a part', () => {
  const donut = classifiedRings(square(0, 0, 2), [square(0.5, 0.5, 1)]);
  assert.equal(donut.parts.length, 1);
  assert.equal(donut.holes.length, 1);

  const beside = classifiedRings(square(0, 0, 1), [square(2, 0, 1)]);
  assert.equal(beside.parts.length, 2);
  assert.equal(beside.holes.length, 0);
});

test('the classifier assigns the roles the case file records, for every case', async () => {
  const fs = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { nettoVlakOppervlak } = await import('./vlak-ringen.js');
  const file = JSON.parse(fs.readFileSync(
    fileURLToPath(new URL('../../../open-pdf-geos/tests/area-cases.json', import.meta.url)), 'utf8'));
  for (const c of file.cases) {
    const [outer, ...extra] = c.rings.map((ring) => ring.map(([x, y]) => ({ x, y })));
    const sent = classifiedRings(outer, extra);
    assert.deepEqual(sent.parts, c.rings.filter((_, i) => c.depths[i] % 2 === 0), `${c.name}: parts`);
    assert.deepEqual(sent.holes, c.rings.filter((_, i) => c.depths[i] % 2 === 1), `${c.name}: cut-outs`);
    const area = nettoVlakOppervlak(outer, extra);
    assert.ok(Math.abs(area - c.expected) <= file.tolerance, `${c.name}: ${area} != ${c.expected}`);
    assert.ok(Math.abs(area - (c.expected + 2 * file.tolerance)) > file.tolerance, `${c.name}: control`);
  }
});

test('a missing geometry command leaves the stored area in place', async () => {
  openBarePage();
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: square(0, 0, 1),
    holes: [square(0.5, 0, 1)],
    measureValue: 2,
    measureUnit: 'px²',
    measureText: '2 px²',
  };
  const changed = await refineMeasureArea(annotation, () => {
    throw new Error('geometry engine is not linked');
  }, undefined, false);
  assert.equal(changed, false);
  assert.equal(annotation.measureValue, 2);
  assert.equal(annotation.measureText, '2 px²');
});

test('an outline the built-in routine measured exactly is not sent to the engine', async () => {
  openBarePage();
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: square(0, 0, 1),
    holes: [square(0.5, 0, 1)],
    measureValue: 1.5,
    measureUnit: 'px²',
    measureText: '1.5 px²',
  };
  let asked = 0;
  const changed = await refineMeasureArea(annotation, () => { asked += 1; return 7; });
  assert.equal(changed, false);
  assert.equal(asked, 0, 'a build with the engine stores the same number as one without');
  assert.equal(annotation.measureValue, 1.5);
});

test('an engine area replaces the stored total when the built-in boolean could not finish', async () => {
  openBarePage();
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: star(20, 20, 10),
    measureValue: 2,
    measureUnit: 'px²',
    measureText: '2 px²',
  };
  const changed = await refineMeasureArea(annotation, (_command, rings) => {
    assert.equal(rings.parts.length, 1);
    assert.equal(rings.holes.length, 0);
    return 1.25;
  });
  assert.equal(changed, true);
  assert.equal(annotation.measureValue, 1.25);
  assert.match(annotation.measureText, /1\.25/);
});

test('a volume built on an area the engine measured uses the engine total', async () => {
  openBarePage();
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: star(20, 20, 10),
    measureKind: 'volume',
    measureDepth: 2,
    measureDepthUnit: 'pt',
    measureValue: 2,
    measureUnit: 'pt²',
    measureText: '2 pt²',
  };
  const changed = await refineMeasureArea(annotation, () => 1.25);
  assert.equal(changed, true);
  assert.equal(annotation.measureValue, 1.25);
  assert.equal(annotation.measureVolumeValue, 2.5);
  assert.match(annotation.measureText, /2\.5/);
});

test('scheduling does nothing when the desktop command is absent', () => {
  openBarePage();
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: square(0, 0, 1),
    measureValue: 1,
    measureText: '1',
  };
  scheduleAreaRefine(annotation);
  assert.equal(annotation.measureValue, 1);
});

test('a polygonal takeoff stores an engine area only when asked, and a box keeps its formula', async () => {
  openBarePage();
  const { buildSchedule } = await import('../quantities/engine.js');
  const shape = {
    type: 'filledArea',
    points: square(0, 0, 1),
    holes: [square(0.5, 0, 1)],
  };
  const changed = await refineShapeArea(shape, (_command, rings) => {
    assert.equal(rings.parts.length, 2);
    assert.equal(rings.holes.length, 0);
    return 1.5;
  }, false);
  assert.equal(changed, true);
  assert.equal(shape.enginePixels, 1.5);
  // The built-in routine gives the same union without the engine.
  const builtIn = buildSchedule(
    [{ type: 'filledArea', points: shape.points, holes: shape.holes, __pxPerUnit: 1, __unit: 'pt' }],
    { categories: ['area'], fields: ['area'], itemize: true },
  );
  assert.equal(builtIn.groups[0].rows[0].vals.area, 1.5);
  let asked = 0;
  assert.equal(await refineShapeArea({ type: 'filledArea', points: shape.points, holes: shape.holes },
    () => { asked += 1; return 9; }), false);
  assert.equal(asked, 0);
  const scheduled = buildSchedule(
    [{ ...shape, __pxPerUnit: 1, __unit: 'pt' }],
    { categories: ['area'], fields: ['area'], itemize: true },
  );
  assert.equal(scheduled.groups[0].rows[0].vals.area, 1.5);

  const box = { type: 'box', x: 0, y: 0, width: 10, height: 4, enginePixels: 1 };
  const boxSchedule = buildSchedule(
    [{ ...box, __pxPerUnit: 1, __unit: 'pt' }],
    { categories: ['area'], fields: ['area'], itemize: true },
  );
  assert.equal(boxSchedule.groups[0].rows[0].vals.area, 40);

  const untouched = { type: 'filledArea', points: square(0, 0, 1) };
  const kept = await refineShapeArea(untouched, () => {
    throw new Error('geometry engine is not linked');
  }, false);
  assert.equal(kept, false);
  assert.equal(untouched.enginePixels, undefined);
});

test('a regular polygon asks for the inscribed ring, not the bounding box', async () => {
  const polygon = { type: 'polygon', x: 0, y: 0, width: 2, height: 2, sides: 4 };
  let sent = null;
  await refineShapeArea(polygon, (_command, rings) => {
    sent = rings.parts[0];
    return 2;
  }, false);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent.map((point) => point.map((value) => Math.round(value * 1e6) / 1e6)), [
    [1, 0],
    [2, 1],
    [1, 2],
    [0, 1],
  ]);
  assert.equal(polygon.enginePixels, 2);
});

test('a regular polygon is scheduled as the polygon in its box without the engine', async () => {
  const { buildSchedule } = await import('../quantities/engine.js');
  // A diamond in a 2 by 2 box covers 2, not the 4 of the box. A hexagon in
  // a 2 by 2 box covers 6/2 * sin(60 degrees) = 2.598076...
  const area = (sides) => buildSchedule(
    [{ type: 'polygon', x: 0, y: 0, width: 2, height: 2, sides, __pxPerUnit: 1, __unit: 'pt' }],
    { categories: ['area'], fields: ['area'], itemize: true },
  ).groups[0].rows[0].vals.area;
  assert.ok(Math.abs(area(4) - 2) <= 1e-9, String(area(4)));
  assert.ok(Math.abs(area(6) - 3 * Math.sin(Math.PI / 3)) <= 1e-9, String(area(6)));
  assert.ok(Math.abs(area(4) - 4) > 1e-9, 'the box area is not the answer');
});

test('an engine total for a self-crossing area is stored at the drawing scale', async () => {
  openBarePage();
  state.documents[0].measureScale = { pixelsPerUnit: 10, unit: 'mm' };
  const annotation = {
    type: 'measureArea',
    page: 1,
    points: star(20, 20, 10),
    measureValue: 0,
    measureUnit: 'mm²',
    measureText: '0',
  };
  const changed = await refineMeasureArea(annotation, () => 1);
  assert.equal(changed, true);
  assert.ok(Math.abs(annotation.measureValue - 0.01) < 1e-12, String(annotation.measureValue));
  assert.equal(annotation.measureUnit, 'mm²');
});

test('a committed offset uses the engine line and drops the request', async () => {
  const annotation = {
    type: 'line',
    startX: 0,
    startY: 0,
    endX: 10,
    endY: 0,
    offsetPending: true,
    offsetDistance: 2,
    offsetSide: 1,
    offsetClosed: false,
    offsetKind: 'line',
    offsetSourcePoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
  };
  const changed = await refineOffset(annotation, (command, payload) => {
    assert.equal(command, 'geos_offset_curve');
    assert.equal(payload.side, 1);
    assert.equal(payload.distance, 2);
    assert.equal(payload.closed, false);
    return [[0, -2], [10, -2]];
  });
  assert.equal(changed, true);
  assert.equal(annotation.startY, -2);
  assert.equal(annotation.endY, -2);
  assert.equal(annotation.offsetPending, false);
  assert.equal(annotation.offsetSourcePoints, undefined);
});

test('a missing offset command keeps the JavaScript curve', async () => {
  const annotation = {
    type: 'line',
    startX: 0,
    startY: 0,
    endX: 10,
    endY: 0,
    offsetPending: true,
    offsetDistance: 2,
    offsetSide: 1,
    offsetKind: 'line',
    offsetSourcePoints: [{ x: 0, y: 0 }, { x: 10, y: 0 }],
  };
  const changed = await refineOffset(annotation, () => {
    throw new Error('geometry engine is not linked');
  });
  assert.equal(changed, false);
  assert.equal(annotation.startY, 0);
  assert.equal(annotation.endY, 0);
  assert.equal(annotation.offsetPending, false);
});

// Two tabs with different page scales; the engine answers after a tab switch.
function openTwoTabs() {
  const area = {
    id: 'area', type: 'measureArea', page: 1,
    points: star(20, 20, 10),
    measureValue: 0, measureUnit: 'mm²', measureText: '',
  };
  const own = { id: 'own', currentPage: 1, annotations: [area], measureScale: null,
    pageScales: { 1: { pixelsPerUnit: 2, unit: 'mm' } } };
  const other = { id: 'other', currentPage: 1, annotations: [], measureScale: null,
    pageScales: { 1: { pixelsPerUnit: 10, unit: 'm' } } };
  state.documents = [own, other];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  return { area, own, other };
}

function deferredEngine() {
  let answer;
  const result = new Promise((resolve) => { answer = resolve; });
  return { invoke: () => result, answer };
}

test('an engine area that arrives after a tab switch uses the scale of its own document', async () => {
  const { area } = openTwoTabs();
  const engine = deferredEngine();
  const refining = refineMeasureArea(area, engine.invoke);
  state.activeDocumentIndex = 1;
  engine.answer(140);
  assert.equal(await refining, true);
  assert.equal(area.measureUnit, 'mm²');
  assert.equal(area.measureValue, 140 / 4);
});

test('an engine area for an outline edited meanwhile is not written', async () => {
  const { area } = openTwoTabs();
  const engine = deferredEngine();
  const refining = refineMeasureArea(area, engine.invoke);
  area.points = square(0, 0, 20);
  engine.answer(150);
  assert.equal(await refining, false);
  assert.equal(area.measureValue, 0);
});

test('an engine area for a closed document is not written', async () => {
  const { area, other } = openTwoTabs();
  const engine = deferredEngine();
  const refining = refineMeasureArea(area, engine.invoke);
  state.documents = [other];
  state.activeDocumentIndex = 0;
  engine.answer(150);
  assert.equal(await refining, false);
  assert.equal(area.measureValue, 0);
});
