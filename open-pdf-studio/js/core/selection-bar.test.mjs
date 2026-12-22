// The tablet selection bar's decisions (js/core/selection-bar.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  barActions, actionDisabled, barMetrics, barWidth, fitBar, placeBar, placeMenu, noticeShift, unionRect, sharedColorProp,
  stepValue, stepFrom, stepField, propertiesDock, propertiesPaneSize, QUICK_COLORS, BAR_DELETE_GAP_DP,
} from './selection-bar.js';
import { steppedSize } from './box-size-entry.js';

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

// The notices over the page as the stylesheet places them (styles/tablet.css):
// the first under the two toolbar rows, the second one row lower, each one
// touch target high plus its padding and border.
const noticeHome = (tt, both) => {
  const top = 2 * (tt + 1) + 12;
  return { top, bottom: (both ? 3 * (tt + 1) + 24 : top) + tt + 10 };
};
const overlaps = (a, b) => a.top < b.bottom && b.top < a.bottom;

test('no notice lies on the selection bar: wherever the bar goes, portrait and landscape, the notices are clear of it and on screen', () => {
  let moved = 0;
  let stayed = 0;
  for (const [w, h] of [[800, 1280], [1280, 800]]) {
    for (const glove of [false, true]) {
      const tt = glove ? 80 : 48;
      const m = barMetrics(glove);
      const bar = { width: barWidth(5, m), height: m.target + 2 * 4 + 2 };
      // The page area: under the two toolbar rows, over the bottom bar.
      const page = { left: tt + 1, top: 2 * (tt + 1), right: w, bottom: h - (tt + 1) };
      const floor = h - 8;
      for (const both of [false, true]) {
        const home = noticeHome(tt, both);
        const check = (sel, what) => {
          const p = placeBar(sel, bar, page);
          assert.ok(p, what);
          const band = { top: p.y, bottom: p.y + bar.height };
          const dy = noticeShift(home, [band], { floor });
          const at = { top: home.top + dy, bottom: home.bottom + dy };
          const where = `${what}, ${w}x${h}, target ${tt}, ${both ? 'two notices' : 'one notice'}, bar at ${p.y} (${p.place}), moved ${dy}`;
          assert.ok(dy >= 0, `never up into the toolbars: ${where}`);
          assert.ok(!overlaps(at, band), `clear of the bar: ${where}`);
          assert.ok(at.top >= band.bottom + 8 || at.bottom + 8 <= band.top, `8 dp from the bar: ${where}`);
          assert.ok(at.bottom <= floor, `on screen: ${where}`);
          if (!overlaps(home, band) && (home.bottom + 8 <= band.top || home.top >= band.bottom + 8)) assert.equal(dy, 0, `not moved without need: ${where}`);
          if (dy) moved++; else stayed++;
          return { dy, band };
        };
        // A markup near the top of the page, the bar over it just under the
        // toolbars (the device finding: Properties at y 124); one in the
        // middle and one at the bottom.
        const near = page.top + 8 + bar.height + 64 + 16;
        const top = check({ left: 300, top: near, right: 460, bottom: near + 60 }, 'markup near the top');
        assert.ok(overlaps(home, top.band) && top.dy > 0, `at its own place the notice lay on this bar (${w}x${h}, target ${tt})`);
        // (In the middle the two large notices of glove mode reach the bar on a landscape tablet: moved there too.)
        check({ left: 300, top: h / 2 + 100, right: 460, bottom: h / 2 + 200 }, 'markup in the middle');
        assert.equal(check({ left: 300, top: page.bottom - 90, right: 460, bottom: page.bottom - 20 }, 'markup at the bottom').dy, 0);
        // And every place between: the markup stepped down the page.
        for (let y = page.top - 40; y < page.bottom; y += 4) check({ left: 300, top: y, right: 460, bottom: y + 60 }, `markup at ${y}`);
        // A markup that fills the page: the bar at an edge of the area.
        check({ left: 100, top: page.top + 10, right: w - 100, bottom: page.bottom - 10 }, 'markup filling the page');
      }
    }
  }
  assert.ok(moved > 0 && stayed > 0);
});

