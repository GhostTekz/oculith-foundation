// Back and Forward on a tablet (core/jump-history.js): what counts as a
// jump, the back and forward stacks, the forward entries dropped by a new
// jump after Back, jumps between drawings, closed drawings, and the hooks
// against live documents (a jump is recorded round a page change, a step is
// not, going back never records itself).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';

register('./app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('./state.ts');
const jh = await import('./jump-history.js');
const vh = await import('./view-history.js');
const { createJumpHistory, countsAsJump, samePlace, AMEND_WINDOW_MS } = jh;

const at = (doc, page, zoom = 1, x = 0, y = 0) => ({ doc, page, zoom, x, y });
const pages = (h) => h.entries.map((e) => `${e.doc}${e.page}`);
const src = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');

test('a jump is any move to another sheet that is not a single page turn', () => {
  assert.equal(countsAsJump({ from: 3, to: 40 }), true, 'a pick in the index, a link, a markup row, a bookmark');
  assert.equal(countsAsJump({ from: 3, to: 4 }), true, 'the next sheet picked from a list is still a jump');
  assert.equal(countsAsJump({ from: 3, to: 4, step: true }), false, 'Next');
  assert.equal(countsAsJump({ from: 3, to: 2, step: true }), false, 'Previous');
  assert.equal(countsAsJump({ from: 3, to: 23, step: true }), false, 'twenty quick taps on Next are steps');
  assert.equal(countsAsJump({ from: 3, to: 3 }), false, 'the sheet already shown');
  assert.equal(countsAsJump({ from: 1, to: 9, skipHistory: true }), false, 'a restored session');
  assert.equal(countsAsJump({ from: 1, to: 9, restoring: true }), false, 'Back and Forward themselves');
  assert.equal(countsAsJump({}), false);
});

test('the page turns and their keys are marked as steps; every other page change is a jump', () => {
  assert.match(src('../solid/components/NavigationBar.jsx'), /const step = async \(delta\) => \{[\s\S]*?goToPage\(target, \{ step: true \}\)/, 'the bar\'s Previous and Next');
  assert.match(src('../solid/commands/view.js'), /const stepPage = \(delta\) => \{[\s\S]*?m\.goToPage\(target, \{ step: true \}\)/, 'PageUp, PageDown, the commands');
  assert.match(src('../tools/keyboard-handlers.js'), /if \(next !== cur\) goToPage\(next, \{ step: true \}\);/, 'arrow keys in the page list');
  assert.equal(src('../ui/setup/navigation-events.js').match(/goToPage\(activeDoc\.currentPage \+ turn, \{ step: true \}\)/g)?.length, 2, 'a page turned at the scroll edge');
  const renderer = src('../pdf/renderer.js');
  assert.match(renderer, /const jump = countsAsJump\(\{ from: doc\.currentPage, to: target, step: !!options\.step, skipHistory: !!options\.skipHistory \}\)\s*\? beginJump\(doc\) : null;/);
  assert.match(renderer, /finally \{\s*if \(track\) noteViewAfter\(doc, 'page'\);\s*endJump\(jump\);/);
  // The jumps the work package names go through goToPage without the step mark.
  for (const [file, call] of [
    ['../solid/components/tablet/TabletSheetIndex.jsx', /await goToPage\(target\);/],
    ['../solid/components/GoToSheet.jsx', /await goToPage\(sheet\.page\);/],
    ['../pdf/link-layer.js', /await goToPage\(targetPage, \{ skipScroll: ownScroll \}\);/],
    ['../ui/panels/annotations-list.js', /await goToPage\(annotation\.page\);/],
    ['../ui/panels/bookmarks.js', /goToPage\(bm\.page\);/],
    ['../solid/components/tablet/TabletMarkupsPane.jsx', /const goToSheet = async \(page\) => \{[\s\S]*?await goToPage\(page\);/],
  ]) assert.match(src(file), call, file);
});

test('Back returns to the view before the last jump; Forward goes again', () => {
  const h = createJumpHistory();
  assert.equal(h.canBack(), false);
  assert.equal(h.jump(at('a', 3, 2, 40, 10), at('a', 40)), true);
  assert.deepEqual(pages(h), ['a3', 'a40']);
  assert.equal(h.canBack(), true);
  assert.equal(h.canForward(), false);
  // The operator turned two pages and zoomed on the way: that is where Forward returns.
  assert.deepEqual(h.back(at('a', 42, 3, 5, 5)), at('a', 3, 2, 40, 10), 'sheet, zoom and position before the jump');
  assert.equal(h.canBack(), false);
  assert.equal(h.canForward(), true);
  assert.deepEqual(h.forward(at('a', 3, 2, 40, 10)), at('a', 42, 3, 5, 5));
  assert.equal(h.forward(), null, 'nothing further forward');
});

test('steps between two jumps do not add entries: the next jump starts from the live view', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 10));
  // Next, Next, Next (not recorded), then a jump from sheet 13.
  h.jump(at('a', 13, 1.5, 7, 7), at('a', 80));
  assert.deepEqual(pages(h), ['a1', 'a13', 'a80']);
  assert.deepEqual(h.back(at('a', 80)), at('a', 13, 1.5, 7, 7));
  assert.deepEqual(h.back(at('a', 13, 1.5, 7, 7)), at('a', 1));
  assert.equal(h.back(), null);
});

test('a new jump after Back drops the forward entries', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 10));
  h.jump(at('a', 10), at('a', 20));
  h.jump(at('a', 20), at('a', 30));
  h.back(at('a', 30));
  h.back(at('a', 20));
  assert.equal(h.canForward(), true);
  h.jump(at('a', 10), at('a', 77));
  assert.deepEqual(pages(h), ['a1', 'a10', 'a77']);
  assert.equal(h.canForward(), false);
  assert.deepEqual(h.back(at('a', 77)), at('a', 10));
});

