// Arcs, angle measurements and counts through XFDF (annotations/xfdf.js):
// each as the standard element the PDF itself uses for it (a polyline, a
// polyline, a square), with its own values beside it. The round trip is
// exact: ids, pages, every coordinate and the measured values compare with
// ===, not within a tolerance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installXmlParser, xfdfElements } = await import('./xfdf-dom.testhulp.mjs');
installXmlParser();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('./factory.js');
const { exportToXFDF, importFromXFDF } = await import('./xfdf.js');

function openDrawing(annotations = [], pages = 3) {
  state.documents = [{ id: `xfdf-types-${Math.random()}`, filePath: 'C:/types/a.pdf', fileName: 'a.pdf', pdfDoc: { numPages: pages },
    currentPage: 1, annotations, selectedAnnotations: [], viewMode: 'single', undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

const base = { author: 'Site engineer', color: '#2563EB', strokeColor: '#2563EB' };
// The angle the angle tool stores for three points.
function measuredAngle(point1, vertex, point2) {
  const a1 = Math.atan2(point1.y - vertex.y, point1.x - vertex.x);
  const a2 = Math.atan2(point2.y - vertex.y, point2.x - vertex.x);
  let degrees = (a2 - a1) * (180 / Math.PI);
  if (degrees < 0) degrees += 360;
  if (degrees > 180) degrees = 360 - degrees;
  return { measureValue: degrees, measureText: `${degrees.toFixed(1)}\u00B0` };
}
const angle = (page, subject, point1, vertex, point2, extra = {}) => createAnnotation({ ...base, page, subject, type: 'measureAngle',
  point1, vertex, point2, arcRadius: 30, lineWidth: 1, ...measuredAngle(point1, vertex, point2), ...extra });

/** Arcs, angles and counts with values that do not survive a rounding. */
const markups = () => [
  createAnnotation({ ...base, page: 1, subject: 'arc quarter', type: 'arc', centerX: 1050.1 + 0.2, centerY: 120 / 3, radius: 40.000000000000014,
    startAngle: 0, endAngle: Math.PI / 2, lineWidth: 1.25 }),
  createAnnotation({ ...base, page: 2, subject: 'arc across zero', type: 'arc', centerX: 300.123456789012, centerY: 2159.9999999999995,
    radius: 1e-3 + 87, startAngle: 5.759586531581287, endAngle: 0.5235987755982988, lineWidth: 0.35, opacity: 0.6 }),
  // Known geometry: arms along (80, -80) and (160, 0) from the vertex, 45 degrees.
  angle(1, 'angle 45', { x: 980.5, y: 420.25 }, { x: 900.5, y: 500.25 }, { x: 1060.5, y: 500.25 }),
  angle(3, 'angle obtuse', { x: 100 / 3, y: 200 / 7 }, { x: 310.00000000000006, y: 44.5 }, { x: 512.75, y: 301.3333333333333 },
    { arcRadius: 42.5, lineWidth: 0.75, opacity: 0.85 }),
  // An angle whose stored text is not the default formatting: kept as it is.
  angle(2, 'angle text', { x: 10, y: 10 }, { x: 0, y: 0 }, { x: 10, y: 0 }, { measureText: '45\u00B0 00\u2032' }),
  createAnnotation({ ...base, page: 1, subject: 'count dot', type: 'count', x: 400.1 + 0.2, y: 700 / 3, number: 1,
    categoryId: 'cat-receptacles', markerStyle: 'dot', color: '#e11d48', strokeColor: '#e11d48' }),
  createAnnotation({ ...base, page: 3, subject: 'count symbol', type: 'count', x: 2871.0000000000005, y: 12.75, number: 137,
    categoryId: 'cat-2', markerStyle: 'symbol', symbolId: 'duplex-receptacle', symbolSize: 18.5, showNumber: false,
    color: '#0f766e', strokeColor: '#0f766e', opacity: 0.5 }),
  createAnnotation({ ...base, page: 2, subject: 'count plain', type: 'count', x: 5, y: 6, number: 0, markerStyle: 'dot' }),
];

const GEOMETRY = {
  arc: ['centerX', 'centerY', 'radius', 'startAngle', 'endAngle', 'lineWidth'],
  measureAngle: ['arcRadius', 'measureValue', 'measureText', 'lineWidth'],
  count: ['x', 'y', 'number', 'categoryId', 'markerStyle', 'symbolId', 'symbolSize', 'showNumber'],
};

function assertSame(back, from) {
  assert.ok(back, `${from.subject}: imported`);
  assert.equal(back.id, from.id, `${from.subject}: id`);
  assert.equal(back.page, from.page, `${from.subject}: page`);
  assert.equal(back.type, from.type, `${from.subject}: type`);
  for (const key of GEOMETRY[from.type]) {
    assert.ok(Object.is(back[key] ?? null, from[key] ?? null), `${from.subject}: ${key} ${back[key]} is ${from[key]}`);
  }
  for (const key of ['point1', 'vertex', 'point2']) {
    if (!from[key]) continue;
    assert.ok(Object.is(back[key].x, from[key].x) && Object.is(back[key].y, from[key].y), `${from.subject}: ${key}`);
  }
  assert.equal(back.opacity, from.opacity ?? 1, `${from.subject}: opacity`);
  assert.equal(String(back.strokeColor).toLowerCase(), String(from.strokeColor).toLowerCase(), `${from.subject}: colour`);
  assert.equal(back.author, from.author);
}

test('arcs, angles and counts: exported as polyline, polyline and square, named by their id, on their page', () => {
  const source = markups();
  openDrawing(source);
  const elements = xfdfElements(exportToXFDF());
  assert.equal(elements.length, source.length, 'every markup is in the XFDF');
  const tags = { arc: 'polyline', measureAngle: 'polyline', count: 'square' };
  for (const m of source) {
    const found = elements.find((e) => e.name === m.id);
    assert.ok(found, `${m.subject}: named by its id`);
    assert.equal(found.tag, tags[m.type], `${m.subject}: the standard element`);
    assert.equal(found.page, m.page);
    assert.equal(found.el.getAttribute('opstype'), m.type);
    const rect = found.el.getAttribute('rect').split(',').map(Number);
    assert.ok(rect.length === 4 && rect.every(Number.isFinite) && rect[2] >= rect[0] && rect[3] >= rect[1], `${m.subject}: a rect around it`);
  }
  // What another reader draws: an arc as 37 points along it, from its start to its end.
  const quarter = elements.find((e) => e.name === source[0].id).el;
  const along = quarter.querySelector('vertices').textContent.split(';').map((p) => p.split(',').map(Number));
  assert.equal(along.length, 37);
  assert.deepEqual(along[0], [source[0].centerX + source[0].radius, source[0].centerY]);
  assert.ok(Math.abs(along[36][0] - source[0].centerX) < 1e-9 && Math.abs(along[36][1] - (source[0].centerY + source[0].radius)) < 1e-9);
  // An angle: its three points as written; a count: a 22 pt square around its point.
  const a45 = elements.find((e) => e.name === source[2].id).el;
  assert.equal(a45.querySelector('vertices').textContent, '980.5,420.25;900.5,500.25;1060.5,500.25');
  assert.equal(a45.getAttribute('opsmeasuretext'), '45.0\u00B0');
  const dot = elements.find((e) => e.name === source[5].id).el;
  assert.equal(dot.getAttribute('rect'), `${source[5].x - 11},${source[5].y - 11},${source[5].x + 11},${source[5].y + 11}`);
  assert.equal(dot.getAttribute('opscountnumber'), '1');
});

test('the round trip is exact: ids, pages, geometry and measured values, compared with ===', () => {
  const source = markups();
  openDrawing(source);
  const xml = exportToXFDF();
  const target = openDrawing([]);
  assert.deepEqual(importFromXFDF(xml), { added: source.length, alreadyThere: 0, offPage: 0 });
  assert.equal(target.annotations.length, source.length);
  for (const from of source) assertSame(target.annotations.find((a) => a.id === from.id), from);
  // The known values, not only "the same as before".
  const back = (subject) => target.annotations.find((a) => a.subject === subject);
  assert.equal(back('arc quarter').centerX, 1050.3);
  assert.equal(back('arc quarter').centerX, 1050.1 + 0.2);
  assert.equal(back('arc quarter').endAngle, Math.PI / 2);
  assert.equal(back('arc across zero').centerY, 2159.9999999999995);
  assert.equal(back('angle 45').measureValue, measuredAngle({ x: 980.5, y: 420.25 }, { x: 900.5, y: 500.25 }, { x: 1060.5, y: 500.25 }).measureValue);
  assert.ok(Math.abs(back('angle 45').measureValue - 45) < 1e-12, 'the known angle');
  assert.equal(back('angle 45').measureText, '45.0\u00B0');
  assert.equal(back('angle text').measureValue, 45);
  assert.equal(back('angle text').measureText, '45\u00B0 00\u2032');
  assert.equal(back('angle obtuse').vertex.x, 310.00000000000006);
  assert.equal(back('count dot').x, 400.1 + 0.2);
  assert.equal(back('count dot').y, 700 / 3);
  assert.equal(back('count symbol').number, 137);
  assert.equal(back('count symbol').symbolSize, 18.5);
  assert.equal(back('count symbol').showNumber, false);
  assert.equal(back('count plain').categoryId, null);
  assert.equal(back('count plain').number, 0);

  // Exported again from the drawing it was imported into: the same XFDF text
  // for every element, and a repeat import adds nothing.
  const again = exportToXFDF();
  assert.deepEqual(xfdfElements(again).map((e) => e.el.attrs), xfdfElements(xml).map((e) => e.el.attrs));
  assert.deepEqual(importFromXFDF(xml), { added: 0, alreadyThere: source.length, offPage: 0 });
  assert.equal(target.annotations.length, source.length);
});

test('an import leaves the measured values of an angle as exported: no recalculation moves them', () => {
  const source = markups();
  openDrawing(source);
  const xml = exportToXFDF();
  const target = openDrawing([]);
  importFromXFDF(xml);
  const obtuse = target.annotations.find((a) => a.subject === 'angle obtuse');
  const from = source.find((a) => a.subject === 'angle obtuse');
  assert.equal(obtuse.measureValue, from.measureValue);
  assert.equal(obtuse.measureText, from.measureText);
  assert.ok(obtuse.measureValue > 90 && obtuse.measureValue < 180);
});

test('elements from another program: an angle without a value is measured from its arms, a count without a point sits in its square', () => {
  const target = openDrawing([]);
  importFromXFDF(`<?xml version="1.0"?><xfdf><annots>
    <polyline page="0" rect="0,0,10,10" name="their-angle" opstype="measureAngle"><vertices>10,0;0,0;0,10</vertices><contents>corner</contents></polyline>
    <square page="1" rect="100,200,122,222" name="their-count" opstype="count" opscountnumber="7"><contents>pump</contents></square>
    <polyline page="0" rect="0,0,10,10" name="their-arc" opstype="arc"><vertices>0,0;5,5;10,0</vertices><contents>no values</contents></polyline>
    <polyline page="0" rect="0,0,10,10" name="bad-arc" opstype="arc" opsarc="1,2,-3,0,1"><vertices>0,0;5,5;10,0</vertices></polyline>
    <polyline page="0" rect="0,0,10,10" name="two-point-angle" opstype="measureAngle"><vertices>0,0;5,5</vertices></polyline>
  </annots></xfdf>`);
  const by = (id) => target.annotations.find((a) => a.id === id);
  assert.equal(by('their-angle').type, 'measureAngle');
  assert.equal(by('their-angle').measureValue, 90);
  assert.equal(by('their-angle').measureText, '90.0\u00B0');
  assert.equal(by('their-angle').arcRadius, 30);
  assert.deepEqual([by('their-count').type, by('their-count').x, by('their-count').y, by('their-count').number, by('their-count').page],
    ['count', 111, 211, 7, 2]);
  assert.equal(by('their-count').markerStyle, 'dot');
  // An arc without its values, or with a radius that is none, stays the polyline it was written as.
  assert.equal(by('their-arc').type, 'polyline');
  assert.equal(by('bad-arc').type, 'polyline');
  assert.equal(by('two-point-angle').type, 'polyline');
  assert.deepEqual(by('their-arc').points.map(({ x, y }) => [x, y]), [[0, 0], [5, 5], [10, 0]]);
});