test('the notices keep clear of the bar\'s menu too, give the menu up before the bar, and stay put without room', () => {
  const home = noticeHome(48, false); // 110..168
  const bar = { top: 120, bottom: 178 };
  assert.equal(noticeShift(home, []), 0);
  assert.equal(noticeShift(home, [{ top: 400, bottom: 458 }]), 0);
  assert.equal(noticeShift(home, [bar]), 178 + 8 - 110);
  // A bar that ends at half a pixel: the whole 8 dp, rounded away from the bar.
  assert.equal(noticeShift(home, [{ top: 120, bottom: 177.5 }]), 76);
  // The menu under the bar: under the menu.
  const menu = { top: 186, bottom: 486 };
  assert.equal(noticeShift(home, [bar, menu], { floor: 792 }), 486 + 8 - 110);
  // A bar lower down with its menu over it, reaching into the notice: under the bar.
  assert.equal(noticeShift(home, [{ top: 420, bottom: 478 }, { top: 112, bottom: 412 }], { floor: 792 }), 478 + 8 - 110);
  // The menu fills the height: only the bar is kept clear.
  assert.equal(noticeShift(home, [bar, { top: 186, bottom: 780 }], { floor: 792 }), 76);
  // Clear of the bar already, and no room under a menu that covers the notice: it stays.
  assert.equal(noticeShift(home, [{ top: 600, bottom: 658 }, { top: 100, bottom: 592 }], { floor: 700 }), 0);
  // No room under the bar above the keyboard: it stays, never off screen and never up.
  assert.equal(noticeShift(home, [bar], { floor: 200 }), 0);
  assert.equal(noticeShift(null, [bar]), 0);
});

