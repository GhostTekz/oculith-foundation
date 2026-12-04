import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TOUCH_TARGET_DP, GLOVE_TARGET_DP, STRIP_TOOLS, STRIP_FIXED, DRAWER_PANELS,
  touchTargetDp, dpToMm, stripSide, fitStrip, swipeClosesDrawer, shouldRefit, orientationOf,
  applyTabletRoot, isTabletLayout,
} from './tablet-layout.js';

test('touch targets: 48 dp, and 64 dp (about 10 mm) in glove mode', () => {
  assert.equal(TOUCH_TARGET_DP, 48);
  assert.equal(touchTargetDp(false), 48);
  assert.equal(touchTargetDp(true), GLOVE_TARGET_DP);
  const mm = dpToMm(GLOVE_TARGET_DP);
  assert.ok(mm >= 9 && mm <= 12, `glove target ${mm.toFixed(1)} mm is in the 9-12 mm hit range`);
  assert.ok(dpToMm(48) > 7.5 && dpToMm(48) < 7.8);
});

test('the strip follows the writing hand; right-handed by default', () => {
  assert.equal(stripSide('right'), 'right');
  assert.equal(stripSide('left'), 'left');
  assert.equal(stripSide(undefined), 'right');
  assert.equal(stripSide('bogus'), 'right');
});

test('the strip starts with Select and Hand and keeps undo/redo apart', () => {
  assert.deepEqual(STRIP_TOOLS.slice(0, 2), ['edit.select', 'edit.pan']);
  assert.deepEqual([...STRIP_FIXED], ['edit.undo', 'edit.redo']);
  assert.ok(!STRIP_TOOLS.some((id) => STRIP_FIXED.includes(id)));
  assert.ok(STRIP_TOOLS.includes('tools.measure.length') && STRIP_TOOLS.includes('tools.markup.pen'));
  assert.deepEqual([...DRAWER_PANELS], ['toolChest', 'thumbnails', 'markupsList']);
});

test('fitStrip: everything fits, or the tail goes to More with room kept for its button', () => {
  const tools = ['a', 'b', '|', 'c', 'd', '|', 'e'];
  assert.deepEqual(fitStrip(tools, 1000), { visible: tools, overflow: [] });
  // 48 for More: room for a, b, | (105) and c (153) in 210 - 48 = 162.
  const r = fitStrip(tools, 210, { target: 48, gap: 9 });
  assert.deepEqual(r.visible, ['a', 'b', '|', 'c']);
  assert.deepEqual(r.overflow, ['d', '|', 'e']);
  // A separator never ends the column or starts the overflow.
  const s = fitStrip(tools, 48 * 3 + 9, { target: 48, gap: 9 });
  assert.deepEqual(s.visible, ['a', 'b']);
  assert.deepEqual(s.overflow, ['c', 'd', '|', 'e']);
  // Glove mode: fewer fit.
  assert.ok(fitStrip(tools, 210, { target: 64 }).visible.length < r.visible.length);
});

test('a swipe toward its edge closes a drawer; a scroll along it does not', () => {
  assert.equal(swipeClosesDrawer('left', -80, 10), true);
  assert.equal(swipeClosesDrawer('left', 80, 0), false);
  assert.equal(swipeClosesDrawer('left', -30, 0), false);
  assert.equal(swipeClosesDrawer('left', -70, 90), false, 'mostly vertical: a list scroll');
  assert.equal(swipeClosesDrawer('right', 80, -5), true);
  assert.equal(swipeClosesDrawer('right', -80, 0), false);
  assert.equal(swipeClosesDrawer('bottom', 4, 90), true);
  assert.equal(swipeClosesDrawer('bottom', 0, -90), false);
  assert.equal(swipeClosesDrawer('bottom', 90, 70), false);
});

test('refit after rotation always, after a resize only at the fitted zoom', () => {
  assert.equal(shouldRefit({ rotated: true, scale: 3, fittedScale: 1 }), true);
  assert.equal(shouldRefit({ rotated: false, scale: 1.25, fittedScale: 1.25 }), true);
  assert.equal(shouldRefit({ rotated: false, scale: 2, fittedScale: 1.25 }), false, 'the user zoomed');
  assert.equal(shouldRefit({ rotated: false, scale: 1.25, fittedScale: undefined }), false);
  assert.equal(orientationOf(1280, 800), 'landscape');
  assert.equal(orientationOf(800, 1280), 'portrait');
});

test('applyTabletRoot sets the classes, the strip side and the target size', () => {
  const classes = new Set();
  const root = {
    classList: { add: (c) => classes.add(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    dataset: {}, style: { props: {}, setProperty(k, v) { this.props[k] = v; } },
  };
  applyTabletRoot({ hand: 'left', glove: true }, root);
  assert.ok(classes.has('tablet-ui') && classes.has('tablet-glove'));
  assert.equal(root.dataset.stripSide, 'left');
  assert.equal(root.style.props['--touch-target'], '64px');
  applyTabletRoot({ hand: 'right', glove: false }, root);
  assert.ok(!classes.has('tablet-glove'));
  assert.equal(root.dataset.stripSide, 'right');
  assert.equal(root.style.props['--touch-target'], '48px');
});

test('no tablet layout without a window (desktop, node)', () => {
  assert.equal(isTabletLayout(), false);
});
