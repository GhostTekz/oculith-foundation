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
