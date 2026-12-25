// Unsaved markups are kept for after a crash and put back into the reopened
// drawing (crash-recovery.js).

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  RECOVERY_VERSION, applyRecoveredMarkups, parseRecovery, recoveryEntry, recoverySignature, recoverySnapshot, withCarried,
} from './crash-recovery.js';

const markup = (id, page, extra = {}) => ({ id, type: 'rectangle', page, x: 10, y: 20, width: 30, height: 40, ...extra });

function openDoc(extra = {}) {
  return {
    filePath: '/drawings/set.pdf',
    fileName: 'set.pdf',
    modified: true,
    currentPage: 3,
    pdfDoc: { numPages: 5 },
    annotations: [markup('a', 1), markup('b', 3, { color: '#f00' }), markup('c', 3)],
    _annotationPagesReady: new Set([1, 2, 3]),
    savedUndoStackLength: 4,
    ...extra,
  };
}

test('a document without unsaved changes is not kept', () => {
  assert.equal(recoveryEntry(openDoc({ modified: false })), null);
  assert.equal(recoveryEntry(openDoc({ filePath: null })), null);
  assert.deepEqual(recoverySnapshot([openDoc({ modified: false })], 7), { version: RECOVERY_VERSION, savedAt: 7, documents: [] });
});

test('the markups of every read page are kept, as copies', () => {
  const doc = openDoc();
  const entry = recoveryEntry(doc);
  assert.deepEqual(entry.pages, [1, 2, 3]);
  assert.deepEqual(entry.annotations.map((a) => a.id), ['a', 'b', 'c']);
  assert.equal(entry.numPages, 5);
  assert.equal(entry.currentPage, 3);
  assert.notEqual(entry.annotations[1], doc.annotations[1]);
  doc.annotations[1].color = '#00f';
  assert.equal(entry.annotations[1].color, '#f00');
});

test('a page with markups counts as read even when its read flag is missing', () => {
  const entry = recoveryEntry(openDoc({ _annotationPagesReady: new Set([1]) }));
  assert.deepEqual(entry.pages, [1, 3]);
});

test('the snapshot round-trips through the file text', () => {
  const snapshot = recoverySnapshot([openDoc(), openDoc({ filePath: '/drawings/other.pdf', modified: false })], 1234);
  const parsed = parseRecovery(JSON.stringify(snapshot));
  assert.equal(parsed.savedAt, 1234);
  assert.equal(parsed.documents.length, 1);
  assert.equal(parsed.documents[0].filePath, '/drawings/set.pdf');
});

test('a damaged or foreign file gives nothing to recover', () => {
  assert.equal(parseRecovery(''), null);
  assert.equal(parseRecovery('{'), null);
  assert.equal(parseRecovery(JSON.stringify({ version: 99, documents: [] })), null);
  assert.equal(parseRecovery(JSON.stringify({ version: RECOVERY_VERSION, documents: [] })), null);
  // An entry whose markup sits on a page it does not list is dropped.
  const bad = { version: RECOVERY_VERSION, documents: [{ filePath: '/x.pdf', pages: [1], annotations: [markup('z', 2)] }] };
  assert.equal(parseRecovery(JSON.stringify(bad)), null);
});

test('the signature changes with the history, the markups and the read pages', () => {
  const doc = openDoc();
  const history = new Map([[doc, 2]]);
  const sig = () => recoverySignature([doc], (d) => history.get(d) || 0);
  const first = sig();
  history.set(doc, 3);
  assert.notEqual(sig(), first);
  const second = sig();
  doc.annotations.push(markup('d', 2));
  assert.notEqual(sig(), second);
  const third = sig();
  doc._annotationPagesReady.add(4);
  assert.notEqual(sig(), third);
  assert.equal(sig(), sig());
});

