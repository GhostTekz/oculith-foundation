// Pages of an open document's file, as it was opened, without reading the
// whole file: a small PDF of chosen pages, made by range reads
// (range-document.js readRangePages). For a work that needs one sheet of a
// set of a gigabyte or more, such as handing that sheet to another process.
//
// The file is the document's range source (a large file opened by range,
// loader.js) or its bytes in memory (a smaller file read whole). It is the
// version that was opened: a file changed on disk since fails its range
// reads (file-range.js), it is never mixed with the open version.

import { PagesTooLarge, readRangePages } from './range-document.js';

export { PagesTooLarge };

const memorySources = new WeakMap(); // bytes -> range source over them
const handles = new WeakMap();       // range source -> handle

const FINGERPRINT_SPAN = 64 * 1024;

async function sourceOf(doc) {
  if (doc?._rangeSource) return doc._rangeSource;
  if (!doc?.filePath) return null;
  const { getCachedPdfBytes } = await import('./loader.js');
  const bytes = getCachedPdfBytes(doc.filePath);
  if (!bytes?.length) return null;
  return memorySourceOf(bytes);
}

// Not inside sourceOf: a function made in an async function keeps that
// function's scope, the document included, for as long as the source lives.
function memorySourceOf(bytes) {
  if (!memorySources.has(bytes)) {
    memorySources.set(bytes, { length: bytes.length, read: async (a, b) => bytes.subarray(a, Math.min(bytes.length, b)) });
  }
  return memorySources.get(bytes);
}

async function sha256(parts) {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const joined = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { joined.set(p, at); at += p.length; }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', joined);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function handleFor(source) {
  let fingerprint = null;
  return {
    /** The file's length in bytes. */
    length: source.length,
    /**
     * An identity of this version of the file, without hashing all of it:
     * the SHA-256 of its length and its first and last 64 KiB (the header,
     * and the cross-reference and trailer an update rewrites).
     */
    fingerprint() {
      fingerprint ||= (async () => {
        const n = source.length;
        const head = await source.read(0, Math.min(n, FINGERPRINT_SPAN));
        const tail = await source.read(Math.max(0, n - FINGERPRINT_SPAN), n);
        return sha256([new TextEncoder().encode(`file-pages-v1:${n}:`), head, tail]);
      })();
      fingerprint.catch(() => { fingerprint = null; });
      return fingerprint;
    },
    /**
     * A PDF of `pageIndices` (0-based, in this order): their geometry only
     * (see readRangePages). Resolves to { bytes, bytesRead, reads } or null
     * for a file the range reader does not follow; rejects with
     * PagesTooLarge past `maxBytes`.
     */
    pagesPdf(pageIndices, { maxBytes = Infinity } = {}) {
      return readRangePages(source, pageIndices, { maxBytes });
    },
  };
}

/**
 * The file `doc` was opened from, to read pages of without reading it whole:
 * { length, fingerprint(), pagesPdf(pageIndices, { maxBytes }) }, or null
 * when the document has no file read here (untitled, or its bytes released).
 * The same handle while the document reads the same version of the file.
 */
export async function openedFile(doc) {
  const source = await sourceOf(doc);
  if (!source) return null;
  if (!handles.has(source)) handles.set(source, handleFor(source));
  return handles.get(source);
}
