// Select more with the pen (select-more-pen.js, pen-touch-input.js): a pen
// tap adds the markup under it to the selection, a pen tap on a selected one
// takes it out, as a finger tap does in that mode. Finger and mouse are not
// touched by it.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { wantsPenSelectMore, penSelectMoreDown, penSelectMoreUp } from './select-more-pen.js';

// A page of three markups and a stand-in for the Select tool: a press adds
// the markup under it with Shift (and leaves a selected one as it is),
// without Shift it replaces the selection.
function page() {
  const marks = [{ id: 'a', x: 0 }, { id: 'b', x: 100 }, { id: 'c', x: 200 }];
  const doc = { selectedAnnotations: [], selectedAnnotation: null };
  const at = (x) => marks.find((m) => x >= m.x && x < m.x + 50) || null;
  const seen = [];
  const redispatch = (e, type, init = {}) => {
    seen.push({ type, shiftKey: !!init.shiftKey, pointerType: e.pointerType });
    if (type !== 'pointerdown') return;
    const hit = at(e.clientX);
    if (!hit) return;
    if (init.shiftKey) { if (!doc.selectedAnnotations.includes(hit)) doc.selectedAnnotations = [...doc.selectedAnnotations, hit]; }
    else doc.selectedAnnotations = [hit];
    doc.selectedAnnotation = doc.selectedAnnotations[0] || null;
  };
  const deselectAt = (d, e) => {
    const hit = at(e.clientX);
    if (!hit || !d.selectedAnnotations.includes(hit)) return;
    d.selectedAnnotations = d.selectedAnnotations.filter((m) => m !== hit);
    d.selectedAnnotation = d.selectedAnnotations[0] || null;
  };
  const penTap = (x, id = 7) => {
    const e = { pointerId: id, pointerType: 'pen', clientX: x, clientY: 10 };
    const pending = penSelectMoreDown(doc, e, redispatch);
    penSelectMoreUp(pending, doc, e, { redispatch, deselectAt });
  };
  return { doc, marks, seen, penTap, ids: () => doc.selectedAnnotations.map((m) => m.id) };
}

test('in Select more a pen tap adds the markup under it, and a pen tap on a selected one takes it out', () => {
  const p = page();
  p.doc.selectedAnnotations = [p.marks[0]];
  p.penTap(110);
  assert.deepEqual(p.ids(), ['a', 'b'], 'a pen tap adds');
  p.penTap(210);
  assert.deepEqual(p.ids(), ['a', 'b', 'c']);
  p.penTap(20);
  assert.deepEqual(p.ids(), ['b', 'c'], 'a pen tap on a selected markup takes it out');
  p.penTap(400);
  assert.deepEqual(p.ids(), ['b', 'c'], 'a pen tap on empty paper changes nothing');
  assert.ok(p.seen.every((s) => s.shiftKey && s.pointerType === 'pen'), 'the press and lift reach the Select tool with Shift, as the pen');
});

test('only on a tablet, in Select more, with Select or Hand and a drawing open', () => {
  const on = { tablet: true, selectMore: true, tool: 'select', hasDoc: true };
  assert.equal(wantsPenSelectMore(on), true);
  assert.equal(wantsPenSelectMore({ ...on, tool: 'hand' }), true);
  assert.equal(wantsPenSelectMore({ ...on, selectMore: false }), false, 'not outside Select more: a pen tap selects as before');
  assert.equal(wantsPenSelectMore({ ...on, tablet: false }), false);
  assert.equal(wantsPenSelectMore({ ...on, hasDoc: false }), false);
  for (const tool of ['draw', 'box', 'measureDistance', 'count']) assert.equal(wantsPenSelectMore({ ...on, tool }), false, tool);
});

test('the input layer uses it in the pen path only; the finger tap of Select more is as it was', () => {
  const src = readFileSync(new URL('./pen-touch-input.js', import.meta.url), 'utf8');
  const penDown = src.slice(src.indexOf("if (role === 'pen') {\n    palm.pen('down'"), src.indexOf('// Touch.\n  if (!onDrawingSurface(e.target)) return;'));
  assert.match(penDown, /wantsPenSelectMore\(/, 'the pen press reads the mode');
  assert.ok(penDown.indexOf('wantsPenSelectMore(') < penDown.indexOf('startLoupe(e, true)'), 'before the Select tool gets the press');
  // The finger path: unchanged (Shift from the mode, and the take-out after the tap).
  assert.match(src, /const adding = selectMoreMode\(\);[\s\S]{0,400}shiftKey: adding \};[\s\S]{0,300}if \(adding\) \{\n\s+if \(\(doc\?\.selectedAnnotations\?\.length \|\| 0\) === countBefore\) deselectAt\(doc, base\);/);
  // Mouse presses return before the pen branch.
  assert.ok(src.indexOf("if (role === 'mouse') {") < src.indexOf('wantsPenSelectMore('));
  // The lift and a cancel of that pen end it; its moves are held back.
  assert.match(src, /if \(penSelectMore\?\.id === id\) \{ block\(e\); return; \}/);
  assert.match(src, /penSelectMoreUp\(pending, getActiveDocument\(\), e, \{ redispatch, deselectAt \}\)/);
});
