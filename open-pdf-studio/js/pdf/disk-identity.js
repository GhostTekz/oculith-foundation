// What the editor last read from or wrote to a document's file, so that a
// save can tell whether the file on disk is still that one.
//
// A file on a shared drive can be saved by a colleague while it is open
// here; the lock the editor takes does not stop every program (on Linux and
// macOS it is advisory, and a tablet has none). A save that wrote over such
// a file would destroy what the other person saved. So every save that
// writes back to a document's own file sends this identity along, and the
// native side replaces the file only if it still matches (atomic_file.rs
// `write_checked`, DocumentPlugin.kt `SourceIdentity`).
//
// The identity is the file's length and three SHA-256 digests: of its first
// 1 KB, of its last 64 KB, and of 16 blocks of 4 KB spread evenly over what
// lies between (`probeBlocks`). That is cheap for a 1 GB set (about 130 KB is
// read, whatever the size) and does not depend on timestamps, which network
// drives round and document providers on a tablet often do not give. A PDF
// another program saved differs in length or near its end: an appended
// update adds bytes there, and a rewritten file has its cross-reference and
// trailer (with a new /ID) there. The spread blocks catch a rewrite in place
// that kept the length.
//
// Not caught: a rewrite of exactly the same length that leaves the first
// 1 KB, the last 64 KB and all 16 blocks as they were. A file of up to
// 132,096 bytes (both ends and 16 blocks) is compared whole.
//
// Digests, not the bytes themselves, so that the identity is a few short
// strings: it travels in request headers (no second copy of the file is made
// to carry it), and it is written into the crash-recovery file, so a document
// restored after a crash is still checked against the file as it was opened.
//
// The identity is recorded only from bytes that came from the disk or were
// written to it (open, the whole read of a file opened by range, a save). The
// cache of a document's bytes is not that: find and replace, and page edits
// in the browser build, put edited bytes there that no file holds yet.

export const HEAD_BYTES = 1024;
export const TAIL_BYTES = 65536;
export const PROBE_BLOCKS = 16;
export const PROBE_BLOCK_BYTES = 4096;

/** Start of the error a checked write refuses with (atomic_file.rs, DocumentPlugin.kt). */
export const CHANGED_ON_DISK = 'changed-on-disk';

/**
 * Where the blocks between the two ends lie in a file of `length` bytes:
 * [offset, size] pairs. The same on every platform (atomic_file.rs
 * `probe_blocks`, SourceIdentity.kt `probeBlocks`): nothing when the two ends
 * cover the file; the whole middle when it is at most 16 blocks long; else 16
 * blocks whose starts are spread evenly from the end of the first 1 KB to
 * one block before the last 64 KB.
 */
export function probeBlocks(length) {
  const middle = length - HEAD_BYTES - TAIL_BYTES;
  if (!(middle > 0)) return [];
  if (middle <= PROBE_BLOCKS * PROBE_BLOCK_BYTES) return [[HEAD_BYTES, middle]];
  const blocks = [];
  for (let i = 0; i < PROBE_BLOCKS; i++) {
    blocks.push([HEAD_BYTES + Math.floor((i * (middle - PROBE_BLOCK_BYTES)) / (PROBE_BLOCKS - 1)), PROBE_BLOCK_BYTES]);
  }
  return blocks;
}

// SHA-256 (FIPS 180-4), synchronous: the identity is recorded where the
// loader and the saver cannot wait, and only about 130 KB is ever hashed.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** The SHA-256 of the given byte arrays taken as one, as lower-case hex. */
export function sha256Hex(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const padded = new Uint8Array((((total + 8) >> 6) + 1) << 6);
  let at = 0;
  for (const part of parts) { padded.set(part, at); at += part.length; }
  padded[total] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(total / 0x20000000));
  view.setUint32(padded.length - 4, (total << 3) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return Array.from(h, (x) => x.toString(16).padStart(8, '0')).join('');
}

const DIGEST = /^[0-9a-f]{64}$/u;

/** Is `value` an identity as this module makes them (also one read back from a recovery file)? */
export function isIdentity(value) {
  return !!value && Number.isSafeInteger(value.length) && value.length >= 0
    && DIGEST.test(value.head) && DIGEST.test(value.tail) && DIGEST.test(value.probe);
}

/**
 * The identity of a file holding `bytes`: its length and the digests of its
 * first bytes, its last bytes and the blocks between. Nothing of `bytes` is
 * kept.
 * @param {Uint8Array} bytes
 * @returns {{ length: number, head: string, tail: string, probe: string }|null}
 */
export function identityOf(bytes) {
  if (!(bytes instanceof Uint8Array)) return null;
  const length = bytes.length;
  return {
    length,
    head: sha256Hex(bytes.subarray(0, Math.min(HEAD_BYTES, length))),
    tail: sha256Hex(bytes.subarray(Math.max(0, length - TAIL_BYTES))),
    probe: sha256Hex(...probeBlocks(length).map(([offset, size]) => bytes.subarray(offset, offset + size))),
  };
}

