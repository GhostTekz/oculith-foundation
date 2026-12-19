import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { markupArcGrips, markupArcBounds, calculateArcFrom3Points, onArc } from './markup-arc.js';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { getAnnotationHandles } = await import('./handles.js');
const { applyResize, applyMoveGeneric } = await import('./transforms.js');

const arc = { type: 'arc', ...calculateArcFrom3Points({ x: 20, y: 5 }, { x: 10, y: 15 }, { x: 0, y: 5 }) };

test('a circular markup has two endpoints and a bend, with no handle on the invisible half', () => {
  assert.equal(getAnnotationHandles(arc, 2).length, 3);
  assert.ok(onArc(arc, 10, 15, 1));
  assert.ok(!onArc(arc, 10, -5, 1));
  assert.deepEqual(markupArcBounds(arc), { x: 0, y: 5, width: 20, height: 10 });
  for (const i of [0, 1, 2]) {
    const copy = { ...arc };
    applyResize(copy, 'polyline_node_' + i, 1, 3, arc);
    for (const [k, p] of markupArcGrips(arc).entries()) {
      const x = p.x + Number(k === i), y = p.y + 3 * Number(k === i);
      assert.ok(Math.abs(Math.hypot(copy.centerX - x, copy.centerY - y) - copy.radius) < 1e-7);
    }
  }
  const flat = { ...arc };
  applyResize(flat, 'polyline_node_1', 0, -10, arc);
  assert.deepEqual(markupArcGrips(flat), markupArcGrips(arc));
});

test('wrapped arc and ellipse translate with the same visible centre offset', () => {
  const c = { ...arc, startAngle: -Math.PI/2, endAngle: Math.PI/2 };
  const ellipse = { type: 'circle', x: 0, y: 2, width: 20, height: 10 };
  assert.equal(getAnnotationHandles(ellipse).length >= 8, true);
  for (const a of [c, ellipse]) applyMoveGeneric(a, -25, 45);
  assert.deepEqual(Object.values(markupArcBounds(c)).map(Math.round), [-15, 40, 10, 20]);
  assert.deepEqual([ellipse.x, ellipse.y], [-25, 47]);
});
