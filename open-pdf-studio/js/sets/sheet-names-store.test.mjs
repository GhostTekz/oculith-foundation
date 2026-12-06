// What the device remembers about a drawing's sheet names
// (sheet-names-store.js), and the key a drawing's file is known by
// (sheet-names-identity.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  setSheetNamesStorage, readSheetNamesRecord, writeSheetNamesRecord, removeSheetNamesRecord,
  SHEET_NAMES_STORAGE_KEY, SHEET_NAMES_LIMIT, SHEET_NAMES_MAX_CHARS,
} from './sheet-names-store.js';
import {
  identityWindows, fileIdentityKey, bytesSource, pageSizesCheck, SAMPLE_BYTES, SAMPLE_COUNT, TAIL_BYTES,
} from './sheet-names-identity.js';

function memory() {
  const data = new Map();
  return { getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)), data };
}
let tick = 0;
const fresh = () => { const s = memory(); tick = 0; setSheetNamesStorage(s, () => ++tick); return s; };
const names = (n = 3, tag = 'E') => ({ numbers: Array.from({ length: n }, (_, i) => `${tag}-${i + 1}`), titles: Array.from({ length: n }, (_, i) => `Title ${i + 1}`), base: 'b1' });

test('a record is kept under its key with its page count and page sizes check, and given back the same', () => {
  fresh();
  assert.equal(readSheetNamesRecord('k1'), null);
  assert.equal(writeSheetNamesRecord('k1', { pages: 3, check: 'c1', names: names() }), true);
  assert.deepEqual(readSheetNamesRecord('k1'), { pages: 3, check: 'c1', dismissed: false, names: names() });
  assert.equal(readSheetNamesRecord('k2'), null, 'another key: nothing');
  assert.equal(readSheetNamesRecord(null), null);
  // Refused: no key, no page count, names that do not fit the page count, names without their check.
  assert.equal(writeSheetNamesRecord('', { pages: 3, check: 'c', names: names() }), false);
  assert.equal(writeSheetNamesRecord('k3', { pages: 0, dismissed: true }), false);
  assert.equal(writeSheetNamesRecord('k3', { pages: 3, check: 'c', names: names(2) }), false);
  assert.equal(writeSheetNamesRecord('k3', { pages: 3, names: names() }), false);
  assert.equal(readSheetNamesRecord('k3'), null);
});

test('"Not now" and the names are kept together; a record with neither is removed', () => {
  const store = fresh();
  writeSheetNamesRecord('k1', { pages: 3, dismissed: true });
  assert.deepEqual(readSheetNamesRecord('k1'), { pages: 3, check: null, dismissed: true, names: null });
  writeSheetNamesRecord('k1', { pages: 3, check: 'c1', names: names(), dismissed: true });
  assert.equal(readSheetNamesRecord('k1').dismissed, true);
  writeSheetNamesRecord('k1', { pages: 3, dismissed: true });
  assert.deepEqual(readSheetNamesRecord('k1'), { pages: 3, check: null, dismissed: true, names: null });
  writeSheetNamesRecord('k1', { pages: 3 });
  assert.equal(Object.hasOwn(JSON.parse(store.data.get(SHEET_NAMES_STORAGE_KEY)), 'k1'), false);
  writeSheetNamesRecord('k2', { pages: 3, dismissed: true });
  assert.equal(removeSheetNamesRecord('k2'), true);
  assert.equal(readSheetNamesRecord('k2'), null);
  assert.equal(removeSheetNamesRecord('k2'), false);
});

test('damaged or foreign stored data gives no names', () => {
  const store = fresh();
  store.setItem(SHEET_NAMES_STORAGE_KEY, 'not json');
  assert.equal(readSheetNamesRecord('k'), null);
  store.setItem(SHEET_NAMES_STORAGE_KEY, JSON.stringify({ k: { pages: 3, check: 'c', names: { numbers: ['a', 'b'], titles: ['x', 'y', 'z'] } } }));
  assert.equal(readSheetNamesRecord('k').names, null, 'one text per page');
  store.setItem(SHEET_NAMES_STORAGE_KEY, JSON.stringify({ k: { pages: 3, check: 'c', names: { numbers: ['a', 2, 'c'], titles: ['x', 'y', 'z'] } } }));
  assert.equal(readSheetNamesRecord('k').names, null, 'only text');
  store.setItem(SHEET_NAMES_STORAGE_KEY, JSON.stringify([1, 2]));
  assert.equal(readSheetNamesRecord('k'), null);
});

