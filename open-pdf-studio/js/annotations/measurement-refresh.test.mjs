// Measurements follow their scale source: deleting or moving a viewport,
// scale bar or scale region, or pasting a measurement onto a page with
// another scale, recomputes the stored values in the same undo step.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { applyPageScale, getMeasureScale, registerScaleFollower } = await import('./measurement.js');
const { invalidateScaleRegionCache } = await import('./scale-region.js');
const { deleteAnnotationsWithUndo } = await import('./mutations.js');
const { copyAnnotations, pasteAnnotationsInPlace } = await import('./clipboard.js');
const { snapshotMeasurements, recordMeasurementRefresh } = await import('./measurement-refresh.js');
const undoManager = await import('../core/undo-manager.js');
const { undoStackOf } = await import('../core/undo-stacks.js');

function openDocument(annotations = []) {
  state.documents = [{ id: `refresh-${Math.random()}`, currentPage: 1, scale: 1, pdfDoc: { numPages: 2 },
    viewMode: 'single', annotations, measureScale: null, detectedScale: null,
    selectedAnnotations: [], selectedAnnotation: null,
    undoStack: [], redoStack: [], savedUndoStackLength: 0 }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  state.preferences.measureRounding = 'none';
  invalidateScaleRegionCache();
  return state.documents[0];
}

const line = (id, page, length) => ({ id, type: 'measureDistance', page, startX: 0, startY: 0, endX: length, endY: 0 });
// 1:1 in mm: one millimetre on paper is 72 / 25.4 points.
const region = (id, x) => ({ id, type: 'scaleRegion', page: 1, x, y: -10, width: 200, height: 20,
  scaleString: '1:1', units: 'mm' });

test('deleting a scale region recomputes the measurement it covered, undone in one step', async () => {
  const doc = openDocument([region('r', -10), line('m', 1, 72)]);
  applyPageScale(null, [1]);
  const m = doc.annotations.find(a => a.id === 'm');
  assert.equal(Math.round(m.measureValue * 10) / 10, 25.4);
  assert.equal(m.measureUnit, 'mm');
  const depth = undoStackOf(doc).length;

  deleteAnnotationsWithUndo(doc, [doc.annotations.find(a => a.id === 'r')]);
  assert.equal(m.measureUnit, 'pt', 'without its region the line is no longer calibrated');
  assert.equal(undoStackOf(doc).length, depth + 1, 'delete and recompute are one undo step');

  await undoManager.undo();
  const back = doc.annotations.find(a => a.id === 'm');
  assert.ok(doc.annotations.some(a => a.id === 'r'));
  assert.equal(back.measureUnit, 'mm');
  assert.equal(Math.round(back.measureValue * 10) / 10, 25.4);
});

test('moving a scale region off a measurement recomputes it in the move transaction', () => {
  const doc = openDocument([region('r', -10), line('m', 1, 72)]);
  applyPageScale(null, [1]);
  const m = doc.annotations.find(a => a.id === 'm');
  const r = doc.annotations.find(a => a.id === 'r');
  const snapshot = snapshotMeasurements(doc);
  undoManager.beginUndoTransaction();
  const before = { ...r };
  r.x = 500;
  undoManager.recordModify(r.id, before, r);
  assert.equal(recordMeasurementRefresh(doc, snapshot), 1);
  undoManager.endUndoTransaction();
  assert.equal(m.measureUnit, 'pt');
});

test('a measurement pasted onto a page with another scale takes that scale', async () => {
  const doc = openDocument([line('m', 1, 72)]);
  applyPageScale({ pixelsPerUnit: 1, unit: 'mm' }, [1]);
  applyPageScale({ pixelsPerUnit: 4, unit: 'mm' }, [2]);
  assert.equal(doc.annotations[0].measureValue, 72);
  copyAnnotations([doc.annotations[0]]);
  doc.currentPage = 2;
  const depth = undoStackOf(doc).length;
  pasteAnnotationsInPlace();
  const pasted = doc.annotations[1];
  assert.equal(pasted.page, 2);
  assert.equal(pasted.measureValue, 18);
  assert.equal(undoStackOf(doc).length, depth + 1);
  await undoManager.undo();
  assert.equal(doc.annotations.length, 1);
  await undoManager.redo();
  assert.equal(doc.annotations[1].measureValue, 18, 'redo brings back the recomputed value');
});

// Another markup that keeps a value measured at the scale where it lies (an
// edition's): `kept` is its stored length in the scale's unit, from `pt`.
const kept = (id, page, pt) => ({ id, type: 'box', page, x: 0, y: 0, width: pt, height: 4, follows: { pt } });
function follower() {
  return registerScaleFollower({
    follows: (a) => !!a?.follows,
    recalculate: (a) => {
      const scale = getMeasureScale(a.page, a.x + a.width / 2, a.y + a.height / 2);
      const value = scale.calibrated ? a.follows.pt / scale.pixelsPerUnit : null;
      if (value === a.kept) return;
      if (value === null) delete a.kept; else a.kept = value;
    },
  });
}

test('a markup a follower keeps is written again at a page scale set or changed, undone with it in one step', async () => {
  const stop = follower();
  try {
    const doc = openDocument([kept('k', 1, 72), line('m', 1, 72)]);
    applyPageScale({ pixelsPerUnit: 2, unit: 'in' }, [1]);
    const k = doc.annotations.find(a => a.id === 'k');
    assert.equal(k.kept, 36);
    const depth = undoStackOf(doc).length;
    applyPageScale({ pixelsPerUnit: 1, unit: 'in' }, [1]);
    assert.equal(doc.annotations.find(a => a.id === 'k').kept, 72, 'the corrected scale writes it again');
    assert.equal(undoStackOf(doc).length, depth + 1, 'scale and kept value are one undo step');
    await undoManager.undo();
    assert.equal(doc.annotations.find(a => a.id === 'k').kept, 36, 'Undo restores the value with the scale');
    assert.equal(doc.annotations.find(a => a.id === 'm').measureValue, 36);
  } finally { stop(); }
});

test('a markup a follower keeps follows a scale region deleted over it, in the delete\'s undo step', async () => {
  const stop = follower();
  try {
    const doc = openDocument([region('r', -10), kept('k', 1, 72)]);
    applyPageScale({ pixelsPerUnit: 1, unit: 'in' }, [1]);
    const k = doc.annotations.find(a => a.id === 'k');
    assert.equal(Math.round(k.kept * 10) / 10, 25.4, 'the region\'s 1:1 mm');
    const depth = undoStackOf(doc).length;
    deleteAnnotationsWithUndo(doc, [doc.annotations.find(a => a.id === 'r')]);
    assert.equal(k.kept, 72, 'the page scale under it now');
    assert.equal(undoStackOf(doc).length, depth + 1);
    await undoManager.undo();
    assert.equal(Math.round(doc.annotations.find(a => a.id === 'k').kept * 10) / 10, 25.4);
  } finally { stop(); }
});

test('without a follower other markups are not touched by a scale change', () => {
  const doc = openDocument([kept('k', 1, 72)]);
  applyPageScale({ pixelsPerUnit: 2, unit: 'in' }, [1]);
  assert.equal(doc.annotations[0].kept, undefined);
});
