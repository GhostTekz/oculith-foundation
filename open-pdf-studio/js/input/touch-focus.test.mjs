// A finger or pen tap leaves no focus on the control it pressed; the mouse
// and the keyboard keep theirs (touch-focus.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';

import { createTouchFocus, releasesFocusAfterTap } from './touch-focus.js';

// A small stand-in for the DOM: elements with a parent, focus and blur.
function makeDoc() {
  const doc = { activeElement: null, focusins: [] };
  const body = el('BODY');
  doc.body = body;
  doc.activeElement = body;
  function el(tagName, attrs = {}, parent = null) {
    const node = {
      nodeType: 1, tagName, type: attrs.type, parent, attrs: { ...attrs }, isConnected: true,
      getAttribute: (k) => (k in node.attrs ? String(node.attrs[k]) : null),
      hasAttribute: (k) => k in node.attrs,
      matches: (sel) => sel.split(',').some((s) => {
        const m = /^\[([a-z-]+)(?:="([^"]*)")?\]$/.exec(s.trim());
        return !!m && (m[2] === undefined ? m[1] in node.attrs : node.attrs[m[1]] === m[2]);
      }),
      closest(sel) { for (let n = node; n; n = n.parent) if (n.matches(sel)) return n; return null; },
      focus() { doc.activeElement = node; doc.focusins.push(node); },
      blur() { if (doc.activeElement === node) doc.activeElement = body; },
    };
    return node;
  }
  doc.el = el;
  return doc;
}

// The tap's events in the order a browser sends them; `work` is the click
// handler's work; the release waits for flush().
function tap(rules, doc, control, { pointerType = 'touch', work = () => {} } = {}) {
  rules.onPointerDown({ pointerType });
  if (control) { control.focus(); rules.onFocusIn({ target: control }); }
  rules.onClick({ isTrusted: true, pointerType, detail: 1 });
  work();
  if (doc.activeElement !== control && doc.activeElement !== doc.body) rules.onFocusIn({ target: doc.activeElement });
}

function setup() {
  const doc = makeDoc();
  const queue = [];
  const rules = createTouchFocus({ doc, schedule: (fn) => queue.push(fn) });
  const flush = () => { while (queue.length) queue.shift()(); };
  return { doc, rules, flush };
}

test('a tapped button, link, tab or list row gives the focus up once its click is done', () => {
  for (const [tag, attrs] of [['BUTTON', {}], ['A', { href: '#' }], ['DIV', { tabindex: '0', role: 'row' }],
    ['INPUT', { type: 'checkbox' }], ['SUMMARY', {}]]) {
    const { doc, rules, flush } = setup();
    const control = doc.el(tag, attrs, doc.body);
    tap(rules, doc, control);
    assert.equal(doc.activeElement, control, 'the click handlers still see the focus where the tap put it');
    flush();
    assert.equal(doc.activeElement, doc.body, `${tag} ${JSON.stringify(attrs)}`);
  }
});

test('a pen tap is a tap; a mouse click and the keyboard keep the focus', () => {
  {
    const { doc, rules, flush } = setup();
    const button = doc.el('BUTTON', {}, doc.body);
    tap(rules, doc, button, { pointerType: 'pen' });
    flush();
    assert.equal(doc.activeElement, doc.body);
  }
  {
    const { doc, rules, flush } = setup();
    const button = doc.el('BUTTON', {}, doc.body);
    tap(rules, doc, button, { pointerType: 'mouse' });
    flush();
    assert.equal(doc.activeElement, button, 'a mouse click keeps the desktop habit');
  }
  {
    // A finger tap first, then Tab to a button and Enter: a key leaves touch mode.
    const { doc, rules, flush } = setup();
    const button = doc.el('BUTTON', {}, doc.body);
    rules.onPointerDown({ pointerType: 'touch' });
    assert.equal(rules.inTouchMode(), true);
    rules.onKeyDown({ key: 'Tab' });
    button.focus();
    rules.onKeyDown({ key: 'Enter' });
    rules.onClick({ isTrusted: true, pointerType: '', detail: 0 });
    flush();
    assert.equal(rules.inTouchMode(), false);
    assert.equal(doc.activeElement, button, 'keyboard focus stays for keyboard users');
  }
  {
    // Older WebViews: a click without pointerType after a touch press.
    const { doc, rules, flush } = setup();
    const button = doc.el('BUTTON', {}, doc.body);
    rules.onPointerDown({ pointerType: 'touch' });
    button.focus();
    rules.onFocusIn({ target: button });
    rules.onClick({ isTrusted: true, detail: 1, target: button });
    flush();
    assert.equal(doc.activeElement, doc.body);
  }
  {
    // A click made by code changes nothing.
    const { doc, rules, flush } = setup();
    const button = doc.el('BUTTON', {}, doc.body);
    rules.onPointerDown({ pointerType: 'touch' });
    button.focus();
    rules.onClick({ isTrusted: false, pointerType: '', detail: 0 });
    flush();
    assert.equal(doc.activeElement, button);
  }
});