test('a jump to the sheet already shown, or without a drawing, records nothing', () => {
  const h = createJumpHistory();
  assert.equal(h.jump(at('a', 5), at('a', 5, 3)), false);
  assert.equal(h.jump(null, at('a', 5)), false);
  assert.equal(h.jump({ page: 1 }, at('a', 5)), false);
  assert.deepEqual(pages(h), []);
  assert.equal(samePlace(at('a', 5), at('a', 5, 9)), true);
  assert.equal(samePlace(at('a', 5), at('b', 5)), false);
});

test('jumps between drawings sit in the same history, in the order they happened', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 5));           // in drawing a
  h.jump(at('a', 5, 2, 30, 30), at('b', 3)); // a link to drawing b
  h.jump(at('b', 4), at('b', 9));           // one Next, then a jump inside b
  assert.deepEqual(pages(h), ['a1', 'a5', 'b4', 'b9']);
  assert.deepEqual(h.back(at('b', 9)), at('b', 4));
  assert.deepEqual(h.back(at('b', 4)), at('a', 5, 2, 30, 30), 'back across the drawings, to the view the link was followed from');
  assert.deepEqual(h.back(at('a', 5, 2, 30, 30)), at('a', 1));
  assert.deepEqual(h.forward(at('a', 1)), at('a', 5, 2, 30, 30));
  assert.deepEqual(h.forward(at('a', 5, 2, 30, 30)), at('b', 4));
});

test('the same sheet number in two drawings is two places', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('b', 1));
  assert.deepEqual(pages(h), ['a1', 'b1']);
  assert.equal(h.canBack(), true);
});

test('a jump from a drawing other than the one the history stands on keeps both', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 5));
  // The operator switched to drawing b by its tab (not a jump), then jumped there.
  h.jump(at('b', 2), at('b', 8));
  assert.deepEqual(pages(h), ['a1', 'a5', 'b2', 'b8']);
  // Back from another drawing does not overwrite the entry it leaves with that drawing's view.
  h.back(at('c', 99));
  assert.deepEqual(pages(h), ['a1', 'a5', 'b2', 'b8']);
});

test('a jump between drawings reported after its page turn replaces that turn', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 5), { now: 0 });
  // The other drawing opened on its first sheet and turned to sheet 3: recorded as a jump inside b...
  h.jump(at('b', 1), at('b', 3), { now: 1000 });
  assert.deepEqual(pages(h), ['a1', 'a5', 'b1', 'b3']);
  // ...then the link reports where it came from.
  h.jump({ doc: 'a', page: 5 }, at('b', 3), { amend: true, now: 1200 });
  assert.deepEqual(pages(h), ['a1', 'a5', 'b3']);
  assert.equal(h.entries[1].zoom, 1, 'the zoom kept for that sheet is not wiped by a place without one');
  assert.deepEqual(h.back(at('b', 3)).page, 5);
});

