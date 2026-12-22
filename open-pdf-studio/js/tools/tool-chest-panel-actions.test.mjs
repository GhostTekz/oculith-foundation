// Tool Chest panel actions (the external editor gear and tool menus): rename a set or tool,
// Copy to ▸ another set, and switch a whole set between Properties and
// Drawing Mode. Stored in the existing preset/set storage format.
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('rename, copy to a set and set-wide mode keep the storage format', async () => {
  const values = new Map();
  const previousStorage = globalThis.localStorage;
  globalThis.localStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  try {
    const tools = await import(`./tool-chest-presets.js?panel=${Date.now()}`);
    const arch = tools.createToolSet('Architect Review');
    const eng = tools.createToolSet('Engineer Review');
    const line = tools.saveToolPreset({ type: 'line', strokeColor: '#aa0000', lineWidth: 2, startX: 0, startY: 0,
      endX: 40, endY: 0, page: 1 }, 'Red line', arch.id);
    const box = tools.saveToolPreset({ type: 'box', strokeColor: '#0000aa', x: 0, y: 0, width: 20, height: 10,
      page: 1 }, 'Blue box', arch.id);
    const note = tools.saveToolPreset({ type: 'highlight', color: '#ffff00' }, 'Marker', arch.id);
    assert.ok(line?.geometry && box?.geometry && note && !note.geometry);

    // Rename a set: unique, trimmed, no control characters; My Tools cannot be renamed.
    assert.equal(tools.renameToolSet(arch.id, '  Architect  ')?.name, 'Architect');
    assert.equal(tools.renameToolSet(arch.id, 'engineer review'), null, 'names stay unique');
    assert.equal(tools.renameToolSet(arch.id, 'Bad\u0007name'), null);
    assert.equal(tools.renameToolSet(tools.DEFAULT_TOOL_SET_ID, 'Mine'), null);
    assert.deepEqual(JSON.parse(values.get('oculith-tool-chest-sets-v1')).map(set => set.name), ['Architect', 'Engineer Review']);

    // Rename a tool.
    assert.equal(tools.renameToolPreset(line.id, ' Red dimension ')?.name, 'Red dimension');
    assert.equal(tools.renameToolPreset(line.id, '   '), null);

    // Copy to: a new id at the end of the target set; the original stays.
    const copy = tools.copyToolPreset(line.id, eng.id);
    assert.ok(copy && copy.id !== line.id);
    assert.equal(copy.setId, eng.id);
    assert.deepEqual(copy.geometry, line.geometry);
    assert.equal(tools.copyToolPreset(line.id, 'set_missing'), null);
    assert.equal(tools.getToolChestPresets().filter(p => p.setId === arch.id).length, 3);

    // Set-wide Drawing Mode: only tools with geometry switch.
    assert.equal(tools.setToolSetMode(arch.id, 'drawing'), 2);
    const byId = id => tools.getToolChestPresets().find(p => p.id === id);
    assert.deepEqual([byId(line.id).mode, byId(box.id).mode, byId(note.id).mode], ['drawing', 'drawing', 'properties']);
    assert.equal(byId(copy.id).mode, 'properties', 'other sets are untouched');
    assert.equal(tools.setToolSetMode(arch.id, 'drawing'), 0);
    assert.equal(tools.setToolSetMode(arch.id, 'properties'), 2);
    assert.equal(tools.setToolSetMode(arch.id, 'sideways'), 0);

    // The stored presets still load through the cleaner (fresh module).
    const reloaded = await import(`./tool-chest-presets.js?panel-reload=${Date.now()}`);
    assert.equal(reloaded.getToolChestPresets().length, 4);
    assert.equal(reloaded.getToolChestSets().length, 3);
  } finally {
    globalThis.localStorage = previousStorage;
  }
});

test('read-only starter tools can be copied and saved without modifying the installed set', async () => {
  const previous = globalThis.localStorage;
  const saved = new Map();
  globalThis.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value) };
  try {
    const store = await import('./tool-chest-presets.js?panel-starter');
    store.installBundledToolSets([{ name: 'Electrical', tools: [
      { name: 'Door', tool: 'count', style: { markerStyle: 'dot', color: '#663300' } },
      { name: 'Panel', tool: 'box', style: { strokeColor: '#0011ff' },
        geometry: { kind: 'box', width: 20, height: 10, rotation: 0 }, mode: 'drawing', layer: 'Power' },
    ] }]);
    const [door, panel] = store.getToolChestPresets();
    const copy = store.copyToolPreset(door.id, store.DEFAULT_TOOL_SET_ID);
    assert.ok(copy);
    assert.deepEqual(copy.style, door.style);
    assert.notEqual(copy.id, door.id);
    assert.equal(store.copyToolPreset(copy.id, door.setId), null);
    assert.equal(store.deleteToolPreset(door.id), false);
    assert.equal(store.moveToolPreset(door.id, store.DEFAULT_TOOL_SET_ID), null);
    assert.equal(store.copyToolSetToMyTools(door.setId), 2);
    const reloaded = await import('./tool-chest-presets.js?panel-starter-reload');
    const all = reloaded.getToolChestPresets();
    assert.equal(all.length, 3, 'only independent copies enter local storage');
    assert.equal(new Set(all.map(tool => tool.id)).size, all.length);
    assert.ok(all.every(tool => tool.setId === store.DEFAULT_TOOL_SET_ID));
    assert.deepEqual(all[2], { ...panel, id: all[2].id, setId: store.DEFAULT_TOOL_SET_ID });
  } finally {
    globalThis.localStorage = previous;
  }
});

test('starter sets do not use local slots, and a set that does not fit leaves no partial copy', async () => {
  const previous = globalThis.localStorage;
  const saved = new Map();
  let writes = 0;
  globalThis.localStorage = { getItem: key => saved.get(key), setItem: (key, value) => { writes++; saved.set(key, value); } };
  try {
    const store = await import('./tool-chest-presets.js?panel-capacity');
    const line = { name: 'Line', tool: 'line', style: { strokeColor: '#001122' } };
    saved.set('oculith-tool-chest-sets-v1', JSON.stringify(Array.from({ length: store.MAX_TOOL_SETS - 1 },
      (_, i) => ({ id: 'set_' + i, name: 'Sheet ' + i }))));
    saved.set('oculith-tool-chest-presets-v1', JSON.stringify(Array.from({ length: store.MAX_TOOL_CHEST_TOOLS - 1 },
      (_, i) => ({ ...line, id: 'line-' + i, setId: store.DEFAULT_TOOL_SET_ID }))));
    store.installBundledToolSets([{ name: 'Styles', tools: [line, { ...line, name: 'Other' }] }]);
    const pack = store.getToolChestSets().find(set => set.bundled);
    assert.equal(store.canAddToolSet(), true);
    assert.equal(store.canAddToolPresets(), true);
    assert.equal(store.copyToolSetToMyTools(pack.id), null);
    assert.equal(writes, 0, 'even the first tool must not have been written');
    assert.equal(store.getToolChestPresets().length, store.MAX_TOOL_CHEST_TOOLS + 1);
    const lastSet = store.createToolSet('Last');
    assert.ok(lastSet);
    assert.equal(store.canAddToolSet(), false);
    assert.ok(store.copyToolPreset('line-0', lastSet.id));
    assert.equal(store.canAddToolPresets(), false);
    assert.equal(store.copyToolPreset('line-0', lastSet.id), null);
    assert.equal(writes, 2);
  } finally {
    globalThis.localStorage = previous;
  }
});
