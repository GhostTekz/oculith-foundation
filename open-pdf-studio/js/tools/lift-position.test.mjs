// The lift position is applied as a last move before a grip drag or body
// drag finishes (lift-position.js, tool-dispatcher.js handlePointerUp).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

import { liftMove } from './lift-position.js';

// A page of the continuous view, as the dispatcher resolves positions on it.
const canvas = { dataset: { page: '1' }, getContext: () => null, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), closest: () => pageEl };
const pageEl = { dataset: { page: '1' }, querySelector: () => canvas, getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) };
const target = { id: 'page', closest: (sel) => (sel === '.canvas-container-cont' ? pageEl : null) };
const last = { clientX: 468, clientY: 532, target, pointerType: 'touch' };

test('a release past the last handled move gives one more move, on the same target', () => {
  const m = liftMove(last, { clientX: 472, clientY: 530, pointerType: 'touch', target: { id: 'toolbar' } });
  assert.equal(m.clientX, 472);
  assert.equal(m.clientY, 530);
  assert.equal(m.target, target);
  assert.equal(m.pointerType, 'touch');
  assert.equal(m.type, 'pointermove');
});

test('a release where the last move was gives nothing', () => {
  assert.equal(liftMove(last, { clientX: 468, clientY: 532 }), null);
});

test('a gesture that never moved gives nothing: a tap is not a drag', () => {
  assert.equal(liftMove(null, { clientX: 472, clientY: 530 }), null);
});

test('a release without a position gives nothing', () => {
  assert.equal(liftMove(last, {}), null);
  assert.equal(liftMove(last, { clientX: NaN, clientY: 5 }), null);
  assert.equal(liftMove(last, null), null);
});

test('the modifier keys of the release go with the move', () => {
  const m = liftMove(last, { clientX: 1, clientY: 2, shiftKey: true });
  assert.equal(m.shiftKey, true);
  assert.equal(m.ctrlKey, false);
});

// The dispatcher itself: a body drag whose last move lies short of the
// release ends at the release position.
register('../core/app-test-hooks.mjs', import.meta.url);
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.document.getElementsByClassName ??= () => [];
globalThis.addEventListener ??= () => {};
globalThis.removeEventListener ??= () => {};
globalThis.requestAnimationFrame ??= (fn) => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame ??= (id) => clearTimeout(id);
const { state } = await import('../core/state.js');
const { cloneAnnotation } = await import('../annotations/factory.js');
const dispatcher = await import('./tool-dispatcher.js');

function dragSetup() {
  const box = { id: 'b1', type: 'box', page: 1, x: 100, y: 100, width: 40, height: 30, color: '#f00', lineWidth: 1 };
  const doc = {
    pdfDoc: { numPages: 1 }, annotations: [box], selectedAnnotations: [box], selectedAnnotation: box,
    currentPage: 1, scale: 1, viewMode: 'continuous', undoStack: [], redoStack: [],
  };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  state.isPanning = false;
  state.isResizing = false;
  state.activeHandle = null;
  state.isDragging = true;
  state.dragStartX = 110;
  state.dragStartY = 110;
  state._dragExitedDeadzone = false;
  state._ctrlDragCopy = false;
  state.originalAnnotations = [cloneAnnotation(box)];
  state.originalAnnotation = cloneAnnotation(box);
  return { box, doc };
}

test('a body drag ends at the lift position, not at the last move before it', async () => {
  const { box } = dragSetup();
  // The page position of a client position, as the dispatcher resolves it.
  const { resolvePointerCoords } = await import('./tool-context.js');
  const at = (x, y) => resolvePointerCoords({ clientX: x, clientY: y, target });
  const p0 = at(110, 110);
  assert.notDeepEqual([p0.x, p0.y], [at(170, 118).x, at(170, 118).y]);
  state.dragStartX = p0.x;
  state.dragStartY = p0.y;
  dispatcher.handlePointerMove({ clientX: 150, clientY: 110, target, pointerType: 'touch', buttons: 1 });
  // The frame's move is handled now (as before a release), then the release.
  await new Promise((r) => setTimeout(r, 5));
  const afterMove = { x: box.x, y: box.y };
  assert.ok(Math.abs(afterMove.x - (100 + (at(150, 110).x - p0.x))) < 1e-6, `after the move x ${afterMove.x}`);
  dispatcher.handlePointerUp({ clientX: 170, clientY: 118, target, pointerType: 'touch', button: 0, buttons: 0 });
  const p1 = at(170, 118);
  assert.ok(Math.abs(box.x - (100 + (p1.x - p0.x))) < 1e-6, `x ${box.x}`);
  assert.ok(Math.abs(box.y - (100 + (p1.y - p0.y))) < 1e-6, `y ${box.y}`);
  assert.equal(state.isDragging, false);
});

test('the dispatcher applies the lift position before it finishes a drag', () => {
  const src = readFileSync(new URL('./tool-dispatcher.js', import.meta.url), 'utf8');
  const up = src.slice(src.indexOf('export function handlePointerUp'));
  assert.match(up, /applyLiftPosition\(e\)\);\s*_finishDragResize\(ctx, e, coords\);/);
});
