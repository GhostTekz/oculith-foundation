import test from 'node:test';
import assert from 'node:assert/strict';
import { forgetPageAnnotations, keepPageAnnotations, pageAnnotations } from './page-annotations.js';

const evict = (page) => {
  for (let i = 1; i < 24; i++) keepPageAnnotations({ _transport: page._transport, _pageIndex: i }, []);
};

test('a layer reread is shared and belongs to one page of one open file', async () => {
  let reads = 0;
  const full = [{ id: 'input', subtype: 'Widget' }];
  const original = [{ id: 'link', subtype: 'Link' }];
  const page = { _transport: {}, pageNumber: 1, getAnnotations: async () => full };
  const reader = async (p) => { reads++; assert.equal(p, page); return original; };
  keepPageAnnotations(page, original, reader);
  assert.equal(await pageAnnotations(page), original);
  assert.equal(reads, 0);
  evict(page);
  const request = pageAnnotations(page);
  assert.equal(pageAnnotations(page), request);
  assert.equal(await request, original);
  assert.equal(reads, 1);
  assert.equal(await pageAnnotations({ ...page, _transport: {} }), full);
  for (const target of [1, undefined]) {
    forgetPageAnnotations(page, target);
    assert.equal(await pageAnnotations(page), full);
    assert.equal(reads, 1);
    forgetPageAnnotations(page, target);
    keepPageAnnotations(page, original, reader);
  }
});

test('a lost or unsupported worker read falls back to PDF.js and a failure remains retryable', async () => {
  for (const read of [async () => null, async () => { throw new Error('worker closed'); }]) {
    let reads = 0;
    const page = { _transport: {}, pageNumber: 1, getAnnotations: async () => {
      if (!reads++) throw new Error('first read failed');
      return [{ id: 'retried' }];
    } };
    keepPageAnnotations(page, [], read);
    evict(page);
    await assert.rejects(pageAnnotations(page), /first read failed/);
    assert.deepEqual(await pageAnnotations(page), [{ id: 'retried' }]);
    assert.equal(reads, 2);
  }
});

test('a pending PDF.js answer takes precedence over a later worker list', async () => {
  const page = { _transport: {}, _pageIndex: 0, getAnnotations: async () => [{ id: 'full' }] };
  const first = pageAnnotations(page);
  keepPageAnnotations(page, [], async () => []);
  assert.equal(first, pageAnnotations(page));
  evict(page);
  assert.deepEqual(await pageAnnotations(page), [{ id: 'full' }]);
});