test('recovered markups replace the read markups of their pages', async () => {
  const entry = recoveryEntry(openDoc());
  // The reopened drawing: page 1 read from the file (its old markup and one
  // the user had deleted), page 3 not read yet.
  const doc = {
    filePath: '/drawings/set.pdf', pdfDoc: { numPages: 5 }, modified: false, savedUndoStackLength: 0,
    annotations: [markup('a', 1), markup('deleted-before-crash', 1), markup('p5', 5)],
  };
  const read = [];
  const ensurePage = async (page, d) => {
    read.push(page);
    if (page === 3) d.annotations.push(markup('b', 3));
  };
  const result = await applyRecoveredMarkups(doc, entry, { ensurePage });
  assert.deepEqual(read, [1, 2, 3]);
  assert.equal(result.restored, 3);
  assert.deepEqual(doc.annotations.map((a) => a.id).sort(), ['a', 'b', 'c', 'p5']);
  assert.equal(doc.annotations.find((a) => a.id === 'b').color, '#f00');
  assert.equal(doc.modified, true);
  assert.equal(doc.savedUndoStackLength, -1);
});

test('markups are not put on a drawing whose page count changed', async () => {
  const entry = recoveryEntry(openDoc());
  const doc = { filePath: '/drawings/set.pdf', pdfDoc: { numPages: 4 }, annotations: [], modified: false };
  const result = await applyRecoveredMarkups(doc, entry, { ensurePage: async () => { throw new Error('not read'); } });
  assert.deepEqual(result, { restored: 0, skipped: 'page-count' });
  assert.equal(doc.modified, false);
});

test('a working copy keeps saving to the original', async () => {
  const entry = recoveryEntry(openDoc({ filePath: '/tmp-dir/edit-1.pdf', saveTargetPath: '/drawings/set.pdf', _renderTemp: true }));
  assert.equal(entry.saveTargetPath, '/drawings/set.pdf');
  const doc = { filePath: '/tmp-dir/edit-1.pdf', pdfDoc: { numPages: 5 }, annotations: [] };
  await applyRecoveredMarkups(doc, entry, { ensurePage: async () => {} });
  assert.equal(doc.saveTargetPath, '/drawings/set.pdf');
  assert.equal(doc._renderTemp, true);
});

test('the app offers the kept markups before it starts writing the file again', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  const start = main.slice(main.indexOf('async function restoreAfterStart'));
  const offer = start.indexOf('await offerCrashRecovery(');
  const autosave = start.indexOf('startCrashRecoveryAutosave(');
  assert.ok(offer > 0 && autosave > offer, 'offer first, then autosave');
  assert.match(start, /restoreLastSession\(\{ afterCrash: !!notice \}\)/);
  // A clean close ends it once every drawing is closed (what was kept for later stays).
  assert.match(main, /await saveSessionData\(\);\s*\/\/[^\n]*\n\s*await endCrashRecovery\(\);/);
});

test('the scales (per page, with calibration, and the document-wide one) are kept and come back', async () => {
  const pageScales = { 1: { pixelsPerUnit: 2.835, unit: 'mm', method: 'calibrate', scaleRatio: 0 }, 2: null };
  const measureScale = { pixelsPerUnit: 0.0283, unit: 'm', method: 'ratio', scaleRatio: 100 };
  const entry = recoveryEntry(openDoc({ pageScales, measureScale }));
  assert.deepEqual(entry.pageScales, pageScales);
  assert.notEqual(entry.pageScales, pageScales, 'a copy');
  const back = parseRecovery(JSON.stringify(recoverySnapshot([openDoc({ pageScales, measureScale })], 1))).documents[0];
  const doc = { filePath: '/drawings/set.pdf', pdfDoc: { numPages: 5 }, annotations: [], pageScales: null, measureScale: null };
  await applyRecoveredMarkups(doc, back, { ensurePage: async () => {} });
  assert.deepEqual(doc.pageScales, pageScales);
  assert.deepEqual(doc.measureScale, measureScale);
  // An older snapshot without scales leaves the reopened drawing's own.
  const own = { 1: { pixelsPerUnit: 1, unit: 'mm', method: 'pdfPage' } };
  const old = { ...back, pageScales: undefined, measureScale: undefined };
  const doc2 = { filePath: '/drawings/set.pdf', pdfDoc: { numPages: 5 }, annotations: [], pageScales: own };
  await applyRecoveredMarkups(doc2, old, { ensurePage: async () => {} });
  assert.equal(doc2.pageScales, own);
});

