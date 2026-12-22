// Saving into a protected PDF keeps its protection (protected-pdf.js). The fixtures are a one-page sheet encrypted by qpdf
// with AES-256 (R6), an empty user password and an owner password:
// annotations allowed (and, for the refusals, not allowed; and AES-128 R4).

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString, PDFHexString } from 'pdf-lib';
import { readProtection, unlockProtection, loadDecrypted, protectDocument, signatureIn } from './protected-pdf.js';

const fixture = (name) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const loadRaw = (bytes) => PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });

test('the protection is read, and the file key comes from the empty user password', async () => {
  assert.equal(readProtection(await PDFDocument.create()), null, 'not encrypted');
  const prot = readProtection(await loadRaw(fixture('protected-annotate.pdf')));
  assert.equal(prot.filter, '/Standard');
  assert.equal([prot.v, prot.r].join(), '5,6');
  assert.equal(prot.id.length, 2);
  const { key, reason } = await unlockProtection(prot);
  assert.equal(reason, undefined);
  assert.equal(key.length, 32);
});

test('a file whose permissions do not allow annotations, or another handler, is refused', async () => {
  assert.equal((await unlockProtection(readProtection(await loadRaw(fixture('protected-no-annotate.pdf'))))).reason, 'annotations');
  assert.equal((await unlockProtection(readProtection(await loadRaw(fixture('protected-aes128.pdf'))))).reason, 'unsupported');
  // A wrong /U (a file that needs a password to open).
  const prot = readProtection(await loadRaw(fixture('protected-annotate.pdf')));
  const u = prot.u.slice(); u[0] ^= 0xff;
  assert.equal((await unlockProtection({ ...prot, u })).reason, 'password');
});

test('a markup saved into a protected file: encrypted with its own key, same protection, readable by an independent reader', async () => {
  const original = fixture('protected-annotate.pdf');
  const prot = readProtection(await loadRaw(original));
  const { key } = await unlockProtection(prot);
  // What the saver does: work on a decrypted copy, then protect it again.
  const doc = await loadDecrypted(original, prot, key);
  const page = doc.getPages()[0];
  const NOTE = 'Room 101 measured 12 ft 6 in';
  const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Square', Rect: [72, 150, 200, 250], C: [1, 0, 0],
    Contents: PDFString.of(NOTE), NM: PDFString.of('protected-test-1') });
  page.node.addAnnot(doc.context.register(annot));
  page.drawText('ADDED TEXT', { x: 300, y: 40, size: 9 });
  await protectDocument(doc, prot, key);
  const out = await doc.save({ useObjectStreams: false });

  // Nothing the save added is readable without the key.
  const raw = Buffer.from(out).toString('latin1');
  assert.ok(!raw.includes(NOTE) && !raw.includes('Room 101'), 'the note is encrypted');
  assert.ok(!raw.includes('ADDED TEXT'), 'the page content is encrypted');
  assert.ok(!raw.includes('/ObjStm'), 'no object streams');

  // The same security: the file's own /Encrypt (owner and user entries, permissions) and /ID.
  const again = readProtection(await loadRaw(out));
  for (const k of ['o', 'u', 'oe', 'ue', 'perms']) assert.deepEqual(again[k], prot[k], k);
  assert.equal(again.p, prot.p);
  assert.deepEqual(again.id, prot.id);
  assert.equal((await unlockProtection(again)).key.length, 32);

  // An independent reader (PDF.js) opens it without a password and reads the markup.
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data: out.slice(), useSystemFonts: false, isEvalSupported: false }).promise;
  const annots = await (await pdf.getPage(1)).getAnnotations();
  assert.ok(annots.some((a) => a.contentsObj?.str === NOTE), JSON.stringify(annots.map((a) => a.contentsObj?.str)));
  const text = (await (await pdf.getPage(1)).getTextContent()).items.map((i) => i.str).join(' ');
  assert.match(text, /ADDED TEXT/);
  assert.match(text, /SCALE/, 'the original content still reads');
  const perms = [...(await pdf.getPermissions() || [])];
  assert.ok(perms.includes(pdfjs.PermissionFlag.MODIFY_ANNOTATIONS), JSON.stringify(perms));
  assert.ok(!perms.includes(pdfjs.PermissionFlag.MODIFY_CONTENTS), 'modify other stays not allowed');
  await pdf.cleanup?.();
});

