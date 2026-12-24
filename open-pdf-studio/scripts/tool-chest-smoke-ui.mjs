// Operate the docked Tool Chest, including when two sets contain identically
// named tools after an import. Lookups stay scoped to the requested section.
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { join } from 'node:path';

export async function startToolChestServer(directory) {
  const port = Number(process.env.TOOL_CHEST_TEST_PORT || 0);
  const server = await createServer({
    cacheDir: process.env.TOOL_CHEST_TEST_CACHE || join(directory, 'vite-cache'),
    server: { host: '127.0.0.1', port, strictPort: !!port, hmr: false, watch: null },
    logLevel: 'error',
  });
  await server.listen();
  return server;
}

export function toolChest(page) {
  const panel = page.locator('.tc-panel:visible');
  const menu = panel.getByTitle('Tool Chest menu', { exact: true });
  const sets = panel.locator('.tc-section[data-kind="set"]');
  // Built-in symbol packs are visible alongside the user's saved sets.
  const localSets = panel.locator('.tc-section[data-kind="set"]:not([data-section^="set:pack_"])');
  const section = (name = 'My Tools') => sets.filter({
    has: page.getByRole('button', { name: name + ' options', exact: true }),
  });
  const item = name => page.getByRole('menuitem', { name, exact: true });
  const tile = (label, set) => section(set).locator('button[data-tool-kind="preset"]').filter({
    has: page.getByText(label, { exact: true }),
  });
  const preset = (label, type, mode = 'Properties', set) => section(set)
    .getByRole('button', { name: label + ' · ' + type + ' · ' + mode + ' Mode' });
  const saveSelected = set => section(set).locator('.tc-add-selected');
  const form = panel.locator('.sp-my-tools-form');
  const openSection = async set => {
    const header = section(set).locator('.tc-section-header');
    if (await header.getAttribute('aria-expanded') === 'false') await header.click();
    await section(set).locator('.tc-tools').waitFor();
  };
  const open = async set => {
    if (!await menu.isVisible()) await page.getByRole('tab', { name: 'Tool Chest', exact: true }).click();
    await menu.waitFor();
    await openSection(set);
  };
  const headerAction = async name => {
    await menu.click();
    await item(name).click();
  };
  const create = async (name, enter = false) => {
    await headerAction('New Tool Set…');
    const input = panel.getByRole('textbox', { name: 'New tool set name' });
    await input.fill(name);
    if (enter) await input.press('Enter');
    else await panel.getByRole('button', { name: 'Create', exact: true }).click();
    await section(name).locator('.tc-tools').waitFor();
  };
  const setAction = async (set, action) => {
    await section(set).getByRole('button', { name: set + ' options', exact: true }).click();
    await item(action).click();
  };
  const context = async (label, set) => {
    await tile(label, set).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit…', exact: true }).waitFor();
  };
  const mode = async (label, next, set, keyboard = false) => {
    const button = tile(label, set);
    const badge = button.locator('.tc-tool-mode');
    assert.equal(await badge.getAttribute('data-mode'), next === 'drawing' ? 'properties' : 'drawing');
    if (keyboard) await button.press('Shift+F10');
    else await context(label, set);
    const command = item(next === 'drawing' ? 'Drawing Mode' : 'Properties Mode');
    assert.equal(await command.getAttribute('aria-checked'), 'false');
    assert.equal(await command.isEnabled(), true);
    if (keyboard) {
      if (next === 'drawing') await page.keyboard.press('ArrowDown');
      assert.equal(await command.evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Space');
    } else await command.click();
    await button.locator('.tc-tool-mode[data-mode="' + next + '"]').waitFor();
  };
  const move = async (label, from, to) => {
    await context(label, from);
    await item('Move to').hover();
    await item(to).click();
    await tile(label, to).waitFor();
    assert.equal(await tile(label, from).count(), 0, 'moving a tool removes it from the previous set');
  };
  return {
    open, openSection, create, localSets, section, setAction, context, item, mode, move,
    saveSelected, tile, preset,
    name: form.getByRole('textbox', { name: 'Name', exact: true }),
    save: () => form.getByRole('button', { name: 'Save', exact: true }).click(),
    headerAction,
    importSet: () => headerAction('Import Tool Set…'),
    exportSet: set => setAction(set, 'Export…'),
    error: panel.getByRole('alert'),
    status: panel.getByRole('status'),
  };
}
