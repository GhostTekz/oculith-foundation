import assert from 'node:assert/strict';
import { createServer as createNetServer } from 'node:net';
import { chromium } from 'playwright';
import { tokenColours } from './token-colours.mjs';
import { createServer } from 'vite';

let server;
let browser;
try {
  const probe = createNetServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  server = await createServer({ server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'error' });
  await server.listen();
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  await page.locator('.menu-bar-title', { hasText: 'File' }).click();
  await page.locator('.menu-popup .menu-item', { hasText: 'Open Recent' }).click();
  await page.locator('.app-menu-overlay.visible').waitFor();
  await page.locator('.app-menu-back').focus();
  await page.keyboard.press('Tab');

  for (const theme of ['default', 'light']) {
    await page.evaluate(name => document.documentElement.setAttribute('data-theme', name), theme);
    const token = await tokenColours(page, ['surface-1', 'surface-4', 'chrome', 'accent-ink', 'focus']);
    await page.waitForTimeout(160); // menu rows animate their background for 100 ms
    const styles = await page.evaluate(() => {
      const css = selector => getComputedStyle(document.querySelector(selector));
      return {
        menu: css('.app-menu-overlay').backgroundColor,
        sidebar: css('.app-menu-sidebar').backgroundColor,
        top: css('.app-menu-overlay').top,
        selected: css('.app-menu-item.active').backgroundColor,
        selectedBorder: css('.app-menu-item.active').borderLeftColor,
        navSelected: css('.open-panel-nav-item.active').backgroundColor,
        navInk: css('.open-panel-nav-item.active').color,
        focusedInMenu: document.activeElement?.closest('.app-menu-overlay') !== null,
        focusVisible: document.activeElement?.matches(':focus-visible'),
        focus: getComputedStyle(document.activeElement).outlineColor,
        canvas: css('#pdf-canvas').backgroundColor,
      };
    });
    assert.equal(styles.menu, token['surface-1'], `${theme} menu surface`);
    assert.equal(styles.sidebar, token.chrome, `${theme} sidebar chrome`);
    assert.equal(styles.top, '38px', 'menu starts below title bar');
    assert.equal(styles.selected, token['surface-4'], `${theme} selected item`);
    assert.equal(styles.selectedBorder, token['accent-ink'], `${theme} selected accent`);
    assert.equal(styles.navSelected, token['surface-4'], `${theme} selected sub-navigation`);
    assert.equal(styles.navInk, token['accent-ink'], `${theme} sub-navigation ink`);
    assert.equal(styles.focusedInMenu, true, `${theme} focus stays in menu`);
    assert.equal(styles.focusVisible, true, `${theme} keyboard focus is visible`);
    assert.equal(styles.focus, token.focus, `${theme} focus ring`);
    assert.equal(styles.canvas, 'rgb(255, 255, 255)', 'PDF page remains neutral');
  }

  await page.evaluate(() => document.documentElement.setAttribute('dir', 'rtl'));
  const rtl = await page.locator('.app-menu-item.active').evaluate(el => {
    const style = getComputedStyle(el);
    return { left: style.borderLeftWidth, right: style.borderRightColor };
  });
  assert.equal(rtl.left, '0px');
  assert.equal(rtl.right, (await tokenColours(page, ['accent-ink']))['accent-ink']);
  assert.deepEqual(errors, []);
  console.log('Oculith menu theme smoke passed: dark, warm light, focus, RTL, neutral canvas');
} finally {
  await browser?.close();
  await server?.close();
}
