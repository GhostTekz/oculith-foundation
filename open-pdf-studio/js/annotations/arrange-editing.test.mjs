import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { addLayer } = await import('./annotatie-lagen.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { runCommand } = await import('../solid/commands/registry.js');
await import('../solid/commands/arrange.js');
const arrange = (name, ...args) => runCommand('arrange.' + name, ...args);
const box = (id, x, extra = {}) => ({ id, type: 'box', page: 1, x, y: x, width: 10, height: 10, ...extra });
const ids = doc => doc.annotations.map(a => a.id);
const snap = a => JSON.parse(JSON.stringify(a));

function drawing(annotations) {
  state.documents = [{ id: 'sheet', pdfDoc: { numPages: 2 }, currentPage: 1, scale: 1, viewMode: 'single',
    annotations, selectedAnnotations: [], selectedAnnotation: null, undoStack: [], redoStack: [], modified: false,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, measureScale: null }];
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  const doc = state.documents[0];
  doc.selectedAnnotations = [...doc.annotations];
  doc.selectedAnnotation = doc.selectedAnnotations.at(-1);
  return doc;
}

test('align from the menu translates real path geometry, keeps metadata and undoes as one change', async () => {
  const points = [{ x: 32, y: 20, tag: 'A' }, { x: 40, y: 15 }, { x: 60, y: 24 }];
  const doc = drawing([box('anchor', 10),
    ...['polyline', 'cloudPolyline', 'splineArrow'].map(type => ({ type, id: type, page: 1, points: snap(points) })),
    { type: 'spline', id: 'curve', page: 1, controlPoints: snap(points) },
    { type: 'arc', id: 'arc', page: 1, centerX: 50, centerY: 60, radius: 10, startAngle: 0, endAngle: Math.PI / 2 },
    { type: 'polyline', id: 'segment', page: 1, points: points.slice(0, 2) }]);
  const before = snap(doc.annotations);
  await arrange('alignLeft');
  for (const a of doc.annotations.slice(1)) {
    if (a.type === 'arc') { assert.equal(a.centerX, 10); continue; }
    const p = a.points || a.controlPoints;
    assert.deepEqual(snap(p[0]), { x: 10, y: 20, tag: 'A' });
    assert.equal(p[1].x, 18);
  }
  assert.equal(doc.undoStack.length, 1);
  assert.equal(doc.undoStack[0].items.length, 6);
  await undo();
  assert.deepEqual(snap(doc.annotations), before);
  await redo();
  assert.equal(doc.annotations[2].points[0].x, 10);
});

for (const name of ['alignTop', 'distributeCenter', 'sameWidth', 'rotateCw', 'flipHorizontal', 'bringToFront', 'sendBackward']) {
  test(name + ' skips locked or hidden marks, locked layers and unrelated sheets without touching history', async () => {
    const doc = drawing([box('A', 0, { locked: true }), box('B', 10), box('C', 40), box('D', 100, { page: 2 }),
      box('E', 200, { hidden: true }), box('readOnly', 210, { readOnly: true }), box('tail', 220, { width: 80 })]);
    doc.annotations[1].layer = addLayer(doc, { name: 'Closed', locked: true }).layer.id;
    doc.annotations[2].layer = addLayer(doc, { name: 'Hidden', visible: false }).layer.id;
    doc.selectedAnnotations = doc.annotations.slice(0, -1);
    doc.selectedAnnotation = doc.selectedAnnotations.at(-1);
    const before = snap(doc.annotations);
    await arrange(name);
    assert.deepEqual(snap(doc.annotations), before);
    assert.equal(doc.undoStack.length, 0);
    assert.equal(doc.modified, false);
  });
}

test('distribution ignores missing bounds and uses the editable members only', async () => {
  const doc = drawing([box('A', 0), box('B', 5), box('C', 100),
    { id: 'bad', page: 1, type: 'draw', path: [] }, box('off', 200, { page: 2 })]);
  await arrange('distributeSpaceH');
  assert.deepEqual(doc.annotations.map(a => a.x), [0, 50, 100, undefined, 200]);
  assert.equal(doc.undoStack.length, 1);
  await arrange('distributeSpaceH');
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.equal(doc.annotations[1].x, 5);
});

test('last visible locked mark can be a reference, measured distances retain their length', async () => {
  const distance = { type: 'measureDistance', page: 1, id: 'dist', startX: 0, startY: 2, endX: 30, endY: 2,
    measureScale: 2, measureUnit: 'ft', measurePixels: 30, measureValue: 60, measureText: '60 ft' };
  const doc = drawing([distance, box('A', 10), box('ref', 50, { width: 42, locked: true })]);
  await arrange('sameWidth');
  assert.deepEqual(snap(doc.annotations[0]), distance);
  assert.equal(doc.annotations[1].width, 42);
  assert.equal(doc.undoStack[0].items.length, 1);
  doc.selectedAnnotations = doc.annotations.slice(1);
  await arrange('alignToLast');
  try { await arrange('alignLeft'); } finally { await arrange('alignToSelection'); }
  assert.equal(doc.annotations[1].x, 50);
  assert.equal(doc.annotations[2].modifiedAt, undefined);
});

for (const [name, first, result] of [
  ['bringForward', 0, ['B', 'other', 'A', 'C']],
  ['sendBackward', 2, ['B', 'other', 'A', 'C']],
  ['bringToFront', 0, ['B', 'other', 'C', 'A']],
  ['sendToBack', 3, ['C', 'other', 'A', 'B']],
]) {
  test(name + ' uses paint order on this sheet and preserves the other sheet slot on undo and redo', async () => {
    const doc = drawing([box('A', 1), box('other', 2, { page: 2 }), box('B', 3), box('C', 4)]);
    const old = ids(doc);
    const target = doc.annotations[first];
    await arrange(name, [target]);
    assert.deepEqual(ids(doc), result);
    assert.equal(doc.undoStack.length, 1);
    await undo();
    assert.deepEqual(ids(doc), old);
    await redo();
    assert.deepEqual(ids(doc), result);
  });
}

test('rotation and mirroring edit actual path points and preserve point data, in one undo per command', async () => {
  const path = [{ x: 10, y: 20, pressure: 0.5 }, { x: 25, y: 10 }, { x: 40, y: 20 }];
  const doc = drawing([['draw', 'path'], ['spline', 'controlPoints'], ['splineArrow', 'points'],
    ['cloudPolyline', 'points'], ['polyline', 'points']].map(([type, field]) =>
    ({ type, page: 1, id: type, [field]: snap(path) })));
  const original = snap(doc.annotations);
  await arrange('rotateCw');
  for (const a of doc.annotations) {
    const [p] = a.points || a.controlPoints || a.path;
    assert.deepEqual(snap(p), { x: 20, y: 0, pressure: 0.5 });
  }
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.deepEqual(snap(doc.annotations), original);
  await arrange('flipHorizontal');
  for (const a of doc.annotations) assert.equal((a.points || a.controlPoints || a.path)[0].x, 40);
  assert.equal(doc.undoStack.length, 1);
});

test('switching documents during lazy Arrange import cannot write either drawing', async () => {
  for (const key of ['alignLeft', 'bringForward', 'rotateCw']) {
    const first = drawing([box('A', 10), box('B', 30)]);
    const pending = arrange(key);
    const next = drawing([box('A', 35), box('B', 85)]);
    await pending;
    assert.equal(first.annotations[0].rotation, undefined);
    assert.equal(next.annotations[1].x, 85);
    assert.equal(next.undoStack.length, 0);
  }
});

test('bulk transform redraws once, skips locked targets, and preserves the editable object order', async () => {
  const doc = drawing(Array.from({ length: 100 }, (_, i) => box('box' + i, i, { locked: i === 42 })));
  const before = globalThis.__stubCalls?.redrawAnnotations || 0;
  await arrange('rotateCw');
  assert.equal(globalThis.__stubCalls.redrawAnnotations - before, 1);
  assert.equal(doc.undoStack.length, 1);
  assert.equal(doc.undoStack[0].items.length, 99);
  assert.equal(doc.annotations[42].rotation, undefined);
  assert.equal(doc.annotations.filter(a => a.rotation === 90).length, 99);
  await undo();
  assert.equal(doc.annotations.filter(a => a.rotation !== undefined).length, 0);
});

test('a quarter arc keeps its sweep when mirrored and rotates the visible endpoints', async () => {
  const doc = drawing([{ type: 'arc', id: 'arc', page: 1, centerX: 50, centerY: 60, radius: 10,
    startAngle: 0, endAngle: Math.PI / 2 }]);
  const ann = doc.annotations[0];
  await arrange('flipHorizontal');
  assert.equal(ann.startAngle, Math.PI / 2);
  assert.equal(ann.endAngle, Math.PI);
  await arrange('rotateCw');
  assert.equal(ann.startAngle, Math.PI);
  assert.equal(ann.endAngle, Math.PI * 1.5);
  assert.equal(ann.radius, 10);
  await undo(); await undo();
  assert.equal(ann.startAngle, 0);
  assert.equal(ann.endAngle, Math.PI / 2);
});

test('area holes and dimension leaders move rigidly with the selection', async () => {
  const points = [{ x: 30, y: 20 }, { x: 50, y: 20 }, { x: 50, y: 40 }];
  const doc = drawing([box('ref', 10),
    { type: 'filledArea', id: 'filled', page: 1, points, holes: [[{ x: 40, y: 21 }, { x: 45, y: 21 }, { x: 45, y: 24 }]] },
    { type: 'measureDistance', page: 1, id: 'dim', startX: 30, startY: 20, endX: 60, endY: 20,
      leaderStartX: 30, leaderStartY: 38, leaderEndX: 60, leaderEndY: 38, measureScale: 2,
      measureUnit: 'ft', measurePixels: 30, measureValue: 60, measureText: '60 ft' }]);
  const before = snap(doc.annotations);
  await arrange('alignLeft');
  const [, area, dim] = doc.annotations;
  assert.equal(area.points[0].x, 10);
  assert.equal(area.holes[0][0].x, 20);
  assert.equal(dim.startX, 10);
  assert.equal(dim.leaderStartX, 10);
  assert.equal(dim.leaderEndX, 40);
  assert.equal(dim.measurePixels, 30);
  assert.equal(dim.measureValue, 60);
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.deepEqual(snap(doc.annotations), before);
});

test('read-only document cannot change layout, geometry or order', async () => {
  for (const status of [{ readOnly: true }, { pdfaCompliance: true }]) {
    const doc = drawing([box('A', 10), box('B', 35), box('C', 80)]);
    const before = snap(doc.annotations);
    Object.assign(doc, status);
    await arrange('alignLeft');
    await arrange('rotateCw');
    await arrange('sendToBack', [doc.annotations[2]]);
    assert.deepEqual(snap(doc.annotations), before);
    assert.equal(doc.undoStack.length, 0);
  }
});

test('crossing into a local scale updates the moved length in the same undo step', async () => {
  const doc = drawing([box('anchor', 10),
    { type: 'measureDistance', id: 'dim', page: 1, startX: 300, startY: 0, endX: 372, endY: 0,
      measurePixels: 72, measureUnit: 'pt', measureValue: 72, measureText: '72 pt' },
    { type: 'scaleRegion', id: 'local', page: 1, x: 0, y: -10, width: 200, height: 20, scaleString: '1:1', units: 'mm' },
    { type: 'measureDistance', id: 'other', page: 2, startX: 300, startY: 0, endX: 372, endY: 0,
      measurePixels: 72, measureScale: 2, measureUnit: 'ft', measureValue: 144, measureText: '144 ft' }]);
  doc.selectedAnnotations = doc.annotations.slice(0, 2);
  const before = snap(doc.annotations);
  await arrange('alignLeft');
  const moved = doc.annotations[1];
  assert.equal(moved.startX, 10);
  assert.equal(moved.measureUnit, 'mm');
  assert.equal(Math.round(moved.measureValue * 10), 254);
  assert.deepEqual(snap(doc.annotations[3]), before[3]);
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.deepEqual(snap(doc.annotations), before);
  await redo();
  assert.equal(doc.annotations[1].measureUnit, 'mm');
});
