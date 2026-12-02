import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageTextContent } from './page-text-content.js';

// A PDF.js page whose text arrives in chunks, one per pull, until released.
function fakePage(chunks, { index = 0 } = {}) {
  const transport = {};
  const calls = { stream: 0, whole: 0, cancelled: 0 };
  const page = {
    _transport: transport,
    _pageIndex: index,
    streamTextContent() {
      calls.stream++;
      let next = 0;
      return new ReadableStream({
        async pull(controller) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (next >= chunks.length) { controller.close(); return; }
          controller.enqueue(chunks[next++]);
        },
        cancel() { calls.cancelled++; },
      });
    },
    async getTextContent() {
      calls.whole++;
      const textContent = { items: [], styles: Object.create(null), lang: null };
      for (const value of chunks) {
        textContent.lang ??= value.lang;
        Object.assign(textContent.styles, value.styles);
        textContent.items.push(...value.items);
      }
      return textContent;
    },
  };
  return { page, calls };
}

const CHUNKS = [
  { items: [{ str: 'A' }, { str: 'B' }], styles: { f1: { fontFamily: 'serif' } }, lang: 'en' },
  { items: [{ str: 'C' }], styles: { f2: { fontFamily: 'sans-serif' } }, lang: null },
];

test('a read with a signal gives what getTextContent gives', async () => {
  const { page } = fakePage(CHUNKS);
  const got = await pageTextContent(page, { signal: new AbortController().signal });
  const { page: other } = fakePage(CHUNKS);
  assert.deepEqual(got, await other.getTextContent());
});

test('the only reader that lets go cancels the PDF.js read', async () => {
  const { page, calls } = fakePage(CHUNKS);
  const controller = new AbortController();
  const read = pageTextContent(page, { signal: controller.signal });
  controller.abort();
  await assert.rejects(read, { name: 'AbortError' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(calls.cancelled, 1);
  // Forgotten: the next reader asks again and gets the whole text.
  const again = await pageTextContent(page);
  assert.deepEqual(again.items.map((i) => i.str), ['A', 'B', 'C']);
});

test('a reader without a signal keeps the read for both', async () => {
  const { page, calls } = fakePage(CHUNKS);
  const controller = new AbortController();
  const dropped = pageTextContent(page, { signal: controller.signal });
  const kept = pageTextContent(page);
  controller.abort();
  await assert.rejects(dropped, { name: 'AbortError' });
  assert.deepEqual((await kept).items.map((i) => i.str), ['A', 'B', 'C']);
  assert.equal(calls.cancelled, 0);
  assert.equal(calls.stream, 1);
});

test('two readers with signals: one letting go leaves the other its text', async () => {
  const { page, calls } = fakePage(CHUNKS);
  const first = new AbortController();
  const a = pageTextContent(page, { signal: first.signal });
  const b = pageTextContent(page, { signal: new AbortController().signal });
  first.abort();
  await assert.rejects(a, { name: 'AbortError' });
  assert.deepEqual((await b).items.map((i) => i.str), ['A', 'B', 'C']);
  assert.equal(calls.cancelled, 0);
});

test('a read without a signal is PDF.js getTextContent, asked once per page', async () => {
  const { page, calls } = fakePage(CHUNKS, { index: 3 });
  const [a, b] = await Promise.all([pageTextContent(page), pageTextContent(page)]);
  assert.equal(a, b);
  assert.equal(calls.whole, 1);
  assert.equal(calls.stream, 0);
});
