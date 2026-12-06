// Replaced page text keeps the size the text had, exactly.
//
// Find and Replace changes the text inside the page's own content (search/
// find-controller.js): the size operand there is never touched. The record
// maker for a replacement drawn as a text edit (createReplaceTextEdit, which
// nothing calls today) rounded the size it read from the text to whole
// points: 10.5 pt text would have been redrawn at 11 pt, 7.4 pt at 7. It
// keeps the size now, and the saver draws a text edit at the size its record
// holds. The size shown for page text in the Properties panel is still
// rounded for display only (stores/typed-fractions.test.mjs).

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, decodePDFRawStream, PDFRawStream, arrayAsString } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
// The screen components the tool reaches are empty here.
register('../pdf/saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { createReplaceTextEdit } = await import('./text-edit-tool.js');
const { saveTextEditsToPages } = await import('../pdf/saver/text-edits.js');

/** A text layer span as text-layer.js leaves it: the text matrix and width in its data. */
const span = (transform, text) => ({ dataset: { pdfTransform: JSON.stringify(transform), pdfWidth: '50' }, closest: () => null,
  getBoundingClientRect: () => ({ left: 0, top: 0, width: 10, height: 10 }), textContent: text });

test('a replacement record holds the size of the text it replaces, not a whole-point rounding of it', () => {
  for (const size of [10.5, 7.4, 9.96, 11.999, 12, 0.75]) {
    const el = span([size, 0, 0, size, 72, 700], 'PDU-3');
    const { editRecord } = createReplaceTextEdit(1, 'PDU-3', 'PDU-4', el);
    assert.equal(editRecord.fontSize, size, `${size} pt`);
    assert.equal(editRecord.lineSpacing, size * 1.2);
    assert.equal(editRecord.originalLineInfo[0].fontSize, size);
    assert.equal(el.textContent, 'PDU-4');
  }
  // Text turned a quarter: the size is the length of the matrix's second column.
  const turned = createReplaceTextEdit(1, 'A', 'B', span([0, 10.5, -10.5, 0, 72, 700], 'A')).editRecord;
  assert.equal(turned.fontSize, 10.5);
  // A matrix that gives 8.249999999999998: kept as it is, not 8.
  const odd = Math.sqrt(5.8336 ** 2 + 5.8336 ** 2);
  assert.equal(createReplaceTextEdit(1, 'A', 'B', span([5.8336, 5.8336, -5.8336, 5.8336, 0, 0], 'A')).editRecord.fontSize, odd);
  assert.notEqual(odd, Math.round(odd));
});

test('the saver draws a text edit at the size its record holds: 10.5 stays 10.5 in the page', async () => {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 800]);
  await pdf.embedFont(StandardFonts.Helvetica);
  const edit = { id: 'new-text', page: 1, originalText: '', newText: 'PDU-4 moves to row C', pdfX: 72, pdfY: 700, pdfWidth: 0,
    fontSize: 10.5, lineSpacing: 12.6, numOriginalLines: 0, fontFamily: 'Helvetica', loadedFontName: '', pdfFontName: '',
    color: '#000000', originalSpanTexts: [] };
  await saveTextEditsToPages(pdf, [page], { textEdits: [edit] });
  const saved = await PDFDocument.load(await pdf.save({ useObjectStreams: false }));
  let content = '';
  for (const [, obj] of saved.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFRawStream) { try { content += arrayAsString(decodePDFRawStream(obj).decode()); } catch { /* not a content stream */ } }
  }
  assert.match(content, /\/[A-Za-z0-9_-]+ 10\.5 Tf/u, 'the text is set at 10.5 pt');
  assert.equal(/ 1[01] Tf/u.test(content), false, 'not at 10 or 11 pt');
});

test('no text edit path rounds a size it stores; Find and Replace edits the page text where it stands', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  for (const path of ['tools/text-edit-tool.js', 'tools/text-editing.js', 'text/mcp-text-tools.js', 'pdf/saver/text-edits.js']) {
    const hit = read(path).split('\n').find((line) => /fontSize\s*[:=]\s*(?:Math\.(?:round|floor|ceil|trunc)|parseInt)\(/u.test(line));
    assert.equal(hit, undefined, `${path}: ${hit}`);
  }
  const find = read('search/find-controller.js');
  assert.match(find, /const newContent = content\.replace\(matchText, replaceText\);/u);
  assert.equal(/createReplaceTextEdit|fontSize/u.test(find), false, 'it makes no text edit record and sets no size');
});