test('what the click did with the focus stays: a dialog, a text field', () => {
  {
    const { doc, rules, flush } = setup();
    const opener = doc.el('BUTTON', {}, doc.body);
    const dialog = doc.el('DIV', { role: 'dialog', tabindex: '-1' }, doc.body);
    tap(rules, doc, opener, { work: () => dialog.focus() });
    flush();
    assert.equal(doc.activeElement, dialog, 'the dialog that opened keeps the focus');
  }
  {
    const { doc, rules, flush } = setup();
    const go = doc.el('BUTTON', {}, doc.body);
    const field = doc.el('INPUT', { type: 'text' }, doc.body);
    field.type = 'text';
    tap(rules, doc, go, { work: () => field.focus() });
    flush();
    assert.equal(doc.activeElement, field, 'a field the click put the focus in keeps it (and its keyboard)');
  }
  {
    // A dialog that closes gives the focus back to the button that opened
    // it: after a tap that button does not keep it either.
    const { doc, rules, flush } = setup();
    const opener = doc.el('BUTTON', {}, doc.body);
    const done = doc.el('BUTTON', {}, doc.body);
    tap(rules, doc, done, { work: () => { done.isConnected = false; opener.focus(); } });
    flush();
    assert.equal(doc.activeElement, doc.body);
  }
});

test('a tapped control in a dialog hands the focus to the dialog', () => {
  const { doc, rules, flush } = setup();
  const dialog = doc.el('DIV', { role: 'dialog', tabindex: '-1' }, doc.body);
  const button = doc.el('BUTTON', {}, dialog);
  tap(rules, doc, button);
  flush();
  assert.equal(doc.activeElement, dialog, 'Tab and Escape stay with the dialog');
});

