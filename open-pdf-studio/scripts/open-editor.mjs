// The editor in a browser, for smokes that need no more than its page:
//   const { browser, url, page, close } = await openEditor();
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { freePort } from './free-port.mjs';

export async function openEditor() {
  process.env.OCUDRAW_EDITION = 'community';
  const cache = await mkdtemp(join(tmpdir(), 'editor-page-'));
  const port = await freePort();
  const server = await createServer({ cacheDir: cache,
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false }, logLevel: 'error' });
  await server.listen();
  const url = `http://127.0.0.1:${port}/`;
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
  const page = await browser.newPage();
  // The first load waits for Vite to bundle the packages.
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await page.locator('#annotation-canvas').waitFor({ state: 'attached', timeout: 120_000 });
  return {
    browser,
    url,
    page,
    async close() {
      await browser.close();
      await server.close();
      await rm(cache, { recursive: true, force: true });
    },
  };
}
