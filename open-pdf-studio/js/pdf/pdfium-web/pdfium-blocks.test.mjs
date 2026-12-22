// PDFium's reads of a document by range come from cached blocks (pdfium-blocks.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { blockReader } from './pdfium-blocks.js';

const file = new Uint8Array(700 * 1024).map((_, i) => i % 251);

test('reads across block edges return the exact bytes, each block fetched once', () => {
  const asked = [];
  const read = blockReader('u', file.length, (url, b, e) => { asked.push([b, e]); return file.slice(b, e); });
  const got = read(256 * 1024 - 10, 40);
  assert.deepEqual([...got], [...file.slice(256 * 1024 - 10, 256 * 1024 + 30)]);
  read(256 * 1024 + 5, 10);
  assert.deepEqual(asked, [[0, 262144], [262144, 524288]]);
  const tail = read(file.length - 5, 5);
  assert.deepEqual([...tail], [...file.slice(file.length - 5)]);
});

test('a short block is an error, not a silent gap', () => {
  const read = blockReader('u', file.length, (url, b, e) => file.slice(b, b + 10));
  assert.throws(() => read(100, 50));
});

const BLOCK = 256 * 1024;
function staged(length) {
  const calls = [];
  const read = blockReader('u', length, (_, begin, end) => {
    calls.push([begin, end]);
    const bytes = new Uint8Array(end - begin);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (begin + i) % 251;
    return bytes;
  });
  return { calls, read };
}

test('a large scan read stays bounded, uses only missing blocks and fills the worker buffer directly', () => {
  const length = BLOCK * 39 + 317;
  const { calls, read } = staged(length);
  read(0, 512);
  read(14 * BLOCK, 1);
  const start = 171;
  const dest = new Uint8Array(length - start + 2).fill(233);
  const out = dest.subarray(1, dest.length - 1);
  assert.equal(read(start, length - start, out), out);
  assert.equal(dest[0], 233);
  assert.equal(dest.at(-1), 233);
  for (let i = 0; i < out.length; i++) if (out[i] !== (start + i) % 251) assert.fail('wrong scan byte at ' + i);
  assert.ok(calls.length <= 9);
  assert.ok(calls.every(([begin, end]) => end - begin <= BLOCK * 8));
  assert.equal(calls.reduce((total, [begin, end]) => total + end - begin, 0), length);
  const before = calls.length;
  read(BLOCK * 3 - 3, BLOCK * 28);
  assert.equal(calls.length, before);
});

test('batch reads respect the 16 MiB cache limit and keep recently used blocks', () => {
  const { calls, read } = staged(70 * BLOCK);
  read(0, 64 * BLOCK);
  read(0, 1);
  read(64 * BLOCK, 6 * BLOCK);
  const before = calls.length;
  read(0, 1);
  assert.equal(calls.length, before);
  read(BLOCK, 1);
  assert.equal(calls.length, before + 1);
});

test('a truncated batch populates no cache entries and cannot run beyond the destination', () => {
  let calls = 0;
  const read = blockReader('u', 8 * BLOCK, (_, begin, end) => new Uint8Array(end - begin - (++calls === 1 ? 1 : 0)));
  assert.throws(() => read(0, 3 * BLOCK), /short/);
  read(0, 1);
  assert.equal(calls, 2);
  assert.throws(() => read(0, 512, new Uint8Array(511)));
  assert.throws(() => read(8 * BLOCK - 1, 2));
  assert.throws(() => read(-1, 2));
});
