// F6 / Shift+F6 region cycling, on a small fake document.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { REGIONS, cycleRegion, entryOf, regionOf } from './region-cycle.js';

function el(name, { focusable = false, selected = false, hidden = false } = {}) {
  const e = {
    name, children: [], parent: null, attrs: {}, hidden,
    getClientRects: () => (e.hidden ? [] : [{}]),
    contains(o) { for (let x = o; x; x = x.parent) if (x === e) return true; return false; },
    matches: (s) => (selected && s.includes('aria-selected')),
    hasAttribute: (k) => k in e.attrs,
    setAttribute: (k, v) => { e.attrs[k] = v; },
    focus: () => { doc.activeElement = e; },
    querySelectorAll: (s) => descendants(e).filter((d) => (s.startsWith('.ws-panel-slot') ? d.slot : d.focusable)),
    focusable,
    add(...kids) { for (const k of kids) { k.parent = e; e.children.push(k); } return e; },
  };
  return e;
}
const descendants = (e) => e.children.flatMap((c) => [c, ...descendants(c)]);
let doc;

function workspace({ leftOpen = true } = {}) {
  const tabSel = el('tab-markup', { focusable: true, selected: true });
  const roots = {
    '#workflow-bar': el('workflow').add(el('tab-sheets', { focusable: true }), tabSel),
    '.properties-toolbar': el('props'),
    '#document-tabs': el('doctabs').add(el('doc-tab', { focusable: true })),
    '.ws-host-left': el('left', { hidden: !leftOpen }).add(el('rail-tab', { focusable: true }),
      Object.assign(el('slot'), { slot: true }).add(el('panel-search', { focusable: true }))),
    '#pdf-container': el('canvas'),
    '#navigation-bar': el('navbar').add(el('nav-btn', { focusable: true })),
    '.ws-vtoolbar, .ws-host-right': el('right').add(el('vtool', { focusable: true })),
    '.ws-host-bottom': el('bottom').add(el('ml-title', { focusable: true })),
    '.status-bar': el('status').add(el('snap', { focusable: true })),
  };
  doc = { body: el('body'), activeElement: null, querySelectorAll: (s) => (roots[s] ? [roots[s]] : []) };
  doc.activeElement = doc.body;
  return { roots, tabSel };
}

test('regions run in on-screen order, workflow tabs before the navigation bar', () => {
  const ids = REGIONS.map((r) => r.id);
  assert.deepEqual(ids, ['workflow', 'properties', 'doctabs', 'left', 'canvas', 'navbar', 'right', 'bottom', 'status']);
});

test('from the drawing F6 visits each region with a control, wraps, and lands on the selected workflow tab', () => {
  workspace();
  const seen = [];
  for (let i = 0; i < 9; i++) seen.push(cycleRegion(1, doc));
  // Nothing focused counts as the drawing; the properties row has no control here, so it is skipped.
  assert.deepEqual(seen, ['navbar', 'right', 'bottom', 'status', 'workflow', 'doctabs', 'left', 'canvas', 'navbar']);
  const { tabSel } = workspace();
  assert.equal(cycleRegion(-1, doc), 'left');
  assert.equal(cycleRegion(-1, doc), 'doctabs');
  assert.equal(cycleRegion(-1, doc), 'workflow');
  assert.equal(doc.activeElement, tabSel);
});

test('in a panel region focus lands in the open panel, not on the rail', () => {
  workspace();
  const left = REGIONS.find((r) => r.id === 'left');
  assert.equal(entryOf(left, doc).name, 'panel-search');
});

test('Shift+F6 goes back; a hidden region is skipped; the drawing can take focus', () => {
  workspace({ leftOpen: false });
  doc.activeElement = doc.querySelectorAll('.status-bar')[0].children[0];
  assert.equal(cycleRegion(-1, doc), 'bottom');
  doc.activeElement = doc.querySelectorAll('#navigation-bar')[0].children[0];
  assert.equal(regionOf(doc.activeElement, doc), REGIONS.findIndex((r) => r.id === 'navbar'));
  assert.equal(cycleRegion(-1, doc), 'canvas');
  assert.equal(doc.activeElement.attrs.tabindex, '-1');
  assert.equal(cycleRegion(-1, doc), 'doctabs', 'the closed left panel is skipped');
});

test('the shell installs it, it asks the modal guard, and the shortcut table lists F6', () => {
  const app = readFileSync(new URL('../../solid/App.jsx', import.meta.url), 'utf8');
  assert.match(app, /installRegionCycle\(document\)/);
  const src = readFileSync(new URL('./region-cycle.js', import.meta.url), 'utf8');
  assert.match(src, /if \(!shouldHandleGlobalKey\(e\)\) return;/);
  const table = readFileSync(new URL('../../tools/shortcut-table.js', import.meta.url), 'utf8');
  assert.match(table, /id: 'nextRegion', keys: 'F6'/);
  assert.match(table, /id: 'previousRegion', keys: 'Shift\+F6'/);
});
