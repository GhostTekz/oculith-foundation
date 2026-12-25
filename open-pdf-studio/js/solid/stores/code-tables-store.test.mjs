// The company's code tables read from a picked file: on a computer by path,
// on a tablet from the document the system picker names (a content:// address,
// which has no size to ask for before it is read).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { TEST_PACK } from '../../annotations/code-tables.testhulp.mjs';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { rememberDocumentName } = await import('../../core/document-name.js');
const { MAX_PACK_BYTES } = await import('../../annotations/code-tables.js');
const { readCodeTables } = await import('./codeTablesStore.js');

const file = new TextEncoder().encode(JSON.stringify(TEST_PACK));
const URI = 'content://documents/document/42';

/** The native side: files by path with their size, or one document handed over in chunks. */
function native(bytes) {
  const asked = [];
  window.__TAURI__ = {
    fs: {
      stat: async (path) => {
        asked.push(path);
        if (path.startsWith('content://')) throw new Error('not a path');
        return { size: bytes.length };
      },
      readFile: async () => bytes,
    },
    core: {
      invoke: async (cmd, { op, args }) => {
        if (op === 'readBegin') return { token: 't', size: bytes.length };
        if (op === 'readChunk') return { data: Buffer.from(bytes.subarray(args.offset, args.offset + args.length)).toString('base64') };
        return {};
      },
    },
  };
  return asked;
}

test('a file on a computer is checked by its path', async () => {
  native(file);
  const r = await readCodeTables('C:\\codes\\tables.json');
  assert.equal(r.name, 'tables.json');
  assert.deepEqual(r.pack, TEST_PACK);
});

test('a file picked on a tablet loads, under the name the picker gave', async () => {
  const asked = native(file);
  rememberDocumentName(URI, 'tables.json');
  const r = await readCodeTables(URI);
  assert.deepEqual(asked, []);
  assert.equal(r.name, 'tables.json');
  assert.deepEqual(r.pack, TEST_PACK);
});

test('a file that is too large is refused on both', async () => {
  const big = new Uint8Array(MAX_PACK_BYTES + 1).fill(32);
  for (const path of ['C:\\codes\\tables.json', URI]) {
    native(big);
    const r = await readCodeTables(path);
    assert.equal(r.pack, undefined);
    assert.match(r.errors[0], /larger than 2 MB/);
  }
});
