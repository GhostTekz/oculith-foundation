// Dragging a box with one pointer while two fingers zoom and move the sheet
// (box-pick-gesture.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBoxPick, MIN_BOX_PX } from './box-pick-gesture.js';

function pick() {
  const log = { draws: [], boxes: [], nav: [] };
  const p = createBoxPick({
    onDraw: (r) => log.draws.push(r), onBox: (r) => log.boxes.push(r), onNavigate: (a) => log.nav.push(a.type),
    setTimer: () => 0, clearTimer: () => {},
  });
  return { p, log };
}

test('one finger, a pen or the mouse drags a box, in any direction', () => {
  for (const type of ['touch', 'pen', 'mouse']) {
    const { p, log } = pick();
    p.down(1, type, 300, 200);
    assert.equal(p.mode, 'box');
    p.move(1, 250, 260);
    p.move(1, 180, 240);
    p.up(1, 180, 240);
    assert.deepEqual(log.boxes, [{ left: 180, top: 200, width: 120, height: 40 }], type);
    assert.deepEqual(log.draws.at(-1), { left: 180, top: 200, width: 120, height: 40 });
    assert.equal(p.mode, 'idle');
    assert.deepEqual(log.nav, []);
  }
});

test('a tap or a slip draws no box', () => {
  const { p, log } = pick();
  p.down(1, 'touch', 100, 100);
  p.up(1, 100 + MIN_BOX_PX - 1, 160);
  assert.deepEqual(log.boxes, []);
  assert.equal(log.draws.at(-1), null);
  p.down(2, 'touch', 100, 100);
  p.move(2, 100 + MIN_BOX_PX, 100 + MIN_BOX_PX);
  p.up(2, 100 + MIN_BOX_PX, 100 + MIN_BOX_PX);
  assert.equal(log.boxes.length, 1);
});

test('a second finger turns the drag into zoom and move, and leaves no box', () => {
  const { p, log } = pick();
  p.down(1, 'touch', 100, 100, 0);
  p.move(1, 140, 130);
  p.down(2, 'touch', 300, 300, 50);
  assert.equal(p.mode, 'navigate');
  assert.equal(log.draws.at(-1), null, 'the box is dropped');
  p.move(1, 60, 60);
  p.move(2, 360, 360);
  assert.ok(log.nav.includes('pinch-start') && log.nav.includes('pinch'));
  p.up(1, 60, 60, 300);
  assert.equal(p.mode, 'navigate', 'until every finger is up');
  p.up(2, 360, 360, 320);
  assert.equal(p.mode, 'idle');
  assert.equal(log.nav.at(-1), 'pinch-end');
  assert.deepEqual(log.boxes, []);
  // The next finger drags a box again.
  p.down(3, 'touch', 10, 10, 1000);
  p.move(3, 110, 60);
  p.up(3, 110, 60, 1100);
  assert.deepEqual(log.boxes, [{ left: 10, top: 10, width: 100, height: 50 }]);
});

test('a touch does not interrupt a box drawn with the pen or the mouse', () => {
  const { p, log } = pick();
  p.down(1, 'pen', 100, 100);
  p.move(1, 200, 150);
  p.down(2, 'touch', 400, 400); // the palm
  assert.equal(p.mode, 'box');
  p.up(2, 400, 400);
  p.up(1, 200, 150);
  assert.deepEqual(log.boxes, [{ left: 100, top: 100, width: 100, height: 50 }]);
  assert.deepEqual(log.nav, []);
});

test('a cancelled pointer and a reset leave nothing behind', () => {
  const { p, log } = pick();
  p.down(1, 'touch', 100, 100);
  p.move(1, 200, 200);
  p.cancel(1);
  assert.equal(p.mode, 'idle');
  assert.equal(log.draws.at(-1), null);
  p.down(1, 'touch', 100, 100);
  p.down(2, 'touch', 200, 200);
  p.reset();
  assert.equal(p.mode, 'idle');
  assert.deepEqual(log.boxes, []);
});
