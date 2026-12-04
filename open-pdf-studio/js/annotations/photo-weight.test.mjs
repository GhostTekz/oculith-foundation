// Photos without the weight (the efficiency audit's photo items): a clone
// for undo shares the photo entries and the attached file instead of copying
// megabytes of data URL; base64 takes the fast path; a photo's size comes
// from its header; the GPS location leaves a photo unless kept.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { cloneAnnotation } = await import('./factory.js');
const { state } = await import('../core/state.js');
const undo = await import('../core/undo-manager.js');
const { commitAnnotationMutation } = await import('./mutations.js');
const {
  bytesToBase64, base64ToBytes, imageSize, orientedImageSize, readExifOrientation, stripExifGps, readExifDate,
} = await import('./capture.js');

const bigPhoto = (i, mb = 2.9) => ({ id: `p${i}`, name: `p${i}.jpg`, mimeType: 'image/jpeg', size: 1,
  dataUrl: `data:image/jpeg;base64,${String.fromCharCode(65 + (i % 26)).repeat(Math.round(mb * 1024 * 1024))}` });

test('a clone shares the photo entries and the attached file (no copies of the data)', () => {
  const ann = { id: 'a', type: 'rectangle', x: 1, capturePhotos: [bigPhoto(1, 0.1), bigPhoto(2, 0.1)], attachedFile: { name: 'f.pdf', dataUrl: 'data:,x'.repeat(2000) } };
  const c = cloneAnnotation(ann);
  assert.notEqual(c, ann);
  assert.notEqual(c.capturePhotos, ann.capturePhotos, 'its own array');
  assert.equal(c.capturePhotos[0], ann.capturePhotos[0], 'the same entry');
  assert.equal(c.capturePhotos[1].dataUrl, ann.capturePhotos[1].dataUrl);
  assert.equal(c.attachedFile, ann.attachedFile);
  assert.deepEqual(Object.keys(c), Object.keys(ann), 'key order kept');
  c.capturePhotos.push(bigPhoto(3, 0.01));
  assert.equal(ann.capturePhotos.length, 2, 'the arrays are separate');
});

test('ten 2.9 MB photos added one at a time: the undo stack holds no extra copies, and undo of a caption works', () => {
  state.documents = [{ id: 'd', annotations: [], undoStack: [], redoStack: [], pdfDoc: {}, selectedAnnotations: [] }];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  doc.annotations.push({ id: 'a', type: 'comment', x: 0, y: 0, width: 30, height: 37.5 });
  const ann = doc.annotations[0];
  const photos = [];
  for (let i = 0; i < 10; i++) {
    const p = bigPhoto(i);
    photos.push(p);
    commitAnnotationMutation(ann, (a) => { a.capturePhotos = [...(a.capturePhotos || []), p]; });
  }
  // Every data URL reachable from the undo stack is one of the ten (by identity).
  const seen = new Set();
  const walk = (v, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 8) return;
    if (typeof v.dataUrl === 'string') { seen.add(v); return; }
    for (const k of Object.keys(v)) walk(v[k], depth + 1);
  };
  walk(doc.undoStack);
  assert.ok(seen.size > 0);
  const raw = new Set(photos.map((p) => p.dataUrl));
  for (const entry of seen) assert.ok(raw.has(entry.dataUrl));
  assert.ok(seen.size <= 10, `undo holds ${seen.size} photo entries, all shared`);
  // A caption change copies its entry; undo puts the old one back.
  const before = ann.capturePhotos[0];
  commitAnnotationMutation(ann, (a) => { a.capturePhotos = a.capturePhotos.map((p, i) => (i ? p : { ...p, caption: 'Riser A' })); });
  assert.equal(ann.capturePhotos[0].caption, 'Riser A');
  return undo.undo().then(() => {
    const now = state.documents[0].annotations[0];
    assert.equal(now.capturePhotos[0].caption, undefined);
    assert.equal(now.capturePhotos[0].dataUrl, before.dataUrl);
  });
});

test('base64: the fast path round-trips', () => {
  const b = new Uint8Array(100003);
  for (let i = 0; i < b.length; i++) b[i] = (i * 2654435761) >>> 24;
  const text = bytesToBase64(b);
  assert.equal(text, Buffer.from(b).toString('base64'));
  assert.deepEqual(base64ToBytes(text), b);
});

// A small JPEG: SOI, APP1 Exif (IFD0: orientation, DateTime-free, GPS pointer;
// GPS IFD: latitude ref and latitude as three rationals out of line), SOF0, EOI.
function jpeg({ width = 4032, height = 3024, orientation = 6, gps = true } = {}) {
  const t = [];
  const u16 = (v) => t.push((v >> 8) & 255, v & 255);
  const u32 = (v) => t.push((v >>> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255);
  t.push(0x4d, 0x4d); u16(42); u32(8);              // TIFF, big endian, IFD0 at 8
  u16(gps ? 2 : 1);                                  // IFD0 entries
  u16(0x0112); u16(3); u32(1); u16(orientation); u16(0);
  if (gps) { u16(0x8825); u16(4); u32(1); u32(8 + 2 + 24 + 4); }
  u32(0);                                            // next IFD
  // GPS IFD at 38: 2 entries
  u16(2);
  u16(0x0001); u16(2); u32(2); t.push(0x4e, 0, 0, 0); // 'N'
  u16(0x0002); u16(5); u32(3); u32(38 + 2 + 24 + 4);  // 3 rationals at 68
  u32(0);
  for (const v of [52, 1, 22, 1, 1234, 100]) u32(v); // 52° 22' 12.34"
  const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, ...t];
  const out = [0xff, 0xd8, 0xff, 0xe1, ((exif.length + 2) >> 8) & 255, (exif.length + 2) & 255, ...exif];
  out.push(0xff, 0xc0, 0, 17, 8, (height >> 8) & 255, height & 255, (width >> 8) & 255, width & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1);
  out.push(0xff, 0xd9);
  return new Uint8Array(out);
}

test('size from the header, turned for EXIF orientations 5-8; PNG too', () => {
  const j = jpeg();
  assert.deepEqual(imageSize(j), { width: 4032, height: 3024 });
  assert.equal(readExifOrientation(j), 6);
  assert.deepEqual(orientedImageSize(j), { width: 3024, height: 4032 });
  assert.deepEqual(orientedImageSize(jpeg({ orientation: 1 })), { width: 4032, height: 3024 });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 2, 0, 0, 0, 1, 0x80, 8, 2]);
  assert.deepEqual(imageSize(png), { width: 512, height: 384 });
  assert.equal(imageSize(new Uint8Array([1, 2, 3])), null);
});

test('the GPS location is emptied; orientation stays; a photo without GPS is unchanged', () => {
  const j = jpeg();
  const latAt = j.findIndex((v, i) => v === 0 && j[i + 1] === 0 && j[i + 2] === 0 && j[i + 3] === 52);
  assert.ok(latAt > 0);
  const { bytes, stripped } = stripExifGps(j);
  assert.equal(stripped, true);
  assert.notEqual(bytes, j, 'a copy');
  assert.equal(bytes.length, j.length);
  assert.equal(bytes[latAt + 3], 0, 'the latitude is gone');
  assert.equal(readExifOrientation(bytes), 6, 'orientation kept');
  assert.deepEqual(imageSize(bytes), imageSize(j));
  assert.equal(readExifDate(bytes), readExifDate(j));
  const plain = jpeg({ gps: false });
  assert.deepEqual(stripExifGps(plain), { bytes: plain, stripped: false });
});
