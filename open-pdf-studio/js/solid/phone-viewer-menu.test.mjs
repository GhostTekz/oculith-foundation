// The phone viewer's menu (MobileApp.jsx) on a phone: every item either
// does something in the viewer itself (Open, Preferences) or runs a
// registered command, and an item whose command is off here
// (capabilities.js: Print on a phone or tablet) is not shown. No item sends
// an event for someone else to act on: nothing listened to those.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.location = { search: '?mobile' };
globalThis.screen = { width: 412, height: 915 };

const { commandAvailable } = await import('../core/capabilities.js');
const { getCommand } = await import('./commands/registry.js');
await import('./commands/index.js');

const source = readFileSync(new URL('./MobileApp.jsx', import.meta.url), 'utf8');
const drawer = source.slice(source.indexOf('class="mobile-drawer-items"'), source.indexOf('{/* Mobile preferences'));
const handlerBody = (name) => {
  const at = source.indexOf(`function ${name}(`);
  assert.ok(at >= 0, `${name} is defined`);
  return source.slice(at, source.indexOf('\n  }\n', at));
};

// The items: what each one's onClick runs, with the handler it names.
const items = [...drawer.matchAll(/<button class="mobile-drawer-item" onClick=\{(.+?)\}>\s*$/gm)].map((m) => {
  const click = m[1];
  const named = /^(handle\w+)$/.exec(click)?.[1];
  const body = named ? handlerBody(named) : click;
  const command = /runMenuCommand\('([\w.]+)'\)/.exec(body)?.[1] ?? null;
  return { click, body, command, at: m.index };
});

// What the viewer does itself, without a command.
const VIEWER_ACTIONS = [/^handleOpen$/, /setPrefsOpen\(true\)/];

test('the phone viewer is what runs here, with the menu items found', () => {
  assert.equal(commandAvailable('file.save'), true);
  assert.ok(items.length >= 5, `found ${items.length} menu items`);
});

test('no menu item sends an event; each runs a command or a viewer action', () => {
  for (const item of items) {
    assert.doesNotMatch(item.body, /dispatchEvent/, `${item.click} sends an event`);
    assert.ok(item.command || VIEWER_ACTIONS.some((re) => re.test(item.click)),
      `${item.click} runs no command and is no viewer action`);
  }
});

test('a command item is shown only where its command is offered, and runs a registered command there', () => {
  const commands = items.filter((i) => i.command);
  assert.ok(commands.length >= 4);
  for (const { command, at } of commands) {
    // The nearest condition before the item is its own.
    const before = drawer.slice(0, at);
    const shown = before.lastIndexOf(`<Show when={offered('${command}')}>`);
    assert.ok(shown >= 0 && !drawer.slice(shown, at).includes('</Show>'),
      `${command} is inside <Show when={offered('${command}')}>`);
    if (commandAvailable(command)) assert.ok(getCommand(command), `${command} is registered`);
  }
  assert.match(source, /const offered = \(id\) => commandAvailable\(id\);/);
});

test('on a phone Print is hidden: its command is off here, the others are offered', () => {
  const ids = items.filter((i) => i.command).map((i) => i.command).sort();
  assert.deepEqual(ids, ['file.close', 'file.print', 'file.save', 'file.saveAs', 'oculith.about']);
  assert.equal(commandAvailable('file.print'), false);
  assert.ok(!getCommand('file.print'), 'Print is not registered here');
  for (const id of ['file.close', 'file.save', 'file.saveAs', 'oculith.about']) assert.equal(commandAvailable(id), true, id);
});

// The tools sheet: its items sent set-tool events nothing listened to. Each
// now runs a registered markup command, shown only where it is offered, or
// picks Select text as the navigation bar does (setTool).
const toolsSheet = source.slice(source.indexOf('class="mobile-tools-menu"'), source.indexOf('{/* Go-to-page dialog */}'));
const tools = [...toolsSheet.matchAll(/<button class="mobile-tools-item"[^>]*onClick=\{(.+?)\}>\s*$/gm)].map((m) => ({
  click: m[1],
  command: /runToolCommand\('([\w.]+)'\)/.exec(m[1])?.[1] ?? null,
  tool: /pickTool\('(\w+)'\)/.exec(m[1])?.[1] ?? null,
  at: m.index,
}));

test('no tools-sheet item sends an event; each runs a markup command or picks a tool', () => {
  assert.equal(tools.length, 6);
  assert.doesNotMatch(toolsSheet, /dispatchEvent/);
  assert.doesNotMatch(source, /CustomEvent\('set-tool'/);
  for (const t of tools) assert.ok(t.command || t.tool, `${t.click} runs nothing`);
  assert.deepEqual(tools.map((t) => t.command || t.tool), [
    'tools.markup.highlightText', 'tools.markup.underlineText', 'tools.markup.strikeoutText',
    'tools.markup.pen', 'tools.markup.textBox', 'selectText',
  ]);
});

test('each tools-sheet command is registered and offered on a phone, and shown only where offered', () => {
  for (const { command, at } of tools.filter((t) => t.command)) {
    const shown = toolsSheet.slice(0, at).lastIndexOf(`<Show when={offered('${command}')}>`);
    assert.ok(shown >= 0 && !toolsSheet.slice(shown, at).includes('</Show>'), `${command} is inside offered()`);
    assert.equal(commandAvailable(command), true, `${command} is offered on a phone`);
    assert.ok(getCommand(command), `${command} is registered`);
  }
  // Select text is the tool the navigation bar picks (NavigationBar.jsx).
  const nav = readFileSync(new URL('./components/NavigationBar.jsx', import.meta.url), 'utf8');
  assert.match(nav, /setTool\('selectText'\)/);
});