test('a storage that refuses says so; a missing storage keeps nothing', () => {
  setSheetNamesStorage({ getItem: () => null, setItem: () => { throw new Error('quota'); } });
  assert.equal(writeSheetNamesRecord('k', { pages: 3, check: 'c', names: names() }), false);
  setSheetNamesStorage(null);
  assert.equal(writeSheetNamesRecord('k', { pages: 3, check: 'c', names: names() }), false);
  assert.equal(readSheetNamesRecord('k'), null);
});

test('the least recently used drawings go first, and the oldest names when the text grows too long', () => {
  const store = fresh();
  for (let i = 0; i < SHEET_NAMES_LIMIT + 5; i++) writeSheetNamesRecord(`doc${i}`, { pages: 3, dismissed: true });
  const all = JSON.parse(store.data.get(SHEET_NAMES_STORAGE_KEY));
  assert.equal(Object.keys(all).length, SHEET_NAMES_LIMIT);
  assert.equal(Object.hasOwn(all, 'doc0'), false);
  assert.equal(Object.hasOwn(all, `doc${SHEET_NAMES_LIMIT + 4}`), true);

  fresh();
  const big = (tag) => ({ numbers: Array.from({ length: 400 }, (_, i) => `${tag}-${i}`), titles: new Array(400).fill('T'.repeat(190)), base: 'b' });
  const count = Math.ceil(SHEET_NAMES_MAX_CHARS / 80_000) + 3;
  for (let i = 0; i < count; i++) writeSheetNamesRecord(`big${i}`, { pages: 400, check: 'c', names: big(`S${i}`), dismissed: true });
  assert.equal(readSheetNamesRecord('big0').names, null, 'the oldest names went');
  assert.equal(readSheetNamesRecord('big0').dismissed, true, 'its "Not now" stayed');
  assert.deepEqual(readSheetNamesRecord(`big${count - 1}`).names, big(`S${count - 1}`));
});

// ── The key of a file ───────────────────────────────────────────────────────

/** Deterministic bytes: `length` of noise from `seed`. */
function noise(length, seed) {
  const out = new Uint8Array(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) { x = (x * 1103515245 + 12345) >>> 0; out[i] = x >>> 24; }
  return out;
}

test('the key reads 16 windows of 1 KiB and the last 16 KiB, never the whole of a large file', async () => {
  const length = 5_000_000;
  const windows = identityWindows(length);
  assert.equal(windows.length, SAMPLE_COUNT + 1);
  assert.deepEqual(windows[0], [0, SAMPLE_BYTES], 'the head');
  assert.deepEqual(windows.at(-1), [length - TAIL_BYTES, length], 'the tail');
  assert.ok(windows.slice(0, -1).every(([a, b], i, all) => b - a === SAMPLE_BYTES && (i === 0 || a > all[i - 1][0])));
  assert.ok(windows[SAMPLE_COUNT - 1][1] <= length - TAIL_BYTES, 'the samples stop before the tail');
  const bytes = noise(length, 7);
  const reads = [];
  const source = { length, read: async (a, b) => { reads.push(b - a); return bytes.subarray(a, b); } };
  const key = await fileIdentityKey(source);
  assert.match(key, /^[0-9a-z]+-[0-9a-f]{40}$/);
  assert.equal(key.split('-')[0], length.toString(36));
  assert.equal(reads.length, 17);
  assert.equal(reads.reduce((s, n) => s + n, 0), SAMPLE_COUNT * SAMPLE_BYTES + TAIL_BYTES, '32 KiB read of 5 MB');
  assert.equal(await fileIdentityKey(bytesSource(bytes)), key, 'the same from memory');
  // A small file is hashed whole.
  assert.deepEqual(identityWindows(20_000), [[0, 20_000]]);
  assert.deepEqual(identityWindows(0), []);
  assert.equal(await fileIdentityKey({ length: 0, read: async () => new Uint8Array(0) }), null);
  assert.equal(await fileIdentityKey({ length: 100, read: async () => new Uint8Array(5) }), null, 'a short read gives no key');
});

