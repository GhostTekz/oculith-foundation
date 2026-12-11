// The field plugin bridge (field-bridge.js) against a fake Tauri core on a
// tablet: shares go in chunks of at most 2 MiB with the sizes checked at
// commit, a failed share is aborted, the keep-awake flag is only sent on a
// change, and a camera photo comes back as bytes.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
globalThis.location = { search: '?mobile' };
globalThis.screen = { width: 1280, height: 800 };
if (!globalThis.window) globalThis.window = globalThis;
window.location = globalThis.location;

const calls = [];
let failOn = null;
window.__TAURI__ = {
  core: {
    invoke: async (cmd, { op, args }) => {
      assert.equal(cmd, 'mobile_field_op');
      calls.push({ op, args });
      if (op === failOn) throw new Error(`${op} failed`);
      if (op === 'shareBegin') return { token: `t${calls.length}`, chunk: 2 * 1024 * 1024 };
      if (op === 'cameraCapture') return { photo: { data: Buffer.from([0xff, 0xd8, 0xff, 1]).toString('base64'), width: 4, height: 3, date: '2026:12:03 08:15:00' } };
      return {};
    },
  },
};

const bridge = await import('./field-bridge.js');

test('a share goes in 2 MiB chunks, then one commit with every token and size', async () => {
  calls.length = 0;
  const big = new Uint8Array(5 * 1024 * 1024 + 7).fill(65);
  const ok = await bridge.shareFiles([{ name: 'plan.pdf', mime: 'application/pdf', bytes: big }, { name: 'list.csv', mime: 'text/csv', bytes: new Uint8Array([1, 2]) }], { title: 'Share' });
  assert.equal(ok, true);
  const ops = calls.map((c) => c.op);
  assert.deepEqual(ops, ['shareBegin', 'shareChunk', 'shareChunk', 'shareChunk', 'shareBegin', 'shareChunk', 'shareCommit']);
  const commit = calls.at(-1).args;
  assert.equal(commit.tokens.length, 2);
  assert.deepEqual(commit.sizes, [big.length, 2]);
  for (const c of calls.filter((x) => x.op === 'shareChunk')) assert.ok(Buffer.from(c.args.data, 'base64').length <= 2 * 1024 * 1024);
});

test('a share that fails half way is aborted and nothing is committed', async () => {
  calls.length = 0;
  failOn = 'shareChunk';
  await assert.rejects(bridge.shareFiles([{ name: 'a.pdf', bytes: new Uint8Array(10) }]));
  failOn = null;
  assert.ok(calls.some((c) => c.op === 'shareAbort'));
  assert.ok(!calls.some((c) => c.op === 'shareCommit'));
});

test('keep-awake is sent only when it changes', async () => {
  calls.length = 0;
  bridge._forTests.resetAwake();
  await bridge.setKeepAwake(true);
  await bridge.setKeepAwake(true);
  await bridge.setKeepAwake(false);
  assert.deepEqual(calls.map((c) => c.args.on), [true, false]);
});

test('a camera photo arrives as bytes with its EXIF date', async () => {
  calls.length = 0;
  const photo = await bridge.takePhoto({ maxEdge: 1024 });
  assert.equal(calls[0].args.maxEdge, 1024);
  assert.deepEqual([...photo.bytes], [0xff, 0xd8, 0xff, 1]);
  assert.equal(photo.exifDate, '2026:12:03 08:15:00');
  assert.equal(photo.mime, 'image/jpeg');
});

test('the general picker gets media types for the extensions; an unknown or loosely typed one opens it to any type', async () => {
  assert.deepEqual(bridge.mimesFor(['png', 'jpg', 'jpeg']), ['image/png', 'image/jpeg']);
  assert.deepEqual(bridge.mimesFor(['xfdf']), ['*/*'], '.xfdf has no fixed media type (pick-types.js)');
  assert.deepEqual(bridge.mimesFor(['dwg']), ['*/*']);
  assert.deepEqual(bridge.mimesFor([]), ['*/*']);
  calls.length = 0;
  window.__TAURI__.core.invoke = async (cmd, { op, args }) => { calls.push({ op, args }); return { files: [{ uri: 'content://p/1', name: 'a.xfdf', size: 9 }, { uri: 'file:///etc/x', name: 'x' }] }; };
  const files = await bridge.pickDeviceFiles(['xfdf'], { multiple: true });
  assert.deepEqual(files.map((f) => f.uri), ['content://p/1'], 'only content URIs come back');
  assert.equal(calls[0].args.multiple, true);
  assert.deepEqual(calls[0].args.mimes, ['*/*']);
});

