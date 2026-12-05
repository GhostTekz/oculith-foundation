// The tablet selection bar's decisions (js/core/selection-bar.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  barActions, actionDisabled, barMetrics, barWidth, fitBar, placeBar, placeMenu, unionRect, sharedColorProp,
  stepValue, propertiesDock, propertiesPaneSize, QUICK_COLORS, BAR_DELETE_GAP_DP,
} from './selection-bar.js';

const area = { left: 0, top: 100, right: 1200, bottom: 750 };

test('one markup: colour first, Edit text only for text, Properties within the first five', () => {
  const box = barActions({ count: 1, types: ['box'], colorProp: 'strokeColor' });
  assert.deepEqual(box.slice(0, 4), ['color', 'duplicate', 'photo', 'properties']);
  const text = barActions({ count: 1, types: ['textbox'], colorProp: 'strokeColor' });
  assert.deepEqual(text.slice(0, 5), ['color', 'editText', 'duplicate', 'photo', 'properties']);
  for (const id of ['copy', 'paste', 'bringToFront', 'sendToBack', 'lock', 'selectMore']) assert.ok(box.includes(id), id);
  assert.ok(!barActions({ count: 1, types: ['image'] }).includes('color'));
  assert.deepEqual(barActions({ count: 0 }), []);
});

test('several markups: align and group first; one group offers Ungroup instead', () => {
  const many = barActions({ count: 3, types: ['box', 'cloud'], colorProp: 'strokeColor' });
  assert.deepEqual(many.slice(0, 5), ['align', 'group', 'color', 'duplicate', 'properties']);
  assert.ok(!many.includes('editText') && !many.includes('photo'));
  assert.equal(barActions({ count: 2, oneGroup: true })[1], 'ungroup');
  const mixed = barActions({ count: 3, grouped: true });
  assert.ok(mixed.includes('group') && mixed.includes('ungroup'));
});

test('a locked selection keeps Lock, Properties, Copy and Select more only', () => {
  const sel = { count: 1, locked: true, canPaste: true };
  for (const id of ['color', 'editText', 'photo', 'delete', 'bringToFront', 'align', 'group']) assert.equal(actionDisabled(id, sel), true, id);
  for (const id of ['lock', 'properties', 'copy', 'selectMore', 'duplicate']) assert.equal(actionDisabled(id, sel), false, id);
  assert.equal(actionDisabled('paste', { count: 1 }), true);
  assert.equal(actionDisabled('paste', { count: 1, canPaste: true }), false);
});

test('buttons are 48 dp and 8 dp apart; 80 and 20 with gloves; Delete stands 24 dp off', () => {
  assert.deepEqual(barMetrics(false), { target: 48, gap: 8 });
  assert.deepEqual(barMetrics(true), { target: 80, gap: 20 });
  // 5 actions + More + Delete = 7 targets, 5 gaps, the Delete gap, the padding.
  assert.equal(barWidth(5), 8 + 7 * 48 + 5 * 8 + BAR_DELETE_GAP_DP);
});

test('what does not fit goes behind More, from the end; nothing shrinks', () => {
  const actions = barActions({ count: 1, types: ['textbox'], colorProp: 'strokeColor' });
  const wide = fitBar(actions, 1100);
  assert.equal(wide.visible.length, 5);
  assert.deepEqual([...wide.visible, ...wide.overflow], actions);
  const narrow = fitBar(actions, 300);
  assert.ok(barWidth(narrow.visible.length) <= 300);
  assert.ok(narrow.visible.length < 5 && narrow.visible[0] === 'color');
  const glove = fitBar(actions, 700, barMetrics(true));
  assert.ok(barWidth(glove.visible.length, barMetrics(true)) <= 700);
  assert.equal(fitBar(actions, 10).visible.length, 0);
});

test('the bar sits above the selection, clear of the rotate grip', () => {
  const bar = { width: 400, height: 56 };
  const p = placeBar({ left: 500, top: 400, right: 660, bottom: 500 }, bar, area);
  assert.equal(p.place, 'above');
  assert.ok(p.y + bar.height <= 400 - 64);
  assert.equal(p.x, 580 - 200);
});

test('no room above: below the selection, clear of its handles', () => {
  const bar = { width: 400, height: 56 };
  const p = placeBar({ left: 500, top: 130, right: 660, bottom: 190 }, bar, area);
  assert.equal(p.place, 'below');
  assert.ok(p.y >= 190 + 32);
});

test('at a screen edge the bar stays inside the page area', () => {
  const bar = { width: 400, height: 56 };
  const right = placeBar({ left: 1100, top: 500, right: 1190, bottom: 600 }, bar, area);
  assert.equal(right.x, 1200 - 8 - 400);
  const left = placeBar({ left: 4, top: 500, right: 60, bottom: 600 }, bar, area);
  assert.equal(left.x, 8);
  // Wider than the area: pinned to the left margin, never negative.
  assert.equal(placeBar({ left: 4, top: 500, right: 60, bottom: 600 }, { width: 2000, height: 56 }, area).x, 8);
});

test('a selection that fills the page area: the bar takes the edge away from its middle', () => {
  const bar = { width: 400, height: 56 };
  const p = placeBar({ left: 100, top: 110, right: 1100, bottom: 740 }, bar, area);
  assert.equal(p.place, 'edge');
  assert.ok(p.y >= area.top && p.y + bar.height <= area.bottom);
  assert.equal(placeBar({ left: 100, top: 120, right: 1100, bottom: 2000 }, bar, area).y, 108);
});

