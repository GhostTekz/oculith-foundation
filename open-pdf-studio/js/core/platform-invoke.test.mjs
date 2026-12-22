// Het contract van invoke() buiten Tauri.
//
// Tot #456 gaf invoke() in de browser stil `null` terug. De aanroeper kon
// "hier niet beschikbaar" niet onderscheiden van "mislukt" of van een echte
// null-uitkomst van de Rust-kant, dus elke knop achter een Rust-opdracht deed
// niets zonder een woord. Het contract is nu: buiten Tauri wordt de belofte
// afgewezen met een NietInBrowserError, herkenbaar aan `code`.

import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = {};

const {
  invoke,
  isNietInBrowser,
  NietInBrowserError,
  NIET_IN_BROWSER,
  isTauri,
  saveFileDialog,
} = await import('./platform.js');

function zetTauri(core) {
  if (core === null) delete globalThis.window.__TAURI__;
  else globalThis.window.__TAURI__ = { core };
}

test('browser: invoke wijst af met een herkenbare fout in plaats van null', async () => {
  zetTauri(null);
  assert.equal(isTauri(), false);
  await assert.rejects(() => invoke('render_pdf_page', { path: 'a.pdf' }), (fout) => {
    assert.ok(fout instanceof NietInBrowserError);
    assert.equal(fout.code, NIET_IN_BROWSER);
    assert.equal(fout.command, 'render_pdf_page');
    assert.ok(/render_pdf_page/.test(fout.message));
    return true;
  });
});

test('browser: de fout is te herkennen zonder de klasse te importeren', async () => {
  zetTauri(null);
  const fout = await invoke('ocr_page').catch((e) => e);
  assert.equal(isNietInBrowser(fout), true);
  // Een gewone fout van de Rust-kant mag NIET als "niet in de browser" tellen.
  assert.equal(isNietInBrowser(new Error('bestand niet gevonden')), false);
  assert.equal(isNietInBrowser(null), false);
  assert.equal(isNietInBrowser(undefined), false);
  assert.equal(isNietInBrowser('NIET_IN_BROWSER'), false);
});

test('bureaublad: invoke geeft de uitkomst van de Rust-kant door, ook null', async () => {
  const aanroepen = [];
  zetTauri({
    invoke: async (cmd, args) => { aanroepen.push([cmd, args]); return cmd === 'leeg' ? null : 42; },
  });
  assert.equal(isTauri(), true);
  assert.equal(await invoke('page_count', { path: 'a.pdf' }), 42);
  assert.equal(await invoke('leeg'), null, 'een echte null uit Rust blijft null');
  assert.deepEqual(aanroepen, [['page_count', { path: 'a.pdf' }], ['leeg', {}]]);
});

test('bureaublad: een fout van de Rust-kant komt ongewijzigd door', async () => {
  zetTauri({ invoke: async () => { throw new Error('bestand niet gevonden'); } });
  const fout = await invoke('open_pdf').catch((e) => e);
  assert.equal(fout.message, 'bestand niet gevonden');
  assert.equal(isNietInBrowser(fout), false);
});

test('Tauri aanwezig maar zonder core-brug telt als niet beschikbaar', async () => {
  globalThis.window.__TAURI__ = {};
  await assert.rejects(() => invoke('mcp_status'), (fout) => isNietInBrowser(fout));
});

test('Save dialog can distinguish a cancelled extraction from a failed picker', async () => {
  const options = { throwOnError: true };
  const path = 'page.pdf';
  const filters = [{ name: 'PDF', extensions: ['pdf'] }];
  zetTauri({});
  try {
    assert.equal(await saveFileDialog(path, filters), null);
    await assert.rejects(saveFileDialog(path, filters, options), /unavailable/);
    window.__TAURI__.dialog = { save: async args => {
      assert.deepEqual(args, { defaultPath: path, filters });
      return null;
    } };
    assert.equal(await saveFileDialog(path, filters, options), null);
    const failure = new Error('No dialog service');
    window.__TAURI__.dialog.save = async () => { throw failure; };
    await assert.rejects(saveFileDialog(path, filters, options), err => err === failure);
    window.__TAURI__.dialog.save = async () => '/output/page.pdf';
    assert.equal(await saveFileDialog(path, filters, options), '/output/page.pdf');
  } finally {
    zetTauri(null);
  }
  assert.equal(await saveFileDialog(path, filters, options), path);
});
