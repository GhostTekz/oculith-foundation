// The curved edges and the cut-outs of an area through XFDF
// (annotations/xfdf.js). XFDF has neither for a polygon, so its <vertices>
// hold the outline with each curve as the 16 straight steps it is measured
// over (what another program then shows), and the rings themselves travel
// in this editor's `opsrings` attribute: an export imported here gives the
// same area, compared with ===.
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
const { nettoVlakOppervlak } = await import('./vlak-ringen.js');

function openDrawing(annotations = []) {
  state.documents = [{ id: `xfdf-rings-${Math.random()}`, filePath: 'C:/rings/a.pdf', fileName: 'a.pdf', pdfDoc: { numPages: 1 },
    currentPage: 1, annotations, selectedAnnotations: [], viewMode: 'single', undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  return state.documents[0];
}

// A 180 pt square, the edge into point 1 out by 0.3 and the closing edge out
// by 0.6, with a 72 pt hole (one edge out of it by 0.3) and a straight 30 pt one.
const points = () => [{ x: 100.1 + 0.2, y: 200, arc: true, bulge: -0.6 }, { x: 280.3, y: 200, arc: true, bulge: -0.3 },
  { x: 280.3, y: 380 }, { x: 100.1 + 0.2, y: 380 }];
const holes = () => [
  [{ x: 150, y: 250 }, { x: 222, y: 250, arc: true, bulge: -0.3 }, { x: 222, y: 322 }, { x: 150, y: 700 / 3 + 88 }],
  [{ x: 230, y: 330 }, { x: 260, y: 330 }, { x: 260, y: 360 }, { x: 230, y: 360 }],
];
const area = (type, extra = {}) => createAnnotation({ type, page: 1, subject: type, author: 'Site engineer', points: points(), holes: holes(),
  color: '#2563EB', strokeColor: '#2563EB', fillColor: '#88aacc', lineWidth: 1, ...extra });
const exact = (ring) => ring.map((p) => [p.x, p.y, p.arc === true ? p.bulge : null]);
const rings = (m) => [exact(m.points), ...(m.holes || []).map(exact)];

for (const type of ['measureArea', 'filledArea']) {
  test(`a ${type} keeps its curved edges and its holes through an export and an import`, () => {
    const source = area(type);
    openDrawing([source]);
    const xml = exportToXFDF();
    const [found] = xfdfElements(xml);
    assert.equal(found.tag, 'polygon');
    // What another program reads: the outline, 4 points and two curves of 16 steps.
    const outline = found.el.querySelector('vertices').textContent.split(';').map((p) => p.split(',').map(Number));
    assert.equal(outline.length, 4 + 2 * 15);
    assert.deepEqual(outline[0], [source.points[0].x, source.points[0].y]);
    assert.deepEqual(outline[16], [source.points[1].x, source.points[1].y]);
    // Half way along the edge into point 1 (a 180 pt chord, bulge −0.3) the
    // curve stands 0.3 × 180 / 2 = 27 pt outside the square: y = 173.
    assert.ok(Math.abs(outline[8][0] - 190.3) < 1e-9 && Math.abs(outline[8][1] - 173) < 1e-9, `${outline[8]}`);
    const target = openDrawing([]);
    assert.equal(importFromXFDF(xml).added, 1);
    const back = target.annotations[0];
    assert.equal(back.type, type);
    assert.equal(back.id, source.id);
    assert.deepStrictEqual(rings(back), rings(source));
    assert.equal(nettoVlakOppervlak(back.points, back.holes), nettoVlakOppervlak(source.points, source.holes));
    // Exported again: the same text.
    assert.equal(exportToXFDF(), xml);
  });
}

test('a straight area with a hole keeps the hole; one without rings of its own is written as before', () => {
  const straight = (ring) => ring.map(({ x, y }) => ({ x, y }));
  const withHole = area('measureArea', { points: straight(points()), holes: [straight(holes()[1])] });
  const plain = area('filledArea', { points: straight(points()), holes: undefined });
  openDrawing([withHole, plain]);
  const xml = exportToXFDF();
  const elements = xfdfElements(xml);
  assert.equal(elements.find((e) => e.name === plain.id).el.getAttribute('opsrings'), null);
  assert.equal(elements.find((e) => e.name === withHole.id).el.querySelector('vertices').textContent.split(';').length, 4);
  const target = openDrawing([]);
  importFromXFDF(xml);
  const back = target.annotations.find((a) => a.id === withHole.id);
  assert.deepStrictEqual(rings(back), rings(withHole));
  // 180 × 180 less 30 × 30.
  assert.ok(Math.abs(nettoVlakOppervlak(back.points, back.holes) - (180 * 180 - 900)) < 1e-6);
  assert.equal(target.annotations.find((a) => a.id === plain.id).holes, undefined);
});

test('vertices another program changed are the polygon: the kept rings no longer describe it', () => {
  openDrawing([area('measureArea')]);
  const xml = exportToXFDF();
  // The first vertex moved 5 pt to the left by another program.
  const first = `${points()[0].x},200;`;
  assert.ok(xml.includes(`<vertices>${first}`));
  const changed = xml.replace(`<vertices>${first}`, `<vertices>${points()[0].x - 5},200;`);
  const target = openDrawing([]);
  assert.equal(importFromXFDF(changed).added, 1);
  const back = target.annotations[0];
  assert.equal(back.points.length, 34);
  assert.equal(back.points[0].x, points()[0].x - 5);
  assert.equal(back.points.some((p) => p.arc), false);
  assert.ok(!back.holes || back.holes.length === 0);
});

test('a curved edge whose bulge is no finite number is exported straight', () => {
  const pts = points();
  pts[1].bulge = NaN;
  openDrawing([area('filledArea', { points: pts, holes: undefined })]);
  const xml = exportToXFDF();
  assert.equal(/NaN|Infinity|null/u.test(xml), false);
  const target = openDrawing([]);
  importFromXFDF(xml);
  assert.deepStrictEqual(exact(target.annotations[0].points).map((v) => v[2]), [-0.6, null, null, null]);
});
