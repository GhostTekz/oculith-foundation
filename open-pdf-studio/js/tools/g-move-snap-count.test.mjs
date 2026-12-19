// G-move's corner-to-corner snap takes the drawing's snap points only while
// all static points together stay within its limit (6000). It used to make
// every point of the page an object (allPoints) and then drop the list when
// there were more: on a dense sheet hundreds of thousands of objects, kept
// with the page's geometry. It now counts first. The points it keeps must be
// the same as before, in the same order, on both sides of the limit.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./lift-position-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
// The session sets the cursor and listens on the document while it runs.
globalThis.document.body ??= { style: {} };
globalThis.document.addEventListener ??= () => {};
globalThis.document.removeEventListener ??= () => {};
const X = await import('./pdf-snap-extractor.js');
const { state } = await import('../core/state.js');
const { collectSnapPoints } = await import('./snap-engine.js');
const G = await import('./g-move-mode.js');
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
const { roomSheet, openSheet } = await import('./snap-consumers.testhulp.mjs');

const LIMIT = 6000;

function prefs() {
  Object.assign(state.preferences, {
    enableObjectSnap: true, snapToEndpoints: true, snapToMidpoints: true, snapToPdfContent: true, snapToMarkup: true,
  });
}

const line = (id, x, y) => ({ id, type: 'line', page: 1, startX: x, startY: y, endX: x + 7, endY: y + 3 });

// The static points as G-move took them before it counted first.
function oldStatics(doc, page, targets) {
  const exclude = new Set(targets.map((t) => t.id));
  const statics = state.preferences.snapToMarkup === false ? [] : collectSnapPoints(doc.annotations || [], page, exclude);
  if (state.preferences.snapToPdfContent) for (const pt of X.getCachedPdfSnapPoints(page)) statics.push(pt);
  const c2d = doc.cursor2D;
  if (c2d && c2d.page === page) statics.push({ x: c2d.x, y: c2d.y, type: 'endpoint', annotation: null });
  return statics.length <= LIMIT ? statics : [];
}

const plain = (points) => [...points].map((p) => ({ x: p.x, y: p.y, type: p.type, annotation: p.annotation ? p.annotation.id : null }));

function startMove(doc, others, withCursor) {
  const target = line('moving', 50, 50);
  doc.annotations = [target, ...others];
  doc.selectedAnnotations = [target];
  doc.selectedAnnotation = target;
  doc.cursor2D = withCursor ? { page: 1, x: 12.5, y: 33.25 } : null;
  assert.equal(G.tryStartGMove(), true, 'G-move started');
  // The session is mirrored into the app state (a store): read it plain.
  const got = plain(state.gMoveMode.staticPoints);
  G.cancelMove();
  return { got, target };
}

test('on a dense sheet G-move does not make the drawing\'s points, and takes none, as before', async () => {
  prefs();
  const { doc, close } = await openSheet({ bytes: await roomSheet({ loose: 9000 }), state, extractor: X, pdfjs });
  try {
    const g = await X.ensurePdfVectorGeometry(1);
    assert.ok(g.pointCount > LIMIT * 3, `${g.pointCount} points`);
    let calls = 0;
    const allPoints = g.allPoints;
    g.allPoints = function counted() { calls++; return allPoints.call(this); };
    const { got, target } = startMove(doc, [line('a', 10, 10)], true);
    assert.equal(calls, 0, 'allPoints is not called');
    assert.equal(g._allPoints, null, 'no full list kept with the page');
    assert.ok(!g._pointObjects || g._pointObjects.size === 0, 'no point objects made');
    assert.deepEqual(got, []);
    assert.deepEqual(got, plain(oldStatics(doc, 1, [target])));
  } finally { await close(); }
});

test('around the limit G-move keeps exactly the points it kept before, in the same order', async () => {
  prefs();
  for (const appRotation of [90, 0]) {
    const { doc, close } = await openSheet({ bytes: await roomSheet({ loose: 1400, rotate: appRotation ? 90 : 270 }), state, extractor: X, pdfjs, appRotation });
    try {
      await X.ensurePdfVectorGeometry(1);
      const n = X.getCachedPdfSnapPointCount(1);
      assert.ok(n > 3000 && n < LIMIT, `${n} points`);
      // Three points per line markup: totals on both sides of the limit.
      const base = Math.floor((LIMIT - n) / 3);
      let kept = 0, dropped = 0;
      for (const lines of [base - 1, base, base + 1]) {
        for (const withCursor of [false, true]) {
          for (const snapToMarkup of [true, false]) {
            state.preferences.snapToMarkup = snapToMarkup;
            const others = Array.from({ length: lines }, (_, i) => line(`m${i}`, 100 + i, 200 + (i % 50)));
            const { got, target } = startMove(doc, others, withCursor);
            const want = plain(oldStatics(doc, 1, [target]));
            assert.deepEqual(got, want, `${lines} markups, cursor ${withCursor}, markup snap ${snapToMarkup}`);
            if (got.length) kept++; else dropped++;
            if (got.length) assert.ok(got.some((p) => p.annotation === null && p.type === 'midpoint'), 'drawing points taken');
          }
        }
      }
      assert.ok(kept > 0 && dropped > 0, `${kept} kept, ${dropped} dropped`);
      state.preferences.snapToMarkup = true;
      state.preferences.snapToPdfContent = false;
      const { got, target } = startMove(doc, [line('a', 10, 10)], true);
      assert.deepEqual(got, plain(oldStatics(doc, 1, [target])), 'drawing snap off');
      state.preferences.snapToPdfContent = true;
    } finally { await close(); }
  }
});
