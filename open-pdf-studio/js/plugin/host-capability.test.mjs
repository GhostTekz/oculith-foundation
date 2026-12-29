import assert from 'node:assert/strict';
import test from 'node:test';
import { installHost } from './host.js';

test('host shares only explicitly published, versioned plug-in functions', () => {
  installHost();
  const host = globalThis.__ocudrawHost;
  assert.equal(host.capability('example.fixture/1'), null);
  const provider = () => ({ count: 2 });
  host.publishCapability('example.fixture/1', provider);
  assert.equal(host.capability('example.fixture/1'), provider);
  assert.throws(() => host.publishCapability('example.fixture/1', provider), /duplicate/);
  assert.throws(() => host.publishCapability('example.fixture', provider), /Invalid/);
  assert.throws(() => host.publishCapability('example.other/1', {}), /Invalid/);
});

test('the drawing revision modules (Compare, slip sheet alignment and carry) are part of the interface', async () => {
  const { provides, loadHostModules, hostModule } = await import('./host.js');
  for (const id of ['js/compare/compare-store.js', 'js/compare/page-label-matches.js', 'js/sets/slip-sheet-carry.js', 'js/sets/slip-sheet-transform.js']) {
    assert.equal(provides(id), true, id);
  }
  await loadHostModules(['js/sets/slip-sheet-transform.js', 'js/compare/page-label-matches.js'], { parallel: true });
  const transform = hostModule('js/sets/slip-sheet-transform.js');
  assert.deepEqual(transform.applyPoint([2, 0, 0, 2, 1, 1], 3, 4), { x: 7, y: 9 });
  assert.equal(typeof hostModule('js/compare/page-label-matches.js').suggestPagePairsByLabel, 'function');
  assert.equal(provides('js/compare/compare-viewport.js'), false);
});

test('a plug-in can ask whether the geometry engine is active', async () => {
  const { provides, loadHostModules, hostModule } = await import('./host.js');
  assert.equal(provides('js/core/geos-engine.js'), true);
  await loadHostModules(['js/core/geos-engine.js']);
  assert.equal(hostModule('js/core/geos-engine.js').hasGeosEngine(), false, 'no desktop shell in this test');
});

test('the conduit fill tables are part of the interface, so a plug-in computes fill as the Properties panel does', async () => {
  const { provides, loadHostModules, hostModule } = await import('./host.js');
  assert.equal(provides('js/annotations/conduit-fill.js'), true);
  assert.equal(provides('js/annotations/code-tables.js'), true);
  assert.equal(provides('js/solid/stores/codeTablesStore.js'), true);
  await loadHostModules(['js/annotations/conduit-fill.js', 'js/annotations/code-tables.js']);
  const fill = hostModule('js/annotations/conduit-fill.js');
  const rows = [{ count: 9, size: '10', insulation: 'THHN' }];
  assert.equal(fill.smallestConduitFor('EMT', rows), null, 'no code tables, no size');
  const { TEST_PACK } = await import('../annotations/code-tables.testhulp.mjs');
  hostModule('js/annotations/code-tables.js').setCodeTables({ pack: TEST_PACK, loadedAt: '2000-01-01T00:00:00.000Z' });
  assert.equal(fill.smallestConduitFor('EMT', rows), '3/4');
  hostModule('js/annotations/code-tables.js').setCodeTables(null);
});

test('incoming revision PDFs can be read and matched through the interface', async () => {
  const { provides, loadHostModules, hostModule } = await import('./host.js');
  for (const id of ['js/pdf/pdf-inspect.js', 'js/pdf/xlsx-read.js', 'js/sets/sheet-title-suggest.js', 'js/sets/slip-sheet-match.js']) {
    assert.equal(provides(id), true, id);
  }
  await loadHostModules(['js/sets/slip-sheet-match.js'], { parallel: true });
  const match = hostModule('js/sets/slip-sheet-match.js');
  assert.equal(match.containsSheetId('SHEET E-101 REV 3', 'E-101'), true);
  assert.equal(provides('js/sets/slip-sheet-run.js'), false, 'running a slip sheet stays with the drawing set confirmation');
});
