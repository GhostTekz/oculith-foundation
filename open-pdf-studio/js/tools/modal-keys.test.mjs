// Global keys and open dialogs: while a modal is open, keys do not act on the
// drawing behind it; a focused <select> keeps its arrow keys; a Delete whose
// confirmation is answered after a tab switch deletes nothing.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.window.addEventListener ??= () => {};
globalThis.window.removeEventListener ??= () => {};
globalThis.document.getElementsByClassName ??= () => [];

const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { openDialog, closeDialog, getDialogs } = await import('../solid/stores/dialogStore.js');
const { handleKeydown } = await import('./keyboard-handlers.js');
const { modalBlocksGlobalKey } = await import('../ui/chrome/global-key-guard.js');

// Some app modules keep timers alive; end the process once the tests are done.
test.after(() => setImmediate(() => process.exit()));

const box = () => createAnnotation({ type: 'box', page: 1, x: 10, y: 10, width: 40, height: 30,
  color: '#000000', strokeColor: '#000000', lineWidth: 1, opacity: 1 });

function makeDoc(id) {
  const a = box();
  return { id, filePath: `C:/mk/${id}.pdf`, currentPage: 1, scale: 1, viewMode: 'single',
    annotations: [a], selectedAnnotations: [a], selectedAnnotation: a,
    undoStack: [], redoStack: [], savedUndoStackLength: 0, pdfDoc: { numPages: 1 }, pageRotations: {},
    _annotationPagesReady: new Set([1]), textEdits: [] };
}

function useDocs(...docs) {
  state.documents = docs;
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  for (const d of getDialogs()) closeDialog(d.name);
}

const body = { tagName: 'BODY', closest: () => null };
const key = (k, over = {}) => ({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false,
  target: body, preventDefault() {}, stopPropagation() {}, ...over });

test('an arrow key nudges the selection only without a dialog and outside a <select>', async () => {
  const doc = makeDoc('a');
  useDocs(doc);
  const ann = doc.annotations[0];

  openDialog('preferences');
  await handleKeydown(key('ArrowRight'));
  assert.equal(ann.x, 10, 'a dialog in the store blocks the nudge');
  closeDialog('preferences');

  await handleKeydown(key('ArrowRight', { target: { tagName: 'BUTTON', closest: (s) => (s === '[aria-modal="true"]' ? {} : null) } }));
  assert.equal(ann.x, 10, 'a key inside an aria-modal element is the dialog\'s');

  await handleKeydown(key('ArrowDown', { target: { tagName: 'SELECT', closest: () => null } }));
  assert.equal(ann.y, 10, 'a focused <select> keeps its arrow keys');

  await handleKeydown(key('ArrowRight'));
  assert.equal(ann.x, 11, 'without a dialog the nudge runs');
});

test('Ctrl+Z behind an open dialog leaves the drawing alone', async () => {
  const doc = makeDoc('u');
  useDocs(doc);
  await handleKeydown(key('ArrowRight'));
  assert.equal(doc.annotations[0].x, 11);
  openDialog('documentProperties');
  await handleKeydown(key('z', { ctrlKey: true }));
  assert.equal(doc.annotations[0].x, 11, 'undo did not run');
  closeDialog('documentProperties');
  await handleKeydown(key('z', { ctrlKey: true }));
  assert.equal(doc.annotations[0].x, 10, 'undo runs once the dialog is closed');
});

test('a Delete confirmed after a tab switch deletes nothing in either tab', async () => {
  const first = makeDoc('d1');
  const second = makeDoc('d2');
  useDocs(first, second);
  state.preferences.confirmBeforeDelete = true;
  const pending = handleKeydown(key('Delete'));
  await new Promise((r) => setTimeout(r, 20));
  const confirm = getDialogs().find((d) => d.name === 'confirm');
  assert.ok(confirm, 'the confirmation is open');
  state.activeDocumentIndex = 1;
  closeDialog('confirm');
  confirm.data.resolve(true);
  await pending;
  assert.equal(first.annotations.length, 1, 'the first tab keeps its markup');
  assert.equal(second.annotations.length, 1, 'the second tab keeps its markup');
  assert.equal(second.selectedAnnotations.length, 1, 'the second tab keeps its selection');
  assert.equal((second.undoStack || []).length, 0, 'no undo step lands in the second tab');

  // Same tab throughout: the markup goes.
  useDocs(first);
  const again = handleKeydown(key('Delete'));
  await new Promise((r) => setTimeout(r, 20));
  const c2 = getDialogs().find((d) => d.name === 'confirm');
  closeDialog('confirm');
  c2.data.resolve(true);
  await again;
  assert.equal(first.annotations.length, 0);
});

test('the guard core: store dialogs, aria-modal targets, rendered modals, extra check', () => {
  const none = { querySelector: () => null };
  assert.equal(modalBlocksGlobalKey({ target: body }, { root: none }), false);
  assert.equal(modalBlocksGlobalKey({ target: body }, { dialogCount: 1, root: none }), true);
  assert.equal(modalBlocksGlobalKey({ target: body }, { modalOpen: true, root: none }), true);
  assert.equal(modalBlocksGlobalKey({ target: body }, { root: { querySelector: (s) => (s === '[aria-modal="true"]' ? {} : null) } }), true);
  assert.equal(modalBlocksGlobalKey({ target: { closest: () => ({}) } }, { root: none }), true);
  assert.equal(modalBlocksGlobalKey({}, {}), false);
});