test('values read and written through the protection stay exact, save after save', async () => {
  let bytes = fixture('protected-annotate.pdf');
  const PROBE = [18, 0.1234567890123, 1 / 3, 123456.789012];
  for (let round = 0; round < 2; round++) {
    const prot = readProtection(await loadRaw(bytes));
    const { key } = await unlockProtection(prot);
    const doc = await loadDecrypted(bytes, prot, key);
    const page = doc.getPages()[0];
    if (round === 0) {
      page.node.set(PDFName.of('Probe'), doc.context.obj(PROBE));
      page.node.set(PDFName.of('Said'), PDFString.of('16\'-8 1/4"'));
    }
    assert.equal(doc.getTitle(), 'Protected test sheet', 'the info string decrypts');
    await protectDocument(doc, prot, key);
    bytes = await doc.save({ useObjectStreams: false });
  }
  const prot = readProtection(await loadRaw(bytes));
  const back = await loadDecrypted(bytes, prot, (await unlockProtection(prot)).key);
  const node = back.getPages()[0].node;
  assert.deepEqual(node.lookup(PDFName.of('Probe')).asArray().map((n) => n.asNumber()), PROBE);
  assert.equal(node.lookup(PDFName.of('Said')).decodeText(), '16\'-8 1/4"');
});

test('a signature anywhere in the document is found: a signed field, a /Sig value, a certification', async () => {
  const signed = await PDFDocument.create();
  signed.addPage();
  const ctx = signed.context;
  const sigValue = () => ctx.obj({ Type: 'Sig', ByteRange: [0, 1, 2, 3], Contents: PDFHexString.of('00') });
  // A field whose value is a direct /Sig dictionary.
  const field = ctx.register(ctx.obj({ FT: 'Sig', T: PDFString.of('S1'), V: sigValue() }));
  signed.catalog.set(PDFName.of('AcroForm'), ctx.obj({ Fields: [field] }));
  assert.equal(signatureIn(signed), true, 'signed field');
  // Certified: the catalog's /Perms (DocMDP).
  const certified = await PDFDocument.create();
  certified.addPage();
  certified.catalog.set(PDFName.of('Perms'), certified.context.obj({ DocMDP: certified.context.register(certified.context.obj({ Type: 'Sig' })) }));
  assert.equal(signatureIn(certified), true, 'certified');
  // An empty signature field is not a signature.
  const empty = await PDFDocument.create();
  empty.addPage();
  const f = empty.context.register(empty.context.obj({ FT: 'Sig', T: PDFString.of('S1') }));
  empty.catalog.set(PDFName.of('AcroForm'), empty.context.obj({ Fields: [f] }));
  assert.equal(signatureIn(empty), false, 'unsigned field');
  // The fixtures, read through the protection.
  for (const [name, want] of [['protected-signed.pdf', true], ['protected-annotate.pdf', false]]) {
    const bytes = fixture(name);
    const prot = readProtection(await loadRaw(bytes));
    const doc = await loadDecrypted(bytes, prot, (await unlockProtection(prot)).key);
    assert.equal(signatureIn(doc), want, name);
  }
});

test('the refusal for a signed protected file has its own message', async () => {
  const { saveFailureMessage } = await import('./save-failure.js');
  const e = new Error('signed'); e.protectedReason = 'signed';
  assert.equal(saveFailureMessage(e).key, 'saveProtectedSigned');
});