test('a menu keeps the focus: a tap on a submenu row opens it and the menu stays open', () => {
  const { doc, rules, flush } = setup();
  // ContextMenu.jsx: the menu closes when the focus leaves it; a submenu row
  // (role menuitem, tabindex 0) opens on a tap by taking the focus.
  const menu = doc.el('DIV', { role: 'menu', tabindex: '-1' }, doc.body);
  const row = doc.el('DIV', { role: 'menuitem', tabindex: '0', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, menu);
  let closed = false;
  const blur = row.blur;
  row.blur = () => { closed = true; blur(); };
  tap(rules, doc, row, { work: () => { row.attrs['aria-expanded'] = 'true'; row.focus(); } });
  flush();
  assert.equal(doc.activeElement, row);
  assert.equal(closed, false, 'no focusout: the submenu and the menu stay open');
  // An item of a menu, and a control whose popup is open, keep it as well.
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', {}, menu)), false);
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', { role: 'menuitemcheckbox' }, doc.body)), false);
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', { 'aria-expanded': 'true' }, doc.body)), false);
  // A More button whose menu closes on a press elsewhere (PanelMenu.jsx)
  // still lets go, and so does a folded group header.
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', { 'aria-haspopup': 'menu' }, doc.body)), true);
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', { 'aria-expanded': 'false' }, doc.body)), true);
});

test('a tap keeps its hands off a control it did not press', () => {
  const { doc, rules, flush } = setup();
  const button = doc.el('BUTTON', {}, doc.body);
  const row = doc.el('DIV', {}, doc.body);
  // The keyboard put the focus on the button; a finger then taps a row that
  // takes no focus.
  rules.onKeyDown({ key: 'Tab' });
  button.focus();
  rules.onFocusIn({ target: button });
  rules.onPointerDown({ pointerType: 'touch' });
  rules.onClick({ isTrusted: true, pointerType: 'touch', detail: 1, target: row });
  flush();
  assert.equal(doc.activeElement, button);
  // A tap on the focused button itself (or on its icon) is a press of it.
  rules.onPointerDown({ pointerType: 'touch' });
  const icon = doc.el('SPAN', {}, button);
  button.contains = (n) => { for (let x = n; x; x = x.parent) if (x === button) return true; return false; };
  rules.onClick({ isTrusted: true, pointerType: 'touch', detail: 1, target: icon });
  flush();
  assert.equal(doc.activeElement, doc.body);
});

test('menus, notes and the length editor keep a tap\'s focus while open', () => {
  // Every focusout handler in the editor and the add-on: a new one that
  // closes something on focus loss must keep a tap's focus too.
  const root = new URL('../../', import.meta.url);
  const found = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const url = new URL(name, dir);
      if (statSync(url).isDirectory()) { if (name !== 'node_modules') walk(new URL(`${name}/`, dir)); continue; }
      if (!/\.(js|jsx|ts)$/.test(name) || /\.test\./.test(name)) continue;
      if (/onFocusOut|on:focusout|'focusout'/.test(readFileSync(url, 'utf8'))) found.push(url.pathname.split('/').slice(-2).join('/'));
    }
  };
  walk(new URL('js/', root));
  assert.deepEqual(found.sort(), [
    'components/ContextMenu.jsx', // role="menu" and role="menuitem": kept
    'components/StickyNotePopup.jsx', // data-keep-tap-focus: kept
    'components/TooltipLayer.jsx', // hides the focused control's tooltip
    'tablet/TabletPropertiesPane.jsx', // a field left ends its run of - and + steps, closes nothing
    'text/page-paint-live.js', // a class on the root, closes nothing
    'tools/distance-label-editor.js', // data-keep-tap-focus: kept
  ]);
  const menu = readFileSync(new URL('js/solid/components/ContextMenu.jsx', root), 'utf8');
  assert.match(menu, /role="menuitem" tabIndex=\{props\.disabled \? -1 : 0\}/);
  assert.match(menu, /class="context-menu"[\s\S]{0,120}role="menu"/);
  const length = readFileSync(new URL('js/tools/distance-label-editor.js', root), 'utf8');
  assert.match(length, /form\.setAttribute\('data-keep-tap-focus', ''\)/);
  assert.match(length, /form\.addEventListener\('focusout'/);
  const note = readFileSync(new URL('js/solid/components/StickyNotePopup.jsx', root), 'utf8');
  assert.match(note, /class="sticky-popup"\s+data-keep-tap-focus=""/);
  assert.match(note, /onFocusOut=\{\(\) => setFocused\(false\)\}/);
});

test('fields, selects and the places the app focuses itself keep a tap\'s focus', () => {
  const doc = makeDoc();
  const input = (type) => { const n = doc.el('INPUT', { type }, doc.body); n.type = type; return n; };
  for (const type of ['text', 'search', 'number', 'range', 'date', 'color', 'file']) {
    assert.equal(releasesFocusAfterTap(input(type)), false, type);
  }
  for (const type of ['button', 'submit', 'reset', 'checkbox', 'radio']) {
    assert.equal(releasesFocusAfterTap(input(type)), true, type);
  }
  assert.equal(releasesFocusAfterTap(doc.el('TEXTAREA', {}, doc.body)), false);
  assert.equal(releasesFocusAfterTap(doc.el('SELECT', {}, doc.body)), false);
  assert.equal(releasesFocusAfterTap(doc.el('DIV', { tabindex: '-1', role: 'dialog' }, doc.body)), false);
  assert.equal(releasesFocusAfterTap(doc.el('DIV', {}, doc.body)), false);
  assert.equal(releasesFocusAfterTap(doc.el('A', {}, doc.body)), false, 'a link without href is not focusable');
  const editable = doc.el('DIV', { contenteditable: 'true' }, doc.body);
  editable.isContentEditable = true;
  assert.equal(releasesFocusAfterTap(editable), false);
  const kept = doc.el('DIV', { 'data-keep-tap-focus': '' }, doc.body);
  assert.equal(releasesFocusAfterTap(doc.el('BUTTON', {}, kept)), false, 'a control can opt out');
  assert.equal(releasesFocusAfterTap(doc.body), false);
  assert.equal(releasesFocusAfterTap(null), false);
});

test('installed at start-up for every list and button, on the window', () => {
  const setup = readFileSync(new URL('../ui/setup.js', import.meta.url), 'utf8');
  assert.match(setup, /import \{ installTouchFocusRelease \} from '\.\.\/input\/touch-focus\.js';/);
  assert.match(setup, /\n\s+installTouchFocusRelease\(\);/);
});
