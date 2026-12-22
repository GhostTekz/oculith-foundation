import assert from 'node:assert/strict';
import test from 'node:test';

import {
  stripWithRecent, placePopover, stepPreset, stepPresetRun, canStep, valueLabel, tabletFieldOrder, TABLET_FIELD_ORDER,
  fitOptionsRow, ROW_MORE_ROOM_DP,
} from './tablet-options.js';
import { readFileSync } from 'node:fs';
import { TOUCH_TARGET_DP } from './tablet-layout.js';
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

test('tablet properties row: colour, width, units, fill, opacity, style and text size come first', () => {
  const order = ['lineColor', 'lineWidth', 'measureDisplayUnit', 'fillColor', 'opacity', 'lineStyle', 'fontSize'].map(tabletFieldOrder);
  assert.deepEqual(order, [1, 2, 3, 4, 5, 6, 7]);
  assert.equal(tabletFieldOrder('typeMenu'), 0);
  // Every desktop field has a place on the tablet row.
  for (const id of TOOLBAR_FIELD_ORDER) assert.ok(TABLET_FIELD_ORDER.includes(id), id);
  assert.equal(tabletFieldOrder('unknown'), TABLET_FIELD_ORDER.length);
});

// The Text Box options, in the row's order, with the widths the row draws them at (px; a field's left margin
// apart). `was`: before this change, where it differs.
const TEXT_BOX_ROW = [
  { id: 'typeMenu', width: 48 },
  { id: 'lineColor', width: 81, marginLeft: 4 },
  { id: 'lineWidth', width: 72 },
  { id: 'fillColor', width: 73, marginLeft: 4 },
  { id: 'opacity', width: 81 },
  { id: 'lineStyle', width: 91, was: 127 },
  { id: 'fontSize', width: 60 }, // "14"; "8" is 52
  { id: 'textColor', width: 48 },
  { id: 'fontStyle', width: 146 },
  { id: 'fontFamily', width: 160, marginLeft: 4, was: 195 },
  { id: 'textAlign', width: 43 },
  { id: 'layer', width: 12 }, // the right end, empty while a tool is active
];
const ids = (list) => list.map((it) => it.id);
const before = TEXT_BOX_ROW.map((it) => ({ ...it, width: it.was ?? it.width }));
// A window 1280 dp wide: the second row less the document tab (the acceptance runs measured 1059 px).
const LANDSCAPE = { width: 1059, gap: 6, pad: 8 };
// Upright, 800 dp wide.
const UPRIGHT = { width: 582, gap: 4, pad: 6 };

test('the text box row keeps the tablet\'s order: Font after the style toggles, then the alignment', () => {
  assert.deepEqual(ids(TEXT_BOX_ROW), TABLET_FIELD_ORDER.filter((id) => ids(TEXT_BOX_ROW).includes(id)));
  assert.ok(tabletFieldOrder('fontStyle') < tabletFieldOrder('fontFamily'));
  assert.ok(tabletFieldOrder('fontFamily') < tabletFieldOrder('textAlign'));
});

test('what pushed Font behind More at 1280 dp: the row was within a few px, and "14" is 8 px wider than "8"', () => {
  const with8 = before.map((it) => (it.id === 'fontSize' ? { ...it, width: 52 } : it));
  const then = fitOptionsRow(with8, LANDSCAPE);
  assert.equal(then.wraps, true);
  assert.deepEqual(ids(then.more), ['textAlign', 'layer'], 'with the 8 pt default Font was the last field on the row');
  const since = fitOptionsRow(before, LANDSCAPE);
  assert.deepEqual(ids(since.more), ['fontFamily', 'textAlign', 'layer'], 'with the 14 pt default Font no longer fitted');
});

test('at 1280 dp the text box row holds every field, Font and the alignment too, with room to spare', () => {
  const now = fitOptionsRow(TEXT_BOX_ROW, LANDSCAPE);
  assert.equal(now.wraps, false, 'no More options button at all');
  assert.deepEqual(ids(now.row), ids(TEXT_BOX_ROW));
  // Room for wider values: a three-digit size, "0.75 pt", and a document tab at its widest (240 px, 30 px more).
  const wider = TEXT_BOX_ROW.map((it) => (it.id === 'fontSize' ? { ...it, width: 68 } : it.id === 'lineWidth' ? { ...it, width: 90 } : it));
  assert.ok(ids(fitOptionsRow(wider, LANDSCAPE).row).includes('fontFamily'));
  assert.ok(ids(fitOptionsRow(TEXT_BOX_ROW, { ...LANDSCAPE, width: 1059 - 30 }).row).includes('fontFamily'));
  // A text box selected: the Layer list is at the right end; it goes behind More first, Font stays.
  const selected = TEXT_BOX_ROW.map((it) => (it.id === 'layer' ? { ...it, width: 200 } : it));
  const fit = fitOptionsRow(selected, LANDSCAPE);
  assert.equal(fit.wraps, true);
  assert.deepEqual(ids(fit.more), ['layer']);
});

