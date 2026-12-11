// Measure Area and Filled Area between rings (outer closed, no hole point placed yet): every
// pointer move must leave the outer preview (Measure Area: with its value) AND the hover snap
// marker on screen. The hover marker's
// own redraw used to come after the preview, wiping it whenever the snap state changed; when it
// did not change, the marker was the thing missing.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync, existsSync } from 'node:fs';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { DEFAULT_PREFERENCES } = await import('../core/constants.js');
const measurement = await import('../annotations/measurement.js');
const { measureReadout, clearMeasureReadout } = await import('./measure-readout.js');

function resolveSpec(spec, from) {
  const target = new URL(spec, from);
  if (!existsSync(target) && spec.endsWith('.js')) return new URL(spec.replace(/\.js$/, '.ts'), from).href;
  return target.href;
}
// `stubs`: import specifier -> source that replaces the import (modules that pull in the whole UI).
async function loadTool(rel, stubs = {}) {
  const url = new URL(rel, import.meta.url);
  const all = { '../tool-context.js': 'const applyToolTransform = () => {};', ...stubs };
  const src = readFileSync(url, 'utf8')
    .replace(/^import\s[\s\S]*?from\s+'([^']+)';[ \t]*\r?$/gm, (whole, spec) => (spec in all
      ? all[spec]
      : whole.replace(`'${spec}'`, `'${resolveSpec(spec, url)}'`)));
  return import('data:text/javascript;base64,' + Buffer.from(src, 'utf8').toString('base64'));
}
const { measureAreaTool } = await loadTool('./tools/measurement-tool.js');
const { filledAreaTool } = await loadTool('./tools/filled-area-tool.js', {
  '../tool-dispatcher.js': 'const handlePointerMove = () => {};',
  '../../annotations/rendering.js': 'const redrawAnnotations = () => {}; const redrawContinuous = () => {};',
  '../../pdf/pdf-viewport.js': 'const viewport = {};',
});

const canvasCtx = new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => ({ width: 0 })), set: (t, k, v) => { t[k] = v; return true; } });
let ops = [];
function ctxAt(x, y, snap) {
  return {
    x, y, state, canvasCtx, scale: 1,
    snap: () => snap,
    redraw() { ops.push('redraw'); },
    drawSnapIndicator() { ops.push('marker'); },
    drawCentroidLabel(_c, _p, text) { ops.push(`label:${text}`); },
    drawMeasureAreaShape() { ops.push('shape'); },
    drawMeasurePerimeterShape() {}, drawDimension() {},
    calculateArea: measurement.calculateArea,
    calculatePerimeter: measurement.calculatePerimeter,
    formatMeasurement: measurement.formatMeasurement,
    snapDistanceTo10: measurement.snapDistanceTo10,
  };
}
const move = { button: 0, shiftKey: false, ctrlKey: false };

function betweenRings() {
  state.preferences = { ...DEFAULT_PREFERENCES, measureScale: null, measureRounding: 'none' };
  state.documents = [{ id: `hi-${Math.random()}`, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    measureScale: { pixelsPerUnit: 18, unit: 'ft' } }];
  state.activeDocumentIndex = 0;
  state.measurePhase = 'holes';
  state.measureOuterPoints = [{ x: 0, y: 0 }, { x: 216, y: 0 }, { x: 216, y: 180 }, { x: 0, y: 180 }];
  state.measureHoles = [];
  state.measurePoints = [];
  clearMeasureReadout();
}
// What is on the canvas after a move: everything drawn after the last full redraw.
const onScreen = () => ops.slice(ops.lastIndexOf('redraw') + 1);
const corner = { snapped: true, type: 'endpoint', x: 72, y: 63 };

test('leaving a snap point between rings keeps the outer preview and its value', () => {
  betweenRings();
  state.lastSnapResult = { snapped: true, type: 'endpoint', x: 0, y: 0 }; // the click that closed the outer ring
  ops = [];
  measureAreaTool.onPointerMove(ctxAt(30, 30, { snapped: false }), move);
  const shown = onScreen();
  assert.ok(shown.includes('shape'), `preview shape on screen (ops: ${ops.join(',')})`);
  assert.ok(shown.some((o) => o.startsWith('label:120')), `120 ft² label on screen (ops: ${ops.join(',')})`);
});

test('arriving on a hole corner shows the snap marker and the preview together', () => {
  betweenRings();
  state.lastSnapResult = null;
  ops = [];
  measureAreaTool.onPointerMove(ctxAt(72, 63, corner), move);
  const shown = onScreen();
  assert.ok(shown.includes('marker'), `marker on screen (ops: ${ops.join(',')})`);
  assert.ok(shown.includes('shape'), `preview shape on screen (ops: ${ops.join(',')})`);
});

test('staying on the same hole corner keeps the snap marker', () => {
  betweenRings();
  state.lastSnapResult = { ...corner };
  ops = [];
  measureAreaTool.onPointerMove(ctxAt(72.5, 63, { ...corner }), move);
  const shown = onScreen();
  assert.ok(shown.includes('marker'), `marker on screen (ops: ${ops.join(',')})`);
  assert.ok(shown.includes('shape'), `preview shape on screen (ops: ${ops.join(',')})`);
});

