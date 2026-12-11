// Derived content during a save (derived-updates.js): a table that follows
// the markups a little after an edit (as a panel does, collecting the
// changes first). A save started right after the edit settles it before its
// snapshot, so the file holds the markups and the table that lists them
// together, and the update no longer lands in the middle of the save and
// fails it with "The document changed while saving". An update that comes
// while the save writes waits until it is done; an edit of the user during
// the save still fails it. The real saver on real PDF bytes.

import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, PDFArray } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
globalThis.Image ??= class { constructor() { this.src = ''; } };
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { registerDerivedUpdates, settleDerivedUpdates, saveInProgress, afterSave, SETTLE_WAIT_MS } = await import('./derived-updates.js');

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function blankPage() {
  const lib = await PDFDocument.create();
  lib.addPage([400, 400]);
  return new Uint8Array(await lib.save());
}

/** A sheet with three boxes and a table that counts them. */
function openDocument() {
  const boxes = [0, 1, 2].map((i) => createAnnotation({ id: `box-${i}`, type: 'box', page: 1, x: 20 + i * 60, y: 20, width: 40, height: 40,
    color: '#ff0000', strokeColor: '#ff0000', lineWidth: 1, opacity: 1 }));
  const table = createAnnotation({ id: 'count-table', type: 'scheduleTable', page: 1, x: 40, y: 200, width: 200, height: 40,
    title: 'Boxes', columns: [{ key: 'n', label: 'Count' }], rows: [{ cells: ['3'] }], tableSource: { kind: 'box-count' },
    color: '#000000', lineWidth: 0.5, opacity: 1 });
  const doc = { id: `derived-${Math.random()}`, filePath: 'C:/derived/in.pdf', pdfDoc: {}, currentPage: 1,
    annotations: [...boxes, table], pageRotations: {}, textEdits: [], _annotationPagesReady: new Set([1]) };
  state.documents = [doc];
  state.activeDocumentIndex = 0;
  return state.documents[0];
}

/**
 * The counting table's updater, as a panel keeps one: an edit schedules the
 * update `delay` ms later; while a save writes, the update waits for it.
 * `settle` registers it with the save.
 */
function countingTable(doc, { delay = 10, settle = true, waits = true } = {}) {
  let pending = 0;
  let waiting = false;
  const log = [];
  const table = () => doc.annotations.find((a) => a.id === 'count-table');
  const update = () => {
    if (waits && saveInProgress(doc)) {
      log.push('waited');
      if (!waiting) { waiting = true; afterSave(doc).then(() => { waiting = false; update(); }); }
      return;
    }
    const rows = [{ cells: [String(doc.annotations.filter((a) => a.type === 'box').length)] }];
    if (JSON.stringify(table().rows) === JSON.stringify(rows)) return;
    table().rows = rows;
    doc.modified = true;
    log.push(`rows ${rows[0].cells[0]}${saveInProgress(doc) ? ' during save' : ''}`);
  };
  const edited = () => { clearTimeout(pending); pending = setTimeout(() => { pending = 0; update(); }, delay); };
  const remove = settle ? registerDerivedUpdates((d) => {
    if (d !== doc) return;
    if (pending) { clearTimeout(pending); pending = 0; }
    update();
  }) : () => {};
  return { edited, log, remove, idle: () => !pending && !waiting };
}

/** The saver writes slowly (a large drawing on a slow disk): `during` runs while it writes. */
function slowWrite(bytes, { ms = 40, during = null } = {}) {
  let saved = null;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: async (_p, data) => { during?.(); await tick(ms); saved = data; return true; },
    markDocumentSaved: (doc) => { doc.modified = false; },
  } };
  return () => saved;
}

async function saveCatching(doc) {
  const errors = [];
  const consoleError = console.error;
  console.error = (...args) => { errors.push(args.map((a) => a?.message || String(a)).join(' ')); };
  try { return { ok: await savePDF('C:/derived/out.pdf', { zonderHandtekeningVraag: true }, doc), errors }; }
  finally { console.error = consoleError; }
}

/** The rows of the counting table in saved bytes, and its box count. */
async function savedTable(bytes) {
  const lib = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = lib.getPages()[0].node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  const dicts = (annots ? annots.asArray() : []).map((r) => lib.context.lookup(r));
  const table = dicts.find((d) => d.get(PDFName.of('OPS_TableData')));
  const data = JSON.parse(table.lookup(PDFName.of('OPS_TableData')).decodeText());
  return { rows: data.rows.map((r) => r.cells[0]), squares: dicts.length - 1 };
}

