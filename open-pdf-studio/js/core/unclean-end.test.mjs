// After the page's process died the session comes back; otherwise not (unclean-end.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { rendererWasGone } from './unclean-end.js';

test('the shell says the page died: restore', async () => {
  assert.equal(await rendererWasGone(async (op) => (op === 'takeRendererGone' ? { gone: true } : null)), true);
});

test('no mark, or no shell: start empty', async () => {
  assert.equal(await rendererWasGone(async () => ({ gone: false })), false);
  assert.equal(await rendererWasGone(async () => { throw new Error('no plugin'); }), false);
});
