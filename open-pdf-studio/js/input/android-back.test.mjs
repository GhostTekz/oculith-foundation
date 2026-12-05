import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./android-back.js', import.meta.url), 'utf8');
// backStep is pure; load it without the app's state module.
const { backStep } = await import('data:text/javascript;base64,' + Buffer.from(
  src.replace(/^import .*$/m, '').replace(/export function goBack[\s\S]*$/, ''), 'utf8').toString('base64'));
const { MENU_SELECTOR, DRAWER_SELECTOR } = await import('data:text/javascript;base64,' + Buffer.from(
  src.replace(/^import .*$/m, '').replace(/export function goBack[\s\S]*$/, ''), 'utf8').toString('base64'));

const none = { dialog: false, menu: false, drawer: false, placing: false, documents: 0 };

test('back closes the innermost thing first', () => {
  assert.equal(backStep({ ...none, dialog: true, menu: true, drawer: true, placing: true, documents: 2 }), 'dialog');
  assert.equal(backStep({ ...none, menu: true, drawer: true, documents: 1 }), 'menu');
  assert.equal(backStep({ ...none, drawer: true, placing: true, documents: 1 }), 'drawer');
  assert.equal(backStep({ ...none, placing: true, documents: 1 }), 'placing');
  assert.equal(backStep({ ...none, drawer: true, photo: true, documents: 1 }), 'drawer');
  assert.equal(backStep({ ...none, photo: true, placing: true, documents: 1 }), 'photo', 'a waiting photo is dropped first');
  assert.equal(backStep({ ...none, documents: 1 }), 'document');
});

test('text being typed and an open note close before a drawer or the drawing', () => {
  assert.equal(backStep({ ...none, typing: true, drawer: true, placing: true, documents: 1 }), 'typing');
  assert.equal(backStep({ ...none, menu: true, typing: true, documents: 1 }), 'typing', 'typing first, then pop-overs and menus');
  assert.equal(backStep({ ...none, dialog: true, typing: true, documents: 1 }), 'dialog');
  // What was typed is kept: the editors commit on blur, the note by its close button.
  assert.match(src, /const TYPING = '\.inline-text-editor, \.pdf-text-editor, \.sticky-popup';/);
  assert.match(src, /typing: !!document\.querySelector\(TYPING\)/);
  assert.match(src, /if \(document\.activeElement === editor\) editor\.blur\(\);/);
  assert.match(src, /querySelector\('\.sticky-popup-close'\)\?\.click\(\)/);
  assert.doesNotMatch(src.slice(src.indexOf('function finishTyping'), src.indexOf('function escape')), /escape\(|Escape/, 'Back never cancels typed text');
});

test('the app is left only with nothing open', () => {
  assert.equal(backStep(none), 'exit');
});

test('closing a drawing goes through the tab close, which asks about unsaved changes', () => {
  assert.match(src, /m\.closeTab\(state\.activeDocumentIndex\)/);
  const tabs = readFileSync(new URL('../ui/chrome/tabs.js', import.meta.url), 'utf8');
  assert.match(tabs, /if \(!force && doc\.modified\) \{\s*const action = dialogAction \|\| await showUnsavedChangesDialog/);
});

test('the tablet pop-overs (More tiles, tool options) count as a menu: Back closes them first, by Esc', () => {
  assert.match(MENU_SELECTOR, /\.tablet-pop-layer/);
  assert.match(src, /menu: !!document\.querySelector\(MENU_SELECTOR\)/);
  const pop = readFileSync(new URL('../solid/components/tablet/TabletPopover.jsx', import.meta.url), 'utf8');
  assert.match(pop, /class="tablet-pop-layer"/);
  assert.match(pop, /if \(e\.key !== 'Escape'\) return;[\s\S]*props\.onClose\(\)/);
  assert.match(pop, /window\.addEventListener\('keydown', key, true\)/);
  const strip = readFileSync(new URL('../solid/components/tablet/TabletToolStrip.jsx', import.meta.url), 'utf8');
  assert.match(strip, /<TabletPopover[\s\S]*id="tablet-more-tools"/);
});

test('the selection bar: its menu, then Select more, then the Properties pane, then the drawing', () => {
  const all = { ...none, menu: true, selectMore: true, drawer: true, documents: 1 };
  assert.equal(backStep(all), 'menu');
  assert.equal(backStep({ ...all, menu: false }), 'selectMore');
  assert.equal(backStep({ ...all, menu: false, selectMore: false }), 'drawer');
  assert.equal(backStep({ ...none, documents: 1 }), 'document');
  assert.match(MENU_SELECTOR, /#tablet-selection-menu/);
  assert.match(DRAWER_SELECTOR, /#tablet-properties/);
  assert.match(src, /selectMore: !!document\.getElementById\('tablet-select-more'\)/);
  assert.match(src, /m\.setSelectMoreMode\(false\)/);
  assert.match(src, /m\.closeTabletProperties\(\)/);
  const bar = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  assert.match(bar, /if \(e\.key !== 'Escape' \|\| !menu\(\)\) return;[\s\S]*setMenu\(null\)/);
});