test('an older jump that happens to land on the same sheet is not taken back', () => {
  const h = createJumpHistory();
  h.jump(at('b', 1), at('b', 3), { now: 0 });
  h.jump({ doc: 'a', page: 5 }, at('b', 3), { amend: true, now: AMEND_WINDOW_MS + 1 });
  assert.deepEqual(pages(h), ['b1', 'b3', 'a5', 'b3']);
  const g = createJumpHistory();
  g.jump(at('a', 1), at('a', 3), { now: 0 });
  g.jump({ doc: 'a', page: 9 }, at('a', 3), { amend: true, now: 10 });
  assert.deepEqual(pages(g), ['a1', 'a9', 'a3'], 'only a turn inside the drawing the jump arrived in');
});

test('a closed drawing leaves the history; neighbours left on one sheet become one place', () => {
  const h = createJumpHistory();
  h.jump(at('a', 1), at('a', 5));
  h.jump(at('a', 5), at('b', 3));
  h.jump(at('b', 3), at('a', 5));
  assert.deepEqual(pages(h), ['a1', 'a5', 'b3', 'a5']);
  assert.equal(h.keep((doc) => doc !== 'b'), true);
  assert.deepEqual(pages(h), ['a1', 'a5']);
  assert.equal(h.index, 1);
  assert.equal(h.keep(() => true), false, 'nothing to drop');
  h.keep(() => false);
  assert.deepEqual(pages(h), []);
  assert.equal(h.canBack(), false);
  assert.equal(h.canForward(), false);
});

test('closing the drawing Back would return to leaves nothing to go back to', () => {
  const h = createJumpHistory();
  h.jump(at('a', 5), at('b', 3));
  h.keep((doc) => doc !== 'a');
  assert.deepEqual(pages(h), ['b3']);
  assert.equal(h.canBack(), false);
});

test('the history keeps at most `limit` places', () => {
  const h = createJumpHistory({ limit: 4 });
  for (let p = 1; p <= 9; p++) h.jump(at('a', p), at('a', p + 1));
  assert.deepEqual(pages(h), ['a7', 'a8', 'a9', 'a10']);
});

// ── Against live documents ──────────────────────────────────────────────────

function open(...docs) {
  state.documents = docs;
  state.activeDocumentIndex = 0;
  return state.documents;
}
const pdf = (id, filePath, numPages = 50) => ({ id, pdfDoc: { numPages }, filePath, currentPage: 1, viewMode: 'single', scale: 1 });

test('off the tablet nothing is recorded and the desktop history stays in charge', () => {
  jh.setJumpOnlyHistory(false);
  const [doc] = open(pdf('d1', '/tmp/a.pdf'));
  assert.equal(jh.beginJump(doc), null);
  assert.equal(jh.endJump(null), false);
  assert.equal(jh.canJumpBack(), false);
  window.__pdfViewport = { active: false };
  vh.noteViewBefore(doc);
  doc.currentPage = 2;
  vh.noteViewAfter(doc, 'page');
  assert.equal(vh.canGoBackView(doc), true, 'the per-drawing history records as before');
});

test('on a tablet a page change that is not a step is one jump, with the live view on both sides', () => {
  jh.setJumpOnlyHistory(true);
  window.__pdfViewport = { active: true, zoom: 2, offsetX: 30, offsetY: 12 };
  const [doc] = open(pdf('d1', '/tmp/a.pdf'));
  doc.currentPage = 3;
  const seen = [];
  const off = jh.onJump((from, to) => seen.push([from.page, to.page]));
  const token = jh.beginJump(doc);
  doc.currentPage = 40;
  window.__pdfViewport = { active: true, zoom: 1, offsetX: 0, offsetY: 0 };
  assert.equal(jh.endJump(token), true);
  off();
  assert.deepEqual(seen, [[3, 40]]);
  const { entries, index } = jh.jumpHistoryState();
  assert.deepEqual(entries.map((e) => [e.doc, e.page, e.zoom, e.x]), [['d1', 3, 2, 30], ['d1', 40, 1, 0]]);
  assert.equal(index, 1);
  assert.equal(jh.canJumpBack(), true);
  assert.equal(jh.canJumpForward(), false);
  // The per-drawing record of every page change is switched off.
  vh.noteViewBefore(doc);
  doc.currentPage = 41;
  vh.noteViewAfter(doc, 'page');
  assert.equal(vh.canGoBackView(doc), false);
});