test('two files with the same first 1024 bytes and the same length have different keys', async () => {
  const a = noise(300_000, 1);
  // The same head, another body.
  const b = noise(300_000, 2); b.set(a.subarray(0, 4096), 0);
  assert.deepEqual(Array.from(a.subarray(0, 1024)), Array.from(b.subarray(0, 1024)));
  assert.notEqual(await fileIdentityKey(bytesSource(a)), await fileIdentityKey(bytesSource(b)));
  // Only the end differs (another cross-reference table, an appended update).
  const c = a.slice(); c[c.length - 9000] ^= 1;
  assert.notEqual(await fileIdentityKey(bytesSource(a)), await fileIdentityKey(bytesSource(c)));
  // One more byte appended: another length, another key.
  const d = new Uint8Array(a.length + 1); d.set(a);
  assert.notEqual(await fileIdentityKey(bytesSource(a)), await fileIdentityKey(bytesSource(d)));
  // The same bytes: the same key, whatever the file is called.
  assert.equal(await fileIdentityKey(bytesSource(a.slice())), await fileIdentityKey(bytesSource(a)));
});

test('the page sizes check follows the size and rotation of every page', async () => {
  const pdf = (sizes) => ({ numPages: sizes.length, getPage: async (p) => ({ view: [0, 0, sizes[p - 1][0], sizes[p - 1][1]], rotate: sizes[p - 1][2] || 0 }) });
  const base = await pageSizesCheck(pdf([[1224, 792], [1224, 792], [612, 792]]));
  assert.equal(base, await pageSizesCheck(pdf([[1224, 792], [1224, 792], [612, 792]])));
  assert.notEqual(base, await pageSizesCheck(pdf([[1224, 792], [612, 792], [1224, 792]])), 'another page order');
  assert.notEqual(base, await pageSizesCheck(pdf([[1224, 792], [1224, 792], [612, 792, 90]])), 'a turned page');
  assert.notEqual(base, await pageSizesCheck(pdf([[1224, 792], [1224, 792]])), 'another page count');
  assert.notEqual(base, await pageSizesCheck(pdf([[1224, 792], [1224, 792.5], [612, 792]])), 'half a point');
  let pauses = 0;
  await pageSizesCheck(pdf(Array.from({ length: 40 }, () => [100, 100])), async () => { pauses++; });
  assert.equal(pauses, 2, 'it lets the page breathe every 16 pages');
});

test('two generated sets that share their first 1024 bytes, page count and PDF identifier have different keys', async () => {
  const { titleBlockSet } = await import('./title-block-read.testhulp.mjs');
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // The cover's notes (text that does not compress to under 1 KiB) come first in the file.
  let x = 5;
  const word = () => { x = (x * 1103515245 + 12345) >>> 0; return x.toString(36); };
  const notes = Array.from({ length: 260 }, word).join(' ');
  const sheets = (tag) => [{ number: 'G-001', title: 'COVER', body: notes }, { number: `${tag}-201`, title: 'PLAN LEVEL 2' }, { number: `${tag}-202`, title: 'PLAN LEVEL 3' }];
  const a = await titleBlockSet(sheets('E'));
  const b = await titleBlockSet(sheets('M'));
  assert.deepEqual(Array.from(a.subarray(0, 1024)), Array.from(b.subarray(0, 1024)), 'the same first 1024 bytes');
  const fingerprint = async (bytes) => {
    const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
    const doc = await task.promise;
    try { return [doc.fingerprints[0], doc.numPages]; } finally { await task.destroy(); }
  };
  assert.deepEqual(await fingerprint(a), await fingerprint(b), 'PDF.js cannot tell them apart: no /ID, the same head, the same page count');
  const [keyA, keyB] = [await fileIdentityKey(bytesSource(a)), await fileIdentityKey(bytesSource(b))];
  assert.notEqual(keyA, keyB);
  assert.equal(await fileIdentityKey(bytesSource(a.slice())), keyA);
});