/**
 * The identity of a file of `length` bytes, reading only the parts it is made
 * of (about 130 KB, whatever the size) through `read(begin, end)`, which
 * resolves to bytes [begin, end). The same identity as identityOf() of the
 * whole file.
 * @param {number} length
 * @param {(begin: number, end: number) => Promise<Uint8Array>} read
 */
export async function identityFromReads(length, read) {
  if (!Number.isSafeInteger(length) || length < 0) return null;
  const part = async (begin, end) => {
    const bytes = end > begin ? await read(begin, end) : new Uint8Array(0);
    if (!(bytes instanceof Uint8Array) || bytes.length !== end - begin) throw new Error('short read');
    return bytes;
  };
  const head = await part(0, Math.min(HEAD_BYTES, length));
  const tail = await part(Math.max(0, length - TAIL_BYTES), length);
  const blocks = [];
  for (const [offset, size] of probeBlocks(length)) blocks.push(await part(offset, offset + size));
  return { length, head: sha256Hex(head), tail: sha256Hex(tail), probe: sha256Hex(...blocks) };
}

const identities = new Map();

/** The file at `path` holds `bytes` now: they were read from it, or written to it. */
export function rememberDiskIdentity(path, bytes) {
  if (typeof path !== 'string' || !path || path.startsWith('__memory__')) return;
  const identity = identityOf(bytes);
  if (identity) identities.set(path, identity);
}

/** What the file at `path` held when the editor last read or wrote it, or null when it did neither. */
export function diskIdentityOf(path) {
  return identities.get(path) ?? null;
}

/** The file is no longer a document's (closed), or is not known any more. */
export function forgetDiskIdentity(path) {
  identities.delete(path);
}

/** Every file's identity is forgotten (all documents were closed). */
export function forgetAllDiskIdentities() {
  identities.clear();
}

/**
 * The file at `path` is known to have held `identity` (from a recovery file:
 * the document as it was opened before a crash).
 */
export function seedDiskIdentity(path, identity) {
  if (typeof path !== 'string' || !path || !isIdentity(identity)) return false;
  identities.set(path, { length: identity.length, head: identity.head, tail: identity.tail, probe: identity.probe });
  return true;
}

/** The file was renamed or moved by the editor: its identity goes along. */
export function moveDiskIdentity(oldPath, newPath) {
  if (!oldPath || !newPath || oldPath === newPath) return;
  const identity = identities.get(oldPath);
  identities.delete(oldPath);
  if (identity) identities.set(newPath, identity);
}

/** Do `bytes` have this identity? (The comparison the native side makes, for the browser build and tests.) */
export function matchesIdentity(identity, bytes) {
  if (!isIdentity(identity) || !(bytes instanceof Uint8Array) || bytes.length !== identity.length) return false;
  const now = identityOf(bytes);
  return now.head === identity.head && now.tail === identity.tail && now.probe === identity.probe;
}

/**
 * A save was refused because the file is not the one the editor knows.
 * `how`: 'content' (it holds something else), 'missing' (moved, renamed or
 * deleted), 'not-a-file' (something else has its name), or 'unreadable' (a
 * large file read by range was written in place by another program: the
 * version this window opened can no longer be read, so there is nothing to
 * save from; file-range.js).
 */
export class ChangedOnDiskError extends Error {
  constructor(path, how = 'content') {
    super(`${CHANGED_ON_DISK}: ${how}`);
    this.name = 'ChangedOnDiskError';
    this.code = CHANGED_ON_DISK;
    this.path = path || null;
    this.how = HOWS.includes(how) ? how : 'content';
  }
}

const HOWS = ['content', 'missing', 'not-a-file', 'unreadable'];
// The native side's words, wherever they stand in the message (the tablet's
// plugin bridge may put its own words before them), but never as the tail of
// another code: a range source fails with "file-changed-on-disk: <path>".
const NATIVE_REFUSAL = /(?<![A-Za-z0-9-])changed-on-disk: ([a-z][a-z-]*)/u;

/** Is this the refusal of a checked write (as an error object, or in the native side's words)? */
export function isChangedOnDisk(error) {
  if (!error) return false;
  if (error.code === CHANGED_ON_DISK) return true;
  if (typeof error === 'object' && 'code' in error && error.code) return false;
  const message = String(error?.message ?? error);
  // The range source's failure names a path, which may read like anything.
  if (message.includes('file-changed-on-disk: ')) return false;
  return NATIVE_REFUSAL.test(message);
}

/** The refusal as a ChangedOnDiskError for `path`, whatever form it arrived in. */
export function asChangedOnDisk(error, path, how = null) {
  if (error instanceof ChangedOnDiskError) return error;
  return new ChangedOnDiskError(path, how || NATIVE_REFUSAL.exec(String(error?.message ?? error))?.[1]);
}
