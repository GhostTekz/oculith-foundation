// The tablet editor (Android): a window that says "mobile" (?mobile, as in
// the browser) on a tablet-sized screen, before any module reads it
// (platform.js caches the answer). Real menus and registry over the state
// store, as in capabilities.test.mjs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('./app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.location = { search: '?mobile' };
globalThis.screen = { width: 1280, height: 800 };

const { hasCapability, commandAvailable, menuAvailable, fullEditorUi } = await import('./capabilities.js');
const { MENUS, menuCommandIds, SEP } = await import('../solid/commands/menus.js');
const { registerCommand, getCommand } = await import('../solid/commands/registry.js');

test('a tablet runs the full editor without the desktop-only features', () => {
  assert.equal(fullEditorUi(), true);
  for (const feature of ['windowControls', 'detachedWindows', 'batch', 'folders', 'ocr', 'print', 'mcp', 'extensions']) {
    assert.equal(hasCapability(feature), false, feature);
  }
  assert.equal(commandAvailable('file.save'), true);
  assert.equal(commandAvailable('file.saveAs'), true);
  assert.equal(commandAvailable('batch.combine'), false);
  assert.equal(commandAvailable('document.ocr'), false);
  assert.equal(menuAvailable('batch'), false);
});

test('the menus leave out the Batch menu and the commands a tablet lacks', () => {
  assert.ok(!MENUS.some((m) => m.id === 'batch'));
  const ids = menuCommandIds();
  for (const gone of ['file.print', 'document.ocr', 'batch.combine', 'help.extensions', 'help.aiConnections']) {
    assert.ok(!ids.has(gone), gone);
  }
  for (const kept of ['file.open', 'file.save', 'file.saveAs', 'tools.markup.rectangle', 'edit.undo']) {
    assert.ok(ids.has(kept), kept);
  }
  // No menu starts or ends with a separator, or has two in a row.
  const check = (items) => {
    items.forEach((item, i) => {
      if (item === SEP) {
        assert.ok(i > 0 && i < items.length - 1, 'separator at an edge');
        assert.notEqual(items[i - 1], SEP, 'two separators');
      }
      if (item?.items) check(item.items);
    });
  };
  for (const menu of MENUS) check(menu.items);
});

test('a command a tablet lacks is not registered', () => {
  const off = registerCommand({ id: 'batch.testOnly', label: 'common:x', category: 'batch', run() {} });
  assert.ok(!getCommand('batch.testOnly'));
  off();
  const on = registerCommand({ id: 'file.testOnly', label: 'common:x', category: 'file', run() {} });
  assert.ok(getCommand('file.testOnly'));
  on();
});

test('a tablet offers the field features: share sheet, camera, keep-awake', () => {
  for (const feature of ['share', 'camera', 'keepAwake', 'setFolder', 'systemPrint']) assert.equal(hasCapability(feature), true, feature);
  assert.equal(commandAvailable('file.printSystem'), true, 'printing through Android');
  assert.equal(commandAvailable('file.print'), false, 'not the desktop print dialog');
  assert.equal(commandAvailable('file.share'), true);
  assert.equal(commandAvailable('tools.markup.takePhoto'), true);
});
