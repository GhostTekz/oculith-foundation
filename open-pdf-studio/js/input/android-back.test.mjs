import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./android-back.js', import.meta.url), 'utf8');
// backStep is pure; load it without the app's modules.
const { backStep } = await import('data:text/javascript;base64,' + Buffer.from(
  src.replace(/^import .*$/gm, '').replace(/export function goBack[\s\S]*$/, ''), 'utf8').toString('base64'));
const { MENU_SELECTOR, DRAWER_SELECTOR, SIDE_DRAWER_SELECTOR, drawerToClose } = await import('data:text/javascript;base64,' + Buffer.from(
  src.replace(/^import .*$/gm, '').replace(/export function goBack[\s\S]*$/, ''), 'utf8').toString('base64'));

const none = { dialog: false, menu: false, drawer: false, placing: false, documents: 0 };
// The tablet editor: Back never closes a drawing there. Without the flag the
// page is the phone viewer, where Back still closes the drawing on screen.
const tablet = { ...none, tablet: true };

test('back closes the innermost thing first', () => {
  assert.equal(backStep({ ...none, dialog: true, menu: true, drawer: true, placing: true, documents: 2 }), 'dialog');
  assert.equal(backStep({ ...none, menu: true, drawer: true, documents: 1 }), 'menu');
  assert.equal(backStep({ ...none, drawer: true, placing: true, documents: 1 }), 'drawer');
  assert.equal(backStep({ ...none, placing: true, documents: 1 }), 'placing');
  assert.equal(backStep({ ...none, drawer: true, photo: true, documents: 1 }), 'drawer');
  assert.equal(backStep({ ...none, photo: true, placing: true, documents: 1 }), 'photo', 'a waiting photo is dropped first');
  assert.equal(backStep({ ...none, documents: 1 }), 'document', 'the phone viewer closes its drawing');
  // The same order on a tablet, down to the last step.
  assert.equal(backStep({ ...tablet, dialog: true, menu: true, drawer: true, placing: true, documents: 2 }), 'dialog');
  assert.equal(backStep({ ...tablet, drawer: true, placing: true, documents: 1 }), 'drawer');
  assert.equal(backStep({ ...tablet, placing: true, documents: 1 }), 'placing');
});

