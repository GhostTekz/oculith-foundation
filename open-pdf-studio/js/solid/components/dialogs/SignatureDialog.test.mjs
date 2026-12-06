import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The dialog is a Solid component and does not run under plain node; these are
// guard rails on its source for the wiring that broke in #492. The drawing
// itself lives in annotations/signature-pad.js and is tested there.
const source = readFileSync(new URL('./SignatureDialog.jsx', import.meta.url), 'utf8');
const component = source.slice(source.indexOf('export default function SignatureDialog'));

test('every canvas the Draw tab builds is handed to the pad', () => {
  // The Draw tab sits in a <Show>, so its canvas is built anew each time the
  // tab is shown again. Binding the pad once in onMount left it on the first.
  assert.match(component, /<canvas\s+ref=\{\(el\) => pad\.attach\(el\)\}/);
});

test('the dialog keeps no 2D context of its own', () => {
  assert.doesNotMatch(component, /getContext\(/);
  assert.doesNotMatch(component, /let ctx\b/);
});

test('the canvas size is fixed markup, so it is in place before the pad repaints', () => {
  // Solid runs the ref before attributes it sets from an expression; writing
  // width or height after attach() would wipe the repainted signature.
  assert.match(source, /const CANVAS_WIDTH = \d+;/);
  assert.match(source, /const CANVAS_HEIGHT = \d+;/);
  assert.match(component, /width=\{CANVAS_WIDTH\}\s+height=\{CANVAS_HEIGHT\}/);
});

// The pad's writing surface: paper white behind the canvas in every theme,
// so the ink shows while it is drawn. Styles only; the picture that is
// stored and placed stays transparent.
test('the pad and the saved signatures lie on paper white, whatever the theme', () => {
  const css = readFileSync(new URL('../../../../styles/dialogs.css', import.meta.url), 'utf8');
  const rule = (selector) => { const at = css.indexOf(`${selector} {`); assert.ok(at >= 0, selector); return css.slice(at, css.indexOf('}', at)); };
  const pad = rule('.sig-draw-panel canvas');
  assert.match(pad, /background: #ffffff;/, 'a fixed white, not a theme colour');
  assert.match(pad, /outline: 1px solid /, 'its edge shows on a white dialog too');
  assert.doesNotMatch(pad, /\bborder:|\bwidth:|\bheight:|padding/, 'nothing that moves or resizes the canvas under the pointer');
  assert.match(rule('.sig-saved-item img'), /background: #ffffff;/);
  // The rule reaches the canvas: it is the canvas of the Draw panel, and the old id rule is gone.
  assert.match(component, /<div class="sig-draw-panel">\s*<canvas/);
  assert.doesNotMatch(css, /#sig-canvas/);
});

test('the surface is never painted into the signature', () => {
  // The pad clears to transparent and the dialog fills nothing, so the stored picture has no background.
  const pad = readFileSync(new URL('../../../annotations/signature-pad.js', import.meta.url), 'utf8');
  assert.doesNotMatch(pad, /fillRect\(/);
  assert.match(pad, /ctx\.clearRect\(0, 0, canvas\.width, canvas\.height\);/);
  assert.doesNotMatch(source, /fillRect\(|fillStyle/);
});
