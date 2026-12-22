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

test('an opening tablet set shares page headers with the markup reader only until the open finishes', async () => {
  const asked = [];
  const source = new StagedRangeSource({ path: 'p', file: 'read-1.pdf', size: file.length, fetchImpl: server(asked) });
  source.beginOpenReads();
  const size = source.openChunkSize;
  const first = await source.read(size, 2 * size);
  structuredClone(first, { transfer: [first.buffer] });
  assert.equal(first.byteLength, 0, 'the PDF worker took its answer');
  const header = await source.read(size + 42, size + 77);
  assert.deepEqual(header, file.slice(size + 42, size + 77));
  header.fill(0);
  assert.deepEqual(await source.read(size + 42, size + 77), file.slice(size + 42, size + 77));
  assert.deepEqual(asked, [[size, 2 * size]]);
  assert.deepEqual(await source.read(2 * size - 4, 2 * size + 4), file.slice(2 * size - 4, 2 * size + 4));
  assert.equal(asked.length, 2, 'partial overlap still reads the whole requested range');
  source.endOpenReads();
  await source.read(size, size + 4);
  assert.equal(asked.length, 3);
  await source.close();
});

test('staged header reuse has a fixed ceiling and does not survive a lost copy', async () => {
  let calls = 0;
  const source = new StagedRangeSource({
    path: 'p', file: 'read-1.pdf', size: 256 * 1024 * 1024,
    fetchImpl: async (url) => {
      const [, a, b] = /range=(\d+)-(\d+)/.exec(url);
      calls++;
      return { status: 206, arrayBuffer: async () => new ArrayBuffer(+b - +a + 1) };
    },
    again: async () => ({ size: 256 * 1024 * 1024 }),
  });
  source.beginOpenReads();
  const size = source.openChunkSize;
  const cap = 12 * 1024 * 1024;
  for (let at = 0; at <= cap; at += size) await source.read(at, at + size);
  const before = calls;
  await source.read(0, 10);
  assert.equal(calls, before);
  await source.read(cap, cap + 10);
  assert.equal(calls, before + 1, 'a header beyond the cap reads from the copy');
  await source.stageAgain();
  await source.read(0, 10);
  assert.equal(calls, before + 2, 'after restaging, no bytes from the old copy');
  await source.close();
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

test('closing a stage suppresses late retries and recovery notices', async () => {
  for (const step of ['read', 'restage', 'success']) {
    let started, reply;
    const waiting = new Promise((resolve) => { started = resolve; });
    const blocked = new Promise((resolve) => { reply = resolve; });
    let retries = 0, notices = 0, ends = 0;
    const source = new StagedRangeSource({
      path: 'content://provider/drawing.pdf', file: 'read-1.pdf', size: file.length,
      fetchImpl: async () => {
        if (step === 'read') { started(); await blocked; }
        return { status: 404 };
      },
      again: async () => {
        retries++;
        if (step !== 'read') { started(); await blocked; }
        if (step === 'success') return { size: file.length };
        throw new Error('no read under way');
      },
      end: async () => { ends++; },
      onLost: () => { notices++; },
    });
    const pending = source.read(0, 1024);
    await waiting;
    await source.close();
    reply();
    await assert.rejects(pending, /closed/);
    assert.equal(ends, 1);
    assert.equal(retries, step === 'read' ? 0 : 1);
    assert.equal(source.restaged, 0);
    assert.equal(notices, 0);
  }
});
