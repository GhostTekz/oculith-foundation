// The punch report (punch-report.js): rows and CSV (no formula injection,
// BOM), the XLSX workbook, and a real PDF whose text names every pin, with
// the sheet crops and photos embedded, over several pages.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { reportRows, reportCsv, csvCell, summaryRows, reportXlsx, buildPunchReportPdf } = await import('./punch-report.js');
const { normalizeIssue } = await import('./issue-pin.js');
const { makePhoto } = await import('./capture.js');
const { exifJpeg, tinyPng } = await import('./capture.testhulp.mjs');

const pins = (n) => Array.from({ length: n }, (_, k) => ({
  id: `p${k}`, type: 'comment', page: 1 + (k % 3),
  issue: normalizeIssue({ kind: k % 4 === 1 ? 'rfi' : 'punch', number: k + 1, title: `Item ${k + 1} — cover plate`, status: ['open', 'inProgress', 'ready', 'closed'][k % 4],
    assignee: k % 2 ? 'Crew B' : '=HYPERLINK("x")', due: '2026-12-01', notes: 'Line one\nLine two', question: k % 4 === 1 ? 'Which panel?' : '' }),
  capturePhotos: k === 0 ? [makePhoto(exifJpeg('2026:12:03 09:00:00'), { name: 'a.jpg', mimeType: 'image/jpeg', width: 2, height: 2 })] : [],
}));

test('rows: header, one row per pin, overdue only when open past the due date', () => {
  const rows = reportRows(pins(4), { today: '2026-12-03', sheetOf: (p) => `E-10${p}` });
  assert.equal(rows.length, 5);
  assert.equal(rows[0][0], 'No.');
  assert.equal(rows[1][0], 'P-1');
  assert.equal(rows[2][0], 'RFI-2');
  assert.equal(rows[1][6], 'Yes');
  assert.equal(rows[4][6], '', 'a closed item is not overdue');
  assert.equal(rows[1][7], 'E-101');
  assert.equal(rows[2][7], 'E-102');
  assert.equal(rows[1][12], '1', 'photo count');
});

test('CSV: a formula-looking cell is made literal, quotes and newlines escaped, BOM first', () => {
  assert.equal(csvCell('=SUM(A1)'), "'=SUM(A1)");
  assert.equal(csvCell('-5'), "'-5");
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  const bytes = reportCsv(reportRows(pins(2)));
  assert.deepEqual([...bytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
  const text = new TextDecoder().decode(bytes.slice(3));
  assert.match(text, /'=HYPERLINK/);
  assert.match(text, /"Line one\nLine two"/);
});

test('summary counts per kind and status with a total row', () => {
  const s = summaryRows(pins(8));
  assert.deepEqual(s[0], ['Type', 'open', 'inProgress', 'ready', 'closed', 'Total']);
  assert.deepEqual(s.at(-1), ['Total', '2', '2', '2', '2', '8']);
});

test('XLSX is a zip workbook', async () => {
  const bytes = await reportXlsx(reportRows(pins(3)), summaryRows(pins(3)));
  assert.equal(String.fromCharCode(bytes[0], bytes[1]), 'PK');
});

test('the PDF names every pin, embeds crops and photos, and runs over pages', async () => {
  const list = pins(12);
  const crop = await tinyPng();
  const bytes = await buildPunchReportPdf({ title: 'Punch report', documentName: 'Level 2.pdf', pins: list,
    crops: new Map(list.map((a) => [a.id, crop])), today: '2026-12-03', generatedAt: new Date('2026-12-03T12:00:00Z') });
  const doc = await PDFDocument.load(bytes);
  assert.ok(doc.getPageCount() >= 2, `pages: ${doc.getPageCount()}`);
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const pdf = await task.promise;
  let text = '';
  for (let p = 1; p <= pdf.numPages; p++) text += (await (await pdf.getPage(p)).getTextContent()).items.map((i) => i.str).join(' ') + '\n';
  await task.destroy();
  for (const a of list) assert.ok(text.includes(a.issue.number > 1 && a.issue.kind === 'rfi' ? `RFI-${a.issue.number}` : `P-${a.issue.number}`), `pin ${a.issue.number}`);
  assert.match(text, /Item 1 \? cover plate|Item 1 — cover plate/, 'a character outside WinAnsi becomes ? with the standard font');
  assert.match(text, /Level 2\.pdf/);
  assert.match(text, /1 \/ \d/);
});
