// The acceptance harness's hook is installed in the main window's start, not
// in the print-queue window's.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

test('main.js installs the test hook on the main window path, before ocudraw:ready', () => {
  const src = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const hook = src.indexOf("import('./core/test-hooks.js')");
  const printQueue = src.indexOf("=== 'printqueue'");
  const printQueueEnd = src.indexOf('return;', printQueue);
  const ready = src.indexOf("new Event('ocudraw:ready')");
  assert.ok(hook > printQueueEnd, 'not inside the print-queue window branch');
  assert.ok(hook < ready, 'installed before the launch screen steps aside');
  assert.equal(src.split("import('./core/test-hooks.js')").length, 2, 'installed once');
});
