import { freePort } from './free-port.mjs';
import assert from 'node:assert/strict';
import { waitUntil } from './wait-until.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const fixture = await PDFDocument.create();
fixture.addPage([612, 792]);
const sheet = fixture.addPage([612, 792]);
sheet.setCropBox(36, 40, 540, 720);
sheet.setRotation(degrees(90));
const directory = await mkdtemp(join(tmpdir(), 'ocudraw-custom-formula-'));
const server = await createServer({ cacheDir: join(directory, 'vite-cache'),
  server: { host: '127.0.0.1', port: await freePort(), strictPort: false, hmr: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(server.resolvedUrls.local[0], { waitUntil: 'networkidle' });
  const load = async (bytes, name, add = false) => page.evaluate(async ({ bytes, name, add }) => {
    const { createTab } = await import('/js/ui/chrome/tabs.js');
    const { loadPDF } = await import('/js/pdf/loader.js');
    const { goToPage } = await import('/js/pdf/renderer.js');
    const { state } = await import('/js/core/state.ts');
    const { createAnnotation } = await import('/js/annotations/factory.js');
    const { index } = createTab(name);
    await loadPDF(name, index, Uint8Array.from(bytes));
    await goToPage(2);
    const doc = state.documents[index];
    if (add) {
      const first = createAnnotation({ id: 'formula-a', page: 2, type: 'box', x: 100, y: 100,
        width: 80, height: 40, color: '#e87524', strokeColor: '#e87524', lineWidth: 2 });
      const second = createAnnotation({ id: 'formula-b', page: 2, type: 'box', x: 100, y: 100,
        width: 80, height: 40, color: '#123abc', strokeColor: '#123abc', lineWidth: 2 });
      doc.annotations.push(first, second);
      doc.selectedAnnotation = first;
      doc.selectedAnnotations = [first];
    }
    (await import('/js/ui/panels/left-panel.js')).switchLeftPanelTab('annotations');
    (await import('/js/ui/panels/annotations-list.js')).updateAnnotationsList();
  }, { bytes: Array.from(bytes), name, add });
  await load(new Uint8Array(await fixture.save()), 'formula-source.pdf', true);
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('textbox', { name: 'Number column name', exact: true }).fill('Quantity');
  await page.locator('form:has(#annotations-number-column-name) button[type="submit"]').click();
  await page.getByRole('textbox', { name: 'Formula column name' }).fill('Estimate');
  await page.getByRole('textbox', { name: 'Multiplier' }).fill('12.50');
  await page.getByRole('textbox', { name: 'Offset' }).fill('2');
  await page.locator('form:has(#annotations-formula-column-name) button[type="submit"]').click();
  await page.getByRole('button', { name: 'Columns' }).click();
  await page.getByRole('textbox', { name: 'Quantity · selected markup' }).fill('-7.25');
  await page.locator('form:has(#annotations-number-value) button[type="submit"]').click();
  await waitUntil(page, async () => (await import('/js/core/state.ts')).getActiveDocument()
    ?.annotations.some(ann => ann.markupNumberValue === -7.25));
  assert.match(await page.locator('.annotation-cell-customFormula').allTextContents().then(v => v.join(' ')), /-88\.625/u);
  const save = async () => {
    const pending = page.waitForEvent('download', { timeout: 60000 });
    await page.evaluate(async () => (await import('/js/pdf/saver.js')).savePDF());
    return new Uint8Array(await readFile(await (await pending).path()));
  };
  const inspect = async bytes => {
    const pdf = await PDFDocument.load(bytes.slice());
    assert.deepEqual(pdf.getPage(1).getCropBox(), { x: 36, y: 40, width: 540, height: 720 });
    assert.equal(pdf.getPage(1).getRotation().angle, 90);
    assert.deepEqual(JSON.parse(pdf.catalog.lookup(PDFName.of('OPS_MarkupFormulaColumnV1')).decodeText()),
      { version: 1, name: 'Estimate', source: 'customNumber', multiplier: '12.5', offset: '2' });
  };
  const first = await save();
  await inspect(first);
  await load(first, 'formula-first.pdf');
  await waitUntil(page, async () => {
    const doc = (await import('/js/core/state.ts')).getActiveDocument();
    return doc?.markupFormulaColumn?.name === 'Estimate' && doc?._annotationPagesReady?.has(2)
      && doc.annotations.some(ann => ann.markupNumberValue === -7.25);
  });
  assert.match(await page.locator('.annotation-cell-customFormula').allTextContents().then(v => v.join(' ')), /-88\.625/u);
  await page.evaluate(async () => {
    const doc = (await import('/js/core/state.ts')).getActiveDocument();
    doc.markupNumberColumn = null;
    doc.markupFormulaColumn = null;
  });
  const second = await save();
  await inspect(second);
  await load(second, 'formula-second.pdf');
  await waitUntil(page, async () => {
    const doc = (await import('/js/core/state.ts')).getActiveDocument();
    return doc?.markupFormulaColumn?.name === 'Estimate' && doc?._annotationPagesReady?.has(2)
      && doc.annotations.some(ann => ann.markupNumberValue === -7.25);
  });
  const csv = await page.evaluate(async () => {
    const doc = (await import('/js/core/state.ts')).getActiveDocument();
    return (await import('/js/annotations/markup-csv.js')).markupCsv(doc.annotations, null,
      doc.markupTextColumnName, doc.markupChoiceColumn, doc.markupNumberColumn,
      doc.markupCheckmarkColumn, doc.markupFormulaColumn);
  });
  assert.match(csv, /"Quantity","Estimate"/u);
  assert.match(csv, /"-7\.25","-88\.625"/u);
  const reportBytes = await page.evaluate(async () => {
    const doc = (await import('/js/core/state.ts')).getActiveDocument();
    const { markupSummaryRows } = await import('/js/annotations/markup-csv.js');
    const { buildMarkupSummaryPdf } = await import('/js/annotations/markup-pdf.js');
    const font = new Uint8Array(await (await fetch('/pdfjs/web/standard_fonts/LiberationSans-Regular.ttf')).arrayBuffer());
    return Array.from(await buildMarkupSummaryPdf({ sourcePath: 'formula-second.pdf',
      rows: markupSummaryRows(doc.annotations, null, doc.markupChoiceColumn,
        doc.markupNumberColumn, doc.markupCheckmarkColumn, doc.markupFormulaColumn),
      customNumberColumn: doc.markupNumberColumn, customFormulaColumn: doc.markupFormulaColumn }, font));
  });
  const task = getDocument({ data: Uint8Array.from(reportBytes), useSystemFonts: false });
  const report = await task.promise;
  const content = await (await report.getPage(1)).getTextContent();
  assert.match(content.items.map(item => item.str).join(' '), /Estimate: -88\.625/u);
  await task.destroy();
  assert.deepEqual(errors, []);
  console.log('Formula UI, rotated CropBox two-save PDF, CSV and PDF summary smoke passed.');
} finally {
  await browser.close();
  await server.close();
  await rm(directory, { recursive: true, force: true });
}