test('the notices take the move from the bar: one margin on both, set while the bar is up and taken back with it', () => {
  const css = readFileSync(new URL('../../styles/tablet.css', import.meta.url), 'utf8');
  const body = (selector) => {
    const at = css.indexOf(`${selector} {`);
    assert.ok(at >= 0, `rule ${selector}`);
    return css.slice(at, css.indexOf('}', at));
  };
  const z = (selector) => Number(body(selector).match(/z-index: (\d+);/u)?.[1]);
  // Why the move is needed: the notices are above the bar and its menu in the stack.
  assert.ok(z('html.tablet-ui .tablet-notice') > z('html.tablet-ui .tsb-menu') && z('html.tablet-ui .tsb-menu') > z('html.tablet-ui .tsb'));
  assert.match(body('html.tablet-ui .tablet-notice:not(.sheet-naming-bar)'), /margin-top: var\(--tablet-notice-shift, 0px\);/u);
  // Nothing takes the pointer from the notice's own buttons.
  assert.doesNotMatch(css, /\.tablet-notice[^{]*\{[^}]*pointer-events: none/u);
  const bar = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../solid/components/tablet/TabletShell.jsx', import.meta.url), 'utf8');
  const ids = bar.match(/const NOTICES = \[([^\]]+)\];/u)?.[1].match(/[a-z-]+/gu) || [];
  assert.deepEqual(ids, ['tablet-pen-notice', 'tablet-undo-notice']);
  for (const id of ids) assert.match(shell, new RegExp(`class="tablet-notice[^"]*" id="${id}"`, 'u'), id);
  assert.match(bar, /root\.setProperty\('--tablet-notice-shift', `\$\{dy\}px`\); else root\.removeProperty\('--tablet-notice-shift'\);/u);
  assert.match(bar, /if \(!notices\.length \|\| !shown\(\) \|\| !barEl\?\.isConnected\) \{ shiftNotices\(0\); return; \}/u, 'no bar on screen (Select more, a drag, typing): the notices at their own place');
  assert.match(bar, /const loop = \(\) => \{ place\(\); clearNotices\(\);/u, 'followed every frame, as the bar follows the markup');
  assert.match(bar, /noticeShift\(\{ top: at\.top - noticeDy, bottom: at\.bottom - noticeDy \}, bands, \{ floor \}\)/u, 'from the notices\' own place, not from where the last move put them');
  assert.match(bar, /onCleanup\(\(\) => shiftNotices\(0\)\);/u);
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
  // The size steppers count from the stored value (core/box-size-entry.js).
  const k = 28.34645669291339; // points per metre at 1:100
  const base = 1234.5678912345;
  assert.equal(steppedSize(base, 1, k), base + k);
  assert.equal(steppedSize(base, 0, k), base, 'zero steps: the stored value itself');
  assert.equal(steppedSize(k / 2, 0, k), k / 2, 'also back to a size under one unit');
  assert.equal(steppedSize(k, -1, k), null, 'never below one unit');
});

test('the selection bar follows the selection frame by frame only while something is selected', () => {
  const src = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  assert.match(src, /raf = sel\(\)\.count > 0 \? requestAnimationFrame\(loop\) : 0;/);
  assert.doesNotMatch(src, /onMount\(\(\) => \{ raf = requestAnimationFrame\(loop\); \}\)/, 'no loop started for an empty selection');
});

test('the pane\'s number steppers count from where the stepping began, and never number an empty field on their own', () => {
  // A field as the pane drives it: its text, and what a tap writes into it.
  const field = (text, attrs = {}) => {
    let run = null;
    return { get text() { return text; }, tap(dir) {
      const tap = stepField(run, { shown: text, dir, ...attrs });
      if (!tap) return false;
      text = tap.next; run = { ...tap.run, last: text };
      return true;
    } };
  };
  const f = field('12.3456789', { step: '1' });
  for (let i = 0; i < 10; i++) f.tap(1);
  assert.equal(f.text, '22.3456789');
  for (let i = 0; i < 10; i++) f.tap(-1);
  assert.equal(f.text, '12.3456789', 'ten + and ten -: the text the stepping began with');
  const tenth = field('0.1', { step: '0.1' });
  for (let i = 0; i < 10; i++) tenth.tap(1);
  assert.equal(tenth.text, '1.1', 'one sum from the base: no float dust after ten steps');
  for (let i = 0; i < 10; i++) tenth.tap(-1);
  assert.equal(tenth.text, '0.1');
  // An empty ("automatic") field: nothing below it, + from the minimum, and back to empty.
  const auto = field('', { step: '0.5', min: '0' });
  assert.equal(auto.tap(-1), false);
  auto.tap(1); assert.equal(auto.text, '0.5');
  auto.tap(1); assert.equal(auto.text, '1');
  auto.tap(-1); auto.tap(-1);
  assert.equal(auto.text, '', 'back to automatic, not to a number nobody chose');
  // At a limit a tap does nothing and is not counted: the way back is as long as the way there.
  const top = field('19', { step: '1', max: '20' });
  assert.equal(top.tap(1), true);
  assert.equal(top.tap(1), false);
  assert.equal(top.tap(-1), true);
  assert.equal(top.text, '19');
  // A field that shows a rounded value steps from the stored one behind it.
  const tap = stepField(null, { shown: '123.46', exact: 123.456789, dir: 1, step: 'any' });
  assert.equal(tap.next, '124.456789');
  assert.equal(stepFrom(0.333, 3, { step: 0.001 }), 0.336);
  // A base under a millionth is written as 1e-7: it keeps its decimals on the way.
  assert.equal(stepFrom(1e-7, 1, { step: 1 }), 1.0000001);
  assert.equal(stepFrom(1e-7, 2, { step: 1 }), 2.0000001);
  const tiny = field('1e-7', { step: '1' });
  tiny.tap(1); assert.equal(tiny.text, '1.0000001');
  tiny.tap(1); tiny.tap(-1); assert.equal(tiny.text, '1.0000001');
  tiny.tap(-1); assert.equal(tiny.text, '1e-7');
  const src = readFileSync(new URL('../solid/components/tablet/TabletPropertiesPane.jsx', import.meta.url), 'utf8');
  assert.match(src, /shown: input\.value, exact: exactOf\(input\)/, 'the pane steps through stepField, from the stored value where the store knows it');
  assert.match(src, /stepperWrite\(back \? 'return' : 'step', \(\) => commitInput\(input, tap\.next\)\);/, 'and tells the store a step from a typed value');
});
