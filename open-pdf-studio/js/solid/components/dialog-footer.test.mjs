// One footer order in every dialog: [other …] [Primary] [Cancel/Close] on
// Windows and Linux, [other …] [Cancel/Close] [Primary] on macOS.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { footerRoles, orderFooter } from './dialog-footer.js';

function node(tag, { text = '', className = '', action, children = [] } = {}) {
  const n = { tagName: tag, textContent: text, className, dataset: action ? { dialogAction: action } : {}, style: {}, children,
    contains(o) { return o === n || children.some((c) => c.contains(o)); },
    matches: () => false,
    querySelectorAll(sel) {
      const all = children.flatMap((c) => [c, ...c.querySelectorAll('*')]);
      if (sel === 'button') return all.filter((c) => c.tagName === 'BUTTON');
      if (sel === '[data-dialog-ordered]') return all.filter((c) => c.dataset.dialogOrdered);
      return all;
    },
    querySelector(sel) { return sel.includes('spacer') ? (this.querySelectorAll('*').find((c) => /spacer/.test(c.className)) || null) : null; },
  };
  return n;
}
const btn = (text, opts = {}) => node('BUTTON', { text, ...opts });
const LABELS = ['Cancel', 'Close'];

test('Windows and Linux: the primary sits just before Cancel, Cancel last, other actions at the left', () => {
  const reset = btn('Reset to Defaults');
  const cancel = btn('Cancel');
  const save = btn('Save', { className: 'pref-btn pref-btn-primary' });
  const right = node('DIV', { children: [cancel, save] });
  const footer = node('DIV', { children: [reset, right] });
  const { primary, dismiss } = orderFooter(footer, LABELS, { mac: false });
  assert.equal(primary, save);
  assert.equal(dismiss, cancel);
  assert.equal(save.style.order, '1');
  assert.equal(cancel.style.order, '2');
  assert.equal(reset.style.marginInlineEnd, 'auto');
});

test('macOS: Cancel sits just before the primary, the primary last, other actions at the left', () => {
  const reset = btn('Reset to Defaults');
  const cancel = btn('Cancel');
  const save = btn('Save', { className: 'pref-btn pref-btn-primary' });
  const footer = node('DIV', { children: [reset, node('DIV', { children: [save, cancel] })] });
  orderFooter(footer, LABELS, { mac: true });
  assert.equal(cancel.style.order, '1');
  assert.equal(save.style.order, '2');
  assert.equal(reset.style.marginInlineEnd, 'auto');
  // Switching platform re-orders the same footer.
  orderFooter(footer, LABELS, { mac: false });
  assert.equal(save.style.order, '1');
  assert.equal(cancel.style.order, '2');
});

test('the platform comes from the editor\'s macOS check', () => {
  const src = readFileSync(new URL('./dialog-footer.js', import.meta.url), 'utf8');
  assert.match(src, /import \{ isMacPlatform \} from '\.\.\/commands\/shortcut-display\.js';/);
  assert.match(src, /\{ mac = isMacPlatform\(\) \} = \{\}/);
});

test('an unmarked button before Cancel stays before it; marks override the label rules', () => {
  const cancel = btn('Cancel');
  const apply = btn('Apply');
  orderFooter(node('DIV', { children: [cancel, apply] }), LABELS, { mac: false });
  assert.equal(cancel.style.order, '2');
  assert.equal(apply.style.order, undefined);
  const ok = btn('OK', { action: 'primary' });
  const annuleren = btn('Annuleren', { action: 'cancel' });
  assert.deepEqual(footerRoles(node('DIV', { children: [annuleren, btn('Toepassen'), ok] }), LABELS), { primary: ok, dismiss: annuleren });
});

test('a primary Close is the safe button; a footer with its own spacer keeps its layout', () => {
  const refresh = btn('Refresh');
  const close = btn('Close', { className: 'pref-btn pref-btn-primary' });
  const r = orderFooter(node('DIV', { children: [refresh, close] }), LABELS);
  assert.equal(r.dismiss, close);
  assert.equal(r.primary, null);
  const prev = btn('Previous');
  orderFooter(node('DIV', { children: [prev, node('SPAN', { className: 'spacer' }), btn('Close')] }), LABELS);
  assert.equal(prev.style.marginInlineEnd, undefined);
});

test('Dialog.jsx orders its footer, caps the height and right-aligns the buttons', () => {
  const src = readFileSync(new URL('./Dialog.jsx', import.meta.url), 'utf8');
  assert.match(src, /orderFooter\(footerRef, dismissLabels\(\)\)/);
  assert.match(src, /new MutationObserver/);
  assert.match(src, /classList\.add\('modal-capped'\)/);
  const css = readFileSync(new URL('../../../styles/dialogs.css', import.meta.url), 'utf8');
  assert.match(css, /max-height: min\(85vh, calc\(100% - 16px\)\);/);
  assert.match(css, /\.modal-footer \{\n  display: flex;\n  flex-shrink: 0;\n  justify-content: flex-end;/);
});
