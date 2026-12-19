import assert from 'node:assert/strict';
import test from 'node:test';
import { writeBinaryFileAtomic, mobileDocumentAppend } from './platform.js';

test('desktop sends binary bytes and an encoded destination to the atomic writer', async () => {
  const calls = [];
  globalThis.window = { __TAURI__: { core: { invoke: async (...args) => calls.push(args) } } };
  const bytes = new Uint8Array([0, 128, 255]);
  await writeBinaryFileAtomic('/tmp/één #1.pdf', bytes);
  assert.deepEqual(calls, [['write_file_atomic', bytes, { headers: { 'x-opds-path': encodeURIComponent('/tmp/één #1.pdf') } }]]);
});

test('native failure never falls back to overwriting the original', async () => {
  let directWrites = 0;
  globalThis.window = { __TAURI__: {
    core: { invoke: async () => { throw new Error('disk full'); } },
    fs: { writeFile: async () => { directWrites++; } },
  } };
  await assert.rejects(writeBinaryFileAtomic('file.pdf', new Uint8Array([1])), /disk full/);
  assert.equal(directWrites, 0);
});

test('Android sends JSON bytes through the same atomic command', async () => {
  let payload;
  globalThis.window = { __TAURI__: {
    os: { type: () => 'android' }, core: { invoke: async (_command, data) => { payload = data; } },
  } };
  await writeBinaryFileAtomic('/data/file.pdf', new Uint8Array([1, 255]));
  assert.deepEqual(payload, { data: [1, 255] });
});

// ── A save over the document's own file (pdf/disk-identity.js) ──────────────

const EXPECT = { length: 70000, head: 'a'.repeat(64), tail: 'b'.repeat(64), probe: 'c'.repeat(64) };

test('a checked write sends the expectation in headers; the body is the very array it was given, not a copy', async () => {
  const calls = [];
  globalThis.window = { __TAURI__: { core: { invoke: async (...args) => calls.push(args) } } };
  const bytes = new Uint8Array([1, 2]);
  await writeBinaryFileAtomic('/set/a.pdf', bytes, { expect: EXPECT });
  assert.deepEqual(calls, [['write_file_atomic', bytes, { headers: {
    'x-opds-path': encodeURIComponent('/set/a.pdf'),
    'x-opds-expected-len': '70000',
    'x-opds-expected-head': EXPECT.head, 'x-opds-expected-tail': EXPECT.tail, 'x-opds-expected-probe': EXPECT.probe,
  } }]]);
  assert.equal(calls[0][1], bytes, 'no second copy of the file is made to carry the check');
});

test('a refused checked write is not retried without the check', async () => {
  let calls = 0;
  globalThis.window = { __TAURI__: {
    core: { invoke: async () => { calls++; throw new Error('changed-on-disk: content'); } },
    fs: { writeFile: async () => { calls += 100; } },
  } };
  await assert.rejects(writeBinaryFileAtomic('/set/a.pdf', new Uint8Array([2]), { expect: EXPECT }), /changed-on-disk: content/);
  assert.equal(calls, 1);
});

/** The document plugin of a tablet: every operation it was asked for. */
function tablet(answer = () => ({})) {
  const ops = [];
  globalThis.window = { __TAURI__: {
    os: { type: () => 'android' },
    core: { invoke: async (command, payload) => {
      assert.equal(command, 'mobile_document_op');
      ops.push([payload.op, payload.args]);
      return answer(payload.op, payload.args) ?? {};
    } },
  } };
  return ops;
}

test('a tablet save over the opened document tells the plugin what the document held', async () => {
  const ops = tablet((op) => (op === 'writeBegin' ? { token: 'w1', chunk: 4 } : {}));
  await writeBinaryFileAtomic('content://provider/document/7', new Uint8Array([1, 2, 3, 4, 5]), { expect: EXPECT });
  assert.deepEqual(ops.map((o) => o[0]), ['writeBegin', 'writeChunk', 'writeChunk', 'writeCommit']);
  assert.deepEqual(ops.at(-1)[1], { token: 'w1', size: 5, expectSize: 70000, expectHead: EXPECT.head, expectTail: EXPECT.tail, expectProbe: EXPECT.probe });
  // A new document (Save As, an export) has nothing to compare with.
  ops.length = 0;
  await writeBinaryFileAtomic('content://provider/document/8', new Uint8Array([1]));
  assert.deepEqual(ops.at(-1), ['writeCommit', { token: 'w1', size: 1 }]);
});

test('a tablet save by range passes the user\'s choice to overwrite, and only then', async () => {
  const answer = (op) => (op === 'appendBegin' ? { token: 'a1', chunk: 8 } : op === 'appendCommit' ? { file: 'read-2.pdf', size: 12, token: 'r2' } : {});
  const check = { base: 10, startxref: 5, pages: 1, objects: 2, freed: 0 };
  let ops = tablet(answer);
  await mobileDocumentAppend('content://provider/document/7', 'r1', new Uint8Array([1, 2]), check);
  assert.deepEqual(ops.at(-1), ['appendCommit', { token: 'a1', size: 12, base: 10, startxref: 5, pages: 1, objects: 2, freed: 0 }]);
  ops = tablet(answer);
  await mobileDocumentAppend('content://provider/document/7', 'r1', new Uint8Array([1, 2]), check, { overwrite: true });
  assert.equal(ops.at(-1)[1].overwrite, true);
});
