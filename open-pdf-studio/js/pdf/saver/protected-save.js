// The saver's two steps for a protected (encrypted) PDF (protected-pdf.js):
// open it decrypted to work on, and write the result encrypted again
// with the file's own key and security. A file this cannot save into keeps
// the plain refusal (save-failure.js), with the reason.

import { PDFDocument } from 'pdf-lib';
import { readProtection, unlockProtection, loadDecrypted, protectDocument, signatureIn } from './protected-pdf.js';

/** The refusal for a protected file this save cannot write into ('annotations', 'signed', 'password', 'unsupported', 'damaged'). */
function refusal(reason, cause) {
  const e = new Error(cause?.message || 'The PDF is protected.');
  e.protectedReason = reason;
  return e;
}

/**
 * After pdf-lib refused `bytes` as encrypted (`cause`): the decrypted copy to
 * save from and the protection to put back, or a refusal with its reason.
 * @returns {Promise<{ pdfDoc: PDFDocument, protection: { prot: object, key: Uint8Array } }>}
 */
export async function openProtectedForSave(bytes, cause) {
  const raw = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const prot = readProtection(raw);
  const { key, reason } = await unlockProtection(prot);
  if (!key) throw refusal(reason || 'unsupported', cause);
  const pdfDoc = await loadDecrypted(bytes, prot, key);
  // The save rewrites the whole file: a signature in it would no longer
  // match. Such a file is not saved into; nothing is written.
  if (signatureIn(pdfDoc)) throw refusal('signed', cause);
  return { pdfDoc, protection: { prot, key } };
}

/** The bytes of `pdfDoc` encrypted with the protection it was opened with (a full rewrite, no object streams). */
export async function saveProtectedBytes(pdfDoc, protection) {
  await protectDocument(pdfDoc, protection.prot, protection.key);
  return pdfDoc.save({ useObjectStreams: false });
}