test('a scale change alone changes the signature (the file is written again)', () => {
  const a = openDoc({ pageScales: { 1: { pixelsPerUnit: 1, unit: 'mm' } } });
  const b = openDoc({ pageScales: { 1: { pixelsPerUnit: 2, unit: 'mm' } } });
  assert.notEqual(recoverySignature([a]), recoverySignature([b]));
});

test('a drawing is gone only when the check says so; a failed check keeps the file', async () => {
  const { register } = await import('node:module');
  register('./app-test-hooks.mjs', import.meta.url);
  const { installeerBrowserStubs } = await import('./app-test-hooks.mjs');
  installeerBrowserStubs();
  const { documentPresence } = await import('./crash-recovery-runtime.js');
  const uri = 'content://com.android.externalstorage.documents/document/primary%3ADownload%2Fset.pdf';
  assert.equal(await documentPresence(uri, { exists: async () => true }), 'present');
  assert.equal(await documentPresence(uri, { exists: async () => false }), 'gone');
  assert.equal(await documentPresence(uri, { exists: async () => { throw new Error('no grant'); } }), 'unknown');
  // A content URI never goes to the path check (which throws on it).
  assert.equal(await documentPresence(uri, { exists: async () => true, fileExists: async () => { throw new Error('path check'); } }), 'present');
  assert.equal(await documentPresence('/drawings/set.pdf', { fileExists: async () => false }), 'gone');
  assert.equal(await documentPresence('/drawings/set.pdf', { fileExists: async () => { throw new Error('x'); } }), 'unknown');
  const src = (await import('node:fs')).readFileSync(new URL('./crash-recovery-runtime.js', import.meta.url), 'utf8');
  assert.match(src, /if \(unchecked\.length\) return \{ offered: 0, restored: 0, kept: true, carried: unchecked \};\s*await clearCrashRecovery\(\);/);
});

test('drawings that could not be checked at start stay in every later write of the file', () => {
  const unchecked = recoveryEntry(openDoc({ filePath: 'content://provider/document/elsewhere' }));
  // Nothing unsaved open: the file still holds the unchecked drawing.
  let snap = withCarried(recoverySnapshot([openDoc({ modified: false })], 1), [unchecked]);
  assert.deepEqual(snap.documents.map((e) => e.filePath), ['content://provider/document/elsewhere']);
  // Something unsaved open: both.
  snap = withCarried(recoverySnapshot([openDoc()], 1), [unchecked]);
  assert.deepEqual(snap.documents.map((e) => e.filePath), ['/drawings/set.pdf', 'content://provider/document/elsewhere']);
  // The drawing open again (and unsaved): both, so a second crash does not
  // take the markups that were kept for later.
  const reopened = openDoc({ filePath: 'content://provider/document/elsewhere', annotations: [markup('new', 1)] });
  snap = withCarried(recoverySnapshot([reopened], 1), [unchecked]);
  assert.equal(snap.documents.length, 2);
  assert.deepEqual(snap.documents[0].annotations.map((a) => a.id), ['new']);
  assert.equal(snap.documents[1], unchecked);
  assert.equal(withCarried(snap, []), snap);
});

test('the app carries the unchecked drawings from the offer into the autosave', async () => {
  const { readFileSync } = await import('node:fs');
  const main = readFileSync(new URL('../main.js', import.meta.url), 'utf8');
  assert.match(main, /carried = offer\?\.carried \|\| \[\];/);
  assert.match(main, /startCrashRecoveryAutosave\(\{ keepExisting: offerFailed, carried \}\)/);
  const runtime = readFileSync(new URL('./crash-recovery-runtime.js', import.meta.url), 'utf8');
  assert.match(runtime, /withCarried\(recoverySnapshot\(documents\), carried\)/);
  assert.equal((runtime.match(/carried: (?:unchecked|\[\.\.\.(?:present|left), \.\.\.unchecked\])/g) || []).length, 4, 'every way out of the offer carries them');
});

