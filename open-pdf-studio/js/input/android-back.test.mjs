import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./android-back.js', import.meta.url), 'utf8');
// backStep is pure; load it without the app's state module.
const { backStep } = await import('data:text/javascript;base64,' + Buffer.from(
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

test('the app is left only with nothing open', () => {
  assert.equal(backStep(none), 'exit');
});

test('closing a drawing goes through the tab close, which asks about unsaved changes', () => {
  assert.match(src, /m\.closeTab\(state\.activeDocumentIndex\)/);
  const tabs = readFileSync(new URL('../ui/chrome/tabs.js', import.meta.url), 'utf8');
  assert.match(tabs, /if \(!force && doc\.modified\) \{\s*const action = dialogAction \|\| await showUnsavedChangesDialog/);
});
