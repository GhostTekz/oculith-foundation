// Adding a photo in the photo viewer (CaptureViewerDialog.jsx): on a device
// with a camera, Take photo and From files side by side, each one tap.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { photoSources } from '../../../annotations/capture.js';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const viewer = read('./CaptureViewerDialog.jsx');

test('with a camera: the camera first, then files; without one: files only', () => {
  assert.deepEqual(photoSources(true), ['camera', 'files']);
  assert.deepEqual(photoSources(false), ['files']);
  assert.deepEqual(photoSources(undefined), ['files']);
});

test('the full-screen viewer shows both ways as buttons; the camera keeps the id the device steps tap', () => {
  const full = viewer.slice(viewer.indexOf('if (fullScreen()) {'), viewer.indexOf('return (\n    <Dialog'));
  const camera = full.indexOf('id="capture-add" data-photo-source="camera"');
  const files = full.indexOf('id="capture-add-files" data-photo-source="files"');
  assert.ok(camera > 0 && files > camera, 'Take photo comes before From files');
  assert.match(full, /data-photo-source="camera" style=\{tool\} disabled=\{!editable\(\)\} onClick=\{addFrom\.camera\}/);
  assert.match(full, /data-photo-source="files" style=\{tool\} disabled=\{!editable\(\)\} onClick=\{addFrom\.files\}/);
  assert.match(full, /\{t\('capture\.takePhotoNow'\)\}<\/button>/);
  assert.match(full, /\{t\('capture\.fromFiles'\)\}<\/button>/);
  // Without a camera the one button is as it was.
  assert.match(full, /<Show when=\{sources\.length > 1\} fallback=\{\s*<button type="button" id="capture-add" data-photo-source=\{sources\[0\]\}/);
});

test('each way acts at once: no menu, dialog or question in between', () => {
  const add = viewer.slice(viewer.indexOf('const addFrom = {'), viewer.indexOf('const saveCaption'));
  assert.match(add, /camera: \(\) => \{ const a = ann\(\); if \(a\) import\('\.\.\/\.\.\/\.\.\/mobile\/camera-actions\.js'\)\.then\(\(m\) => m\.takePhotoOnto\(a\)\); \},/);
  assert.match(add, /files: \(\) => \{ const a = ann\(\); if \(a\) attachPhotosTo\(a\); \},/);
  assert.doesNotMatch(add, /openDialog|askChoice|confirm\(/);
  assert.match(add, /const addPhoto = \(\) => addFrom\[sources\[0\]\]\(\);/);
});

test('the buttons are touch targets (48 dp, the glove size where set), and Delete stands apart', () => {
  assert.match(viewer, /'min-height': 'var\(--tt, 48px\)', 'min-width': 'var\(--tt, 48px\)'/);
  assert.match(viewer, /id="capture-remove" style=\{\{ \.\.\.tool, 'margin-left': '16px' \}\}/);
  // The row wraps in a narrow window; the close button keeps the top corner.
  assert.match(viewer, /'flex-wrap': 'wrap', gap: '8px',\s*'min-height': 'var\(--tt, 48px\)', padding: '8px calc\(var\(--tt, 48px\) \+ 20px\) 8px 12px'/);
  assert.match(viewer, /id="capture-close" aria-label=\{t\('close'\)\}\s*style=\{\{ \.\.\.round, position: 'absolute', top: '8px', right: '12px' \}\}/);
});

test('the two labels exist in English and Dutch', () => {
  for (const lang of ['en', 'nl']) {
    const capture = JSON.parse(read(`../../../i18n/locales/${lang}/common.json`)).capture;
    assert.equal(typeof capture.takePhotoNow, 'string', lang);
    assert.equal(typeof capture.fromFiles, 'string', lang);
    assert.doesNotMatch(capture.takePhotoNow, /…|\.\.\./, 'a button that acts at once has no ellipsis');
  }
});