test('between rings the status bar shows the net area so far', () => {
  betweenRings();
  state.lastSnapResult = null;
  ops = [];
  measureAreaTool.onPointerMove(ctxAt(30, 30, { snapped: false }), move);
  const r = measureReadout();
  assert.equal(r?.kind, 'area', 'an area readout');
  assert.ok(Math.abs(r.value - 120) < 1e-9, `120 ft² (got ${r?.value})`);
});

test('with a hole closed the status bar and the label show the net area', () => {
  betweenRings();
  state.measureHoles = [[{ x: 72, y: 63 }, { x: 144, y: 63 }, { x: 144, y: 117 }, { x: 72, y: 117 }]];
  state.lastSnapResult = null;
  ops = [];
  measureAreaTool.onPointerMove(ctxAt(30, 30, { snapped: false }), move);
  const r = measureReadout();
  assert.equal(r?.kind, 'area', 'an area readout');
  assert.ok(Math.abs(r.value - 108) < 1e-9, `120 - 12 = 108 ft² (got ${r?.value})`);
  assert.ok(onScreen().some((o) => o.startsWith('label:108')), `108 ft² label on screen (ops: ${ops.join(',')})`);
});

// Filled Area: the same rings, its own state. It shows no status-bar value.
function filledBetweenRings() {
  state.preferences = { ...DEFAULT_PREFERENCES };
  state.documents = [{ id: `fa-${Math.random()}`, currentPage: 1, scale: 1, viewMode: 'single', annotations: [] }];
  state.activeDocumentIndex = 0;
  state.filledAreaPhase = 'holes';
  state.filledAreaOuterPoints = [{ x: 0, y: 0 }, { x: 216, y: 0 }, { x: 216, y: 180 }, { x: 0, y: 180 }];
  state.filledAreaHoles = [];
  state.filledAreaPoints = [];
  clearMeasureReadout();
}

test('Filled Area: leaving a snap point between rings keeps the preview', () => {
  filledBetweenRings();
  state.lastSnapResult = { snapped: true, type: 'endpoint', x: 0, y: 0 };
  ops = [];
  filledAreaTool.onPointerMove(ctxAt(30, 30, { snapped: false }), move);
  assert.ok(onScreen().includes('shape'), `preview shape on screen (ops: ${ops.join(',')})`);
});

test('Filled Area: arriving on and staying on a hole corner shows marker and preview', () => {
  filledBetweenRings();
  state.lastSnapResult = null;
  ops = [];
  filledAreaTool.onPointerMove(ctxAt(72, 63, corner), move);
  assert.ok(onScreen().includes('marker') && onScreen().includes('shape'), `arriving (ops: ${ops.join(',')})`);
  ops = [];
  filledAreaTool.onPointerMove(ctxAt(72.5, 63, { ...corner }), move);
  assert.ok(onScreen().includes('marker') && onScreen().includes('shape'), `staying (ops: ${ops.join(',')})`);
  assert.equal(measureReadout(), null, 'no status-bar value, as in its other stages');
});

// Hover onto a hole corner, then click there through the tool's own pointer handlers: the marker
// shown (state.lastSnapResult) and the placed point come from the same snap, the corner, not the
// raw pointer a few px away.
const raw = { x: 69, y: 60 };
const holeCorner = () => ({ snapped: true, type: 'endpoint', x: 72, y: 63 });
const down = { button: 0, buttons: 1, shiftKey: false, ctrlKey: false, pointerType: 'mouse' };
const up = { button: 0, buttons: 0, shiftKey: false, ctrlKey: false, pointerType: 'mouse' };
function hoverThenClick(tool) {
  ops = [];
  tool.onPointerMove(ctxAt(raw.x, raw.y, holeCorner()), move);
  const shown = state.lastSnapResult ? { x: state.lastSnapResult.x, y: state.lastSnapResult.y } : null;
  tool.onPointerDown(ctxAt(raw.x, raw.y, holeCorner()), down);
  tool.onPointerUp?.(ctxAt(raw.x, raw.y, holeCorner()), up);
  return shown;
}

test('Measure Area: the hole corner hovered is the hole point placed', () => {
  betweenRings();
  state.lastSnapResult = null;
  const shown = hoverThenClick(measureAreaTool);
  assert.deepEqual(shown, { x: 72, y: 63 }, 'the marker is on the corner');
  assert.equal(state.measurePhase, 'holes');
  assert.equal(state.measurePoints?.length, 1, 'one hole point placed');
  assert.deepEqual({ x: state.measurePoints[0].x, y: state.measurePoints[0].y }, shown, 'placed on the corner the marker showed, not at the raw pointer');
  state.measurePoints = null; state.measurePhase = 'outer'; state.measureOuterPoints = null; state.measureHoles = [];
});

test('Filled Area: the hole corner hovered is the hole point placed', () => {
  filledBetweenRings();
  state.lastSnapResult = null;
  const shown = hoverThenClick(filledAreaTool);
  assert.deepEqual(shown, { x: 72, y: 63 }, 'the marker is on the corner');
  assert.equal(state.filledAreaPhase, 'holes');
  assert.equal(state.filledAreaPoints?.length, 1, 'one hole point placed');
  assert.deepEqual({ x: state.filledAreaPoints[0].x, y: state.filledAreaPoints[0].y }, shown, 'placed on the corner the marker showed, not at the raw pointer');
  state.filledAreaPoints = null; state.filledAreaPhase = 'outer'; state.filledAreaOuterPoints = null; state.filledAreaHoles = [];
});