test('a save clears the drawing from the recovery file at once, also when a write is under way', async () => {
  const { readFileSync } = await import('node:fs');
  const runtime = readFileSync(new URL('./crash-recovery-runtime.js', import.meta.url), 'utf8');
  // The save's event writes now (a saved drawing has no entry: the file goes).
  assert.match(runtime, /addEventListener\('ocudraw:document-saved', now\)/);
  assert.match(runtime, /removeEventListener\('ocudraw:document-saved', now\)/);
  // A write asked for during a write runs after it instead of being dropped.
  assert.match(runtime, /if \(busy\) \{ again = true; return; \}/);
  assert.match(runtime, /if \(again\) \{ again = false; lastSignature = null; void tick\(\); \}/);
  // And a saved drawing has nothing for the file.
  assert.deepEqual(recoverySnapshot([openDoc({ modified: false })], 1).documents, []);
  // tabs.js tells it: markDocumentSaved sends the event.
  const tabs = readFileSync(new URL('../ui/chrome/tabs.js', import.meta.url), 'utf8');
  assert.match(tabs, /doc\.modified = false;[\s\S]{0,400}new CustomEvent\('ocudraw:document-saved'\)/);
});

test('changes given up for the file on disk leave the recovery file at once', async () => {
  const { readFileSync } = await import('node:fs');
  const runtime = readFileSync(new URL('./crash-recovery-runtime.js', import.meta.url), 'utf8');
  // Reload from disk closes the tab and says so; the runtime writes now.
  assert.match(runtime, /addEventListener\('ocudraw:document-discarded', now\)/);
  assert.match(runtime, /removeEventListener\('ocudraw:document-discarded', now\)/);
  const reload = readFileSync(new URL('../pdf/changed-on-disk.js', import.meta.url), 'utf8');
  assert.match(reload, /tabs\.closeTab\(index, true\)\) return false;[\s\S]{0,400}new CustomEvent\('ocudraw:document-discarded'\)\);\s+const \{ index: opened \} = tabs\.createTab\(path\);/);
  // The closed drawing is not among the documents any more: nothing of it is written.
  assert.deepEqual(recoverySnapshot([], 1).documents, []);
});

test('the entry carries what the file a save goes to held, and putting it back makes that the file a save expects', async () => {
  const I = await import('../pdf/disk-identity.js');
  const asOpened = Uint8Array.from({ length: 5000 }, (_, i) => i % 200);
  const asReopened = Uint8Array.from({ length: 5200 }, (_, i) => i % 199);
  // A working copy saves to the original: the original's identity is the one kept.
  I.rememberDiskIdentity('/sets/E-7.pdf', asOpened);
  const before = openDoc({ filePath: '/work/E-7.work.pdf', saveTargetPath: '/sets/E-7.pdf' });
  const entry = parseRecovery(JSON.stringify(recoverySnapshot([before], 1))).documents[0];
  assert.deepEqual(entry.diskIdentity, I.identityOf(asOpened));
  // After the crash the original is opened again as it is then …
  I.rememberDiskIdentity('/sets/E-7.pdf', asReopened);
  const after = openDoc({ filePath: '/sets/E-7.pdf', modified: false });
  await applyRecoveredMarkups(after, { ...entry, saveTargetPath: null }, { ensurePage: async () => {} });
  // … and a save still expects the file the markups were made on.
  assert.equal(I.matchesIdentity(I.diskIdentityOf('/sets/E-7.pdf'), asOpened), true);
  assert.equal(I.matchesIdentity(I.diskIdentityOf('/sets/E-7.pdf'), asReopened), false);
  // A file the editor had no identity for (opened by range): none in the entry.
  I.forgetDiskIdentity('/sets/E-7.pdf');
  assert.equal(recoveryEntry(before).diskIdentity, null);
});

// ─── An entry written before the file was read whole ─────────────────────

