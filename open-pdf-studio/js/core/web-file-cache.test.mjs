import test from 'node:test';
import assert from 'node:assert/strict';
import { cacheWebFile, openFileDialog, readBinaryFile } from './platform.js';

function picked(name, bytes) {
  return {
    name, size: bytes.length, reads: 0,
    async arrayBuffer() { this.reads++; return Uint8Array.from(bytes).buffer; },
  };
}

function withPicker(t, files) {
  const previous = globalThis.document;
  t.after(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  globalThis.document = {
    body: { appendChild() {}, removeChild() {} },
    createElement() {
      const handlers = {};
      return {
        files, style: {},
        addEventListener(event, handler) { handlers[event] = handler; },
        click() { handlers.change(); },
      };
    },
  };
}

test('the browser picker retains files, reading only the selected drawing on open and again on reopen', async t => {
  const first = picked('floor.pdf', [1, 2, 3]);
  const second = picked('roof.pdf', [4, 5, 6]);
  withPicker(t, [first, second]);
  assert.deepEqual(await openFileDialog(['pdf'], { multiple: true }), [first.name, second.name]);
  assert.deepEqual([first.reads, second.reads], [0, 0]);
  const bytes = await readBinaryFile(first.name);
  assert.deepEqual([...bytes], [1, 2, 3]);
  structuredClone(bytes, { transfer: [bytes.buffer] });
  assert.deepEqual([...(await readBinaryFile(first.name))], [1, 2, 3]);
  assert.deepEqual([first.reads, second.reads], [2, 0]);
});

test('a new pick replaces the old file by name and size checks run before any read', async t => {
  const file = picked('sample.pdf', [1, 2]);
  withPicker(t, [file]);
  cacheWebFile(file.name, new Uint8Array([7]).buffer);
  await assert.rejects(openFileDialog(['pdf'], { maxBytes: 1 }), /exceeds/);
  assert.deepEqual([...(await readBinaryFile(file.name))], [7]);
  assert.equal(await openFileDialog(['pdf']), file.name);
  assert.equal(file.reads, 0);
  assert.deepEqual([...(await readBinaryFile(file.name))], [1, 2]);
  assert.equal(await readBinaryFile('unpicked.pdf'), null);
});
