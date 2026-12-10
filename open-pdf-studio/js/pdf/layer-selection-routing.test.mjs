// A sheet with hidden PDF layers is routed by its weight, as the same sheet
// with its default layers is: an extreme sheet stays on one worker, so the
// pool builds one selected-layer copy instead of one per worker. Drives the
// real invokeTileRegion with a stubbed native bridge.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);

const calls = [];
let contentBytes = 0;
globalThis.window = {
  location: { search: '' },
  __TAURI__: {
    os: { type: () => 'linux' },
    core: {
      invoke: async (cmd, args) => {
        calls.push({ cmd, args });
        if (cmd === 'page_content_size') return contentBytes;
        if (cmd === 'render_pdf_page_region') return new Uint8Array(8);
        throw new Error(`unexpected ${cmd}`);
      },
    },
  },
};

const { invokeTileRegion } = await import('./progressive-render.js');
const HIDDEN = [{ objectNumber: 6, generation: 0, visible: false }];
let n = 0;

async function regionRequest(bytes, ocgVisibility) {
  contentBytes = bytes;
  calls.length = 0;
  // A new path per case: content sizes are cached per file and page.
  await invokeTileRegion({ path: `/drawings/sheet-${++n}.pdf`, pageIndex: 0, scale: 0.2, rotation: 0,
    ocgVisibility, annotAppearance: null, x: 0, y: 0, width: 256, height: 256 });
  const regions = calls.filter((c) => c.cmd === 'render_pdf_page_region');
  assert.equal(regions.length, 1);
  assert.ok(!calls.some((c) => c.cmd === 'render_tile_scene_region'), 'a layer selection never takes the scene engine');
  return regions[0].args;
}

test('an extreme sheet with a hidden layer stays on one worker', async () => {
  const args = await regionRequest(12_000_000, HIDDEN);
  assert.equal(args.spread, false);
  assert.deepEqual(args.ocgVisibility, HIDDEN);
});

test('a moderate sheet with a hidden layer still spreads over the pool', async () => {
  const args = await regionRequest(3_000_000, HIDDEN);
  assert.equal(args.spread, true);
  assert.deepEqual(args.ocgVisibility, HIDDEN);
});
