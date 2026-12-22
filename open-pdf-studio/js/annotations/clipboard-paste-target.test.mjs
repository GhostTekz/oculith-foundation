// Ctrl+V reads the system clipboard and decodes an image asynchronously. The
// paste lands in the drawing active when it started, and in nothing when the
// user switched or closed that tab meanwhile: never in the tab active by the
// time the image is ready.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { pasteImageFromBlob, pasteImageOrMarkups, pasteTargetCurrent } = await import('./clipboard.js');
const { undoStackOf } = await import('../core/undo-stacks.js');

// An image decodes when `decoded` is called; FileReader answers at once.
let decoded = () => {};
globalThis.Image = class {
  set src(_) { decoded = () => this.onload?.(); }
  get naturalWidth() { return 40; }
  get naturalHeight() { return 30; }
};
globalThis.FileReader = class {
  readAsDataURL() { this.result = 'data:image/png;base64,AAAA'; queueMicrotask(() => this.onloadend?.()); }
};
URL.createObjectURL = () => 'blob:test';
URL.revokeObjectURL = () => {};

function tab(id) {
  return { id, currentPage: 1, scale: 1, pdfDoc: { numPages: 1 }, viewMode: 'single', annotations: [],
    selectedAnnotations: [], selectedAnnotation: null, undoStack: [], redoStack: [], savedUndoStackLength: 0 };
}
// The open documents as the app holds them (the store's own objects, which
// getActiveDocument returns).
function twoTabs() {
  state.documents = [tab('paste-a'), tab('paste-b')];
  state.activeDocumentIndex = 0;
  const [a, b] = state.documents;
  return { a, b };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('an image pastes into the tab where the paste started', async () => {
  const { a, b } = twoTabs();
  const done = pasteImageFromBlob(new Blob(['x']));
  decoded();
  await done;
  assert.equal(a.annotations.length, 1);
  assert.equal(a.annotations[0].type, 'image');
  assert.equal(undoStackOf(a).length, 1);
  assert.equal(b.annotations.length, 0);
});

test('a tab switch while the image decodes pastes nothing, into neither tab', async () => {
  const { a, b } = twoTabs();
  const done = pasteImageFromBlob(new Blob(['x']));
  state.activeDocumentIndex = 1;
  decoded();
  await done;
  assert.equal(a.annotations.length, 0);
  assert.equal(b.annotations.length, 0);
  assert.equal(undoStackOf(a).length + undoStackOf(b).length, 0, 'no undo step either');
});

test('a tab closed while the image decodes gets nothing', async () => {
  const { a, b } = twoTabs();
  const done = pasteImageFromBlob(new Blob(['x']));
  state.documents = [b];
  state.activeDocumentIndex = 0;
  decoded();
  await done;
  assert.equal(a.annotations.length, 0);
  assert.equal(b.annotations.length, 0);
});

test('reading the system clipboard: a tab switch meanwhile stops the paste of an image or of markups', async () => {
  for (const clipboardImage of [true, false]) {
    const { a, b } = twoTabs();
    state.clipboardAnnotation = { id: 'm', type: 'box', page: 1, x: 1, y: 1, width: 5, height: 5 };
    state.clipboardAnnotations = null;
    Object.defineProperty(globalThis.navigator, 'clipboard', {
      configurable: true,
      value: {
        read: async () => {
          state.activeDocumentIndex = 1;
          return clipboardImage ? [{ types: ['image/png'], getType: async () => new Blob(['x']) }] : [];
        },
      },
    });
    assert.equal(pasteTargetCurrent(a), true);
    await pasteImageOrMarkups(a);
    decoded();
    await settle();
    assert.equal(a.annotations.length, 0, `image on the clipboard: ${clipboardImage}`);
    assert.equal(b.annotations.length, 0, `image on the clipboard: ${clipboardImage}`);
  }
  state.clipboardAnnotation = null;
});

test('pasteTargetCurrent: open, active and loaded', () => {
  const { a, b } = twoTabs();
  assert.equal(pasteTargetCurrent(a), true);
  assert.equal(pasteTargetCurrent(b), false);
  state.documents = [b];
  state.activeDocumentIndex = 0;
  assert.equal(pasteTargetCurrent(a), false);
  assert.equal(pasteTargetCurrent(null), false);
});

test('Ctrl+V handlers capture the drawing before their await and pass it on', () => {
  const source = readFileSync(new URL('../tools/keyboard-handlers.js', import.meta.url), 'utf8');
  // The deferred fallback: captured before the timer, checked in it, passed to the image paste.
  assert.match(source, /const pasteDoc = getActiveDocument\(\);\n\s*setTimeout\(async \(\) => \{/);
  assert.match(source, /getActiveDocument\(\) !== pasteDoc\) return;/);
  assert.match(source, /await pasteImageFromBlob\(blob, pasteDoc\);/);
  assert.match(source, /pasteImageOrMarkups\(pasteDoc\)/);
  assert.match(source, /placeLastScreenshotAsOverlay\(\{ opacity: 1, offset: 10, doc: pasteDoc \}\)/);
  // The native paste event.
  assert.match(source, /pasteImageFromBlob\(blob, pasteDoc\);\n\s*\}\);/);
  assert.equal((source.match(/if \(!pasteTargetCurrent\(pasteDoc\)\) return;/g) || []).length, 2,
    'both internal-markup fallbacks check the tab');
});