test('on a tablet Back never closes a drawing: with nothing left to step back from, the app goes to the background', () => {
  assert.equal(backStep({ ...tablet, documents: 1 }), 'exit', 'one drawing open, no jump: it stays open');
  assert.equal(backStep({ ...tablet, documents: 2 }), 'exit', 'two drawings open: neither closes');
  assert.equal(backStep({ ...tablet, documents: 0 }), 'exit');
  for (const open of ['dialog', 'typing', 'menu', 'selectMore', 'drawer', 'photo', 'placing', 'jump']) {
    assert.equal(backStep({ ...tablet, [open]: true, documents: 1 }), open, `${open} still comes first`);
  }
  // 'exit' is what goBack() answers, whether or not the drawing has unsaved
  // changes; nothing on that path closes a tab or asks about saving.
  assert.match(src, /if \(page\.documents > 0 && !page\.tablet\) return 'document';/);
  assert.match(src, /return step === 'exit' \? 'exit' : 'handled';/);
  assert.match(src, /let tablet = false;/);
  assert.match(src, /\n    tablet,\n    documents: state\.documents\.length,/);
  assert.match(src, /import\('\.\.\/core\/tablet-layout\.js'\)\.then\(\(m\) => \{ tablet = m\.isTabletLayout\(\); \}\)/);
  assert.equal(src.match(/closeTab\(/g).length, 1, 'the only tab close is the phone viewer\'s step');
  // The shell sends the task to the background on 'exit' and finishes nothing.
  const activity = readFileSync(new URL('../../src-tauri/gen/android/app/src/main/java/com/ghosttekz/ocudraw/community/MainActivity.kt', import.meta.url), 'utf8');
  assert.match(activity, /if \(result == null \|\| result\.contains\("exit"\)\) moveTaskToBack\(true\)/);
  const back = activity.slice(activity.indexOf('onBackPressedDispatcher.addCallback'), activity.indexOf('override fun onWebViewCreate'));
  assert.doesNotMatch(back, /finish\(|finishAndRemoveTask|finishAffinity/);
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

test('in the phone viewer closing a drawing goes through the tab close, which asks about unsaved changes', () => {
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

test('the selection bar: its menu, then Select more, then the Properties pane; the drawing stays', () => {
  const all = { ...tablet, menu: true, selectMore: true, drawer: true, documents: 1 };
  assert.equal(backStep(all), 'menu');
  assert.equal(backStep({ ...all, menu: false }), 'selectMore');
  assert.equal(backStep({ ...all, menu: false, selectMore: false }), 'drawer');
  assert.equal(backStep({ ...tablet, documents: 1 }), 'exit', 'the drawing stays open');
  assert.match(MENU_SELECTOR, /#tablet-selection-menu/);
  assert.match(DRAWER_SELECTOR, /#tablet-properties/);
  assert.match(src, /selectMore: !!document\.getElementById\('tablet-select-more'\)/);
  assert.match(src, /m\.setSelectMoreMode\(false\)/);
  assert.match(src, /m\.closeTabletProperties\(\)/);
  const bar = readFileSync(new URL('../solid/components/tablet/SelectionBar.jsx', import.meta.url), 'utf8');
  assert.match(bar, /if \(e\.key !== 'Escape' \|\| !menu\(\)\) return;[\s\S]*setMenu\(null\)/);
});

test('with nothing else to close, Back steps back one jump', () => {
  const jumped = { ...tablet, jump: true, documents: 1 };
  assert.equal(backStep(jumped), 'jump');
  assert.equal(backStep({ ...tablet, jump: false, documents: 1 }), 'exit', 'no jump to go back to: the app goes to the background');
  assert.equal(backStep({ ...tablet, jump: true, documents: 0 }), 'exit', 'no drawing open: nothing to go back in');
  // Overlays and open panels close first, in their own order; then the jump.
  assert.equal(backStep({ ...jumped, dialog: true }), 'dialog');
  assert.equal(backStep({ ...jumped, typing: true }), 'typing');
  assert.equal(backStep({ ...jumped, menu: true }), 'menu');
  assert.equal(backStep({ ...jumped, selectMore: true }), 'selectMore');
  assert.equal(backStep({ ...jumped, drawer: true }), 'drawer');
  assert.equal(backStep({ ...jumped, photo: true }), 'photo');
  assert.equal(backStep({ ...jumped, placing: true }), 'placing', 'a shape being placed is finished before any sheet changes');
  // The whole order, innermost first.
  const order = ['dialog', 'typing', 'menu', 'selectMore', 'drawer', 'photo', 'placing', 'jump'];
  const page = Object.fromEntries(order.map((k) => [k, true]));
  page.documents = 1;
  const seen = [];
  page.tablet = true;
  for (const step of order) { seen.push(backStep(page)); page[step] = false; }
  assert.deepEqual(seen, order);
  assert.equal(backStep(page), 'exit', 'the drawing is still open');
  // Back asks the jump history at once, and runs what the bar's Back button runs.
  assert.match(src, /jump: !!jumps\?\.canJumpBack\(\)/);
  assert.match(src, /case 'jump':[\s\S]*?jumps\?\.jumpBack\(\);\s*break;/);
  assert.match(src, /import\('\.\.\/core\/jump-history\.js'\)\.then\(\(m\) => \{ jumps = m; \}\)/);
  const nav = readFileSync(new URL('../ui/chrome/navigation-commands.js', import.meta.url), 'utf8');
  assert.match(nav, /run: \(\) => \(jumpOnlyHistory\(\) \? jumpBack\(\) : desktopBack\(\)\)/);
});

test('the open sheet index closes with Back like a drawer; pinned beside the drawing it stays', () => {
  assert.match(DRAWER_SELECTOR, /\.tsi-pane\[data-pinned="false"\]/);
  assert.doesNotMatch(DRAWER_SELECTOR, /\.tsi-pane(?!\[data-pinned="false"\])/);
  assert.match(src, /sheetIndex: !!document\.querySelector\('\.tsi-pane\[data-pinned="false"\]'\)/);
  assert.match(src, /case 'sheetIndex':\s*import\('\.\.\/solid\/stores\/sheetIndexStore\.js'\)\.then\(\(m\) => m\.toggleSheetIndex\(false\)\)/);
  // It lies over the other panes, so it is the first of them to close.
  assert.equal(drawerToClose({ sheetIndex: true, sideDrawer: true, properties: true, markups: true }), 'sheetIndex');
  assert.equal(drawerToClose({ sheetIndex: false, properties: true, markups: true }), 'properties');
  const pane = readFileSync(new URL('../solid/components/tablet/TabletSheetIndex.jsx', import.meta.url), 'utf8');
  assert.match(pane, /class=\{`tsi-pane /);
  assert.match(pane, /data-pinned=\{String\(props\.slot === 'side'\)\}/);
});

// Back on a tablet with these open, step by step: what each Back closes
// (drawerToClose picks; the chosen one is then gone).
function backs(open) {
  const left = { ...open };
  const closed = [];
  while (left.sheetIndex || left.sideDrawer || left.properties || left.markups) {
    const which = drawerToClose(left);
    closed.push(which);
    left[which] = false;
  }
  return closed;
}

test('a side drawer over the drawing closes before the Markups pane beside it: one Back each', () => {
  assert.deepEqual(backs({ sideDrawer: true, markups: true }), ['sideDrawer', 'markups'],
    'first Back closes the drawer only, the second the Markups pane');
  assert.deepEqual(backs({ sideDrawer: true, properties: true, markups: true }), ['sideDrawer', 'properties', 'markups']);
  assert.deepEqual(backs({ sheetIndex: true, sideDrawer: true, markups: true }), ['sheetIndex', 'sideDrawer', 'markups']);
  // How goBack reads the page and acts on the choice.
  assert.equal(SIDE_DRAWER_SELECTOR, '.ws-host-left.open, .ws-host-right.open');
  assert.match(src, /sideDrawer: !!document\.querySelector\(SIDE_DRAWER_SELECTOR\)/);
  assert.match(src, /default: \/\/ a side drawer, or any other open drawer\s*import\('\.\.\/solid\/components\/tablet\/TabletShell\.jsx'\)\.then\(\(m\) => m\.closeDrawers\(\)\)/);
  // A side drawer counts as an open drawer for the order of Back.
  assert.match(DRAWER_SELECTOR, /\.ws-host\.open/);
  assert.equal(backStep({ ...tablet, drawer: true, jump: true, documents: 1 }), 'drawer', 'before a jump back');
});

test('with the sheet index pinned beside the drawing, a side drawer closes first and the index stays', () => {
  // A pinned index is not an open pane for Back (its selector is the unpinned one).
  assert.deepEqual(backs({ sheetIndex: false, sideDrawer: true }), ['sideDrawer'],
    'the drawer closes; the pinned index is not touched');
  assert.equal(drawerToClose({ sheetIndex: false, sideDrawer: true, properties: false, markups: false }), 'sideDrawer');
  assert.doesNotMatch(SIDE_DRAWER_SELECTOR, /tsi-pane/);
  // With only the pinned index left, Back is no longer a drawer step.
  assert.equal(backStep({ ...tablet, drawer: false, jump: false, documents: 1 }), 'exit');
});

test('Back cancels a step of naming the sheets before it would close the drawing', () => {
  const none = { dialog: false, menu: false, typing: false, selectMore: false, drawer: false, photo: false, placing: false, naming: false, documents: 0 };
  assert.equal(backStep({ ...none, naming: true, documents: 1 }), 'naming');
  assert.equal(backStep({ ...none, naming: true, drawer: true, documents: 1 }), 'drawer', 'what lies over it first');
  // The review list is a dialog: it closes as dialogs do.
  assert.equal(backStep({ ...none, dialog: true, naming: true, documents: 1 }), 'dialog');
  assert.equal(backStep({ ...none, naming: false, documents: 1 }), 'document');
  // On a tablet Back never closes a drawing; a naming step still comes
  // before a step back in the jump history and before leaving the app.
  assert.equal(backStep({ ...none, tablet: true, naming: true, jump: true, documents: 1 }), 'naming');
  assert.equal(backStep({ ...none, tablet: true, naming: false, jump: true, documents: 1 }), 'jump');
  assert.equal(backStep({ ...none, tablet: true, naming: false, documents: 1 }), 'exit');
});

test('in the phone viewer Back leaves a markup tool for Select before it closes the drawing', () => {
  assert.equal(backStep({ ...none, tool: true, documents: 1 }), 'tool');
  // What is open over the tool closes first; a shape being placed finishes first.
  assert.equal(backStep({ ...none, tool: true, dialog: true, documents: 1 }), 'dialog');
  assert.equal(backStep({ ...none, tool: true, placing: true, documents: 1 }), 'placing');
  // With Select (no tool in use) Back closes the drawing, as before.
  assert.equal(backStep({ ...none, tool: false, documents: 1 }), 'document');
  // A tablet keeps its tool: Back steps back a jump or leaves the app.
  assert.equal(backStep({ ...tablet, tool: true, documents: 1 }), 'exit');
  assert.equal(backStep({ ...tablet, tool: true, jump: true, documents: 1 }), 'jump');
  // The page counts a tool in use as any tool but Select and Hand, and Back sets Select.
  assert.match(src, /tool: !!state\.currentTool && !NAVIGATION_TOOLS\.includes\(state\.currentTool\)/);
  assert.match(src, /case 'tool':\s*import\('\.\.\/tools\/manager\.js'\)\.then\(\(m\) => m\.setTool\('select'\)\)/);
});
