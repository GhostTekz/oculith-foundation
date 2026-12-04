// Take Photo and Attach Photo (capture.js) are offered whenever the drawing
// may be changed: with nothing selected the photo becomes a photo pin
// (annotations/photo-pin.js). They were grey without a selection, with
// nothing saying why. Real registry and state store (../../core/app-test-hooks.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
// A tablet: Take Photo is registered only where the camera is (core/capabilities.js).
window.location = { ...(window.location || {}), search: '?mobile' };

const reg = await import('./index.js');
const { state } = await import('../../core/state.js');

const docWith = (anns, selected = anns, extra = {}) => {
  state.documents = [{ id: 'd', pdfDoc: { numPages: 2 }, currentPage: 1, annotations: anns, selectedAnnotations: selected,
    undoStack: [], redoStack: [], ...extra }];
  state.activeDocumentIndex = 0;
};
const enabled = (id) => { assert.ok(reg.getCommand(id), `${id} registered`); return reg.isCommandEnabled(id); };

test('both photo commands are on with nothing, one or several markups selected', () => {
  const a = { id: 'a', type: 'rectangle', page: 1 };
  const b = { id: 'b', type: 'circle', page: 1 };
  for (const selected of [[], [a], [a, b], [{ ...a, locked: true }]]) {
    docWith([a, b], selected);
    assert.equal(enabled('tools.markup.takePhoto'), true, `take photo, ${selected.length} selected`);
    assert.equal(enabled('tools.markup.attachPhoto'), true, `attach photo, ${selected.length} selected`);
  }
});

test('without an open drawing, or read-only, they are off', () => {
  state.documents = [];
  state.activeDocumentIndex = -1;
  assert.equal(enabled('tools.markup.takePhoto'), false);
  assert.equal(enabled('tools.markup.attachPhoto'), false);
  docWith([], [], { pdfaCompliance: true });
  assert.equal(enabled('tools.markup.attachPhoto'), false);
});

test('Insert Image is on for any drawing that may be changed', () => {
  docWith([], []);
  assert.equal(enabled('tools.markup.image'), true);
});
