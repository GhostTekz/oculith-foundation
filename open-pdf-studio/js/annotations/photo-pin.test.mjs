// Take Photo and Attach Photo with no markup selected (photo-pin.js): the
// photo waits for a tap and becomes an observation pin holding it; Cancel
// or another tool keeps nothing; one editable markup selected still gets
// the photo itself (capture.js photoTarget).
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { photoTarget, isCaptureEditable, makePhoto } = await import('./capture.js');
const pin = await import('./photo-pin.js');

const tools = [];
const added = [];
Object.assign(pin._forTests.deps, {
  setTool: async (name) => { tools.push(name); state.currentTool = name; },
  addPin: async (doc, p) => { const ann = { id: `pin${added.length}`, ...p }; added.push({ doc, ...p }); return ann; },
  title: () => 'Photo',
  mountBar: async () => {},
  placed: () => {},
});

const photo = () => makePhoto(new Uint8Array([0xff, 0xd8, 0xff]), { name: 'site.jpg', mimeType: 'image/jpeg', width: 4, height: 3 });

function openDoc() {
  const doc = { filePath: '/plans/a.pdf', annotations: [], pdfDoc: {}, currentPage: 2 };
  state.documents.length = 0;
  state.documents.push(doc);
  state.activeDocumentIndex = 0;
  state.currentTool = 'select';
  tools.length = 0;
  added.length = 0;
  return state.documents[0];
}

test('one markup that may change gets the photo; none, several or a locked one make a pin', () => {
  const rect = { id: 'r', type: 'rectangle' };
  assert.equal(photoTarget([rect]), rect);
  assert.equal(photoTarget([]), null);
  assert.equal(photoTarget(undefined), null);
  assert.equal(photoTarget([rect, { id: 's', type: 'circle' }]), null);
  assert.equal(photoTarget([{ id: 'l', type: 'rectangle', locked: true }]), null);
  assert.equal(photoTarget([{ id: 'o', type: 'rectangle', readOnly: true }]), null);
  assert.equal(photoTarget([{ id: 'sr', type: 'scaleRegion' }]), null);
  assert.equal(isCaptureEditable(rect), true);
});

test('a photo pin is a numbered observation titled Photo', () => {
  const issue = pin.photoPinIssue([{ type: 'comment', issue: { kind: 'observation', number: 4 } }], 'Photo', new Date('2026-12-04T10:00:00Z'));
  assert.equal(issue.kind, 'observation');
  assert.equal(issue.number, 5);
  assert.equal(issue.title, 'Photo');
  assert.equal(issue.status, 'open');
  assert.equal(issue.createdAt, '2026-12-04T10:00:00.000Z');
});

test('the photo waits for the tap, then becomes a pin at the tapped point', async () => {
  const doc = openDoc();
  const p = photo();
  assert.equal(await pin.startPhotoPlacement([p], doc), true);
  assert.deepEqual(tools, ['photoPin']);
  assert.ok(pin.pendingPhotoPlacement(), 'the bar shows');
  const ann = await pin.placePendingPhoto(2, 120, 340);
  assert.ok(ann);
  assert.equal(added.length, 1);
  assert.equal(added[0].doc, doc);
  assert.deepEqual([added[0].page, added[0].x, added[0].y], [2, 120, 340]);
  assert.deepEqual(added[0].photos, [p]);
  assert.equal(added[0].issue.kind, 'observation');
  assert.equal(pin.pendingPhotoPlacement(), null);
  assert.equal(state.currentTool, 'select');
  assert.equal(await pin.placePendingPhoto(2, 1, 1), null, 'a second tap places nothing');
  assert.equal(added.length, 1);
});

test('Cancel keeps nothing and brings the select tool back', async () => {
  const doc = openDoc();
  await pin.startPhotoPlacement([photo()], doc);
  await pin.cancelPhotoPlacement();
  assert.equal(pin.pendingPhotoPlacement(), null);
  assert.equal(state.currentTool, 'select');
  assert.equal(await pin.placePendingPhoto(1, 5, 5), null);
  assert.equal(added.length, 0);
});

test('another tool drops the photo', async () => {
  const doc = openDoc();
  await pin.startPhotoPlacement([photo()], doc);
  pin.dropPhotoPlacement();
  assert.equal(await pin.placePendingPhoto(1, 5, 5), null);
  assert.equal(added.length, 0);
});

test('a drawing closed or put behind meanwhile gets no pin', async () => {
  const doc = openDoc();
  await pin.startPhotoPlacement([photo()], doc);
  const other = { filePath: '/plans/b.pdf', annotations: [], pdfDoc: {} };
  state.documents.push(other);
  state.activeDocumentIndex = 1;
  assert.notEqual(state.documents[1], doc);
  assert.equal(await pin.placePendingPhoto(1, 5, 5), null);
  assert.equal(added.length, 0);
});

test('nothing to place, or no open drawing: no placement starts', async () => {
  const doc = openDoc();
  assert.equal(await pin.startPhotoPlacement([], doc), false);
  assert.equal(await pin.startPhotoPlacement([photo()], { annotations: [] }), false);
  assert.equal(pin.pendingPhotoPlacement(), null);
  assert.deepEqual(tools, []);
});
