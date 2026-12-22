import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { documentClosed } from '../core/document-lifecycle.js';
import { noteActivity } from './pdfjs-idle-cleanup.js';

function drawing() {
  const calls = [];
  const doc = { pdfDoc: { cleanup: () => calls.push('cleanup') } };
  return { doc, calls };
}

test('closing the last owner cancels the idle job and a late page read cannot restart it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const start = t.mock.method(globalThis, 'setTimeout');
  const stop = t.mock.method(globalThis, 'clearTimeout');
  const a = drawing(), b = drawing();
  noteActivity(a.doc);
  const handle = start.mock.calls.at(-1).result;
  noteActivity(b.doc);
  documentClosed(a.doc, [b.doc]);
  assert.equal(stop.mock.calls.at(-1).arguments[0], handle, 'release the callback immediately');
  noteActivity(a.doc); // A text layer finished after the close.
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, ['cleanup']);
});

test('another tab sharing the PDF keeps the original deadline when the first closes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { doc, calls } = drawing();
  const sibling = { pdfDoc: doc.pdfDoc };
  noteActivity(doc);
  t.mock.timers.tick(4000);
  documentClosed(doc, [sibling]);
  doc.pdfDoc = null;
  t.mock.timers.tick(5999);
  await flush();
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(calls, ['cleanup']);
});

test('a refused cleanup retries while open but never rearms after close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let calls = 0, refuse;
  const doc = { pdfDoc: { cleanup: () => {
    calls++;
    return new Promise((_, reject) => { refuse = reject; });
  } } };
  noteActivity(doc);
  t.mock.timers.tick(10_000);
  await flush();
  refuse(new Error('still rendering'));
  await flush();
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(calls, 2);
  documentClosed(doc);
  refuse(new Error('closed'));
  await flush();
  t.mock.timers.tick(10_000);
  await flush();
  assert.equal(calls, 2);
});

test('idle cleanup waits for the last reader of a decoded page', async t => {
  const { holdPage } = await import('./page-holds.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { doc, calls } = drawing();
  const release = holdPage(doc.pdfDoc, 2);
  noteActivity(doc);
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(calls, []);
  release();
  t.mock.timers.tick(10_000);
  await flush();
  assert.deepEqual(calls, ['cleanup']);
});