test('a selection scrolled out of the page area has no bar', () => {
  assert.equal(placeBar({ left: 100, top: -400, right: 300, bottom: -200 }, { width: 400, height: 56 }, area), null);
  assert.equal(placeBar({ left: 1300, top: 200, right: 1400, bottom: 300 }, { width: 400, height: 56 }, area), null);
});

test('a menu opens under the bar, or over it at the bottom, inside the area', () => {
  const menu = { width: 240, height: 300 };
  const under = placeMenu({ left: 500, top: 200, right: 548, bottom: 248 }, menu, area);
  assert.deepEqual([under.place, under.y], ['below', 256]);
  const over = placeMenu({ left: 1180, top: 600, right: 1228, bottom: 648 }, menu, area);
  assert.equal(over.place, 'above');
  assert.equal(over.x, 1200 - 8 - 240);
  assert.equal(over.y, 600 - 8 - 300);
  // The bar is above the markup: the menu goes above the bar when it fits.
  const away = placeMenu({ left: 500, top: 500, right: 548, bottom: 548 }, menu, area, { prefer: 'above' });
  assert.deepEqual([away.place, away.y], ['above', 500 - 8 - 300]);
  assert.equal(placeMenu({ left: 500, top: 200, right: 548, bottom: 248 }, menu, area, { prefer: 'above' }).place, 'below');
  // Taller than the room on either side: the roomier side, scrolling, clear of the bar.
  const tall = placeMenu({ left: 500, top: 300, right: 548, bottom: 390 }, { width: 240, height: 600 }, area);
  assert.deepEqual([tall.place, tall.y, tall.maxHeight], ['below', 398, 750 - 8 - 398]);
  const tallUp = placeMenu({ left: 500, top: 600, right: 548, bottom: 690 }, { width: 240, height: 600 }, area);
  assert.deepEqual([tallUp.place, tallUp.y, tallUp.maxHeight], ['above', 108, 600 - 8 - 108]);
});

test('the union of the selected markups; the colour property they share', () => {
  assert.deepEqual(unionRect([{ left: 10, top: 20, width: 30, height: 40 }, null, { left: 0, top: 50, width: 100, height: 5 }]),
    { left: 0, top: 20, right: 100, bottom: 60 });
  assert.equal(unionRect([]), null);
  const prop = (t) => ({ box: 'strokeColor', cloud: 'strokeColor', highlight: 'color', image: null })[t];
  assert.equal(sharedColorProp(['box', 'cloud'], prop), 'strokeColor');
  assert.equal(sharedColorProp(['box', 'highlight'], prop), null);
  assert.equal(sharedColorProp(['image'], prop), null);
  assert.equal(QUICK_COLORS.length, 8);
});

test('- and + on a number field: steps, limits, decimals, an empty field', () => {
  assert.equal(stepValue('3', 1, { step: '1' }), 4);
  assert.equal(stepValue('3', -1, {}), 2);
  assert.equal(stepValue('1', -1, { min: '1' }), 1);
  assert.equal(stepValue('20', 1, { max: '20' }), 20);
  assert.equal(stepValue('0.2', 1, { step: '0.1' }), 0.3);
  assert.equal(stepValue('2,5', 1, { step: 'any' }), 3.5);
  assert.equal(stepValue('', 1, { min: '4' }), 4);
  assert.equal(stepValue('', -1, {}), 0);
});

test('the Properties pane docks by window width', () => {
  assert.equal(propertiesDock(1280), 'side');
  assert.equal(propertiesDock(840), 'side');
  assert.equal(propertiesDock(800), 'bottom');
  assert.equal(propertiesDock(560), 'sheet');
  assert.equal(propertiesPaneSize('side', 1280, 800), 384);
  assert.equal(propertiesPaneSize('side', 900, 600), 320);
  assert.equal(propertiesPaneSize('bottom', 800, 1280), 512);
  assert.equal(propertiesPaneSize('sheet', 560, 900), 450);
});

test('a step keeps every decimal of the stored value, and back again is exact', () => {
  assert.equal(stepValue('12.3456789', 1, { step: 1 }), 13.3456789);
  assert.equal(stepValue(stepValue('12.3456789', 1, { step: 1 }), -1, { step: 1 }), 12.3456789);
  assert.equal(stepValue('0.1', 1, { step: 0.2 }), 0.3, 'no float dust');
  const src = readFileSync(new URL('../solid/components/tablet/TabletPropertiesPane.jsx', import.meta.url), 'utf8');
  assert.match(src, /const next = n === 0 \? run\.base : run\.base \+ n \* k;/, 'the size steppers count from the stored value');
});

test('the selection bar follows the selection frame by frame only while something is selected', () => {
  const src = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  assert.match(src, /raf = sel\(\)\.count > 0 \? requestAnimationFrame\(loop\) : 0;/);
  assert.doesNotMatch(src, /onMount\(\(\) => \{ raf = requestAnimationFrame\(loop\); \}\)/, 'no loop started for an empty selection');
});

test('the pane\'s number steppers count from where the stepping began, and never number an empty field on their own', () => {
  const src = readFileSync(new URL('../solid/components/tablet/TabletPropertiesPane.jsx', import.meta.url), 'utf8');
  assert.match(src, /if \(n === 0\) next = base;/, 'back to zero steps: the original value, also empty');
  assert.match(src, /if \(n < 0\) return; \/\/ nothing below "automatic"/);
});