const region = (id, page) => ({ id, type: 'scaleRegion', page, x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', units: 'mm', label: 'Detail 3' });

test('the entry says what of the file was in the model when it was written', () => {
  const early = recoveryEntry(openDoc({ _eigenViewportsGelezen: false, _annotationPagesReady: new Set([1]) }));
  assert.equal(early.regionsRead, false, 'the file\'s regions were not read yet');
  assert.deepEqual(early.pages, [1, 3], 'a page with a markup is kept, as before');
  assert.deepEqual(early.readPages, [1], 'but only page 1\'s own markups had been read');
  const settled = recoveryEntry(openDoc({ _eigenViewportsGelezen: true }));
  assert.equal(settled.regionsRead, true);
  assert.deepEqual(settled.readPages, [1, 2, 3]);
  // A document that was never loaded from a file holds its own regions.
  assert.equal(recoveryEntry(openDoc()).regionsRead, true);
  // The fields are extra: the entry still passes the file's own check.
  const parsed = parseRecovery(JSON.stringify(recoverySnapshot([openDoc({ _eigenViewportsGelezen: false })], 1)));
  assert.equal(parsed.documents[0].regionsRead, false);
});

test('the regions\' arrival changes the signature (the file is written again)', () => {
  const doc = openDoc({ _eigenViewportsGelezen: false });
  const before = recoverySignature([doc]);
  doc._eigenViewportsGelezen = true;
  assert.notEqual(recoverySignature([doc]), before);
});

test('an entry from before the regions were read does not take the file\'s regions out of the model', async () => {
  // Written in the first seconds of an open: sheet 3's markups, no region.
  const entry = recoveryEntry(openDoc({ _eigenViewportsGelezen: false, _annotationPagesReady: new Set([3]),
    annotations: [markup('b', 3, { color: '#f00' }), markup('c', 3)] }));
  // Reopened, read whole: the file's region is in the model.
  const reopened = openDoc({ modified: false, _eigenViewportsGelezen: true,
    annotations: [region('vp-1', 3), markup('b', 3), markup('c', 3), markup('other', 1)] });
  const waited = [];
  const result = await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {}, wholeFile: async () => { waited.push('whole file'); } });
  assert.deepEqual(waited, ['whole file'], 'the restore waits for the rest of the file');
  assert.equal(result.restored, 2);
  assert.deepEqual(reopened.annotations.map((a) => a.id).sort(), ['b', 'c', 'other', 'vp-1'], 'the region stays');
  assert.equal(reopened.annotations.find((a) => a.id === 'b').color, '#f00', 'the markups are the recovered ones');
});

test('an entry from a version before these fields keeps the file\'s regions too', async () => {
  const entry = recoveryEntry(openDoc({ annotations: [markup('b', 3)] }));
  delete entry.regionsRead;
  delete entry.readPages;
  const reopened = openDoc({ modified: false, annotations: [region('vp-1', 3), markup('b', 3), markup('gone', 3)] });
  await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {} });
  assert.deepEqual(reopened.annotations.map((a) => a.id).sort(), ['b', 'vp-1'], 'the region stays; the page\'s markups are the entry\'s, as before');
});

test('an entry that had the regions read is the truth for them: a region removed before the crash stays removed', async () => {
  const entry = recoveryEntry(openDoc({ _eigenViewportsGelezen: true, annotations: [region('vp-kept', 3), markup('b', 3)] }));
  const reopened = openDoc({ modified: false, annotations: [region('vp-kept', 3), region('vp-removed', 3), markup('b', 3)] });
  await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {} });
  assert.deepEqual(reopened.annotations.map((a) => a.id).sort(), ['b', 'vp-kept']);
});

test('a markup drawn on a sheet whose own markups were not read yet is added to them, not put in their place', async () => {
  // Sheet 3 was shown but not read (a large set's sheet waiting for its
  // data) when the markup was drawn and the entry written.
  const entry = recoveryEntry(openDoc({ _annotationPagesReady: new Set([1]), annotations: [markup('a', 1), markup('new', 3)] }));
  assert.deepEqual(entry.readPages, [1]);
  const reopened = openDoc({ modified: false, annotations: [markup('a', 1), markup('filed-1', 3), markup('filed-2', 3)] });
  const result = await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {} });
  assert.equal(result.restored, 2);
  assert.deepEqual(reopened.annotations.map((a) => a.id).sort(), ['a', 'filed-1', 'filed-2', 'new'], 'the file\'s markups of sheet 3 stay beside the new one');
  // The same markup recovered twice is there once.
  await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {} });
  assert.deepEqual(reopened.annotations.map((a) => a.id).sort(), ['a', 'filed-1', 'filed-2', 'new']);
});

