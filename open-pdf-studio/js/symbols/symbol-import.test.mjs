// Imported symbols (symbol-import.js): SVG elements, transforms and path
// commands become M/L/C/Q/Z paths; a bitmap is traced into outlines with
// holes; both are fitted into the design square, survive validation, and
// draw through the PDF recorder as vector operators.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const imp = await import('./symbol-import.js');
const { registerCountSymbol } = await import('./count-symbols.js');
const { buildCountSymbolAP } = await import('../pdf/saver/count-symbol-ap.js');

const SVG = `<?xml version="1.0"?>
<!-- a test symbol -->
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
  <defs><circle id="hidden" r="50"/></defs>
  <g transform="translate(10,10) scale(2)">
    <rect x="0" y="0" width="20" height="10" fill="none" stroke="#000" stroke-width="1"/>
    <circle cx="10" cy="25" r="5"/>
  </g>
  <path d="M10 80 h20 v10 a5 5 0 0 1 -10 0 z" style="fill:none;stroke:black;stroke-width:2"/>
  <line x1="0" y1="0" x2="5" y2="5" stroke="black"/>
  <text x="0" y="0">ignored</text>
</svg>`;

test('SVG shapes, group transforms and styles become paths', () => {
  const paths = imp.svgPaths(SVG);
  assert.equal(paths.length, 4, 'rect, circle, path, line (defs and text skipped)');
  const [rect, circle, path, line] = paths;
  assert.deepEqual(rect.ops[2], ['L', 50, 30], 'translate then scale');
  assert.equal(rect.fill, '');
  assert.equal(rect.stroke, 2, 'stroke width scales with the transform');
  assert.equal(circle.fill, 'nonzero', 'default fill is black');
  assert.ok(circle.ops.some((o) => o[0] === 'C'));
  assert.ok(path.ops.some((o) => o[0] === 'C'), 'the arc became Béziers');
  assert.equal(path.stroke, 2);
  assert.equal(line.fill, '', 'a line is never filled');
});

test('relative, smooth and quadratic path commands', () => {
  const ops = imp.parsePathData('m1 1 l2 0 s1 1 2 2 q1 1 2 0 t2 0 Z');
  assert.deepEqual(ops[0], ['M', 1, 1]);
  assert.deepEqual(ops[1], ['L', 3, 1]);
  assert.equal(ops[2][0], 'C');
  assert.deepEqual(ops[3], ['Q', 6, 4, 7, 3]);
  assert.deepEqual(ops[4], ['Q', 8, 2, 9, 3], 'T reflects the last control point');
  assert.deepEqual(ops.at(-1), ['Z']);
});

test('a broken or hostile SVG is refused cleanly', () => {
  assert.throws(() => imp.svgPaths('<html></html>'), /not an SVG/);
  assert.throws(() => imp.parseXml('<svg><g></svg>'), /nesting/);
  assert.throws(() => imp.fitPaths([]), /nothing to draw/);
});

test('a traced ring gives an outer loop and a hole, filled even-odd', () => {
  const W = 7; const H = 7;
  const ink = (x, y) => (x >= 1 && x <= 5 && y >= 1 && y <= 5) && !(x === 3 && y === 3);
  const traced = imp.traceInk(W, H, ink);
  assert.equal(traced.length, 1, 'one path, so the inner loop is a hole');
  assert.equal(traced[0].fill, 'evenodd');
  const moves = traced[0].ops.filter((o) => o[0] === 'M').length;
  assert.equal(moves, 2, 'outer loop and hole');
  assert.equal(traced[0].ops.length, 10, 'each square keeps only its 4 corners: M, 3 L, Z');
});

test('RGBA ink: dark opaque pixels; transparent counts as paper', () => {
  const data = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 250, 250, 250, 255]);
  const ink = imp.inkOfRgba(data, 3);
  assert.deepEqual([ink(0, 0), ink(1, 0), ink(2, 0)], [true, false, false]);
});

test('a negative signed XOR still gives an alphanumeric suffix and preserves stored IDs', (t) => {
  t.mock.method(Date, 'now', () => 1797520639000);
  const paths = imp.svgPaths(SVG);
  const def = imp.makeSymbolDef('My Box.svg', paths);
  assert.match(def.id, /^user\.my-box-[a-z0-9]+$/);
  assert.ok(imp.validSymbolDef(def));
  const existing = 'user.my-box--smthe';
  assert.equal(imp.makeSymbolDef('My Box.svg', paths, { id: existing }).id, existing);
  assert.ok(imp.validSymbolDef({ ...def, id: existing }));
});

test('fitted into the design square, validated, and drawn as vectors in the PDF', () => {
  const def = imp.makeSymbolDef('My Box.svg', imp.svgPaths(SVG));
  assert.match(def.id, /^user\.my-box-[a-z0-9]+$/);
  assert.equal(def.name, 'My Box');
  const all = def.paths.flatMap((p) => p.ops.flatMap((o) => o.slice(1)));
  assert.ok(Math.max(...all.map(Math.abs)) <= 11.01);
  assert.ok(imp.validSymbolDef(JSON.parse(JSON.stringify(def))));
  assert.equal(imp.validSymbolDef({ ...def, id: 'count.circle' }), null);
  assert.equal(imp.validSymbolDef({ ...def, paths: [{ ops: [['M', 1e9, 0]], fill: '', stroke: 1 }] }), null);
  registerCountSymbol({ id: def.id, label: def.name, labelEn: def.name, draw: imp.drawSymbolDef(def) });
  const ap = buildCountSymbolAP({ type: 'count', markerStyle: 'symbol', symbolId: def.id, symbolSize: 30, x: 50, y: 50, color: '#1d4ed8', showNumber: false }, (x, y) => ({ x, y: 200 - y }));
  assert.ok(ap, 'a vector appearance');
});
