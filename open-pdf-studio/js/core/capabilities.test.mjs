// Runs the real menus over the state store (browser build of Solid, see
// app-test-hooks.mjs). No Tauri and no ?mobile: the desktop, where every
// feature is offered.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('./app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
installeerBrowserStubs();

const { hasCapability, commandAvailable, menuAvailable, fullEditorUi, _forTests } = await import('./capabilities.js');
const { MENUS, menuCommandIds } = await import('../solid/commands/menus.js');
test('the desktop offers every feature, command and menu', () => {
  for (const feature of Object.keys(_forTests.OFF_ON_MOBILE)) assert.equal(hasCapability(feature), true, feature);
  for (const id of ['batch.combine', 'document.ocr', 'file.print', 'help.extensions', 'file.save']) {
    assert.equal(commandAvailable(id), true, id);
  }
  assert.equal(menuAvailable('batch'), true);
  assert.equal(fullEditorUi(), true);
  assert.ok(MENUS.some((m) => m.id === 'batch'));
  assert.ok(menuCommandIds().has('file.print'));
});

test('the desktop leaves out the tablet-only field features', () => {
  for (const feature of Object.keys(_forTests.ONLY_ON_MOBILE)) assert.equal(hasCapability(feature), false, feature);
  assert.equal(commandAvailable('file.share'), false);
  assert.equal(commandAvailable('tools.markup.takePhoto'), false);
  assert.equal(commandAvailable('file.printSystem'), false);
});

test('every feature command names a feature that can be off', () => {
  for (const feature of [...Object.keys(_forTests.FEATURE_COMMANDS), ...Object.keys(_forTests.FEATURE_MENUS)]) {
    assert.ok(Object.hasOwn(_forTests.OFF_ON_MOBILE, feature) || Object.hasOwn(_forTests.ONLY_ON_MOBILE, feature), feature);
  }
  for (const feature of Object.keys(_forTests.ONLY_ON_MOBILE)) {
    assert.ok(!Object.hasOwn(_forTests.OFF_ON_MOBILE, feature), `${feature} is not both`);
  }
  assert.equal(_forTests.featureOfCommand('batch.summary'), 'batch');
  assert.equal(_forTests.featureOfCommand('document.ocrSomething'), null);
  assert.equal(_forTests.featureOfCommand('file.save'), null);
});
