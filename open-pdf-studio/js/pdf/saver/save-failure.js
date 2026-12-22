// What a failed save tells the user. pdf-lib cannot write into an encrypted
// PDF (it reads one only by leaving its encryption in place, and the
// markups it would add are then unreadable). Such a file used to report
// pdf-lib's own words to a programmer ("…use PDFDocument.load(…,
// { ignoreEncryption: true })…"). It now says what happened and how to
// keep the markups that are still open: export them as XFDF.

import { EncryptedPDFError } from 'pdf-lib';

// pdf-lib's error class is compiled to ES5: what it throws is a plain Error
// (no instanceof, name 'Error'). Its message is the class's own.
const ENCRYPTED_MESSAGE = new EncryptedPDFError().message;

/** Whether `error` is pdf-lib's refusal to load an encrypted PDF for writing. */
export function isEncryptedRefusal(error) {
  return error instanceof EncryptedPDFError || (!!error && error.message === ENCRYPTED_MESSAGE);
}

/**
 * The message key and its values for a save that failed with `error`.
 * @returns {{ key: string, values: Record<string, string> }}
 */
export function saveFailureMessage(error) {
  // A protected file whose permissions do not allow markups (protected-save.js).
  if (error?.protectedReason === 'annotations') return { key: 'saveProtectedNoMarkups', values: {} };
  // A protected file with a digital signature: a save into it would break the signature.
  if (error?.protectedReason === 'signed') return { key: 'saveProtectedSigned', values: {} };
  if (error?.protectedReason || isEncryptedRefusal(error)) return { key: 'saveProtectedPdf', values: {} };
  return { key: 'failedToSavePdf', values: { error: error?.message || String(error) } };
}