test('rapid nudges paint once per frame and settle only in their own document', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const frames = [];
  const raf = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = (fn) => frames.push(fn);
  t.after(() => {
    if (raf) globalThis.requestAnimationFrame = raf;
    else delete globalThis.requestAnimationFrame;
  });
  const first = makeDoc('move1');
  const second = makeDoc('move2');
  second.viewMode = 'continuous';
  useDocs(first, second);
  globalThis.__stubCalls = {};
  for (let i = 0; i < 10; i++) await handleKeydown(key('ArrowRight', { repeat: !!i }));

  assert.equal(first.annotations[0].x, 20, 'all ten keys took effect before paint');
  assert.equal(first.undoStack.length, 10);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(globalThis.__stubCalls.redrawAnnotations, 1);
  t.mock.timers.tick(200);
  assert.equal(globalThis.__stubCalls.redrawAnnotations, 2, 'the final full paint updates panels once');

  await handleKeydown(key('ArrowDown'));
  state.activeDocumentIndex = 1;
  frames.shift()();
  t.mock.timers.tick(200);
  assert.equal(globalThis.__stubCalls.redrawAnnotations, 2);
  assert.equal(globalThis.__stubCalls.redrawContinuous, undefined, 'old tab never paints over the new one');
  await handleKeydown(key('ArrowUp'));
  await handleKeydown(key('ArrowUp', { repeat: true }));
  frames.shift()();
  assert.equal(globalThis.__stubCalls.redrawContinuous, 1);
  t.mock.timers.tick(200);
  assert.equal(globalThis.__stubCalls.redrawContinuous, 2);
  assert.equal(second.annotations[0].y, 8);
});

test('rotated, zoomed nudges preserve each undo step, including angle vertices', async () => {
  const doc = makeDoc('angle');
  doc.scale = 2;
  doc.viewRotation = 90;
  const angle = createAnnotation({ type: 'measureAngle', page: 1, vertex: {x: 10, y: 10},
    point1: {x: 20, y: 10}, point2: {x: 10, y: 20} });
  doc.annotations.push(angle);
  doc.selectedAnnotations.push(angle);
  useDocs(doc);
  const position = () => [doc.annotations[0].x, doc.annotations[0].y, angle.vertex.x, angle.vertex.y, angle.point1.y, angle.point2.y];
  await handleKeydown(key('ArrowRight', { ctrlKey: true }));
  await handleKeydown(key('ArrowRight', { metaKey: true }));
  assert.equal(doc.undoStack.length, 0);
  await handleKeydown(key('ArrowRight'));
  await handleKeydown(key('ArrowDown', { shiftKey: true, repeat: true }));
  assert.deepEqual(position(), [15, 9.5, 15, 9.5, 9.5, 19.5]);
  assert.equal(doc.undoStack.length, 2);
  await handleKeydown(key('z', { ctrlKey: true }));
  assert.deepEqual(position(), [10, 9.5, 10, 9.5, 9.5, 19.5]);
  await handleKeydown(key('z', { ctrlKey: true }));
  assert.deepEqual(position(), [10, 10, 10, 10, 10, 20]);
  await handleKeydown(key('y', { ctrlKey: true }));
  assert.deepEqual(position(), [10, 9.5, 10, 9.5, 9.5, 19.5]);
});

test('locked markups survive a mixed selection Delete and a locked nudge creates no history', async () => {
  const doc = makeDoc('locks');
  const locked = doc.annotations[0];
  locked.locked = true;
  useDocs(doc);
  await handleKeydown(key('ArrowRight'));
  assert.equal(locked.x, 10);
  assert.equal(doc.undoStack.length, 0);
  const other = box();
  doc.annotations.push(other);
  doc.selectedAnnotations.push(other);
  state.preferences.confirmBeforeDelete = false;
  await handleKeydown(key('Delete'));
  assert.deepEqual(doc.annotations.map(a => a.id), [locked.id]);
  assert.equal(doc.undoStack.length, 1);
  await handleKeydown(key('z', { ctrlKey: true }));
  assert.deepEqual(doc.annotations.map(a => a.id), [locked.id, other.id]);
});

test('Enter finishes a filled outline and its holes exactly once with one undo entry', async () => {
  const { registerTool } = await import('./tool-registry.js');
  const { filledAreaTool } = await import('./tools/filled-area-tool.js');
  registerTool('filledArea', filledAreaTool);
  const points = [{ x: 10, y: 10 }, { x: 100, y: 10 }, { x: 100, y: 100 }, { x: 10, y: 100 }];
  for (const hole of [false, true]) {
    const doc = makeDoc('filled-' + hole);
    useDocs(doc);
    state.currentTool = 'filledArea';
    state.filledAreaPhase = hole ? 'holes' : 'outer';
    state.filledAreaOuterPoints = hole ? points : null;
    state.filledAreaPoints = hole ? [{ x: 25, y: 25 }, { x: 50, y: 25 }, { x: 50, y: 50 }] : points;
    state.filledAreaHoles = [];
    await handleKeydown(key('Enter', { preventDefault() { this.defaultPrevented = true; } }));
    assert.equal(doc.annotations.length, 2);
    assert.equal(doc.annotations[1].type, 'filledArea');
    assert.equal(doc.annotations[1].holes?.length ?? 0, Number(hole));
    assert.equal(doc.undoStack.length, 1);
    assert.equal(state.filledAreaOuterPoints, null);
    assert.equal(state.filledAreaPoints, null);
    await handleKeydown(key('Escape'));
    await handleKeydown(key('z', { ctrlKey: true }));
    assert.equal(doc.annotations.length, 1);
    await handleKeydown(key('y', { ctrlKey: true }));
    assert.equal(doc.annotations.length, 2);
  }
});
