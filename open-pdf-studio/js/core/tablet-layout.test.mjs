import assert from 'node:assert/strict';
import test from 'node:test';

import {
  TOUCH_TARGET_DP, GLOVE_TARGET_DP, GLOVE_PRIMARY_DP, GLOVE_GAP_DP, STRIP_TOOLS, STRIP_FIXED, DRAWER_PANELS,
  touchTargetDp, dpToMm, stripSide, fitStrip, stripMetrics, gloveStripLayout, swipeClosesDrawer, shouldRefit, orientationOf,
  applyTabletRoot, isTabletLayout, noticeTop, NOTICE_GAP_DP,
} from './tablet-layout.js';
import { readFileSync } from 'node:fs';

test('touch targets: 48 dp; in glove mode 80 dp, and 96 dp (15 mm) with 20 dp (3 mm) gaps for primary ones', () => {
  assert.equal(TOUCH_TARGET_DP, 48);
  assert.equal(touchTargetDp(false), 48);
  assert.equal(touchTargetDp(true), GLOVE_TARGET_DP);
  assert.equal(GLOVE_TARGET_DP, 80);
  assert.ok(dpToMm(GLOVE_PRIMARY_DP) >= 15, `glove primary ${dpToMm(GLOVE_PRIMARY_DP).toFixed(1)} mm`);
  assert.ok(dpToMm(GLOVE_GAP_DP) >= 3);
  assert.ok(dpToMm(48) > 7.5 && dpToMm(48) < 7.8);
});

test('strip buttons: 64 dp when every tool fits, 56 dp otherwise, 96 dp + 20 dp in glove mode', () => {
  const tools = ['a', 'b', '|', 'c', 'd'];
  assert.deepEqual(stripMetrics(false, tools, 2000), { target: 64, spacing: 0 });
  assert.deepEqual(stripMetrics(false, tools, 400), { target: 56, spacing: 0 });
  assert.deepEqual(stripMetrics(true, tools, 400), { target: 96, spacing: 20 });
  // Glove mode: what does not fit goes behind More, nothing shrinks.
  const fit = fitStrip(['a', 'b', 'c', 'd', 'e'], 400, { target: 96, spacing: 20 });
  assert.deepEqual(fit.visible, ['a', 'b']);
  assert.deepEqual(fit.overflow, ['c', 'd', 'e']);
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
  assert.equal(root.style.props['--touch-target'], '80px');
  applyTabletRoot({ hand: 'right', glove: false }, root);
  assert.ok(!classes.has('tablet-glove'));
  assert.equal(root.dataset.stripSide, 'right');
  assert.equal(root.style.props['--touch-target'], '48px');
});

test('no tablet layout without a window (desktop, node)', () => {
  assert.equal(isTabletLayout(), false);
});

test('glove strip: one column when Select, Hand, Pen, the current tool and undo/redo fit; else two, most used outside', () => {
  // Portrait (about 1050 dp of strip): one column with Select, Hand, Pen and more.
  const tall = gloveStripLayout(STRIP_TOOLS, 1050, { fixedCount: 3 });
  assert.equal(tall.columns, 1);
  assert.deepEqual(tall.outer.slice(0, 3), ['edit.select', 'edit.pan', 'tools.markup.pen']);
  assert.ok(tall.overflow.length > 0, 'the rest behind More');
  // Landscape (about 640 dp): two columns; the must-haves in the outer one.
  const low = gloveStripLayout(STRIP_TOOLS, 640, { fixedCount: 3, current: 'tools.measure.area' });
  assert.equal(low.columns, 2);
  const shown = [...low.outer, ...low.inner];
  for (const id of ['edit.select', 'edit.pan', 'tools.markup.pen', 'tools.measure.area']) assert.ok(shown.includes(id), id);
  assert.equal(low.outer[0], 'edit.select', 'most used at the screen edge');
  assert.ok(!shown.includes('|'));
  // Nothing is shown twice or lost.
  // Portrait with a current tool beyond the first three: still one column (the corner slot gives way).
  const port = gloveStripLayout(STRIP_TOOLS, 1050, { fixedCount: 3, current: 'tools.measure.area' });
  assert.equal(port.columns, 1);
  for (const id of ['edit.select', 'edit.pan', 'tools.markup.pen', 'tools.measure.area']) assert.ok(port.outer.includes(id), id);
  const all = STRIP_TOOLS.filter((e) => e !== '|');
  assert.deepEqual([...shown, ...low.overflow].sort(), [...all].sort());
});

