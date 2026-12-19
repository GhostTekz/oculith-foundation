import assert from 'node:assert/strict';
import test from 'node:test';
import { PDFDocument, PDFName } from 'pdf-lib';
import { exactValues, writeExactValues, readExactValues, applyExactValues, EXACT_VALUES_KEY } from './exact-values.js';

test('kept: the geometry numbers, point lists and colours; not the rest', () => {
  const v = exactValues({ id: 'a', type: 'measurePerimeter', x: 1.5, startX: 2, leaderEndY: 3, labelX: 4, fontSize: 12,
    measureValue: 9.1, points: [{ x: 120.7, y: 0.1 }, { x: 3, y: 4 }], strokeColor: '#0000FF', color: 'red', text: 'x' });
  assert.deepEqual(v, { x: 1.5, startX: 2, leaderEndY: 3, labelX: 4, points: [[120.7, 0.1], [3, 4]], strokeColor: '#0000FF' });
  assert.equal(exactValues({ type: 'note', text: 'only words' }), null);
});

test('written and read through a real PDF dictionary, numbers exact', async () => {
  const pdf = await PDFDocument.create();
  const dict = pdf.context.obj({ Type: 'Annot' });
  const model = { y: 120.7, points: [{ x: 287.63819095477385, y: 0.1 + 0.2 }], strokeColor: '#FF0000' };
  writeExactValues(dict, model);
  const bytes = await (async () => { pdf.addPage().node.set(PDFName.of('Annots'), pdf.context.obj([pdf.context.register(dict)])); return pdf.save(); })();
  const again = await PDFDocument.load(bytes);
  const annot = again.context.lookup(again.getPage(0).node.lookup(PDFName.of('Annots')).get(0));
  assert.deepEqual(readExactValues(annot.lookup(PDFName.of(EXACT_VALUES_KEY))), { y: 120.7, points: [[287.63819095477385, 0.30000000000000004]], strokeColor: '#FF0000' });
});

test('put back only where the value read differs by rounding', () => {
  const kept = { y: 120.7, x: 50, points: [[1.1, 2.2], [3.3, 4.4]], path: [[1, 1]], strokeColor: '#0000FF', color: '#00FF00' };
  const read = { y: 120.70000000000005, x: 62, points: [{ x: 1.1000000000000005, y: 2.2, pressure: 0.5 }, { x: 3.3, y: 4.400000000000001 }],
    path: [{ x: 1, y: 1 }, { x: 2, y: 2 }], strokeColor: '#0000ff', color: '#ff0000' };
  applyExactValues(read, kept);
  assert.equal(read.y, 120.7, 'rounding: the kept number');
  assert.equal(read.x, 62, 'moved by another program: what the file says');
  assert.deepEqual(read.points, [{ x: 1.1, y: 2.2, pressure: 0.5 }, { x: 3.3, y: 4.4 }]);
  assert.deepEqual(read.path, [{ x: 1, y: 1 }, { x: 2, y: 2 }], 'a list of another length stays as read');
  assert.equal(read.strokeColor, '#0000FF', 'the same colour: its saved case');
  assert.equal(read.color, '#ff0000', 'another colour: as read');
  const onePointMoved = { points: [{ x: 1.1000000000000005, y: 2.2 }, { x: 9, y: 4.4 }] };
  applyExactValues(onePointMoved, kept);
  assert.equal(onePointMoved.points[0].x, 1.1000000000000005, 'a list with a moved point stays as read as a whole');
  assert.equal(applyExactValues(null, kept), null);
  assert.equal(readExactValues(undefined), null);
});

test('values the PDF form does not carry come back where the loader set none; the creation time to the millisecond', () => {
  const saved = { startX: 10.1, endX: 300.7, dimExtension: false, measurePixels: 290.6, createdAt: '2026-12-05T05:21:16.703Z' };
  const kept = exactValues(saved);
  assert.deepEqual(kept, { startX: 10.1, endX: 300.7, dimExtension: false, measurePixels: 290.6, createdAt: '2026-12-05T05:21:16.703Z' });
  const read = applyExactValues({ startX: 10.100000000000001, endX: 300.7, createdAt: '2026-12-05T05:21:16.000Z' }, kept);
  assert.equal(read.dimExtension, false, 'extension lines stay off');
  assert.equal(read.measurePixels, 290.6);
  assert.equal(read.createdAt, '2026-12-05T05:21:16.703Z', 'the same second: the saved moment');
  // Moved by another program: no stale measured length; another second: as read.
  const moved = applyExactValues({ startX: 50, endX: 300.7, createdAt: '2026-12-05T05:22:00.000Z' }, kept);
  assert.equal(moved.measurePixels, undefined);
  assert.equal(moved.createdAt, '2026-12-05T05:22:00.000Z');
  assert.equal(moved.dimExtension, false);
  // A value the loader did set is not overridden.
  assert.equal(applyExactValues({ startX: 10.1, endX: 300.7, dimExtension: true }, kept).dimExtension, true);
});

test('the rings of an area\'s holes are kept and put back as a whole, a curved edge keeping its arc', () => {
  const model = { type: 'measureArea', points: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }],
    holes: [[{ x: 1, y: 120.7 }, { x: 2, y: 120.7, arc: true, bulge: -0.3 }, { x: 2, y: 2 }], [{ x: 5, y: 5 }, { x: 6, y: 5 }]] };
  const kept = exactValues(model);
  // A ring of two points is not written to the file, so it is not kept here.
  assert.deepEqual(kept.holes, [[[1, 120.7], [2, 120.7], [2, 2]]]);
  // Read back from page space: 120.70000000000005.
  const read = { points: model.points.map((p) => ({ ...p })),
    holes: [[{ x: 1, y: 120.70000000000005 }, { x: 2, y: 120.70000000000005, arc: true, bulge: -0.3 }, { x: 2, y: 2 }]] };
  applyExactValues(read, kept);
  assert.deepStrictEqual(read.holes, [[{ x: 1, y: 120.7 }, { x: 2, y: 120.7, arc: true, bulge: -0.3 }, { x: 2, y: 2 }]]);
  // A ring another program moved, or a ring more or less: the file's rings stay.
  const moved = { points: model.points.map((p) => ({ ...p })), holes: [[{ x: 1, y: 121 }, { x: 2, y: 120.70000000000005 }, { x: 2, y: 2 }]], measurePixels: undefined };
  applyExactValues(moved, { ...kept, measurePixels: 81 });
  assert.equal(moved.holes[0][0].y, 121);
  assert.equal(moved.holes[0][1].y, 120.70000000000005);
  assert.equal(moved.measurePixels, undefined, 'geometry that changed takes no kept length');
  const fewer = { points: model.points.map((p) => ({ ...p })), holes: [] };
  applyExactValues(fewer, kept);
  assert.deepEqual(fewer.holes, []);
  // A file without kept rings (an earlier version) leaves the rings as read.
  const older = { points: model.points.map((p) => ({ ...p })), holes: [[{ x: 1, y: 120.70000000000005 }, { x: 2, y: 3 }, { x: 2, y: 2 }]] };
  const { holes: _holes, ...withoutRings } = kept;
  applyExactValues(older, withoutRings);
  assert.equal(older.holes[0][0].y, 120.70000000000005);
});
