// Which file a drawing is, for what this device remembers about it outside
// the PDF (sheet-names-store.js): tablet-only sheet names and the answer
// "Not now". A record must never attach to another file, so the key is made
// of the file's bytes, not of its name, its path or the PDF's identifier:
//
//   the file's length, and a SHA-256 over the length and these windows:
//   - 16 windows of 1 KiB spread evenly from the start of the file (the
//     first one is the head PDF.js fingerprints a PDF without an /ID by);
//   - the last 16 KiB: the trailer or cross-reference stream (with the /ID
//     when there is one), the cross-reference table with the offset of
//     every object in the file, and what a save appended.
//   A file of 32 KiB or less is hashed whole.
//
// Two different sets would have to have the same length, the same offset
// for every object and the same bytes in every window. Cost: 32 KiB hashed;
// for a drawing held in memory nothing is read, for a set read by range 17
// range reads of its staged copy. No whole-file read either way.
//
// Any save changes the key (the length and the tail change). The editor's
// own save moves the record to the saved file's key (sheet-names-app.js
// followSavedDocument); a file changed by anything else is another file.
//
// A second check guards the names themselves: the size and rotation of
// every page as it was when the names were applied (pageSizesCheck). A
// record whose page count or page sizes do not fit the drawing is dropped.

export const SAMPLE_BYTES = 1024;
export const SAMPLE_COUNT = 16;
export const TAIL_BYTES = 16 * 1024;

/** The byte ranges of a file of `length` that make its key: `[[begin, end], ...]`. */
export function identityWindows(length) {
  const n = Math.max(0, Math.floor(Number(length) || 0));
  if (n <= TAIL_BYTES + SAMPLE_COUNT * SAMPLE_BYTES) return n ? [[0, n]] : [];
  const span = n - TAIL_BYTES - SAMPLE_BYTES;
  const windows = [];
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const begin = Math.floor(i * span / (SAMPLE_COUNT - 1));
    windows.push([begin, begin + SAMPLE_BYTES]);
  }
  windows.push([n - TAIL_BYTES, n]);
  return windows;
}

/** A source over bytes held in memory: `{ length, read(begin, end) }`. */
export function bytesSource(bytes) {
  return { length: bytes.length, read: async (begin, end) => bytes.subarray(begin, end) };
}

const hex = (buffer) => Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The key of the file behind `source` (`{ length, read(begin, end) }`, a
 * range source or bytesSource), or null when it cannot be read.
 */
export async function fileIdentityKey(source) {
  const length = Number(source?.length) || 0;
  if (!(length > 0) || typeof source.read !== 'function' || !globalThis.crypto?.subtle) return null;
  const windows = identityWindows(length);
  const head = new TextEncoder().encode(`${length}:`);
  const parts = [head];
  for (const [begin, end] of windows) {
    const chunk = await source.read(begin, end);
    if (!chunk || chunk.length !== end - begin) return null;
    parts.push(chunk);
  }
  const all = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  const digest = hex(await globalThis.crypto.subtle.digest('SHA-256', all));
  return `${length.toString(36)}-${digest.slice(0, 40)}`;
}

/**
 * A signature of the size and rotation of every page of a PDF.js document
 * (hundredths of a point), in page order. `pause()` is awaited every 16
 * pages so a long set does not hold the page.
 */
export async function pageSizesCheck(pdfDoc, pause = null) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  const mix = (text) => {
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      a = Math.imul(a ^ c, 0x01000193) >>> 0;
      b = (Math.imul(b, 31) + c) >>> 0;
    }
  };
  const count = pdfDoc?.numPages || 0;
  for (let p = 1; p <= count; p++) {
    const page = await pdfDoc.getPage(p);
    const [x0, y0, x1, y1] = page.view || [0, 0, 0, 0];
    mix(`${Math.round((x1 - x0) * 100)}x${Math.round((y1 - y0) * 100)}r${((page.rotate || 0) % 360 + 360) % 360};`);
    if (pause && p % 16 === 0) await pause();
  }
  return `${count}.${a.toString(36)}.${b.toString(36)}`;
}