test('upright at 800 dp the row ends with the line style; the text fields are behind More, as before', () => {
  const now = fitOptionsRow(TEXT_BOX_ROW, UPRIGHT);
  assert.equal(now.wraps, true);
  assert.deepEqual(ids(now.row), ['typeMenu', 'lineColor', 'lineWidth', 'fillColor', 'opacity', 'lineStyle']);
  assert.deepEqual(ids(now.more), ['fontSize', 'textColor', 'fontStyle', 'fontFamily', 'textAlign', 'layer']);
});

test('the row\'s fit: nothing wraps while everything fits; a wrapped row keeps room for More; one field is always on the row', () => {
  const three = [{ id: 'a', width: 100 }, { id: 'b', width: 100, marginLeft: 4 }, { id: 'c', width: 100 }];
  assert.deepEqual(fitOptionsRow(three, { width: 336, gap: 8, pad: 8 }), { wraps: false, row: three, more: [] });
  const tight = fitOptionsRow(three, { width: 335, gap: 8, pad: 8 });
  assert.equal(tight.wraps, true);
  assert.deepEqual([ids(tight.row), ids(tight.more)], [['a', 'b'], ['c']], '335 - 8 - 56 = 271: a and b (212) fit, c does not');
  assert.deepEqual(ids(fitOptionsRow(three, { width: 120, gap: 8, pad: 8 }).row), ['a']);
  assert.deepEqual(fitOptionsRow([], { width: 100 }), { wraps: false, row: [], more: [] });
});

test('the widths the row is drawn at: no Font caption on a tablet, the narrow line-style sample, every target 48 dp', () => {
  const jsx = readFileSync(new URL('../solid/components/PropertiesToolbar.jsx', import.meta.url), 'utf8');
  assert.match(jsx, /<Show when=\{!tabletLayout\}><span class="ptb-label">\{t\('toolbar\.font'\)\}:<\/span><\/Show>/u);
  assert.match(jsx, /<select class="ptb-font" aria-label=\{t\('textFormat\.font'\)\}/u, 'the list keeps its name for a screen reader');
  assert.match(jsx, /fitOptionsRow\(items, \{ width: bar\.clientWidth/u, 'the row asks this module whether it wraps');
  const css = readFileSync(new URL('../../styles/tablet.css', import.meta.url), 'utf8');
  assert.match(css, /html\.tablet-ui \.properties-toolbar\.ptb-tablet \.ptb-linestyle \.ptb-select-preview \{\s+width: 64px;/u);
  assert.match(css, /html\.tablet-ui \.properties-toolbar\.ptb-tablet\.ptb-wraps \{\s+padding-right: calc\(var\(--tt\) \+ 8px\);/u);
  assert.equal(ROW_MORE_ROOM_DP, TOUCH_TARGET_DP + 8);
  assert.match(css, /html\.tablet-ui \.properties-toolbar :is\(button, select, input:not\(\[type=checkbox\]\):not\(\[type=radio\]\), \.pref-combo, \.ptb-combo\) \{\s+min-height: var\(--tt\);\s+min-width: var\(--tt\);/u);
});

test('- after + on the presets gives a value between two presets back', () => {
  const widths = [0.5, 1, 2, 3, 4, 6, 8, 12];
  const drive = (value, dirs) => { let run = null; for (const d of dirs) { const t = stepPresetRun(run, value, d, widths, 1); run = t.run; value = t.next; } return value; };
  assert.equal(drive(2.5, [1]), 3);
  assert.equal(drive(2.5, [1, -1]), 2.5, 'not 2');
  assert.equal(drive(2.5, [-1, 1]), 2.5, 'not 3');
  assert.equal(drive(2.5, [1, 1, 1, -1, -1, -1]), 2.5);
  assert.equal(drive(0.35, [-1, -1, 1]), 0.5, 'below the ladder: the base is its lowest rung');
  assert.equal(drive(2, [1, -1]), 2);
  assert.equal(drive('mixed', [1]), 1);
  // A value set elsewhere in between starts a new run.
  let t = stepPresetRun(null, 2.5, 1, widths, 1);
  t = stepPresetRun(t.run, 6, -1, widths, 1);
  assert.equal(t.next, 4);
  assert.equal(t.back, false);
  // `back`: the tap that takes a run that moved to the value it began with.
  let u = stepPresetRun(null, 2.5, 1, widths, 1);
  assert.equal(u.back, false);
  u = stepPresetRun(u.run, 3, -1, widths, 1);
  assert.deepEqual([u.next, u.back], [2.5, true]);
  u = stepPresetRun(null, 3, -1, widths, 1);
  assert.equal(u.back, false, 'a first tap is never a return');
});