test('settle: each registered updater runs for the document, again while one waits (at most three passes); a failing one is logged', async () => {
  const doc = {};
  const calls = [];
  const a = registerDerivedUpdates((d) => calls.push(d === doc ? 'a' : 'other'));
  const b = registerDerivedUpdates(async () => { calls.push('b'); await tick(); });
  const c = registerDerivedUpdates(() => { throw new Error('broken updater'); });
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  try { await settleDerivedUpdates(doc); } finally { console.warn = warn; a(); b(); c(); }
  assert.deepEqual(calls, ['a', 'b', 'a', 'b', 'a', 'b'], 'passes repeat while an updater waits, at most three');
  assert.equal(warnings.length, 3);
  assert.match(warnings[0], /broken updater/);
  calls.length = 0;
  await settleDerivedUpdates(doc);
  assert.deepEqual(calls, [], 'a removed updater is not called');
  assert.throws(() => registerDerivedUpdates(null), TypeError);
});

test('settle: an updater that never finishes does not hold the save: settle ends after the wait bound', async () => {
  const doc = {};
  const remove = registerDerivedUpdates(() => new Promise(() => {}));
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  const started = Date.now();
  try {
    const outcome = await Promise.race([settleDerivedUpdates(doc).then(() => 'settled'),
      new Promise((resolve) => setTimeout(() => resolve('hung'), SETTLE_WAIT_MS * 2))]);
    assert.equal(outcome, 'settled');
  } finally { console.warn = warn; remove(); }
  assert.ok(Date.now() - started >= SETTLE_WAIT_MS - 50, 'it waited the bound');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /longer than/);
});

test('an automatic update that would land mid-save is settled before the snapshot: the save succeeds with the followed table', async () => {
  const bytes = await blankPage();
  const doc = openDocument();
  // The update comes 10 ms after the edit; the save writes for 40 ms. A save
  // that did not settle took its snapshot before the update and saw it land
  // while writing.
  const table = countingTable(doc, { delay: 10 });
  try {
    const written = slowWrite(bytes, { ms: 40 });
    doc.annotations.splice(doc.annotations.findIndex((a) => a.id === 'box-1'), 1);
    table.edited();
    const { ok, errors } = await saveCatching(doc);
    assert.deepEqual(errors, []);
    assert.equal(ok, true, 'not "The document changed while saving"');
    assert.deepEqual(table.log, ['rows 2'], 'the table followed once, before the snapshot');
    assert.deepEqual(await savedTable(written()), { rows: ['2'], squares: 2 }, 'the file lists what it holds');
    await tick(30);
    assert.ok(table.idle());
    assert.deepEqual(table.log, ['rows 2'], 'nothing left to follow after the save');
    assert.equal(doc.modified, false);
  } finally { table.remove(); }
});

test('an updater that writes whenever its update comes: settled before the snapshot, it no longer fails the save', async () => {
  const bytes = await blankPage();
  const doc = openDocument();
  const table = countingTable(doc, { delay: 10, waits: false });
  try {
    const written = slowWrite(bytes, { ms: 40 });
    doc.annotations.splice(doc.annotations.findIndex((a) => a.id === 'box-0'), 1);
    table.edited();
    const { ok, errors } = await saveCatching(doc);
    assert.deepEqual(errors, [], 'not "The document changed while saving"');
    assert.equal(ok, true);
    assert.deepEqual(table.log, ['rows 2']);
    assert.deepEqual(await savedTable(written()), { rows: ['2'], squares: 2 });
  } finally { table.remove(); }
});

test('an automatic update coming while the save writes waits until the save is done', async () => {
  const bytes = await blankPage();
  const doc = openDocument();
  // Not registered with the save: its update falls in the write.
  const table = countingTable(doc, { delay: 10, settle: false });
  try {
    const written = slowWrite(bytes, { ms: 40, during: () => {
      // Something outside the markups asks the table to follow (a setting
      // read in, a panel refreshing) while the save writes.
      table.edited();
    } });
    const { ok, errors } = await saveCatching(doc);
    assert.deepEqual(errors, []);
    assert.equal(ok, true);
    assert.deepEqual(table.log, ['waited'], 'held while writing');
    assert.deepEqual(await savedTable(written()), { rows: ['3'], squares: 3 });
    await tick(10);
    assert.ok(table.idle());
    assert.deepEqual(table.log, ['waited'], 'after the save: nothing changed, nothing written');
  } finally { table.remove(); }
});

test('an edit of the user during the save still fails it; the table follows after', async () => {
  const bytes = await blankPage();
  const doc = openDocument();
  const table = countingTable(doc, { delay: 5 });
  try {
    slowWrite(bytes, { ms: 40, during: () => {
      doc.annotations.splice(doc.annotations.findIndex((a) => a.id === 'box-2'), 1);
      doc.modified = true;
      table.edited();
    } });
    const { ok, errors } = await saveCatching(doc);
    assert.equal(ok, false);
    assert.match(errors.join('\n'), /changed while saving/);
    await tick(20);
    assert.ok(table.idle());
    assert.deepEqual(table.log, ['waited', 'rows 2'], 'the update waited for the save, then followed the edit');
    assert.equal(doc.modified, true);
  } finally { table.remove(); }
});
