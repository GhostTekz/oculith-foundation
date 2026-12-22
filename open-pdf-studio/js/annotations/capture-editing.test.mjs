// Attachment and image pickers can outlive a sheet, tab, layer or markup.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url, { data: {
  stubs: ['/js/ui/chrome/status-bar.js', '/js/tools/manager.js', '/js/ui/panels/annotations-list.js'],
} });
register('../tools/lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.requestAnimationFrame = fn => setTimeout(() => fn(performance.now()), 0);
globalThis.cancelAnimationFrame = clearTimeout;
const { state } = await import('../core/state.js');
const { undo, redo } = await import('../core/undo-manager.js');
const { makeAttachedFile, makePhoto } = await import('./capture.js');
const { canEditCapture, addPhotosToAnnotation, removePhoto, setPhotoCaption, replaceAttachedFile } = await import('./capture-actions.js');
const { capturePlacementTarget } = await import('./capture-target.js');
const { fileAttachmentTool } = await import('../tools/tools/file-attachment-tool.js');
const source = new Uint8Array([1, 2, 3]);
const photo = makePhoto(source, { name: 'photo.png', width: 1, height: 1, mimeType: 'image/png' });

function drawing() {
  const note = {
    id: 'a', type: 'comment', page: 1, text: 'first.pdf', icon: 'pushpin',
    layer: 'work', attachedFile: makeAttachedFile(source, 'first.pdf'), capturePhotos: [photo],
  };
  state.documents = [{
    id: 'test', currentPage: 1, viewMode: 'single', pdfDoc: { numPages: 2 }, scale: 1,
    currentLayerId: 'work', annotationLayers: [{ id: 'work', name: 'Work', locked: false, visible: true }],
    annotations: [note], selectedAnnotation: note, selectedAnnotations: [note],
    undoStack: [], redoStack: [], savedUndoStackLength: 0, modified: false,
    textEdits: [], pageRotations: {},
  }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

// Return a file through the browser input. The change may occur before
// the picker closes, or while the file bytes are being read.
let choose;
document.body = { appendChild() {} };
document.createElement = tag => {
  assert.equal(tag, 'input');
  const events = {};
  return {
    style: {}, addEventListener(name, fn) { events[name] = fn; },
    click() { choose = (duringRead = () => {}) => {
      this.files = [{ name: 'second.pdf', size: 1, arrayBuffer: async () => {
        duringRead();
        return new Uint8Array([9]).buffer;
      } }];
      events.change();
    }; },
    remove() {},
  };
};

test('a locked layer or read-only drawing prevents capture changes and history', async () => {
  for (const protection of ['layer', 'readOnly', 'pdfa']) {
    const doc = drawing();
    const ann = doc.annotations[0];
    if (protection === 'layer') doc.annotationLayers[0].locked = true;
    if (protection === 'readOnly') doc.readOnly = true;
    if (protection === 'pdfa') doc.pdfaCompliance = { part: '2' };
    choose = undefined;
    assert.equal(canEditCapture(ann), false);
    assert.equal(capturePlacementTarget(), null);
    assert.equal(addPhotosToAnnotation(ann, [photo]), 0);
    assert.equal(removePhoto(ann, photo.id), false);
    assert.equal(setPhotoCaption(ann, photo.id, 'Forbidden'), false);
    assert.equal(await replaceAttachedFile(ann), false);
    assert.equal(choose, undefined);
    assert.equal(ann.capturePhotos.length, 1);
    assert.equal(ann.capturePhotos[0].caption, undefined);
    assert.equal(doc.undoStack.length, 0);
    assert.equal(doc.modified, false);
  }
});

test('replacement rechecks the tab, PDF, layer, markup and old file after reading', async () => {
  for (const change of ['tab', 'pdf', 'layer', 'annotation', 'file']) {
    const doc = drawing();
    const ann = doc.annotations[0];
    choose = undefined;
    const replacing = replaceAttachedFile(ann);
    assert.equal(typeof choose, 'function');
    choose(() => {
      if (change === 'tab') drawing();
      if (change === 'pdf') doc.pdfDoc = { numPages: 2 };
      if (change === 'layer') doc.annotationLayers[0].locked = true;
      if (change === 'annotation') doc.annotations = [{ ...ann }];
      if (change === 'file') ann.attachedFile = makeAttachedFile(source, 'third.pdf');
    });
    assert.equal(await replacing, false, change);
    assert.equal(ann.attachedFile.name, change === 'file' ? 'third.pdf' : 'first.pdf');
    assert.equal(doc.undoStack.length, 0);
    assert.equal(state.documents[0].undoStack.length, 0);
    assert.equal(state.documents[0].modified, false);
  }
});

test('replacement updates the default filename together with its bytes in one undo step', async () => {
  const doc = drawing();
  const replacing = replaceAttachedFile(doc.annotations[0]);
  choose();
  assert.equal(await replacing, true);
  assert.equal(doc.annotations[0].text, 'second.pdf');
  assert.equal(doc.annotations[0].attachedFile.size, 1);
  assert.equal(doc.undoStack.length, 1);
  await undo();
  assert.equal(doc.annotations[0].text, 'first.pdf');
  assert.equal(doc.annotations[0].attachedFile.size, 3);
  await redo();
  assert.equal(doc.annotations[0].attachedFile.name, 'second.pdf');
  assert.equal(doc.annotations[0].text, 'second.pdf');
});

test('replacement preserves an operator comment', async () => {
  const doc = drawing();
  const ann = doc.annotations[0];
  ann.text = 'Field instruction';
  const replacing = replaceAttachedFile(ann);
  choose();
  assert.equal(await replacing, true);
  assert.equal(ann.text, 'Field instruction');
  assert.equal(ann.attachedFile.name, 'second.pdf');
});

test('image, photo and file placement require the original sheet and writable layer', () => {
  for (const change of ['tab', 'pdf', 'page', 'layer change', 'layer lock', 'readOnly']) {
    const doc = drawing();
    const current = capturePlacementTarget();
    assert.equal(current(), true);
    if (change === 'tab') drawing();
    if (change === 'pdf') doc.pdfDoc = { numPages: 2 };
    if (change === 'page') doc.currentPage = 2;
    if (change === 'layer change') doc.currentLayerId = 'default';
    if (change === 'layer lock') doc.annotationLayers[0].locked = true;
    if (change === 'readOnly') doc.readOnly = true;
    assert.equal(current(), false, change);
  }
});

test('dragging a file attachment to another sheet does not open a picker', async () => {
  drawing();
  choose = undefined;
  const ctx = { state: { startX: 1, startY: 2 }, pageNum: 1 };
  fileAttachmentTool.onPointerDown(ctx, { button: 0 });
  ctx.pageNum = 2;
  assert.equal(fileAttachmentTool.onPointerUp(ctx), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.state.isDrawing, false);
  assert.equal(choose, undefined);
});
