import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { createCanvas } from '@napi-rs/canvas';

register('../core/app-test-hooks.mjs', import.meta.url, { data: {
  real: ['/js/annotations/rendering.js'],
  stubs: ['/js/tools/tool-dispatcher.js', '/js/solid/data/nen1414Library.js', '/js/solid/stores/symbolStore.js'],
} });
register('../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { drawAnnotation } = await import('./rendering.js');

for (const type of ['box', 'circle']) {
  test(type + ' skips empty fills and paints a real color once', () => {
    for (const fillColor of [undefined, null, 'none', 'transparent', '#ff0000']) {
      const ctx = createCanvas(60, 60).getContext('2d');
      const fill = ctx.fill.bind(ctx);
      let calls = 0;
      ctx.fill = (...args) => { calls++; fill(...args); };
      drawAnnotation(ctx, {
        type, page: 1, x: 10, y: 10, width: 40, height: 40,
        fillColor, strokeColor: '#000000', lineWidth: 3, _ignoreViewFilters: true,
      });
      const filled = fillColor === '#ff0000';
      assert.equal(calls, filled ? 1 : 0, String(fillColor));
      assert.deepEqual([...ctx.getImageData(30, 30, 1, 1).data], filled ? [255, 0, 0, 255] : [0, 0, 0, 0]);
      assert.equal(ctx.getImageData(30, 10, 1, 1).data[3], 255, 'the outline remains visible');
    }
  });
}
