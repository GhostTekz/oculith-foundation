// A document opened through the system picker is a content:// URI that ends
// in an opaque id ("document%3A16"). Wherever a file name or a location is
// shown or written for it, the display name stands there (the name on its
// tab), never the id. For a file path everything is as it was.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('./app-test-hooks.mjs', import.meta.url);
// The dialog module itself is real; the screen components it reaches are empty.
register('../pdf/saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/ui/chrome/dialogs.js'] } });
const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('../pdf/tekstvak-canvas.testhulp.mjs');
installeerCanvas();

const { state } = await import('./state.js');
const { documentName, documentLocation, documentFileRows, rememberDocumentName, exportBaseName } = await import('./document-name.js');
const { gatherDocProperties } = await import('../ui/chrome/dialogs.js');
const props = await import('../solid/stores/propertiesStore.js');
const { suggestedComparePlanName } = await import('../compare/compare-plan.js');
const { suggestedRevisionMarkupName } = await import('../compare/revision-markup-pdf.js');
const { suggestedCompareReportName } = await import('../compare/change-report.js');
const { batchFileName } = await import('../batch/runner.js');
const { baseName: slipSheetBaseName } = await import('../sets/slip-sheet-match.js');

const PICKED = 'content://com.android.providers.downloads.documents/document/document%3A16';
const OTHER = 'content://com.android.providers.media.documents/document/msf%3A1000';
rememberDocumentName(PICKED, 'E-201 Power plan L2.pdf');
rememberDocumentName(OTHER, 'E-201 Power plan L2 rev B.pdf');

const noId = (text, what) => {
  assert.equal(/%3A|content:\/\/|document:16|msf:1000/i.test(String(text)), false, `${what}: ${text}`);
};

const pdfDoc = { numPages: 3, getMetadata: async () => ({ info: { Title: 'Power plan' } }),
  getPage: async () => ({ getViewport: () => ({ width: 3024, height: 2160 }), view: [0, 0, 3024, 2160], rotate: 0 }) };

