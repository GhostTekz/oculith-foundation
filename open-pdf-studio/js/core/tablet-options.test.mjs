import assert from 'node:assert/strict';
import test from 'node:test';

import {
  stripWithRecent, placePopover, stepPreset, canStep, valueLabel, tabletFieldOrder, TABLET_FIELD_ORDER,
} from './tablet-options.js';
import { fitStrip, STRIP_TOOLS } from './tablet-layout.js';
import { TOOLBAR_FIELD_ORDER } from '../solid/components/properties-toolbar-fields.js';

test('strip: everything fits, no last-used slot', () => {
  const fit = { visible: ['a', 'b', '|', 'c', 'd'], overflow: [] };
  assert.deepEqual(stripWithRecent(fit, 'x'), { visible: ['a', 'b', '|', 'c', 'd'], slot: null, grid: [] });
});

test('strip: the place before More shows the tool behind More that was used last', () => {
  const fit = { visible: ['a', 'b', '|', 'c', 'd', 'e'], overflow: ['f', '|', 'g', 'h'] };
  // Nothing used yet: the tool that was there stays.
  assert.deepEqual(stripWithRecent(fit, null), { visible: ['a', 'b', '|', 'c', 'd'], slot: 'e', grid: ['e', 'f', 'g', 'h'] });
  // g was used: one tap now; the grid is the same, in the same order.
  assert.deepEqual(stripWithRecent(fit, 'g'), { visible: ['a', 'b', '|', 'c', 'd'], slot: 'g', grid: ['e', 'f', 'g', 'h'] });
  // A tool with its own place is not "last used".
  assert.equal(stripWithRecent(fit, 'c').slot, 'e');
});

test('strip: no dangling separator before the slot; Select, Hand and Pen never give way', () => {
  const fit = { visible: ['a', 'b', '|', 'c', '|', 'd'], overflow: ['e'] };
  assert.deepEqual(stripWithRecent(fit, 'e').visible, ['a', 'b', '|', 'c']);
  const small = { visible: ['a', 'b', '|', 'c'], overflow: ['d', 'e'] };
  assert.deepEqual(stripWithRecent(small, 'e'), { visible: ['a', 'b', '|', 'c'], slot: null, grid: ['d', 'e'] });
});

test('strip in landscape (703 dp high): Length behind More takes the slot after one use', () => {
  // TabletToolStrip: height - 2*16 pad - 4 fixed places of 56 - 2 separators of 9.
  const fit = fitStrip([...STRIP_TOOLS], 703 - 32 - 4 * 56 - 18, { target: 56, gap: 9 });
  const before = stripWithRecent(fit, null);
  assert.equal(before.slot, 'tools.markup.cloud');
  const after = stripWithRecent(fit, 'tools.measure.length');
  assert.equal(after.slot, 'tools.measure.length');
  assert.deepEqual(after.grid, before.grid);
  assert.ok(after.grid.includes('tools.markup.cloud'));
  assert.deepEqual(after.visible.slice(0, 2), ['edit.select', 'edit.pan']);
});

test('pop-over: under its button, moved to stay on the screen', () => {
  const vp = { width: 800, height: 1280 };
  assert.deepEqual(placePopover({ left: 280, top: 49, right: 328, bottom: 97 }, { width: 352, height: 400 }, vp), { left: 280, top: 105, maxHeight: 1264 });
  // Too far right: pulled in, 8 dp from the edge.
  assert.equal(placePopover({ left: 700, top: 49, right: 748, bottom: 97 }, { width: 352, height: 400 }, vp).left, 800 - 8 - 352);
  // No room below: above the button.
  assert.equal(placePopover({ left: 100, top: 1200, right: 148, bottom: 1248 }, { width: 200, height: 300 }, vp).top, 1200 - 8 - 300);
  // Taller than the screen: full height, scrolls.
  const tall = placePopover({ left: 100, top: 49, right: 148, bottom: 97 }, { width: 200, height: 3000 }, { width: 1280, height: 800 });
  assert.deepEqual([tall.top, tall.maxHeight], [8, 784]);
});

test('pop-over beside the strip: toward the page, centred on the button, never over it', () => {
  const vp = { width: 1280, height: 800 };
  const more = { left: 1220, top: 473, right: 1276, bottom: 529 };
  const p = placePopover(more, { width: 304, height: 320 }, vp, { side: 'left' });
  assert.equal(p.left + 304, more.left - 8);
  assert.equal(p.top, 501 - 160);
  // Strip on the left.
  assert.equal(placePopover({ left: 4, top: 700, right: 60, bottom: 756 }, { width: 304, height: 320 }, vp, { side: 'right' }).left, 68);
  assert.equal(placePopover({ left: 4, top: 700, right: 60, bottom: 756 }, { width: 304, height: 320 }, vp, { side: 'right' }).top, 800 - 8 - 320);
});

test('- and + walk the presets, without a keyboard', () => {
  const widths = [0, 0.5, 1, 2, 3, 4, 6, 8, 10, 12];
  assert.equal(stepPreset(1, +1, widths), 2);
  assert.equal(stepPreset(1, -1, widths), 0.5);
  assert.equal(stepPreset(5, +1, widths), 6);
  assert.equal(stepPreset(5, -1, widths), 4);
  assert.equal(stepPreset(12, +1, widths), 12);
  assert.equal(stepPreset(0, -1, widths), 0);
  assert.equal(stepPreset('mixed', +1, widths, 1), 1);
  // Presets listed high to low (opacity) work the same.
  assert.equal(stepPreset(50, +1, [100, 90, 80, 70, 60, 50, 40, 30, 20, 10]), 60);
  assert.equal(canStep(12, +1, widths), false);
  assert.equal(canStep(12, -1, widths), true);
  assert.equal(canStep(0, -1, widths), false);
  assert.equal(canStep('mixed', -1, widths), true);
});

test('number button text', () => {
  assert.equal(valueLabel(2, 'pt'), '2 pt');
  assert.equal(valueLabel(100, '%'), '100 %');
  assert.equal(valueLabel(12), '12');
  assert.equal(valueLabel('mixed', 'pt'), '—');
});

test('tablet properties row: colour, width, fill, opacity, style and text size come first', () => {
  const order = ['lineColor', 'lineWidth', 'fillColor', 'opacity', 'lineStyle', 'fontSize'].map(tabletFieldOrder);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6]);
  assert.equal(tabletFieldOrder('typeMenu'), 0);
  // Every desktop field has a place on the tablet row.
  for (const id of TOOLBAR_FIELD_ORDER) assert.ok(TABLET_FIELD_ORDER.includes(id), id);
  assert.equal(tabletFieldOrder('unknown'), TABLET_FIELD_ORDER.length);
});
