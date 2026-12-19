import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

import { MCP_STANDAARD, migrateAiLinkDefault } from './mcp-standaard.js';
import { voegSamenMetStandaarden } from './preferences-merge.js';

test('the AI link is off on a new install', () => {
  assert.equal(MCP_STANDAARD.mcpEnabled, false);
  assert.equal(MCP_STANDAARD.mcpPort, 9223);
});

test('a new install (nothing stored) gets the link off, and is marked so it is never migrated', () => {
  for (const stored of [null, {}]) {
    const merged = voegSamenMetStandaarden(MCP_STANDAARD, stored);
    assert.equal(merged.mcpEnabled, false);
    assert.equal(merged.mcpOffByDefault, true);
  }
  // The user turns it on; the next start loads what was saved and leaves it on.
  const saved = { ...voegSamenMetStandaarden(MCP_STANDAARD, null), mcpEnabled: true };
  assert.equal(migrateAiLinkDefault(saved), false);
  assert.equal(saved.mcpEnabled, true);
});

test('an install that never changed the setting goes off once', () => {
  // Stored whole while the default was on: indistinguishable from the default.
  const stored = { mcpEnabled: true, mcpPort: 9223, theme: 'x' };
  assert.equal(migrateAiLinkDefault(stored), true);
  assert.deepEqual(stored, { mcpEnabled: false, mcpPort: 9223, theme: 'x', mcpOffByDefault: true });
  // Preferences from before the setting existed.
  const older = { theme: 'x' };
  assert.equal(migrateAiLinkDefault(older), false);
  assert.equal(voegSamenMetStandaarden(MCP_STANDAARD, older).mcpEnabled, false);
});

test('a link the user set up or turned on stays on', () => {
  // A port of the user's own shows the link was set up on purpose.
  const ownPort = { mcpEnabled: true, mcpPort: 9300 };
  assert.equal(migrateAiLinkDefault(ownPort), false);
  assert.equal(ownPort.mcpEnabled, true);
  // Turned on again after the change: the next starts leave it on.
  const turnedOn = { mcpEnabled: true, mcpPort: 9223 };
  migrateAiLinkDefault(turnedOn);
  turnedOn.mcpEnabled = true; // the user, in Settings
  assert.equal(migrateAiLinkDefault(turnedOn), false);
  assert.equal(voegSamenMetStandaarden(MCP_STANDAARD, turnedOn).mcpEnabled, true);
});

test('a stored "off" stays off and nothing is passed a second time', () => {
  const off = { mcpEnabled: false, mcpPort: 9223 };
  assert.equal(migrateAiLinkDefault(off), false);
  assert.equal(off.mcpEnabled, false);
  assert.equal(migrateAiLinkDefault(null), false);
});

test('preferences.js applies the one-time change before merging with the defaults', () => {
  const bron = readFileSync(new URL('./preferences.js', import.meta.url), 'utf8');
  assert.ok(bron.indexOf('migrateAiLinkDefault(loaded)') > 0);
  assert.ok(bron.indexOf('migrateAiLinkDefault(loaded)') < bron.indexOf('voegSamenMetStandaarden(DEFAULT_PREFERENCES, loaded)'));
});

test('een opgeslagen "uit" blijft uit na het samenvoegen met de standaarden', () => {
  const samen = voegSamenMetStandaarden(MCP_STANDAARD, { mcpEnabled: false, theme: 'x' });
  assert.equal(samen.mcpEnabled, false);
  assert.equal(samen.mcpPort, 9223);
  assert.equal(samen.theme, 'x');
});

test('een opgeslagen eigen poort blijft staan', () => {
  assert.equal(voegSamenMetStandaarden(MCP_STANDAARD, { mcpPort: 9300 }).mcpPort, 9300);
});

test('DEFAULT_PREFERENCES neemt de MCP-standaard over en overschrijft hem niet', () => {
  const bron = readFileSync(new URL('./constants.ts', import.meta.url), 'utf8');
  assert.match(bron, /\.\.\.MCP_STANDAARD/);
  assert.doesNotMatch(bron, /^\s*mcpEnabled\s*:/m);
  assert.doesNotMatch(bron, /^\s*mcpPort\s*:/m);
});

test('preferences.js voegt opgeslagen voorkeuren samen via de gedeelde regel', () => {
  const bron = readFileSync(new URL('./preferences.js', import.meta.url), 'utf8');
  assert.match(bron, /voegSamenMetStandaarden\(DEFAULT_PREFERENCES, loaded\)/);
});

test('turning the link off denies the cards it still had waiting', async () => {
  const { denyLinkApprovals } = await import('./mcp-standaard.js');
  const seen = [];
  const cards = [{ id: 1, route: 'link' }, { id: 2, route: 'local' }, { id: 3, route: 'addon-route' }];
  const hook = { denyApprovals: (pick) => { const hit = cards.filter(pick); seen.push(...hit.map((c) => c.id)); return hit.length; } };
  assert.equal(await denyLinkApprovals(async () => hook), 1);
  assert.deepEqual(seen, [1], 'only the cards of the settings\' link');
  assert.equal(await denyLinkApprovals(async () => { throw new Error('not loaded'); }), 0);
  const bron = readFileSync(new URL('./mcp-koppeling.js', import.meta.url), 'utf8');
  assert.match(bron, /if \(!status\?\.actief\) await denyLinkApprovals\(\)/);
});
