// The phone viewer (MobileApp.jsx) shows the editor's dialogs and every one
// of them can be answered there: by a tap, by Escape and by the Android back
// button (input/android-back.js). In Chromium as a phone (a screen under
// 600 px, touch, the Android shell's bridge faked), with a document opened
// the way the viewer opens it.
//
// The save is the case that matters: a save whose file was changed by
// another program asks what to do (changed-on-disk.js) and waits for the
// answer. A viewer that does not show the question leaves the save waiting
// for ever, and with it the close that asked for the save.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { PDFDocument } from 'pdf-lib';
import { waitUntil } from './wait-until.mjs';

const fixture = await PDFDocument.create();
fixture.addPage([612, 792]);
fixture.addPage([612, 792]);
const fixtureBytes = await fixture.save();

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-phone-dialogs-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

const PATH = '/storage/emulated/0/Download/E-101.pdf';
// How long a dialog may take to appear before the test calls it missing.
const SHOWN = 5000;

try {
  const context = await browser.newContext({
    viewport: { width: 412, height: 915 }, screen: { width: 412, height: 915 },
    deviceScaleFactor: 2, hasTouch: true, isMobile: true,
  });
  await context.addInitScript(() => {
    // The Android shell's bridge. The file on "disk": a whole write that
    // states what the file should still be (the save of the document's own
    // file) is refused while another program has changed it, as
    // write_file_atomic does; a write that states nothing (Overwrite anyway)
    // replaces it.
    window.__disk = { changed: false, writes: [], creates: [] };
    window.__unsavedAnswer = 'Cancel';
    window.__TAURI__ = {
      core: {
        invoke: async (command, args, options) => {
          if (command === 'edition_plugins') return [];
          // Save As: the system's "create document" picker, closed unanswered.
          if (command === 'mobile_document_create') { window.__disk.creates.push(args?.name); return null; }
          if (command === 'append_file_atomic') {
            if (window.__disk.changed) throw new Error('append-mismatch');
            window.__disk.writes.push('append');
            return null;
          }
          if (command === 'write_file_atomic') {
            const checked = !!options?.headers?.['x-opds-expected-len'];
            if (checked && window.__disk.changed) throw new Error('changed-on-disk: content');
            window.__disk.writes.push(checked ? 'checked' : 'unchecked');
            return null;
          }
          return null;
        },
      },
      event: { listen: async () => () => {} },
      os: { type: () => 'android' },
      // The Save / Don't Save / Cancel question before a close is the
      // system's own (tabs.js): answered here as the test says.
      dialog: { message: async () => window.__unsavedAnswer },
    };
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.waitForSelector('.mobile-app', { timeout: 60_000 });
  assert.equal(await page.locator('.mobile-app').count(), 1, 'the phone viewer is what runs');
  await page.waitForFunction(() => typeof window.__ocuBack === 'function', null, { timeout: 30_000 });

  // The document, opened as the viewer opens one, with one change unsaved.
  await page.evaluate(async ({ bytes, path }) => {
    const { createTab, markDocumentModified } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { state } = await import('/js/core/state.ts');
    const { rememberDiskIdentity } = await import('/js/pdf/disk-identity.js');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const data = Uint8Array.from(bytes);
    const { index } = createTab(path);
    await loadPDF(path, index, data.slice());
    // What the file held when it was read: the save checks the file against it.
    rememberDiskIdentity(path, data);
    const doc = state.documents[index];
    doc.annotations.push(createAnnotation({ id: 'phone-box', page: 1, type: 'box', x: 100, y: 100,
      width: 80, height: 40, color: '#e87524', strokeColor: '#e87524', lineWidth: 2 }));
    markDocumentModified(doc);
  }, { bytes: Array.from(fixtureBytes), path: PATH });

  const docState = () => page.evaluate(async () => {
    const { state, getActiveDocument } = await import('/js/core/state.ts');
    return { documents: state.documents.length, modified: !!getActiveDocument()?.modified };
  });
  const dialogs = () => page.locator('.modal-dialog').count();
  // A dialog on screen; when it is not, which dialogs were asked for.
  const shown = async (selector) => {
    try {
      await page.locator(selector).first().waitFor({ state: 'visible', timeout: SHOWN });
    } catch {
      const asked = await page.evaluate(async () => (await import('/js/solid/stores/dialogStore.js')).getDialogs().map((d) => d.name));
      assert.fail(`${selector} is not on screen; dialogs asked for: ${JSON.stringify(asked)}`);
    }
  };
  // The way an answer is given: a tap on a button, Escape, or Android back.
  const answerBy = async (how, button) => {
    if (how === 'tap') await page.locator(button).tap();
    else if (how === 'escape') await page.keyboard.press('Escape');
    else assert.equal(await page.evaluate(() => window.__ocuBack()), 'handled', 'Back closes the dialog');
  };
  // Every button of the dialog lies inside the phone's screen.
  const fitsScreen = async () => {
    const boxes = await page.locator('.modal-dialog button').evaluateAll((all) => all
      .map((b) => b.getBoundingClientRect()).map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })));
    assert.ok(boxes.length > 0, 'the dialog has buttons');
    for (const box of boxes) {
      assert.ok(box.left >= 0 && box.right <= 412 && box.top >= 0 && box.bottom <= 915,
        `a dialog button lies outside the phone screen: ${JSON.stringify(box)}`);
    }
    // Modal: a tap on the viewer's top bar or bottom toolbar lands on the
    // dialog's overlay, not on the bar under it.
    const covered = await page.evaluate(() => [[30, 24], [206, 24], [30, 890], [380, 890]]
      .map(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.modal-overlay')));
    assert.deepEqual(covered, [true, true, true, true], 'the dialog covers the viewer');
  };

  // 1. File changed on disk: the save asks, and Cancel, Escape and Back each
  // answer it. The save then ends unsaved and nothing was written.
  await page.evaluate(() => { window.__disk.changed = true; });
  for (const how of ['tap', 'escape', 'back']) {
    await page.evaluate(async () => {
      window.__saved = 'waiting';
      (await import('/js/pdf/saver.js')).savePDF().then((ok) => { window.__saved = ok; }, (e) => { window.__saved = `error: ${e?.message}`; });
    });
    await shown('.changed-on-disk-dialog');
    await fitsScreen();
    await answerBy(how, '.changed-on-disk-dialog [data-choice="cancel"]');
    await page.waitForFunction(() => window.__saved !== 'waiting', null, { timeout: SHOWN });
    assert.equal(await page.evaluate(() => window.__saved), false, `${how}: the save ends, not saved`);
    assert.equal(await dialogs(), 0, `${how}: the dialog is gone`);
    assert.deepEqual(await docState(), { documents: 1, modified: true }, `${how}: the change is still unsaved`);
  }
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), [], 'nothing was written over the changed file');

  // 2. Overwrite anyway, by a tap: the save runs again and replaces the file.
  await page.evaluate(async () => {
    window.__saved = 'waiting';
    (await import('/js/pdf/saver.js')).savePDF().then((ok) => { window.__saved = ok; }, (e) => { window.__saved = `error: ${e?.message}`; });
  });
  await shown('.changed-on-disk-dialog');
  await page.locator('.changed-on-disk-dialog [data-choice="overwrite"]').tap();
  await page.waitForFunction(() => window.__saved !== 'waiting', null, { timeout: 30_000 });
  assert.equal(await page.evaluate(() => window.__saved), true, 'Overwrite anyway saves');
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), ['unchecked'], 'written once, as the user chose');
  assert.equal((await docState()).modified, false);

  // 3. Back closes the drawing on a phone. With a change unsaved the system
  // asks to save it; the save finds the file changed and asks what to do;
  // Cancel keeps the drawing open with its change.
  await page.evaluate(async () => {
    const { markDocumentModified } = await import('/js/ui/chrome/tabs.js');
    markDocumentModified();
    window.__disk.changed = true;
    window.__disk.writes = [];
    window.__unsavedAnswer = 'Save';
  });
  assert.equal(await page.evaluate(() => window.__ocuBack()), 'handled');
  await shown('.changed-on-disk-dialog');
  await page.locator('.changed-on-disk-dialog [data-choice="cancel"]').tap();
  await page.waitForFunction(() => !document.querySelector('.modal-dialog'), null, { timeout: SHOWN });
  await page.waitForTimeout(300);
  assert.deepEqual(await docState(), { documents: 1, modified: true }, 'the drawing stays open, its change unsaved');
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), []);

  // 4. The other questions the viewer can ask: a message (a failed save or
  // open), a choice (tablet-and-phone questions: ask-choice.js) and a
  // confirmation (confirm-dialog.js). Each answered by a tap, Escape, Back.
  const kinds = [
    { name: 'message', button: '.modal-dialog .message-dialog-footer button', expect: { tap: 'closed', escape: 'closed', back: 'closed' },
      raise: async () => { (await import('/js/solid/stores/dialogStore.js')).showMessage('The file could not be saved.', 'Save'); window.__answer = 'closed'; } },
    { name: 'choice', button: '.modal-dialog [data-choice="keep"]', expect: { tap: 'keep', escape: null, back: null },
      raise: async () => {
        const { askChoice } = await import('/js/mobile/ask-choice.js');
        askChoice({ title: 'Open', message: 'Which one?', choices: [{ id: 'keep', label: 'Keep', primary: true }, { id: 'other', label: 'Other' }] })
          .then((id) => { window.__answer = id; });
      } },
    { name: 'confirm', button: '.modal-dialog .confirm-dialog-btn-yes', expect: { tap: true, escape: false, back: false },
      raise: async () => {
        const { showConfirm } = await import('/js/ui/chrome/confirm-dialog.js');
        showConfirm({ title: 'Delete', message: 'Delete this markup?', confirm: 'delete', destructive: true })
          .then((yes) => { window.__answer = yes; });
      } },
  ];
  for (const kind of kinds) {
    for (const how of ['tap', 'escape', 'back']) {
      await page.evaluate(() => { window.__answer = 'waiting'; });
      await page.evaluate(`(${kind.raise.toString()})()`);
      await shown('.modal-dialog');
      await fitsScreen();
      await answerBy(how, kind.button);
      await page.waitForFunction(() => !document.querySelector('.modal-dialog'), null, { timeout: SHOWN });
      assert.equal(await page.evaluate(() => window.__answer), kind.expect[how], `${kind.name}, ${how}`);
    }
  }

  // 5. The viewer's own menu: Save saves through the checked route (and asks
  // when the file changed), Save As asks for a place, About shows.
  const menu = async (item) => {
    await page.locator('.mobile-topbar-btn[aria-label="Menu"]').tap();
    await page.locator('.mobile-drawer.open').waitFor({ state: 'visible', timeout: SHOWN });
    await page.locator('.mobile-drawer-item', { hasText: new RegExp(`^\\s*${item}\\s*$`) }).tap();
  };
  await page.evaluate(async () => {
    window.__disk.changed = false;
    window.__disk.writes = [];
    (await import('/js/ui/chrome/tabs.js')).markDocumentModified();
  });
  await menu('Save');
  await page.waitForFunction(() => window.__disk.writes.length > 0, null, { timeout: SHOWN })
    .catch(() => assert.fail('Save in the menu wrote nothing'));
  await waitUntil(page, async () => !(await import('/js/core/state.ts')).getActiveDocument()?.modified, null, { timeout: SHOWN });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), ['checked'], 'Save writes once, checked against the file');

  await page.evaluate(async () => {
    window.__disk.changed = true;
    window.__disk.writes = [];
    (await import('/js/ui/chrome/tabs.js')).markDocumentModified();
  });
  await menu('Save');
  await shown('.changed-on-disk-dialog');
  await page.locator('.changed-on-disk-dialog [data-choice="cancel"]').tap();
  await page.waitForFunction(() => !document.querySelector('.modal-dialog'), null, { timeout: SHOWN });
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), [], 'nothing written over the changed file');
  assert.deepEqual(await docState(), { documents: 1, modified: true });

  await menu('Save As');
  await page.waitForFunction(() => window.__disk.creates.length > 0, null, { timeout: SHOWN })
    .catch(() => assert.fail('Save As in the menu asked for no place'));
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.__disk.creates), ['E-101.pdf'], 'Save As asks once, with the name');
  assert.deepEqual(await page.evaluate(() => window.__disk.writes), [], 'Save As closed unanswered writes nothing');

  await menu('About');
  await shown('.bs-about-panel');
  await fitsScreen();
  assert.equal(await page.evaluate(() => window.__ocuBack()), 'handled');
  await page.waitForFunction(() => !document.querySelector('.modal-dialog'), null, { timeout: SHOWN });

  // Print is not offered on a phone (capabilities.js): no item for it.
  await page.locator('.mobile-topbar-btn[aria-label="Menu"]').tap();
  await page.locator('.mobile-drawer.open').waitFor({ state: 'visible', timeout: SHOWN });
  const labels = await page.locator('.mobile-drawer.open .mobile-drawer-item').allInnerTexts();
  assert.deepEqual(labels.map((l) => l.trim()).filter((l) => /print/i.test(l)), [], 'no Print item');
  assert.ok(labels.some((l) => l.trim() === 'Save'), 'the menu was read with a document open');
  await page.locator('.mobile-drawer-close').tap();

  assert.deepEqual(errors, []);
  console.log('Phone viewer: the file-changed question, a message, a choice and a confirmation each showed, fit the screen, and were answered by tap, Escape and Back; the saves that asked ended. The menu\'s Save wrote once through the checked route and asked when the file changed, Save As asked for a place, About showed; Print, not offered on a phone, had no item.');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
