// The "File changed on disk" footer (ChangedOnDiskDialog.jsx) as Chromium
// lays it out. Up to 480 px wide (a phone, a narrow split-screen window) its
// buttons stack, each the footer's full width and on one line: Save a copy
// first, Cancel last, whatever order the platform gives the pair in a row
// (dialog-footer.js). Wider (600, 800 and 1280 px, a tablet either way up),
// the buttons sit in one row, each label on one line, inside the dialog, in
// English and in Dutch, in each step of the dialog.
import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const directory = await mkdtemp(join(tmpdir(), 'ocudraw-changed-footer-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });

// Raise the dialog and read its footer: the buttons in the order they show
// (top to bottom, then left to right) with their boxes.
async function footer(page, how, { reload = false, lang = 'en' } = {}) {
  return page.evaluate(async ({ how, reload, lang }) => {
    const { changeLanguage } = await import('/js/i18n/useTranslation.js');
    await changeLanguage(lang);
    const { openDialog, closeDialog } = await import('/js/solid/stores/dialogStore.js');
    closeDialog('changed-on-disk');
    await new Promise((r) => setTimeout(r, 50));
    openDialog('changed-on-disk', { fileName: 'E-101 Lighting Plan Level 1.pdf', how, unsaved: 2, resolve: () => {} });
    await new Promise((r) => setTimeout(r, 300));
    if (reload) {
      document.querySelector('.changed-on-disk-dialog [data-choice="reload"]').click();
      await new Promise((r) => setTimeout(r, 200));
    }
    const foot = document.querySelector('.changed-on-disk-dialog .modal-footer');
    const inner = foot.getBoundingClientRect();
    const cs = getComputedStyle(foot);
    const left = inner.left + parseFloat(cs.paddingLeft);
    const right = inner.right - parseFloat(cs.paddingRight);
    const buttons = [...foot.querySelectorAll('button')].map((b) => {
      const r = b.getBoundingClientRect();
      const line = parseFloat(getComputedStyle(b).lineHeight) || parseFloat(getComputedStyle(b).fontSize) * 1.3;
      // Lines of text: the label's own boxes, one per line.
      const range = document.createRange();
      range.selectNodeContents(b);
      const lines = new Set([...range.getClientRects()].filter((q) => q.width > 0).map((q) => Math.round(q.top))).size;
      return { choice: b.dataset.choice, left: r.left, right: r.right, top: r.top, bottom: r.bottom, lines, line };
    }).sort((a, b) => a.top - b.top || a.left - b.left);
    return { left, right, buttons, dialogRight: foot.closest('.modal-dialog').getBoundingClientRect().right };
  }, { how, reload, lang });
}

const order = (f) => f.buttons.map((b) => b.choice);

try {
  // Narrow: a phone-width window on the desktop (Cancel last in a row) and a
  // touch device's narrow window (?mobile: Cancel first in a row, as Android
  // and iPadOS place it). The stack is the same on both.
  for (const mobile of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 412, height: 915 },
      screen: { width: 800, height: 1280 }, deviceScaleFactor: 2, hasTouch: mobile });
    const page = await context.newPage();
    await page.goto(`${server.resolvedUrls.local[0]}${mobile ? '?mobile' : ''}`, { waitUntil: 'networkidle' });
    const cases = [
      ['content', {}, ['copy', 'reload', 'overwrite', 'cancel']],
      ['missing', {}, ['copy', 'overwrite', 'cancel']],
      ['unreadable', {}, ['reload', 'cancel']],
      ['content', { reload: true }, ['reload-confirmed', 'back']],
    ];
    for (const [how, opts, expected] of cases) {
      const f = await footer(page, how, opts);
      const tag = `${mobile ? 'touch' : 'desktop'} 412 px, ${how}${opts.reload ? ' (reload asked)' : ''}`;
      assert.deepEqual(order(f), expected, `${tag}: stacked in this order`);
      for (const b of f.buttons) {
        assert.ok(Math.abs(b.left - f.left) <= 1 && Math.abs(b.right - f.right) <= 1,
          `${tag}: ${b.choice} spans the footer (${b.left}-${b.right} in ${f.left}-${f.right})`);
        assert.equal(b.lines, 1, `${tag}: ${b.choice} on one line`);
        assert.ok(b.bottom <= 915, `${tag}: ${b.choice} on screen`);
      }
      for (let i = 1; i < f.buttons.length; i++) {
        assert.ok(f.buttons[i].top >= f.buttons[i - 1].bottom, `${tag}: one button per row`);
      }
    }
    await context.close();
  }

  // Wide: one row, one line per label, in each step and both languages.
  const steps = [['content', {}], ['missing', {}], ['unreadable', {}], ['content', { reload: true }]];
  for (const [tag, viewport, url, tablet] of [
    ['desktop 600 px', { width: 600, height: 800 }, '', false],
    ['desktop 800 px', { width: 800, height: 800 }, '', false],
    ['desktop 1280 px', { width: 1280, height: 800 }, '', false],
    ['tablet landscape', { width: 1280, height: 800 }, '?mobile', true],
    ['tablet portrait', { width: 800, height: 1280 }, '?mobile', true],
  ]) {
    const context = await browser.newContext({ viewport, screen: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${server.resolvedUrls.local[0]}${url}`, { waitUntil: 'networkidle' });
    if (tablet) await page.evaluate(() => document.documentElement.classList.add('tablet-ui'));
    for (const lang of ['en', 'nl']) {
      for (const [how, opts] of steps) {
        const f = await footer(page, how, { ...opts, lang });
        const what = `${tag}, ${lang}, ${how}${opts.reload ? ' (reload asked)' : ''}`;
        const middles = new Set(f.buttons.map((b) => Math.round((b.top + b.bottom) / 2)));
        assert.equal(middles.size, 1, `${what}: one row`);
        for (const b of f.buttons) {
          assert.equal(b.lines, 1, `${what}: ${b.choice} on one line`);
          assert.ok(b.left >= f.left - 1 && b.right <= f.right + 1, `${what}: ${b.choice} inside the dialog`);
          assert.ok(b.right <= viewport.width, `${what}: ${b.choice} on screen`);
        }
      }
    }
    await page.evaluate(async () => (await import('/js/i18n/useTranslation.js')).changeLanguage('en'));
    await context.close();
  }

  console.log('File changed on disk: the footer stacks full width, one line each, Save a copy first and Cancel last, up to 480 px; wider one row with one-line labels at 600, 800 and 1280 px and on a tablet, in English and Dutch.');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
