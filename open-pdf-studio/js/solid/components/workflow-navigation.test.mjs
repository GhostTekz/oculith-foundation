import assert from 'node:assert/strict';
import test from 'node:test';
import { panelMenuAction, workflowDirection } from './workflow-navigation.js';

const key = name => ({
  key: name,
  preventDefault() { this.prevented = true; },
  stopPropagation() { this.stopped = true; },
});

test('workflow keys do not also nudge a selection or change the drawing page', () => {
  for (const name of ['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End']) {
    const e = key(name);
    assert.equal(workflowDirection(e), name);
    assert.ok(e.stopped && e.prevented);
  }
  const save = key('s');
  assert.equal(workflowDirection(save), null);
  assert.ok(!save.stopped && !save.prevented);
});

test('More skips headings, dividers and disabled commands, wraps, and protects the selection', () => {
  const items = [{ heading: 'Tools' }, { label: 'Line' }, { separator: true }, { disabled: true }, { label: 'Arc' }];
  const act = (name, i) => {
    const e = key(name);
    const action = panelMenuAction(e, items, i, true);
    assert.ok(e.stopped, name);
    assert.equal(!!e.prevented, name !== 'Tab');
    return action;
  };
  assert.deepEqual(act('Home', 4), { type: 'move', index: 1 });
  assert.deepEqual(act('ArrowDown', 1), { type: 'move', index: 4 });
  assert.deepEqual(act('ArrowDown', 4), { type: 'move', index: 1 });
  assert.deepEqual(act('ArrowUp', 1), { type: 'move', index: 4 });
  assert.deepEqual(act('End', 1), { type: 'move', index: 4 });
  assert.deepEqual(act('Enter', 1), { type: 'activate' });
  assert.deepEqual(act(' ', 4), { type: 'activate' });
  assert.equal(act('Enter', 3), null);
  assert.equal(act('ArrowRight', 4), null);
  assert.equal(act('Delete', 4), null);
  assert.deepEqual(act('Escape', 4), { type: 'close' });
  assert.deepEqual(act('Tab', 4), { type: 'close' });
});

test('a submenu opens on Right or Enter, Left and Escape return to its parent', () => {
  const items = [{ label: 'Show', items: [{ label: 'Pages' }] }];
  for (const name of ['ArrowRight', 'Enter']) {
    assert.deepEqual(panelMenuAction(key(name), items, 0, true), { type: 'openSubmenu' });
  }
  for (const name of ['ArrowLeft', 'Escape']) {
    assert.deepEqual(panelMenuAction(key(name), items[0].items, 0, false), { type: 'closeSubmenu' });
  }
});
