// A panel is on screen as the active tab of an open host, or popped out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('../../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const wl = await import('../../stores/workspaceLayout.js');
const logic = await import('./panelHostLogic.js');
const { panelOnScreen } = await import('./panelOnScreen.js');

test('only the active tab of an open host, or a popped-out panel, is on screen', () => {
  const l = wl.createProfileLayout('oculith');
  assert.equal(panelOnScreen('toolChest', l, []), true, 'the active left tab');
  assert.equal(panelOnScreen('measurements', l, []), false, 'a left tab behind another');
  const shown = logic.withTabClicked(l, 'left', 'measurements');
  assert.equal(panelOnScreen('measurements', shown, []), true, 'its tab clicked');
  assert.equal(panelOnScreen('measurements', logic.withTabClicked(shown, 'left', 'measurements'), []), false, 'clicked again: the host folds');
  assert.equal(panelOnScreen('measurements', l, ['measurements']), true, 'popped out into its own window');
  assert.equal(panelOnScreen('spaces', l, ['measurements']), false);
});
