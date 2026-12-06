// A camera photo becomes a capture entry (camera-actions.js photoEntry):
// the camera's EXIF date wins over the import time, since the plugin's
// re-encoded JPEG carries no EXIF of its own.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { photoEntry } = await import('./camera-actions.js');
const { makePhoto } = await import('../annotations/capture.js');

const prepare = async (bytes, name) => makePhoto(bytes, { name, mimeType: 'image/jpeg', width: 4, height: 3 });

test('the EXIF capture date is kept on the stored photo', async () => {
  const entry = await photoEntry({ bytes: new Uint8Array([0xff, 0xd8, 0xff]), name: 'photo-1.jpg', exifDate: '2026:12:03 08:15:00' }, prepare);
  assert.equal(entry.date, '2026-12-03T08:15:00');
  assert.equal(entry.mimeType, 'image/jpeg');
  assert.match(entry.dataUrl, /^data:image\/jpeg;base64,/);
});

test('without EXIF the photo keeps the time it was added', async () => {
  const entry = await photoEntry({ bytes: new Uint8Array([0xff, 0xd8, 0xff]), name: 'p.jpg', exifDate: null }, prepare);
  assert.match(entry.date, /^\d{4}-\d{2}-\d{2}T/);
});

test('a recovered photo opens its own drawing once the start restore is done', async () => {
  const { shouldOpenTarget } = await import('./camera-actions.js');
  const target = { file: 'content://x/plan.pdf', annotationId: 'a1' };
  assert.equal(shouldOpenTarget(target, [], false, false), false, 'not while the Restore question is open');
  assert.equal(shouldOpenTarget(target, [], true, false), true);
  assert.equal(shouldOpenTarget(target, [], true, true), false, 'only one try');
  assert.equal(shouldOpenTarget(target, [{ filePath: 'content://x/plan.pdf' }], true, false), false, 'already open');
  assert.equal(shouldOpenTarget({ file: '', annotationId: 'a1' }, [], true, false), false, 'an unsaved drawing has no path');
  assert.equal(shouldOpenTarget(null, [], true, false), false);
});

test('a photo recovered after the app was ended goes where it was taken for, about the markup that was selected', async () => {
  const { recoveredPlacement } = await import('./camera-actions.js');
  assert.deepEqual(recoveredPlacement({ file: 'f', place: true, mode: 'callout', ontoId: 'r1' }), { mode: 'callout', ontoId: 'r1' });
  assert.deepEqual(recoveredPlacement({ file: 'f', place: true, mode: 'pin', ontoId: null }), { mode: 'pin', ontoId: null });
  assert.deepEqual(recoveredPlacement({ file: 'f', place: true, mode: 'picture' }), { mode: 'callout', ontoId: null }, 'the old picture is the callout');
  assert.deepEqual(recoveredPlacement({ file: 'f', place: true }), { mode: 'pin', ontoId: null }, 'a target remembered by an earlier version');
  assert.equal(recoveredPlacement({ file: 'f', annotationId: 'a1' }), null, 'a photo for a markup itself');
  assert.equal(recoveredPlacement(null), null);
});

test('start-restored settles once marked', async () => {
  const m = await import('../core/start-restored.js');
  assert.equal(m.startRestoredNow(), false);
  m.markStartRestored();
  assert.equal(m.startRestoredNow(), true);
  await m.startRestored();
});