test('Paste places a visible arc and an entire batch at the pointer on the hovered sheet', async () => {
  const { a } = twoTabs();
  const { copyAnnotation, copyAnnotations, pasteAnnotation, pasteAnnotations } = await import('./clipboard.js');
  const { trackPointer } = await import('../tools/page-pointer.js');
  const before = document.elementFromPoint;
  const rect = { left: 30, top: 60 };
  const canvas = { dataset: { page: '2' }, getBoundingClientRect: () => rect,
    closest: selector => selector === '.annotation-canvas' ? canvas : null };
  a.viewMode = 'continuous';
  a.pdfDoc.numPages = 2;
  a.scale = 2;
  document.elementFromPoint = () => canvas;
  try {
    const arc = { type: 'arc', page: 1, id: 'arc', centerX: 20, centerY: 20, radius: 10, startAngle: 0, endAngle: Math.PI };
    trackPointer({ clientX: 230, clientY: 260 });
    copyAnnotation(arc);
    pasteAnnotation();
    const first = a.annotations[0];
    assert.deepEqual([first.page, first.centerX, first.centerY], [2, 100, 95]);
    assert.notEqual(first.id, arc.id);
    rect.top = 20; // scroll under a stationary cursor
    copyAnnotations([arc, { ...arc, centerX: 60, id: 'other' }]);
    pasteAnnotations();
    assert.deepEqual(a.annotations.slice(1).map(x => [x.page, x.centerX, x.centerY]), [[2,80,115], [2,120,115]]);
    assert.equal(arc.centerX, 20);
    assert.equal(undoStackOf(a).length, 2);
  } finally {
    document.elementFromPoint = before;
    trackPointer(null);
  }
});

function selectShapes(doc, count = 2) {
  doc.annotations = Array.from({ length: count }, (_, i) => ({
    id: 'source-' + i, type: i === 1 ? 'circle' : 'box', page: 1, x: 10 + i * 30, y: 20 + i * 50, width: 8, height: 12,
  }));
  doc.selectedAnnotations = doc.annotations.slice();
  doc.selectedAnnotation = doc.selectedAnnotations[1];
}

test('Duplicate offsets the entire selection on its own sheets, even with a pointer over another page', async () => {
  const { duplicateAnnotation } = await import('./clipboard.js');
  const { undo, redo } = await import('../core/undo-manager.js');
  const { trackPointer } = await import('../tools/page-pointer.js');
  const { a } = twoTabs();
  a.viewMode = 'continuous';
  a.pdfDoc.numPages = 3;
  a.scale = 2;
  selectShapes(a);
  // Copy to Pages can leave the copies selected across multiple sheets.
  a.annotations[1].page = 2;
  const before = document.elementFromPoint;
  const canvas = { dataset: { page: '3' }, getBoundingClientRect: () => ({ left: 30, top: 60 }),
    closest: selector => selector === '.annotation-canvas' ? canvas : null };
  document.elementFromPoint = () => canvas;
  try {
    trackPointer({ clientX: 230, clientY: 260 });
    duplicateAnnotation();
    const positions = () => a.annotations.map(x => [x.type, x.page, x.x, x.y]);
    const original = [['box', 1, 10, 20], ['circle', 2, 40, 70]];
    const copies = [['box', 1, 20, 30], ['circle', 2, 50, 80]];
    assert.deepEqual(positions(), [...original, ...copies]);
    assert.equal(new Set(a.annotations.map(x => x.id)).size, 4);
    const ids = a.annotations.slice(2).map(x => x.id);
    assert.deepEqual(a.selectedAnnotations.map(x => x.id), ids);
    assert.deepEqual(state.clipboardAnnotations.map(x => x.id), ['source-0', 'source-1']);
    assert.equal(undoStackOf(a).length, 1);
    await undo();
    assert.deepEqual(positions(), original);
    await redo();
    assert.deepEqual(positions(), [...original, ...copies]);
    assert.deepEqual(a.annotations.slice(2).map(x => x.id), ids);
  } finally {
    document.elementFromPoint = before;
    trackPointer(null);
  }
});

test('Duplicate keeps nested groups and their dominant members separate from the originals and later pastes', async () => {
  const { duplicateAnnotation, pasteAnnotationsInPlace } = await import('./clipboard.js');
  const { groupMarkups } = await import('./markup-groups.js');
  const { a } = twoTabs();
  a.pdfDoc.numPages = 2;
  selectShapes(a, 3);
  const [first, second, third] = a.annotations;
  groupMarkups(a.annotations, [first, second], { id: 'inner', name: 'Pair', dominant: second });
  groupMarkups(a.annotations, [first, third], { id: 'outer', name: 'All', dominant: third });
  duplicateAnnotation();
  assert.equal(a.annotations.length, 6);
  a.currentPage = 2;
  pasteAnnotationsInPlace();
  assert.equal(a.annotations.length, 9);
  const groupIds = new Set();
  for (const start of [0, 3, 6]) {
    const [one, two, three] = a.annotations.slice(start, start + 3);
    const [outer, inner] = one.groupPath;
    assert.equal(outer.name, 'All');
    assert.equal(inner.name, 'Pair');
    assert.equal(outer.dominant, three.id);
    assert.equal(inner.dominant, two.id);
    assert.equal(two.groupPath[1].id, inner.id);
    assert.equal(three.groupPath.length, 1);
    for (const member of [one, two, three]) {
      assert.equal(member.groupId, outer.id);
      assert.equal(member.page, start === 6 ? 2 : 1);
    }
    groupIds.add(outer.id);
    groupIds.add(inner.id);
  }
  assert.equal(groupIds.size, 6);
  assert.equal(undoStackOf(a).length, 2);
});