function open(filePath, fileName) {
  state.documents = [{ id: 'shown-name', filePath, fileName, pdfDoc, currentPage: 1, scale: 1, viewMode: 'single', annotations: [],
    selectedAnnotation: null, selectedAnnotations: [], undoStack: [], redoStack: [], savedUndoStackLength: 0,
    textEdits: [], watermarks: [], bookmarks: [], pageRotations: {}, _annotationPagesReady: new Set([1, 2, 3]) }];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

test('the rows of a picked document: its display name, and where it came from instead of its id', () => {
  const rows = documentFileRows({ filePath: PICKED, fileName: 'E-201 Power plan L2.pdf' }, 'Opened from the device\'s file picker');
  assert.deepEqual(rows, { fileName: 'E-201 Power plan L2.pdf', filePath: 'Opened from the device\'s file picker', picked: true });
  // The name the picker gave, also when the document carries none itself.
  assert.equal(documentFileRows({ filePath: PICKED }, 'x').fileName, 'E-201 Power plan L2.pdf');
  // A file path: name and path as they were.
  assert.deepEqual(documentFileRows({ filePath: 'C:\\sets\\E-201.pdf', fileName: 'E-201.pdf' }, 'x'),
    { fileName: 'E-201.pdf', filePath: 'C:\\sets\\E-201.pdf', picked: false });
  assert.deepEqual(documentFileRows({ filePath: '/home/u/sets/E-201.pdf' }, 'x'),
    { fileName: 'E-201.pdf', filePath: '/home/u/sets/E-201.pdf', picked: false });
  assert.deepEqual(documentFileRows(null, 'x'), { fileName: '-', filePath: '-', picked: false });
});

test('a location: a path as it is, a picked document by its name', () => {
  assert.equal(documentLocation('C:\\sets\\E-201.pdf'), 'C:\\sets\\E-201.pdf');
  assert.equal(documentLocation('/home/u/sets/E-201.pdf'), '/home/u/sets/E-201.pdf');
  assert.equal(documentLocation(PICKED), 'E-201 Power plan L2.pdf');
  assert.equal(documentLocation(''), '');
  assert.equal(documentLocation(undefined), '');
  // Not remembered (it should be, by the time a document is open): the id decoded, never the encoded form.
  assert.equal(documentLocation('content://provider/document/document%3A77'), '77');
});

test('Document Properties: File Name is the display name, File Path names no id', async () => {
  const doc = open(PICKED, 'E-201 Power plan L2.pdf');
  // The size: no path to ask, so the length the document was opened with.
  globalThis.__saverTest = { impl: { getPdfByteLength: (path) => (path === PICKED ? 3 * 1024 * 1024 : null) } };
  const data = await gatherDocProperties(doc);
  assert.equal(data.fileSize, '3 MB');
  assert.equal(data.fileName, 'E-201 Power plan L2.pdf');
  assert.equal(data.filePath, 'Opened from the device\'s file picker');
  for (const [key, value] of Object.entries(data)) noId(value, `Document Properties ${key}`);
  assert.equal(data.pageCount, 3);
  assert.equal(data.title, 'Power plan');
  // A file on disk: as before.
  const desktop = await gatherDocProperties(open('C:\\sets\\E-201.pdf', 'E-201.pdf'));
  assert.equal(desktop.fileName, 'E-201.pdf');
  assert.equal(desktop.filePath, 'C:\\sets\\E-201.pdf');
});

test('the Properties panel\'s document section: the same name and no id', async () => {
  open(PICKED, 'E-201 Power plan L2.pdf');
  await props.populateDocInfo();
  assert.equal(props.docInfo.filename, 'E-201 Power plan L2.pdf');
  assert.equal(props.docInfo.filepath, 'Opened from the device\'s file picker');
  open('/home/u/sets/E-201.pdf', 'E-201.pdf');
  await props.populateDocInfo();
  assert.equal(props.docInfo.filename, 'E-201.pdf');
  assert.equal(props.docInfo.filepath, '/home/u/sets/E-201.pdf');
});

test('names made for exports and reports use the display name', () => {
  assert.equal(exportBaseName({ filePath: PICKED, fileName: 'E-201 Power plan L2.pdf' }), 'E-201 Power plan L2');
  assert.equal(exportBaseName({ filePath: PICKED }), 'E-201 Power plan L2');
  assert.equal(suggestedComparePlanName(PICKED, OTHER), 'E-201_Power_plan_L2_vs_E-201_Power_plan_L2_rev_B.ocudraw-compare.json');
  assert.equal(suggestedRevisionMarkupName(OTHER, 2, 5), 'E-201_Power_plan_L2_rev_B-p2-change-5-review.pdf');
  assert.equal(suggestedCompareReportName(PICKED, OTHER, 1, 1), 'E-201_Power_plan_L2-p1_vs_E-201_Power_plan_L2_rev_B-p1-changes.csv');
  assert.equal(batchFileName(PICKED), 'E-201 Power plan L2.pdf');
  assert.equal(slipSheetBaseName(OTHER), 'E-201 Power plan L2 rev B');
  for (const name of [suggestedComparePlanName(PICKED, OTHER), suggestedRevisionMarkupName(PICKED, 1, 1),
    suggestedCompareReportName(PICKED, OTHER, 1, 2), batchFileName(OTHER), slipSheetBaseName(PICKED)]) noId(name, 'a made name');
  // File paths give what they gave.
  assert.equal(suggestedComparePlanName('C:\\a\\old plan.pdf', '/b/new plan.pdf'), 'old_plan_vs_new_plan.ocudraw-compare.json');
  assert.equal(suggestedRevisionMarkupName('/b/new plan.pdf', 2, 5), 'new_plan-p2-change-5-review.pdf');
  assert.equal(suggestedCompareReportName('C:\\a\\old.pdf', 'C:\\a\\new.pdf', 3, 4), 'old-p3_vs_new-p4-changes.csv');
  assert.equal(batchFileName('C:\\a\\old.pdf'), 'old.pdf');
  assert.equal(batchFileName('plan.pdf'), 'plan.pdf');
  assert.equal(slipSheetBaseName('C:\\a\\E-201.PDF'), 'E-201');
  assert.equal(slipSheetBaseName('/a/b/E-201.pdf'), 'E-201');
  assert.equal(documentName('C:\\a\\old.pdf'), 'old.pdf');
});
