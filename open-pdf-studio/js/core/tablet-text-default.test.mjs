// The size of new text on a tablet (tablet-text-default.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  applyTabletTextDefault, defaultTextboxFontSize, migrateOldTextboxSize, DESKTOP_TEXTBOX_FONT_SIZE, TABLET_TEXTBOX_FONT_SIZE, TABLET_TEXT_DEFAULT_MARK,
} from './tablet-text-default.js';

test('a tablet starts new text at 14 pt; the desktop keeps 8 pt', () => {
  const tablet = { textboxFontSize: 8, calloutFontSize: 14, defaultFontSize: 16 };
  assert.equal(applyTabletTextDefault(tablet, true), true);
  assert.deepEqual(tablet, { textboxFontSize: 14, calloutFontSize: 14, defaultFontSize: 16, [TABLET_TEXT_DEFAULT_MARK]: true },
    'only the text box size changes');
  const desktop = { textboxFontSize: 8 };
  assert.equal(applyTabletTextDefault(desktop, false), false);
  assert.deepEqual(desktop, { textboxFontSize: 8 }, 'the desktop profile is not touched, not even marked');
});

test('a size the user chose stays', () => {
  for (const chosen of [7, 9, 10, 12, 18, 24, 10.5]) {
    const prefs = { textboxFontSize: chosen };
    applyTabletTextDefault(prefs, true);
    assert.equal(prefs.textboxFontSize, chosen);
    assert.equal(prefs[TABLET_TEXT_DEFAULT_MARK], true);
  }
});

test('the default is given once: 8 pt chosen afterwards stays 8 pt', () => {
  const prefs = { textboxFontSize: 8 };
  applyTabletTextDefault(prefs, true);
  prefs.textboxFontSize = 8; // the user picks 8 pt in the tool's options
  assert.equal(applyTabletTextDefault(prefs, true), false);
  assert.equal(prefs.textboxFontSize, 8);
});

test('the constants agree with the desktop default and the offered sizes', () => {
  const constants = readFileSync(new URL('./constants.ts', import.meta.url), 'utf8');
  assert.match(constants, new RegExp(`textboxFontSize: ${DESKTOP_TEXTBOX_FONT_SIZE},`), 'the desktop default is unchanged');
  assert.match(constants, new RegExp(`calloutFontSize: ${TABLET_TEXTBOX_FONT_SIZE},`), 'text box and callout start alike on a tablet');
  const tab = readFileSync(new URL('../solid/components/preferences/AnnotationsTab.jsx', import.meta.url), 'utf8');
  const sizes = JSON.parse(tab.match(/p\.textboxFontSize\[1\]\} options=\{(\[[\d,]+\])\}/)[1]);
  assert.ok(sizes.includes(TABLET_TEXTBOX_FONT_SIZE), 'the tablet default is one of the offered sizes');
  // The smallest offered size whose capitals (0.716 of the size, Arial) reach
  // 1/8 in (9 pt), the height of note lettering.
  assert.equal(sizes.find((s) => s * 0.716 >= 9), TABLET_TEXTBOX_FONT_SIZE);
  assert.equal(defaultTextboxFontSize(true), 14);
  assert.equal(defaultTextboxFontSize(false), 8);
});

test('the preferences use it on load and on reset, for a tablet only', () => {
  const prefs = readFileSync(new URL('./preferences.js', import.meta.url), 'utf8');
  assert.equal(prefs.match(/applyTabletTextDefault\(state\.preferences, isTabletLayout\(\)\)/g)?.length, 2,
    'after loading and after Reset to Defaults');
  const dialog = readFileSync(new URL('../solid/components/preferences/PreferencesDialog.jsx', import.meta.url), 'utf8');
  assert.match(dialog, /prefs\.textboxFontSize\[1\]\(defaultTextboxFontSize\(isTabletLayout\(\)\)\)/, 'Reset to Defaults in the dialog');
});

// One start of the app as loadPreferences does it for the text box size:
// the stored profile (or none), the old migration, the defaults merged under
// it, then the tablet's start size. Returns what is stored afterwards.
function start(stored, tablet) {
  const loaded = stored ? JSON.parse(JSON.stringify(stored)) : null;
  if (loaded) migrateOldTextboxSize(loaded, tablet);
  const prefs = { textboxFontSize: DESKTOP_TEXTBOX_FONT_SIZE, ...(loaded || {}) };
  applyTabletTextDefault(prefs, tablet);
  return JSON.parse(JSON.stringify(prefs));
}

test('a tablet: the first start gives 14 pt and the next starts keep it', () => {
  let stored = start(null, true);
  assert.equal(stored.textboxFontSize, 14, 'first start');
  for (let i = 2; i <= 4; i++) {
    stored = start(stored, true);
    assert.equal(stored.textboxFontSize, 14, `start ${i}`);
  }
});

test('a tablet: 14 pt set by hand stays 14 pt over two more starts', () => {
  let stored = start(null, true);
  stored.textboxFontSize = 10; // another size first, then 14 by hand
  stored = start(stored, true);
  stored.textboxFontSize = 14;
  stored = start(stored, true);
  assert.equal(stored.textboxFontSize, 14);
  stored = start(stored, true);
  assert.equal(stored.textboxFontSize, 14);
});

test('a tablet: another size set by hand stays as it is over the starts', () => {
  for (const chosen of [11, 8, 10.5, 24]) {
    let stored = start(null, true);
    stored.textboxFontSize = chosen;
    for (let i = 0; i < 3; i++) stored = start(stored, true);
    assert.equal(stored.textboxFontSize, chosen);
  }
});

test('a tablet profile from before the start size: the old 14 pt still moves, then 14 pt is given once', () => {
  assert.equal(start({ textboxFontSize: 14 }, true).textboxFontSize, 14);
  assert.equal(start({ textboxFontSize: 11 }, true).textboxFontSize, 11);
});

test('the desktop: the old migration runs as before, on every load, mark or not', () => {
  for (const prefs of [{ textboxFontSize: 14 }, { textboxFontSize: 14, [TABLET_TEXT_DEFAULT_MARK]: true }]) {
    const p = { ...prefs };
    assert.equal(migrateOldTextboxSize(p, false), true);
    assert.equal(p.textboxFontSize, 8);
  }
  for (const size of [8, 11, 12, 18]) {
    const p = { textboxFontSize: size };
    assert.equal(migrateOldTextboxSize(p, false), false);
    assert.equal(p.textboxFontSize, size);
  }
  let stored = start({ textboxFontSize: 14 }, false);
  assert.equal(stored.textboxFontSize, 8);
  assert.equal(stored[TABLET_TEXT_DEFAULT_MARK], undefined);
  stored.textboxFontSize = 14;
  assert.equal(start(stored, false).textboxFontSize, 8, 'as before: the desktop rewrites 14 on each load');
});

test('loadPreferences runs the old migration through migrateOldTextboxSize, before the defaults are merged', () => {
  const prefs = readFileSync(new URL('./preferences.js', import.meta.url), 'utf8');
  assert.doesNotMatch(prefs, /textboxFontSize === 14/, 'no second copy of the migration');
  const at = prefs.indexOf('migrateOldTextboxSize(loaded, isTabletLayout());');
  assert.ok(at > 0, 'called with the loaded profile and the layout');
  assert.ok(at < prefs.indexOf('voegSamenMetStandaarden(DEFAULT_PREFERENCES, loaded)'), 'before the merge');
  assert.ok(at < prefs.indexOf('applyTabletTextDefault(state.preferences, isTabletLayout());'), 'before the tablet start size');
});
