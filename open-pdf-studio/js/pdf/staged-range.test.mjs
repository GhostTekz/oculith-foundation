// A staged Android document read by range (staged-range.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { StagedRangeSource, stagedUrl, stagedCopyGone } from './staged-range.js';

const file = new Uint8Array(10 * 1024 * 1024).map((_, i) => i % 253);
const server = (asked) => async (url) => {
  const m = /range=(\d+)-(\d+)/.exec(url);
  const b = +m[1], e = +m[2] + 1;
  asked.push([b, e]);
  return { status: 206, arrayBuffer: async () => file.slice(b, e).buffer };
};

test('reads ask the staged copy for their range only', async () => {
  const asked = [];
  let ended = 0;
  const s = new StagedRangeSource({ path: 'content://x', file: 'read-1.pdf', size: file.length, end: async () => { ended++; }, fetchImpl: server(asked) });
  assert.equal(s.url, stagedUrl('read-1.pdf'));
  assert.deepEqual([...(await s.read(100, 110))], [...file.slice(100, 110)]);
  assert.deepEqual(asked, [[100, 110]]);
  const all = await s.readAll();
  assert.equal(all.length, file.length);
  assert.equal(all[file.length - 1], file[file.length - 1]);
  await s.close(); await s.close();
  assert.equal(ended, 1);
  await assert.rejects(s.read(0, 1));
});

test('adopted bytes are served from memory', async () => {
  const s = new StagedRangeSource({ path: 'p', file: 'read-2.pdf', size: 4, end: async () => {}, fetchImpl: () => assert.fail('fetched') });
  assert.equal(await s.adopt(new Uint8Array([1, 2, 3, 4])), true);
  assert.deepEqual([...(await s.read(1, 3))], [2, 3]);
});

// ── The staged copy gone from under an open document ───────────────────────

// A server whose file can be taken away and put back.
function fragile() {
  const state = { there: true, asked: [], staged: 0, gone: 404 };
  const fetchImpl = async (url) => {
    const m = /range=(\d+)-(\d+)/.exec(url);
    const b = +m[1], e = +m[2] + 1;
    state.asked.push([b, e, state.there]);
    if (!state.there) return { status: state.gone, arrayBuffer: async () => new ArrayBuffer(0) };
    return { status: 206, arrayBuffer: async () => file.slice(b, e).buffer };
  };
  return { state, fetchImpl };
}

test('a read of a copy that is gone stages the document again and reads once more', async () => {
  const { state, fetchImpl } = fragile();
  const s = new StagedRangeSource({
    path: 'content://x', file: 'read-3.pdf', size: file.length, end: async () => {}, fetchImpl,
    again: async () => { state.staged += 1; state.there = true; return { size: file.length, restaged: true }; },
  });
  state.there = false;
  assert.deepEqual([...(await s.read(5000, 5010))], [...file.slice(5000, 5010)]);
  assert.equal(state.staged, 1);
  assert.equal(s.restaged, 1);
  assert.deepEqual(state.asked.map((a) => a[2]), [false, true], 'one failed read, one retry');
  // The same name: the address the page's other readers hold still serves.
  assert.equal(s.url, stagedUrl('read-3.pdf'));
});

test('an older shell answers a missing copy with 416: staged again as well', async () => {
  const { state, fetchImpl } = fragile();
  state.gone = 416;
  state.there = false;
  const s = new StagedRangeSource({
    path: 'p', file: 'read-4.pdf', size: file.length, end: async () => {}, fetchImpl,
    again: async () => { state.there = true; return { size: file.length }; },
  });
  assert.equal((await s.read(0, 4)).length, 4);
});

test('many reads failing at once make one new copy', async () => {
  const { state, fetchImpl } = fragile();
  state.there = false;
  let release;
  const gate = new Promise((r) => { release = r; });
  const s = new StagedRangeSource({
    path: 'p', file: 'read-5.pdf', size: file.length, end: async () => {}, fetchImpl,
    again: async () => { state.staged += 1; await gate; state.there = true; return { size: file.length }; },
  });
  const reads = [s.read(0, 8), s.read(100, 108), s.read(200, 208)];
  await new Promise((r) => setTimeout(r, 5));
  release();
  const got = await Promise.all(reads);
  assert.deepEqual(got.map((g) => g.length), [8, 8, 8]);
  assert.equal(state.staged, 1);
});

test('a copy that cannot be made again fails the read as gone, tells once, and waits before the next try', async () => {
  const { state, fetchImpl } = fragile();
  state.there = false;
  let clock = 1000;
  const told = [];
  const s = new StagedRangeSource({
    path: 'p', file: 'read-6.pdf', size: file.length, end: async () => {}, fetchImpl, now: () => clock,
    again: async () => { state.staged += 1; throw new Error('not-enough-space-to-open 364 12'); },
    onLost: (e) => told.push(e.message),
  });
  await assert.rejects(s.read(0, 8), (e) => stagedCopyGone(e) && /could not be made again \(not-enough-space-to-open/u.test(e.message));
  // Reads that follow do not each start a copy.
  await assert.rejects(s.read(8, 16), stagedCopyGone);
  await assert.rejects(s.read(16, 24), stagedCopyGone);
  assert.equal(state.staged, 1);
  assert.equal(told.length, 1);
  // Later (room was made): tried again, and it works.
  clock += 11000;
  s._again = async () => { state.staged += 1; state.there = true; return { size: file.length }; };
  assert.equal((await s.read(0, 8)).length, 8);
  assert.equal(state.staged, 2);
  assert.equal(told.length, 1, 'told once');
});

test('a document that is another version now is not read from: gone', async () => {
  const { state, fetchImpl } = fragile();
  state.there = false;
  const s = new StagedRangeSource({
    path: 'p', file: 'read-7.pdf', size: file.length, end: async () => {}, fetchImpl,
    again: async () => { state.there = true; return { size: file.length + 512 }; },
  });
  await assert.rejects(s.read(0, 8), (e) => stagedCopyGone(e) && /not the \d+ that were opened/u.test(e.message));
});

test('a read that fails for another reason is not staged again', async () => {
  let staged = 0;
  const s = new StagedRangeSource({
    path: 'p', file: 'read-8.pdf', size: file.length, end: async () => {},
    fetchImpl: async () => ({ status: 500, arrayBuffer: async () => new ArrayBuffer(0) }),
    again: async () => { staged += 1; return { size: file.length }; },
  });
  await assert.rejects(s.read(0, 8), /HTTP 500/u);
  assert.equal(staged, 0);
});

test('without a way to stage again the read fails as before', async () => {
  const { state, fetchImpl } = fragile();
  state.there = false;
  const s = new StagedRangeSource({ path: 'p', file: 'read-9.pdf', size: file.length, end: async () => {}, fetchImpl });
  await assert.rejects(s.read(0, 8), /HTTP 404/u);
});
