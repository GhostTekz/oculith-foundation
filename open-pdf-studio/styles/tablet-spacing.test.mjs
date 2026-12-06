// Spacing and target sizes of the tablet's smaller dialogs and of the note's
// resize edges (styles/text-entry.css, styles/tablet.css): 8 dp between
// controls, a finger-sized band to resize by, all under html.tablet-ui.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const entry = read('./text-entry.css');
const tablet = read('./tablet.css');
const rule = (css, selector) => {
  const at = css.indexOf(`${selector} {`);
  assert.ok(at >= 0, `no rule ${selector}`);
  return css.slice(at, css.indexOf('}', at));
};

test('every rule of the tablet entry sheet is under html.tablet-ui', () => {
  const selectors = entry.replace(/\/\*[\s\S]*?\*\//g, '').split('}').map((block) => block.split('{')[0].trim()).filter(Boolean);
  for (const list of selectors) {
    // Selectors of a list are one per line (a comma inside :is() is not a list).
    for (const one of list.split(/,\s*\n/)) assert.match(one.trim(), /^html\.tablet-ui\b/, one);
  }
});

test('hyperlink: each choice above its field, 8 dp apart', () => {
  const field = rule(entry, 'html.tablet-ui .hyperlink-dialog .ai-form-field');
  assert.match(field, /flex-direction: column;/);
  assert.match(field, /gap: 8px;/);
  assert.match(rule(entry, 'html.tablet-ui .hyperlink-dialog .ai-form-field + .ai-form-field'), /margin-top: 8px;/);
});

test('stamps: 8 dp between the editor\'s lines and between a stamp and its actions', () => {
  assert.match(rule(entry, 'html.tablet-ui .stamp-editor-group'), /gap: 8px;/);
  assert.match(rule(entry, 'html.tablet-ui .stamp-pick-user'), /gap: 8px;/);
  assert.match(rule(entry, 'html.tablet-ui .stamp-editor'), /padding-top: 4px;/);
});

test('signature: 8 dp between tabs and buttons; a saved signature\'s delete button lies beside it', () => {
  assert.match(rule(entry, 'html.tablet-ui .sig-tabs'), /gap: 8px;/);
  const inner = rule(entry, 'html.tablet-ui .sig-footer-inner');
  assert.match(inner, /display: flex;/);
  assert.match(inner, /flex-wrap: wrap;/);
  assert.match(inner, /gap: 8px;/);
  assert.match(rule(entry, 'html.tablet-ui :is(.sig-footer-left, .sig-footer-right)'), /gap: 8px;/);
  const del = rule(entry, 'html.tablet-ui .sig-saved-del');
  assert.match(del, /position: static;/);
  assert.match(del, /width: var\(--tt\);/);
  assert.match(del, /height: var\(--tt\);/);
  assert.match(rule(entry, 'html.tablet-ui .sig-saved-item'), /gap: 8px;/);
});

test('the note\'s resize band is half a touch target wide, outside the note, with the inner 4 dp', () => {
  const popup = rule(entry, 'html.tablet-ui .sticky-popup');
  assert.match(popup, /--note-edge: calc\(var\(--tt\) \/ 2\);/);
  assert.match(popup, /overflow: visible;/);
  for (const [edge, side, size] of [['t', 'top', 'height'], ['b', 'bottom', 'height'], ['l', 'left', 'width'], ['r', 'right', 'width']]) {
    const r = rule(entry, `html.tablet-ui .sticky-popup .edge-${edge}`);
    assert.match(r, new RegExp(`${side}: calc\\(-1 \\* var\\(--note-edge\\)\\);`), `edge-${edge} lies outside`);
    assert.match(r, new RegExp(`${size}: calc\\(var\\(--note-edge\\) \\+ 4px\\);`), `edge-${edge} is the band plus 4 dp`);
  }
  const corners = rule(entry, 'html.tablet-ui .sticky-popup :is(.edge-tl, .edge-tr, .edge-bl, .edge-br)');
  assert.match(corners, /width: calc\(2 \* var\(--note-edge\)\);/);
  assert.match(corners, /height: calc\(2 \* var\(--note-edge\)\);/);
  for (const corner of ['tl', 'tr', 'bl', 'br']) assert.match(rule(entry, `html.tablet-ui .sticky-popup .edge-${corner}`), /clip-path: polygon\(/, corner);
  // The note's own buttons stay whole targets over the inner 4 dp.
  assert.match(rule(entry, 'html.tablet-ui .sticky-popup :is(.sticky-popup-close, .sticky-popup-footer button)'), /z-index: 1;/);
  // The desktop's 4 px edges are as they were.
  assert.match(read('./dialogs.css'), /\.edge-t \{ top: 0; left: 5px; right: 5px; height: 4px; cursor: ns-resize; \}/);
});

test('a note resized on a tablet is never smaller than it opens there', () => {
  const popup = read('../js/solid/components/StickyNotePopup.jsx');
  assert.match(popup, /const minW = tablet \? TABLET_MIN\.w : 160;/);
  assert.match(popup, /const minH = tablet \? TABLET_MIN\.h : 100;/);
  assert.doesNotMatch(popup, /Math\.max\((160|100),/);
});

test('Properties of text: 8 dp between the style buttons; Delete 24 dp below them in the danger colour', () => {
  assert.match(rule(tablet, 'html.tablet-ui .tpp-pane .text-style-buttons'), /gap: 8px;/);
  const del = rule(tablet, 'html.tablet-ui .tpp-pane .text-edit-delete-btn');
  assert.match(del, /margin-top: 16px;/);
  assert.match(del, /color: var\(--ox-danger, #f87171\);/);
  assert.match(del, /background: transparent;/);
});
