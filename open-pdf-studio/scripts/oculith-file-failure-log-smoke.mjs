// Break a drawing on purpose and look for the record: a damaged PDF that does
// not open and a save the disk refuses each leave one entry in the problem
// log, with the reason in fixed words and never the drawing's name.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { PDFDocument } from 'pdf-lib';
import { createServer } from 'vite';
import { freePort } from './free-port.mjs';

const pdf = await PDFDocument.create();
pdf.addPage([612, 792]);
const good = Array.from(await pdf.save());
const damaged = Array.from(new TextEncoder().encode('This is not a drawing.'));

const server = await createServer({ server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-proxy-server'] });
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  await page.addInitScript(() => {
    window.addEventListener('ocudraw:ready', () => { window.__testReady = true; }, { once: true });
    window.__noted = [];
    window.__TAURI__ = {
      core: { invoke: async (command, args) => {
        if (command === 'problem_note') window.__noted.push(args.problem);
        if (window.__diskFull && /write|save|append/u.test(command)) throw 'No space left on device (os error 28)';
        return null;
      } },
      event: { listen: async () => () => {} },
      fs: { writeFile: async () => { throw 'No space left on device (os error 28)'; } },
    };
  });
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__testReady, null, { timeout: 60_000 });
  const open = (name, bytes) => page.evaluate(async ({ name, bytes }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    await loadPDF(name, createTab(name).index, new Uint8Array(bytes));
  }, { name, bytes });
  const noted = (code) => page.evaluate((code) => window.__noted.filter((p) => p.code === code), code);

  await open('/jobs/Smith Tower E-101.pdf', damaged);
  const [failedOpen, ...moreOpens] = await noted('file.open-failed');
  assert.equal(failedOpen?.words.why, 'damaged');
  assert.deepEqual(moreOpens, [], 'one record for one failure');

  await open('/jobs/Smith Tower E-102.pdf', good);
  assert.equal((await noted('file.open-failed')).length, 1, 'a drawing that opens leaves no record');
  const saved = await page.evaluate(async () => {
    window.__diskFull = true;
    const { savePDF } = await import('/js/pdf/saver.js');
    return savePDF('/jobs/Smith Tower copy.pdf').catch(() => false);
  });
  assert.ok(!saved, 'the save is refused');
  const [failedSave, ...moreSaves] = await noted('file.save-failed');
  assert.equal(failedSave?.words.why, 'no-room');
  assert.deepEqual(moreSaves, []);
  assert.doesNotMatch(await page.evaluate(() => JSON.stringify(window.__noted)), /Smith|jobs/u);
  console.log('File failure log smoke passed: a damaged drawing and a full disk are each recorded once, without a name');
} finally {
  await browser.close();
  await server.close();
}