test('a notice over the page starts under the top of the page area, so below any bar of the sheet', () => {
  assert.equal(NOTICE_GAP_DP, 12);
  // Two rows of 49 px and no sheet bar: the page area starts at 98.
  assert.equal(noticeTop(98), 110);
  // A one-line sheet bar (24 px) and a two-line one upright (42 px): the notice moves down by as much.
  assert.equal(noticeTop(98 + 24), 134);
  assert.equal(noticeTop(98 + 42), 152);
  assert.equal(noticeTop(121.6), 134, 'whole pixels');
  // No page area to measure: the stylesheet's place stays.
  for (const none of [null, undefined, NaN, -1, '98']) assert.equal(noticeTop(none), null);
});

test('while the Select more bar is up, the notices sit below it, not over its Done button', () => {
  const css = readFileSync(new URL('../../styles/tablet.css', import.meta.url), 'utf8');
  const topOf = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `rule ${selector}`);
    const body = css.slice(at, css.indexOf('}', at));
    const m = body.match(/top: calc\((\d) \* (\(var\(--tt\) \+ 1px\)|var\(--tt\)) \+ (\d+)px\);/u);
    assert.ok(m, `top of ${selector}`);
    // In px for a given touch target: rows * (tt [+ 1]) + gap.
    return (tt) => Number(m[1]) * (tt + (m[2].includes('1px') ? 1 : 0)) + Number(m[3]);
  };
  const bar = topOf('html.tablet-ui .tablet-done-bar.tsb-mode');
  const notice = topOf('html.tablet-ui:has(#tablet-select-more) .tablet-notice:not(.sheet-naming-bar)');
  const upper = topOf('html.tablet-ui:has(#tablet-select-more) .tablet-notice-upper');
  const plain = topOf('html.tablet-ui .tablet-notice');
  for (const tt of [48, 56, 64]) {
    // The bar is one touch target high plus its 4 px padding and borders.
    const barBottom = bar(tt) + tt + 10;
    assert.ok(plain(tt) < barBottom, `without the move the notice would lie over the bar (tt ${tt})`);
    assert.ok(notice(tt) >= barBottom, `notice below the bar (tt ${tt}): ${notice(tt)} >= ${barBottom}`);
    assert.ok(upper(tt) >= notice(tt) + tt + 10, `the second notice below the first (tt ${tt})`);
  }
  const shell = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  assert.match(shell, /id="tablet-select-more"/u, 'the bar the rule looks for');
});

test('the sheet-naming offer and its reading progress take their top from the page area; without a sheet bar that is the stylesheet\'s place', () => {
  const bar = readFileSync(new URL('../solid/components/tablet/SheetNamingBar.jsx', import.meta.url), 'utf8');
  assert.match(bar, /noticeTop\(document\.getElementById\('pdf-container'\)\?\.getBoundingClientRect\(\)\.top \?\? null\)/u);
  assert.match(bar, /style=\{boxStep\(\) && corner\(\) \? corner\(\) : \(top\(\) \|\| undefined\)\}/u, 'every step that is not a box step');
  assert.match(bar, /new ResizeObserver\(place\)/u, 'followed when a sheet bar comes or goes');
  // The stylesheet's place: two rows (touch target + 1 px each) + the same gap.
  const css = readFileSync(new URL('../../styles/tablet.css', import.meta.url), 'utf8');
  const rule = css.slice(css.indexOf('html.tablet-ui .tablet-notice {'));
  assert.match(rule.slice(0, rule.indexOf('}')), new RegExp(`top: calc\\(2 \\* \\(var\\(--tt\\) \\+ 1px\\) \\+ ${NOTICE_GAP_DP}px\\);`, 'u'));
});
