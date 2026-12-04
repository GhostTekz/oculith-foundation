// The 16 KB page check reads llvm-readelf and zipalign output.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAlignments, relroEnd, zipEntries, PAGE } from './check-android-16k.mjs';

const READELF_4K = `
Program Headers:
  Type           Offset   VirtAddr           PhysAddr           FileSiz  MemSiz   Flg Align
  PHDR           0x000040 0x0000000000000040 0x0000000000000040 0x000268 0x000268 R   0x8
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x13af930 0x13af930 R   0x1000
  LOAD           0x13af940 0x00000000013b0940 0x00000000013b0940 0x18e1d50 0x18e1d50 R E 0x1000
  GNU_RELRO      0x2c91690 0x0000000002c93690 0x0000000002c93690 0x13ec88 0x13f970 R   0x1
`;
const READELF_16K = `
  LOAD           0x000000 0x0000000000000000 0x0000000000000000 0x13af930 0x13af930 R   0x4000
  LOAD           0x13b0000 0x00000000013b0000 0x00000000013b0000 0x18e1d50 0x18e1d50 R E 0x4000
  GNU_RELRO      0x2c94000 0x0000000002c94000 0x0000000002c94000 0x13c000 0x13c000 R   0x1
`;

test('LOAD alignments are read from the program headers', () => {
  assert.deepEqual(loadAlignments(READELF_4K), [0x1000, 0x1000]);
  assert.ok(loadAlignments(READELF_16K).every((a) => a >= PAGE));
  assert.deepEqual(loadAlignments('no headers'), []);
});

test('the end of GNU_RELRO must sit on a 16 KB boundary', () => {
  assert.notEqual(relroEnd(READELF_4K) % PAGE, 0);
  assert.equal(relroEnd(READELF_16K) % PAGE, 0);
  assert.equal(relroEnd('LOAD only'), null);
});

test('zipalign -v lines give each library and whether it is compressed', () => {
  const out = `Verifying alignment of app.apk (4)...
13320192 lib/arm64-v8a/libapp_lib.so (OK)
  2000 lib/x86_64/libother.so (BAD - 4)
61612070 assets/notices/LICENSE.md (OK - compressed)
Verification successful`;
  assert.deepEqual(zipEntries(out), [
    { path: 'lib/arm64-v8a/libapp_lib.so', ok: true, compressed: false },
    { path: 'lib/x86_64/libother.so', ok: false, compressed: false },
  ]);
});
