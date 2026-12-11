// The tablet's general picker (pick-types.js): what it shows for each kind,
// checked against the media types Android versions and providers report,
// with the system picker's own rule for a greyed-out row; and the check of
// a picked name after the pick.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pickFilter, extensionOf, acceptPicked, kindsText } from './pick-types.js';

// The system picker's rule (DocumentsUI picker Config.isDocumentEnabled ->
// MimeTypes.mimeMatches): a file row is enabled when one accepted type
// matches its media type, '*' matching any part.
function enabled(accept, mime) {
  const [t, s] = mime.split('/');
  return accept.some((a) => {
    const [at, as] = a.split('/');
    return (at === '*' || at === t) && (as === '*' || as === s);
  });
}

// Media types a file of each kind is reported with: the media store's table
// on Android 10 to 16 (application/xfdf on the 15 image, application/
// octet-stream on 16; csv text/csv or text/comma-separated-values; xml
// application/xml or text/xml), and what other providers and downloads carry.
const SEEN = {
  xfdf: ['application/xfdf', 'application/octet-stream', 'application/vnd.adobe.xfdf', 'application/x-xfdf', 'text/xml', 'application/xml', 'text/plain'],
  xml: ['application/xml', 'text/xml', 'application/octet-stream', 'text/plain'],
  json: ['application/json', 'text/json', 'text/plain', 'application/octet-stream', 'application/x-json'],
  csv: ['text/csv', 'text/comma-separated-values', 'application/vnd.ms-excel', 'text/x-csv', 'application/csv', 'text/plain', 'application/octet-stream'],
  btx: ['application/octet-stream', 'application/xml', 'application/x-btx'],
};

// Every pick the tablet makes, with the extensions its caller asks for.
const PICKS = {
  importXfdf: ['xfdf', 'xml'],
  toolChestJson: ['json'],
  toolSetImport: ['ocudraw-toolset', 'json', 'btx', 'zip'],
};

test('a file of a loosely typed kind is never greyed out, whatever type it is reported with', () => {
  for (const [pick, exts] of Object.entries(PICKS)) {
    const { mimes, checkNames } = pickFilter(exts);
    assert.deepEqual(mimes, ['*/*'], pick);
    assert.equal(checkNames, true, pick);
    for (const ext of exts) for (const mime of SEEN[ext] || []) assert.ok(enabled(mimes, mime), `${pick}: .${ext} as ${mime}`);
  }
  for (const ext of Object.keys(SEEN)) {
    const { mimes } = pickFilter([ext]);
    for (const mime of SEEN[ext]) assert.ok(enabled(mimes, mime), `.${ext} as ${mime}`);
  }
});

test('the Android 15 case: Import XFDF shows an .xfdf the media store calls application/xfdf (was greyed out)', () => {
  const before = ['application/vnd.adobe.xfdf', 'application/xml', 'text/xml', 'application/octet-stream'];
  assert.equal(enabled(before, 'application/xfdf'), false, 'the list of v2026.68.52 greyed it out');
  assert.equal(enabled(pickFilter(['xfdf', 'xml']).mimes, 'application/xfdf'), true);
  assert.equal(enabled(pickFilter(['xfdf', 'xml']).mimes, 'application/octet-stream'), true, 'Android 16 as before');
});

test('PDFs and images keep the media types they had, with nothing checked after', () => {
  assert.deepEqual(pickFilter(['jpg', 'jpeg', 'png', 'heic', 'heif']), { mimes: ['image/jpeg', 'image/png', 'image/heic', 'image/heif'], checkNames: false });
  assert.deepEqual(pickFilter(['jpg', 'jpeg', 'png']), { mimes: ['image/jpeg', 'image/png'], checkNames: false });
  assert.deepEqual(pickFilter(['png', 'jpg', 'jpeg']), { mimes: ['image/png', 'image/jpeg'], checkNames: false });
  assert.deepEqual(pickFilter(['svg', 'pdf', 'png', 'jpg', 'jpeg']), { mimes: ['image/svg+xml', 'application/pdf', 'image/png', 'image/jpeg'], checkNames: false });
  assert.deepEqual(pickFilter(['pdf']), { mimes: ['application/pdf'], checkNames: false });
});

test('picks that showed every file before still do, unchecked (unknown kinds, attach any file)', () => {
  for (const exts of [['bcfzip', 'bcf', 'zip'], ['dwg', 'dxf'], ['*'], [], undefined]) {
    assert.deepEqual(pickFilter(exts), { mimes: ['*/*'], checkNames: false }, String(exts));
  }
});

