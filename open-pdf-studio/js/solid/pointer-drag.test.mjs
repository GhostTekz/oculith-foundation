import assert from 'node:assert/strict';
import test from 'node:test';

import { trackPointerDrag } from './pointer-drag.js';

function pointerEvent(type, props = {}) {
  const e = new Event(type, { cancelable: true });
  Object.assign(e, { pointerId: 1, pointerType: 'mouse', clientX: 0, clientY: 0, ...props });
  return e;
}

function fakeElement() {
  const el = new EventTarget();
  el.captured = new Set();
  el.setPointerCapture = (id) => el.captured.add(id);
  el.hasPointerCapture = (id) => el.captured.has(id);
  el.releasePointerCapture = (id) => el.captured.delete(id);
  return el;
}

test('a mouse drag follows moves of its pointer and ends on pointerup, without capture', () => {
  const doc = new EventTarget();
  const el = fakeElement();
  const moves = [];
  const ends = [];
  trackPointerDrag(pointerEvent('pointerdown'), {
    doc, captureEl: el, onMove: (e) => moves.push(e.clientX), onEnd: (e, cancelled) => ends.push([e.clientX, cancelled]),
  });
  assert.equal(el.captured.size, 0, 'a mouse is not captured');
  doc.dispatchEvent(pointerEvent('pointermove', { clientX: 5 }));
  doc.dispatchEvent(pointerEvent('pointermove', { clientX: 7, pointerId: 2 }));
  doc.dispatchEvent(pointerEvent('pointerup', { clientX: 9 }));
  doc.dispatchEvent(pointerEvent('pointermove', { clientX: 11 }));
  doc.dispatchEvent(pointerEvent('pointerup', { clientX: 12 }));
  assert.deepEqual(moves, [5], 'another pointer and moves after the release are ignored');
  assert.deepEqual(ends, [[9, false]], 'onEnd runs once, with the release');
});

test('a touch drag is captured and a cancel ends it at the last known position', () => {
  const doc = new EventTarget();
  const el = fakeElement();
  const ends = [];
  trackPointerDrag(pointerEvent('pointerdown', { pointerType: 'touch', pointerId: 3, clientX: 1 }), {
    doc, captureEl: el, onEnd: (e, cancelled) => ends.push([e.clientX, cancelled]),
  });
  assert.ok(el.captured.has(3));
  doc.dispatchEvent(pointerEvent('pointermove', { pointerType: 'touch', pointerId: 3, clientX: 40 }));
  doc.dispatchEvent(pointerEvent('pointercancel', { pointerType: 'touch', pointerId: 3 }));
  assert.deepEqual(ends, [[40, true]]);
  assert.equal(el.captured.size, 0, 'the capture is released');
});

test('losing the capture ends a pen drag', () => {
  const doc = new EventTarget();
  const el = fakeElement();
  let cancelledEnd = null;
  trackPointerDrag(pointerEvent('pointerdown', { pointerType: 'pen' }), {
    doc, captureEl: el, onEnd: (_e, cancelled) => { cancelledEnd = cancelled; },
  });
  el.dispatchEvent(pointerEvent('lostpointercapture', { pointerType: 'pen' }));
  assert.equal(cancelledEnd, true);
});

test('preventMouseDown cancels only the next mousedown of a mouse drag', () => {
  const doc = new EventTarget();
  trackPointerDrag(pointerEvent('pointerdown'), { doc, captureEl: null, preventMouseDown: true });
  const first = new Event('mousedown', { cancelable: true });
  doc.dispatchEvent(first);
  const second = new Event('mousedown', { cancelable: true });
  doc.dispatchEvent(second);
  assert.equal(first.defaultPrevented, true);
  assert.equal(second.defaultPrevented, false);
});

test('the returned stop removes the listeners without calling onEnd', () => {
  const doc = new EventTarget();
  let calls = 0;
  const stop = trackPointerDrag(pointerEvent('pointerdown'), {
    doc, captureEl: null, onMove: () => calls++, onEnd: () => calls++,
  });
  stop();
  doc.dispatchEvent(pointerEvent('pointermove'));
  doc.dispatchEvent(pointerEvent('pointerup'));
  assert.equal(calls, 0);
});
