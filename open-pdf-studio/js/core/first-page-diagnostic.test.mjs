import assert from 'node:assert/strict';
import test from 'node:test';
import { noteFirstPageShown, resetFirstPageShownForTests } from './first-page-diagnostic.js';

test('the first drawn page is noted once per run, with its kind and nothing about the document', () => {
  resetFirstPageShownForTests();
  const calls = [];
  const invoke = (command, args) => { calls.push([command, args]); return Promise.resolve(); };
  assert.equal(noteFirstPageShown('raster', invoke), true);
  assert.equal(noteFirstPageShown('vector', invoke), false);
  assert.equal(noteFirstPageShown('raster', invoke), false);
  assert.deepEqual(calls, [['startup_diagnostic', { phase: 'document-page-shown', detail: 'raster' }]]);
});

test('noting a page never throws, without Tauri or with a failing command', async () => {
  resetFirstPageShownForTests();
  assert.equal(noteFirstPageShown('vector', undefined), true);
  resetFirstPageShownForTests();
  assert.equal(noteFirstPageShown('vector', () => { throw new Error('no'); }), true);
  resetFirstPageShownForTests();
  assert.equal(noteFirstPageShown('vector', () => Promise.reject(new Error('no'))), true);
  await new Promise((resolve) => setTimeout(resolve, 0));
});