// Stamp image and Insert Image ask for GIF, BMP or WebP too: the picker still
// shows every file (so no image is greyed out), and the name is checked after
// (was: not checked, a file of another kind reached the image loader).
const IMAGE_PICKS = {
  stampImage: ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'svg'],
  insertImage: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'],
};

test('image picks with GIF, BMP or WebP show every file as before and check the picked name after', () => {
  for (const [pick, exts] of Object.entries(IMAGE_PICKS)) {
    assert.deepEqual(pickFilter(exts), { mimes: ['*/*'], checkNames: true }, pick);
    for (const mime of ['image/png', 'image/jpeg', 'image/gif', 'image/bmp', 'image/x-ms-bmp', 'image/webp', 'image/svg+xml', 'application/octet-stream']) {
      assert.ok(enabled(pickFilter(exts).mimes, mime), `${pick}: ${mime}`);
    }
  }
  for (const ext of ['gif', 'bmp', 'webp', 'GIF']) assert.deepEqual(pickFilter([ext]), { mimes: ['*/*'], checkNames: true }, ext);
});

test('after an image pick: every image of a kind asked for goes on, in any case, and a name without an extension too', () => {
  const { insertImage, stampImage } = IMAGE_PICKS;
  const good = ['photo.png', 'PHOTO.JPG', 'scan.jpeg', 'logo.gif', 'old.BMP', 'pic.webp', 'mark.svg', 'IMG_0001'].map((name) => ({ name }));
  assert.deepEqual(acceptPicked(good, insertImage).refused, []);
  // The page reads the bytes as an image whatever the name: an image of a
  // kind the pick does not name (a WebP stamp) went through before and still does.
  const { accepted, refused } = acceptPicked([{ name: 'notes.txt' }, { name: 'plan.pdf' }, { name: 'logo.gif' }, { name: 'pic.webp' },
    { name: 'x.AVIF' }, { name: 'markups.xfdf' }, { name: 'set.json' }, { name: 'drawing.dwg' }], stampImage);
  assert.deepEqual(accepted.map((f) => f.name), ['logo.gif', 'pic.webp', 'x.AVIF']);
  assert.deepEqual(refused.map((f) => f.name), ['notes.txt', 'plan.pdf', 'markups.xfdf', 'set.json', 'drawing.dwg']);
  // Picks of other kinds take no images they do not name (as before).
  assert.deepEqual(acceptPicked([{ name: 'a.png' }], ['xfdf', 'xml']).accepted, []);
  assert.equal(kindsText(insertImage), '.png, .jpg, .jpeg, .gif, .bmp, .webp or .svg');
});

test('a name\'s extension: any case; none when there is no dot or only digits follow it', () => {
  assert.equal(extensionOf('markups.xfdf'), 'xfdf');
  assert.equal(extensionOf('MARKUPS.XFDF'), 'xfdf');
  assert.equal(extensionOf('Site 3.Xml'), 'xml');
  assert.equal(extensionOf('set.ocudraw-toolset'), 'ocudraw-toolset');
  assert.equal(extensionOf('markups'), '');
  assert.equal(extensionOf('Markups v1.2'), '');
  assert.equal(extensionOf(''), '');
  assert.equal(extensionOf(undefined), '');
  assert.equal(extensionOf('notes.txt'), 'txt');
});

test('after the pick: another extension is refused; the right one in any case, or none, goes on to the content check', () => {
  const files = [
    { uri: 'content://p/1', name: 'notes.txt' },
    { uri: 'content://p/2', name: 'markups.xfdf' },
    { uri: 'content://p/3', name: 'MARKUPS.XFDF' },
    { uri: 'content://p/4', name: 'markups' },
    { uri: 'content://p/5', name: 'export.xml' },
    { uri: 'content://p/6', name: 'plan.pdf' },
  ];
  const { accepted, refused } = acceptPicked(files, ['xfdf', 'xml']);
  assert.deepEqual(accepted.map((f) => f.uri), ['content://p/2', 'content://p/3', 'content://p/4', 'content://p/5']);
  assert.deepEqual(refused.map((f) => f.name), ['notes.txt', 'plan.pdf']);
  assert.deepEqual(acceptPicked([{ name: 'a.JSON' }], ['json']).refused, []);
  assert.deepEqual(acceptPicked([{ name: 'a.csv' }], ['json']).accepted, []);
});

test('the refusal names the kinds asked for', () => {
  assert.equal(kindsText(['xfdf', 'xml']), '.xfdf or .xml');
  assert.equal(kindsText(['json']), '.json');
  assert.equal(kindsText(['ocudraw-toolset', 'json', 'btx', 'zip'], 'of'), '.ocudraw-toolset, .json, .btx of .zip');
});