test('Import XFDF: a picked file of another kind is refused and left out; no extension or another case goes on', async () => {
  calls.length = 0;
  window.__TAURI__.core.invoke = async (cmd, { op, args }) => {
    calls.push({ op, args });
    return { files: [{ uri: 'content://p/1', name: 'notes.txt', size: 9 }, { uri: 'content://p/2', name: 'MARKUPS.XFDF', size: 9 }, { uri: 'content://p/3', name: 'markups', size: 9 }] };
  };
  const said = [];
  const files = await bridge.pickDeviceFiles(['xfdf', 'xml'], { multiple: true, onRefused: async (refused, exts) => { said.push([refused.map((f) => f.name), exts]); } });
  assert.deepEqual(files.map((f) => f.uri), ['content://p/2', 'content://p/3']);
  assert.deepEqual(said, [[['notes.txt'], ['xfdf', 'xml']]]);
  // Only a wrong file: nothing comes back (the caller treats it as a cancel).
  window.__TAURI__.core.invoke = async () => ({ files: [{ uri: 'content://p/1', name: 'notes.txt', size: 9 }] });
  said.length = 0;
  assert.deepEqual(await bridge.pickDeviceFiles(['xfdf', 'xml'], { onRefused: async (r) => { said.push(r.length); } }), []);
  assert.deepEqual(said, [1]);
});

test('an image pick is filtered by media type as before and its names are not checked', async () => {
  calls.length = 0;
  window.__TAURI__.core.invoke = async (cmd, { op, args }) => { calls.push({ op, args }); return { files: [{ uri: 'content://p/9', name: 'IMG_0001', size: 9 }] }; };
  const files = await bridge.pickDeviceFiles(['jpg', 'jpeg', 'png'], { multiple: true, onRefused: async () => assert.fail('refused') });
  assert.deepEqual(files.map((f) => f.uri), ['content://p/9']);
  assert.deepEqual(calls[0].args.mimes, ['image/jpeg', 'image/png']);
});

test('Insert Image and the stamp image: a picked file that is no image is refused in words and left out; images go on as before', async () => {
  for (const exts of [['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg'], ['png', 'jpg', 'jpeg', 'bmp', 'gif', 'svg']]) {
    calls.length = 0;
    window.__TAURI__.core.invoke = async (cmd, { op, args }) => {
      calls.push({ op, args });
      return { files: [{ uri: 'content://p/1', name: 'notes.txt', size: 9 }, { uri: 'content://p/2', name: 'Logo.GIF', size: 9 },
        { uri: 'content://p/3', name: 'IMG_0001', size: 9 }, { uri: 'content://p/4', name: 'pic.webp', size: 9 }] };
    };
    const said = [];
    const files = await bridge.pickDeviceFiles(exts, { multiple: true, onRefused: async (refused, e) => { said.push([refused.map((f) => f.name), e]); } });
    assert.deepEqual(calls[0].args.mimes, ['*/*'], 'every file is shown, as before');
    assert.deepEqual(files.map((f) => f.uri), ['content://p/2', 'content://p/3', 'content://p/4']);
    assert.deepEqual(said, [[['notes.txt'], exts]]);
    // Only a wrong file: nothing comes back, so the caller does nothing (as on cancel).
    window.__TAURI__.core.invoke = async () => ({ files: [{ uri: 'content://p/1', name: 'plan.pdf', size: 9 }] });
    said.length = 0;
    assert.deepEqual(await bridge.pickDeviceFiles(exts, { onRefused: async (r) => { said.push(r.map((f) => f.name)); } }), []);
    assert.deepEqual(said, [['plan.pdf']]);
  }
});

test('a picker answer lost on its way back comes by the kept answer once the page is visible', async () => {
  const { withLostAnswerFallback } = await import('./field-bridge.js');
  const listeners = {};
  const doc = { visibilityState: 'hidden', addEventListener: (t, f) => { listeners[t] = f; }, removeEventListener: () => {} };
  let asked = 0;
  const p = withLostAnswerFallback(() => new Promise(() => {}), async () => (++asked < 2 ? { pending: true } : { files: [{ uri: 'content://x/a.xfdf' }] }), { doc, firstMs: 1, everyMs: 1 });
  doc.visibilityState = 'visible';
  listeners.visibilitychange();
  const res = await p;
  assert.equal(res.files[0].uri, 'content://x/a.xfdf');
  assert.equal(asked, 2);
});

test('the call\'s own answer wins when it comes', async () => {
  const { withLostAnswerFallback } = await import('./field-bridge.js');
  const doc = { visibilityState: 'visible', addEventListener: () => {}, removeEventListener: () => {} };
  const res = await withLostAnswerFallback(async () => ({ files: [] }), async () => assert.fail('asked'), { doc });
  assert.deepEqual(res, { files: [] });
});

test('the refusal is said on the status line in words, naming the file and the kinds wanted', async () => {
  window.__TAURI__.core.invoke = async () => ({ files: [{ uri: 'content://p/1', name: 'notes.txt', size: 9 }] });
  assert.deepEqual(await bridge.pickDeviceFiles(['xfdf', 'xml']), []);
  const { state } = await import('../core/state.js');
  assert.equal(state.statusMessage, '“notes.txt” was not used: pick a .xfdf or .xml file.');
  assert.equal(state.statusMessageVisible, true);
});