test('page scales the file\'s read put on other pages stay when the entry was written before it', async () => {
  const entry = recoveryEntry(openDoc({ _eigenViewportsGelezen: false, pageScales: { 3: { pixelsPerUnit: 2, unit: 'mm' } } }));
  const reopened = openDoc({ modified: false, pageScales: { 1: { pixelsPerUnit: 5, unit: 'mm' } } });
  await applyRecoveredMarkups(reopened, entry, { ensurePage: async () => {} });
  assert.deepEqual(reopened.pageScales, { 1: { pixelsPerUnit: 5, unit: 'mm' }, 3: { pixelsPerUnit: 2, unit: 'mm' } });
});

// ─── The drawing holds later markups than the entry ──────────────────────

const identity = (n) => ({ length: n, head: 'a'.repeat(64), tail: 'b'.repeat(64), probe: 'c'.repeat(64) });

test('markups kept for later do not replace the ones made and saved on the page since', async () => {
  const { seedDiskIdentity, forgetDiskIdentity } = await import('../pdf/disk-identity.js');
  const entry = { ...recoveryEntry(openDoc()), diskIdentity: identity(100) };
  entry.annotations.push(markup('edited', 1, { x: 99, modifiedAt: '2026-01-01T10:00:00Z' }));
  const reopened = () => openDoc({ modified: false, annotations: [
    markup('newer', 1, { x: 500 }), markup('edited', 1, { x: 77, modifiedAt: '2026-01-02T10:00:00Z' }), markup('no-lasting-id', 3),
  ] });
  // The file was saved since: the newer markup and the later edit stay, the kept ones are added once.
  const doc = reopened();
  seedDiskIdentity(doc.filePath, identity(200));
  const result = await applyRecoveredMarkups(doc, entry, { ensurePage: async () => {} });
  assert.deepEqual(doc.annotations.map((a) => a.id).sort(), ['a', 'b', 'c', 'edited', 'newer'].sort());
  assert.equal(doc.annotations.find((a) => a.id === 'edited').x, 77);
  assert.equal(result.rescaled, undefined);
  // The file is still the one the entry knew: the entry is the truth for its pages, as before.
  const same = reopened();
  seedDiskIdentity(same.filePath, identity(100));
  await applyRecoveredMarkups(same, entry, { ensurePage: async () => {} });
  assert.ok(!same.annotations.some((a) => a.id === 'newer'));
  assert.equal(same.annotations.find((a) => a.id === 'edited').x, 99);
  forgetDiskIdentity(same.filePath);
});

test('a scale set since stays, and the recovered measurements are measured again with it', async () => {
  const at = (day) => ({ calibration: { at: `2026-01-0${day}T00:00:00Z` } });
  const entry = { ...recoveryEntry(openDoc()), pageScales: { 1: { pixelsPerUnit: 9, unit: 'ft', ...at(1) }, 3: { pixelsPerUnit: 4, unit: 'ft', ...at(5) } } };
  const doc = openDoc({ pageScales: { 1: { pixelsPerUnit: 18, unit: 'ft', ...at(2) }, 3: { pixelsPerUnit: 5, unit: 'ft', ...at(2) } } });
  const result = await applyRecoveredMarkups(doc, entry, { ensurePage: async () => {}, newerInDocument: true });
  assert.equal(doc.pageScales[1].pixelsPerUnit, 18);
  assert.equal(doc.pageScales[3].pixelsPerUnit, 4, 'calibrated later before the crash');
  assert.equal(result.rescaled, true);
});

test('of two entries of one drawing both are put back, the later one first', async () => {
  const doc = openDoc({ modified: false, annotations: [] });
  const later = recoveryEntry(openDoc({ annotations: [markup('new', 1, { x: 300 }), markup('a', 1, { x: 11 })] }));
  const older = recoveryEntry(openDoc());
  await applyRecoveredMarkups(doc, later, { ensurePage: async () => {} });
  await applyRecoveredMarkups(doc, older, { ensurePage: async () => {}, newerInDocument: true });
  assert.deepEqual(doc.annotations.map((a) => a.id).sort(), ['a', 'b', 'c', 'new']);
  assert.equal(doc.annotations.find((a) => a.id === 'a').x, 11);
});
