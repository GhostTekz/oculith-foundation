import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buttonSpec, installParentedDialogs, parentedDialogs } from './native-dialog-parent.js';

function recorder(answer) {
  const calls = [];
  const invoke = async (command, args) => { calls.push({ command, args }); return answer; };
  return { calls, invoke };
}

function fakeWindow(type, answer = 'Ok', has = true) {
  const rec = recorder(answer);
  const calls = rec.calls;
  const invoke = async (command, args) => {
    if (command === 'parented_dialogs_available') { calls.push({ command }); return has; }
    return rec.invoke(command, args);
  };
  const plugin = { message: () => 'plugin', ask: () => 'plugin', confirm: () => 'plugin', open: () => 'plugin', save: () => 'plugin' };
  const win = {
    __TAURI__: { dialog: plugin, core: { invoke }, os: { type: () => type } },
    navigator: { userAgent: '' },
    alert: null,
    confirm: null,
  };
  return { win, plugin, calls };
}

test('button sets are sent as the plugin sends them', () => {
  assert.equal(buttonSpec(undefined), undefined);
  assert.equal(buttonSpec('YesNo'), 'YesNo');
  assert.deepEqual(buttonSpec({ ok: 'Restore', cancel: 'Discard' }), { OkCancelCustom: ['Restore', 'Discard'] });
  assert.deepEqual(buttonSpec({ yes: 'Save', no: "Don't Save", cancel: 'Cancel' }), { YesNoCancelCustom: ['Save', "Don't Save", 'Cancel'] });
  assert.deepEqual(buttonSpec({ ok: 'Close' }), { OkCustom: 'Close' });
});

test('a three-button box goes to the parented command and returns its answer', async () => {
  const { calls, invoke } = recorder('Save');
  const boxes = parentedDialogs(invoke);
  const answer = await boxes.message('Save changes to "a.pdf"?', {
    title: 'Save Changes', kind: 'warning', buttons: { yes: 'Save', no: "Don't Save", cancel: 'Cancel' },
  });
  assert.equal(answer, 'Save');
  assert.deepEqual(calls, [{
    command: 'parented_message',
    args: { message: 'Save changes to "a.pdf"?', title: 'Save Changes', kind: 'warning', buttons: { YesNoCancelCustom: ['Save', "Don't Save", 'Cancel'] } },
  }]);
});

test('ask and confirm answer true only for their ok button', async () => {
  const restore = recorder('Restore');
  assert.equal(await parentedDialogs(restore.invoke).ask('Restore?', { title: 'Recover', okLabel: 'Restore', cancelLabel: 'Discard' }), true);
  assert.deepEqual(restore.calls[0].args.buttons, { OkCancelCustom: ['Restore', 'Discard'] });
  const closed = recorder('Cancel');
  assert.equal(await parentedDialogs(closed.invoke).ask('Remove?', 'Remove'), false);
  assert.equal(closed.calls[0].args.buttons, 'YesNo');
  assert.equal(closed.calls[0].args.title, 'Remove');
  const yes = recorder('Yes');
  assert.equal(await parentedDialogs(yes.invoke).ask('Remove?'), true);
  const ok = recorder('Ok');
  assert.equal(await parentedDialogs(ok.invoke).confirm('Go on?'), true);
  assert.equal(ok.calls[0].args.buttons, 'OkCancel');
});

test('a message with an ok label shows that one button', async () => {
  const { calls, invoke } = recorder('Close');
  await parentedDialogs(invoke).message('Done', { title: 'Export', okLabel: 'Close' });
  assert.deepEqual(calls[0].args.buttons, { OkCustom: 'Close' });
  await parentedDialogs(invoke).message('Done', 'Export');
  assert.equal(calls[1].args.title, 'Export');
  assert.equal(calls[1].args.buttons, undefined);
});

test('file boxes go to the parented command with their options', async () => {
  const { calls, invoke } = recorder(['a.pdf']);
  const boxes = parentedDialogs(invoke);
  const options = { multiple: true, filters: [{ name: 'PDF', extensions: ['pdf'] }] };
  assert.deepEqual(await boxes.open(options), ['a.pdf']);
  await boxes.save({ defaultPath: 'copy.pdf' });
  await boxes.open();
  assert.deepEqual(calls, [
    { command: 'parented_file_dialog', args: { save: false, options } },
    { command: 'parented_file_dialog', args: { save: true, options: { defaultPath: 'copy.pdf' } } },
    { command: 'parented_file_dialog', args: { save: false, options: {} } },
  ]);
});

test('on Linux every plugin box and the window boxes are replaced', async () => {
  const { win, plugin, calls } = fakeWindow('linux', 'Ok', true);
  assert.equal(installParentedDialogs(win), true);
  for (const name of ['message', 'ask', 'confirm', 'open', 'save']) assert.notEqual(await plugin[name](), 'plugin');
  assert.equal(await win.confirm('Go on?'), true);
  win.alert('Done');
  await new Promise((resolve) => { setTimeout(resolve, 0); });
  assert.ok(calls.every((c) => c.command.startsWith('parented_')));
  assert.ok(calls.some((c) => c.args?.message === 'Done'));
  // The shell is asked once.
  assert.equal(calls.filter((c) => c.command === 'parented_dialogs_available').length, 1);
});

test('on Linux, a shell without the parented commands keeps the plugin boxes', async () => {
  // A page run without them (a test shell answering null) must keep its own boxes.
  const { win, plugin, calls } = fakeWindow('linux', 'Ok', null);
  win.confirm = () => 'window';
  assert.equal(installParentedDialogs(win), true);
  for (const name of ['message', 'ask', 'confirm', 'open', 'save']) assert.equal(await plugin[name](), 'plugin');
  assert.equal(await win.confirm('Go on?'), 'window');
  assert.deepEqual(calls.map((c) => c.command), ['parented_dialogs_available']);
  // One that throws for an unknown command too.
  const broken = fakeWindow('linux');
  broken.win.__TAURI__.core.invoke = async () => { throw new Error('unknown command'); };
  installParentedDialogs(broken.win);
  assert.equal(await broken.plugin.save({}), 'plugin');
});

test('other systems and the browser keep the plugin as it is', () => {
  for (const type of ['windows', 'macos', 'android']) {
    const { win, plugin } = fakeWindow(type);
    assert.equal(installParentedDialogs(win), false);
    assert.equal(plugin.ask(), 'plugin');
  }
  assert.equal(installParentedDialogs({ navigator: { userAgent: 'Linux' } }), false);
  assert.equal(installParentedDialogs(undefined), false);
});