test('picks that overlap are one jump, from where the first started', () => {
  jh.setJumpOnlyHistory(true);
  const [doc] = open(pdf('d1', '/tmp/a.pdf'));
  const first = jh.beginJump(doc);
  doc.currentPage = 5;
  const second = jh.beginJump(doc);
  doc.currentPage = 9;
  assert.equal(jh.endJump(first), false, 'the first waits for the last');
  assert.equal(jh.endJump(second), true);
  assert.deepEqual(jh.jumpHistoryState().entries.map((e) => e.page), [1, 9]);
});

test('a jump reported between two open drawings is found by their paths; a closed drawing drops out', () => {
  jh.setJumpOnlyHistory(true);
  const [a, b] = open(pdf('d1', 'C:\\Jobs\\A.pdf'), pdf('d2', '/jobs/b.pdf'));
  a.currentPage = 5;
  state.activeDocumentIndex = 1;
  b.currentPage = 3;
  assert.equal(jh.noteCrossJump({ filePath: 'c:/jobs/a.pdf', page: 5 }, { filePath: '/jobs/b.pdf', page: 3 }), true);
  assert.deepEqual(jh.jumpHistoryState().entries.map((e) => [e.doc, e.page]), [['d1', 5], ['d2', 3]]);
  assert.equal(jh.canJumpBack(), true);
  assert.equal(jh.noteCrossJump({ filePath: '/nowhere.pdf', page: 1 }, { filePath: '/jobs/b.pdf', page: 3 }), false);
  state.documents = [b];
  state.activeDocumentIndex = 0;
  assert.equal(jh.canJumpBack(), false, 'the drawing the jump came from is closed');
  assert.deepEqual(jh.jumpHistoryState().entries.map((e) => e.doc), ['d2']);
  jh.setJumpOnlyHistory(false);
});

test('the commands, the bar and the link trail use the jump history on a tablet only', () => {
  const nav = src('../ui/chrome/navigation-commands.js');
  assert.match(nav, /enabled: \(\) => \(jumpOnlyHistory\(\) \? canJumpBack\(\) : canGoBackView\(\) \|\| canTrailBack\(activeFile\(\)\)\)/);
  assert.match(nav, /run: \(\) => \(jumpOnlyHistory\(\) \? jumpBack\(\) : desktopBack\(\)\)/);
  assert.match(nav, /run: \(\) => \(jumpOnlyHistory\(\) \? jumpForward\(\) : desktopForward\(\)\)/);
  assert.match(nav, /const desktopBack = \(\) => \(trailBackFirst\(\) \|\| !canGoBackView\(\) \? trailBack\(\) : goBackView\(\)\);/, 'the desktop rule is unchanged');
  const bar = src('../solid/components/NavigationBar.jsx');
  assert.match(bar, /<Show when=\{tabletLayout\}>\s*<Btn id="nav-back"[^>]*\s*disabled=\{!isCommandEnabled\('view\.previousView'\)\} onClick=\{\(\) => runCommand\('view\.previousView'\)\} \/>/);
  assert.match(bar, /<Btn id="nav-forward"[^>]*\s*disabled=\{!isCommandEnabled\('view\.nextView'\)\} onClick=\{\(\) => runCommand\('view\.nextView'\)\} \/>/);
  assert.match(src('../pdf/link-trail.js'), /import\('\.\.\/core\/jump-history\.js'\)\.then\(\(m\) => m\.noteCrossJump\(from, to\)\)/);
  const hist = src('./jump-history.js');
  assert.match(hist, /export function beginJump[\s\S]*?if \(!jumpOnlyHistory\(\) \|\| isRestoringView\(\) \|\| doc !== activeDoc\(\)\) return null;/, 'going back never records itself');
});
