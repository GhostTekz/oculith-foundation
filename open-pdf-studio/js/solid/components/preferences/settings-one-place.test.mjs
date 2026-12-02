// Settings in one place (the UI audit's A5): the AI link, file associations,
// the theme and the measurement display live in the Settings window; the
// menu entries are shortcuts to its pages, and every scale surface opens the
// one Set Scale dialog. Read from the sources, so it runs without the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => readFileSync(path.join(app, rel), 'utf8');

test('the AI link has one page, Settings ▸ AI link; Help ▸ AI Connections opens it', () => {
  const general = read('js/solid/components/preferences/GeneralTab.jsx');
  assert.doesNotMatch(general, /mcpEnabled|ai-connections/, 'not on General any more');
  const tab = read('js/solid/components/preferences/AiLinkTab.jsx');
  assert.match(tab, /p\.mcpEnabled\[1\]/);
  assert.match(tab, /AiConnectionsBody/);
  const prefs = read('js/solid/components/preferences/PreferencesDialog.jsx');
  assert.match(prefs, /\{ id: 'ai', key: 'tabs\.aiLink' \}/);
  const help = read('js/solid/commands/oculith.js');
  assert.match(help, /id: 'help\.aiConnections'[\s\S]*?showPreferencesDialog\('ai'\)/);
  assert.match(help, /id: 'help\.fileAssociations'[\s\S]*?showPreferencesDialog\('fileassoc'\)/);
  // The old dialog id is a way to that page, not a second panel.
  const dialog = read('js/solid/components/dialogs/AiConnectionsDialog.jsx');
  assert.match(dialog, /export default function AiConnectionsDialog\(\) \{\s*onMount\(\(\) => \{\s*closeDialog\('ai-connections'\);\s*openDialog\('preferences', \{ tab: 'ai' \}\);/);
});

test('theme and measurement display: quick switches stay, and each ends with the way to its Settings page', () => {
  const menus = read('js/solid/commands/menus.js');
  assert.match(menus, /sub\('theme', \['view\.themeDark', 'view\.themeLight', '-', 'view\.themeSettings'\]\)/);
  assert.match(read('js/solid/commands/view.js'), /id: 'view\.themeSettings'[\s\S]*?showPreferencesDialog\('general'\)/);
  const annotations = read('js/solid/components/preferences/AnnotationsTab.jsx');
  assert.match(annotations, /p\.measureDisplayUnit\[0\]/);
  assert.match(annotations, /p\.measureDualUnits\[0\]/);
  assert.match(read('js/solid/components/StatusBar.jsx'), /openDialog\('preferences', \{ tab: 'annotations', subTab: 'measurement' \}\)/);
});

test('every scale surface opens the one Set Scale dialog', () => {
  const files = [];
  const walk = (dir) => {
    for (const e of readdirSync(path.join(app, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, e.name);
      if (e.isDirectory()) walk(rel);
      else if (/\.(js|jsx|ts|tsx)$/.test(e.name) && !/\.test\./.test(e.name)) files.push(rel);
    }
  };
  walk('js');
  const openers = files.filter((f) => /openDialog\('setScale'/.test(read(f)));
  assert.deepEqual(openers, ['js/annotations/measurement.js'], 'only showSetScaleDialog / the calibration opens it');
  for (const f of ['js/ui/chrome/scale-chip.js', 'js/solid/commands/tools.js', 'js/solid/components/left-panel/panels/MeasurementsPanel.jsx']) {
    assert.match(read(f), /showSetScaleDialog/, f);
  }
});
