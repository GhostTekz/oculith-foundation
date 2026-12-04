// A staged Android document read by range (staged-range.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { StagedRangeSource, stagedUrl } from './staged-range.js';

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
