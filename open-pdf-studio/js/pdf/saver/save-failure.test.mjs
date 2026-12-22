import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { isEncryptedRefusal, saveFailureMessage } from './save-failure.js';

const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en/common.json', import.meta.url), 'utf8'));
const nl = JSON.parse(readFileSync(new URL('../../i18n/locales/nl/common.json', import.meta.url), 'utf8'));

/** A PDF whose trailer names an /Encrypt dictionary, as a protected file's does. */
async function encryptedBytes() {
  const doc = await PDFDocument.create();
  doc.addPage([200, 100]);
  doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', V: 5, R: 6, P: -1028 }));
  return doc.save({ useObjectStreams: false });
}

test('a protected PDF that pdf-lib will not load for writing gets a plain message', async () => {
  const bytes = await encryptedBytes();
  // The saver's load: no ignoreEncryption, so the file's protection is not written over.
  const error = await PDFDocument.load(bytes, { updateMetadata: false }).then(() => null, (e) => e);
  assert.ok(error, 'pdf-lib refuses the encrypted file');
  assert.equal(isEncryptedRefusal(error), true);
  const { key, values } = saveFailureMessage(error);
  assert.equal(key, 'saveProtectedPdf');
  assert.deepEqual(values, {});
  for (const [name, locale] of [['en', en], ['nl', nl]]) {
    const text = locale[key];
    assert.equal(typeof text, 'string', `${name} has the message`);
    assert.doesNotMatch(text, /PDFDocument|ignoreEncryption|\{\{/, `${name}: no programmer's words`);
    assert.match(text, /XFDF/, `${name}: names the way to keep the markups`);
  }
});

test('any other failure keeps the message with its reason', () => {
  assert.deepEqual(saveFailureMessage(new Error('disk full')), { key: 'failedToSavePdf', values: { error: 'disk full' } });
  assert.deepEqual(saveFailureMessage('no bytes'), { key: 'failedToSavePdf', values: { error: 'no bytes' } });
  assert.equal(isEncryptedRefusal(null), false);
  assert.equal(isEncryptedRefusal(new Error('Input document is broken')), false);
});
