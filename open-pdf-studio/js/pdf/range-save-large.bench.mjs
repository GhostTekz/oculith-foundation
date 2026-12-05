// The save by range (saver/range-save.js) on a set far over the tablet's
// whole-file limit: memory and time of two saves in a row.
//
//   node --expose-gc js/pdf/range-save-large.bench.mjs [--dir D] [--pages 320]
//        [--page-mb 1] [--form table|stream] [--forms-per-page N]
//        [--annots-per-page M] [--live] [--compare] [--keep] [--only-set]
//
// --only-set writes the set and stops (a set to open on a device).
//
// Writes a generated set of pages x page-mb megabytes to D (default: the
// system temp folder), adds markups to three sheets with a save by range,
// then moves one, deletes one and adds two (one with a photo) with a second
// save by range on the file the first wrote. The joining of the staged copy
// and the appended bytes is done as the native side does it (a file copy and
// an append, outside the page's memory). Prints the peak JS heap plus array
// buffers above the baseline before the save, the time of each save and,
// where installed, qpdf --check, pdfinfo and a pdftoppm render of the sheets
// the markups are on. --compare also runs the whole-file save of the same
// edits (in this process: it needs a few gigabytes) and compares every page's
// markups and the catalog with what the save by range wrote.
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { copyFileSync, appendFileSync, readFileSync, writeFileSync, statSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { savePDF } = await import('./saver.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { recalculateAllMeasurements } = await import('../annotations/measurement.js');
const { invalidateScaleRegionCache } = await import('../annotations/scale-region.js');
const { ratioPixelsPerUnit } = await import('../annotations/scale-entry.js');
const { makePhoto } = await import('../annotations/capture.js');
const { exifJpeg } = await import('../annotations/capture.testhulp.mjs');
const { createPolylengthMeasurement } = await import('../tools/measure-extra-creators.js');
const H = await import('./range-save.testhulp.mjs');

const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const DIR = path.join(arg('dir', tmpdir()), `range-save-large-${process.pid}`);
const PAGES = Number(arg('pages', 320));
const PAGE_MB = Number(arg('page-mb', 1));
const FORM = arg('form', 'table');
const COMPARE = process.argv.includes('--compare');
const FORMS = Number(arg('forms-per-page', 0));
const ANNOTS = Number(arg('annots-per-page', 0));
const SHEETS = [1, 2, Math.min(PAGES, 160)];
const log = console.log.bind(console);
console.log = () => {};
console.info = () => {};
console.warn = (...a) => log('[warn]', ...a);
const MiB = 1024 * 1024;

const gc = () => { globalThis.gc?.(); globalThis.gc?.(); };
const used = () => { const m = process.memoryUsage(); return m.heapUsed + m.arrayBuffers; };
let peak = 0;
// --live: collect garbage before each sample, so the peak is what the save
// holds rather than what the collector has not yet taken back.
const LIVE = process.argv.includes('--live');
const sample = () => { if (LIVE) gc(); const u = used(); if (u > peak) peak = u; };

const FT_48 = { pixelsPerUnit: ratioPixelsPerUnit(48, 'ft'), unit: 'ft', method: 'ratio', scaleRatio: '1:48' };
let uuidCount = 0;
globalThis.crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++uuidCount).padStart(12, '0')}`;

function openDocument(annotations, extra) {
  state.documents = [{ id: 'large', filePath: 'content://provider/document/large.pdf', pdfDoc: {}, currentPage: 1,
    annotations, pageRotations: {}, pageScales: { 1: FT_48, 2: FT_48 }, _annotationPagesReady: new Set(SHEETS),
    textEdits: [], ...extra }];
  state.activeDocumentIndex = 0;
  state.preferences.measureScale = null;
  invalidateScaleRegionCache();
  uuidCount = 0;
  return state.documents[0];
}

async function saveByRange(file, annotations, out) {
  const source = await H.FileSource.open(file, 'read-1');
  const wrap = source.read.bind(source);
  source.read = async (a, b) => { sample(); const r = await wrap(a, b); sample(); return r; };
  let written = null;
  const whole = () => { throw new Error('a save by range read the whole file'); };
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: whole, getPdfBytes: whole, readBinaryFile: whole, writeBinaryFileAtomic: whole,
    mobileDocumentAppend: async (_uri, token, increment, check) => {
      sample();
      assert.equal(token, 'read-1');
      // What DocumentPlugin.appendBegin/appendCommit do, outside this heap.
      copyFileSync(file, out);
      appendFileSync(out, increment);
      written = { increment: increment.length, check };
      // What the page reports to appendCommit, for the native check's tests.
      writeFileSync(out.replace(/\.pdf$/u, '.json'), JSON.stringify(check));
      return { file: path.basename(out), size: statSync(out).size, token: 'read-2', end: async () => {} };
    },
    adoptSavedGeneration: async (doc) => { doc._rangeSource = await H.FileSource.open(out, 'read-2'); doc.pdfDoc = {}; },
  } };
  const doc = openDocument(annotations, { _rangeSource: source });
  recalculateAllMeasurements();
  gc();
  const base = used();
  peak = base;
  const timer = LIVE ? null : setInterval(sample, 1);
  const t0 = performance.now();
  const ok = await savePDF(null, { zonderHandtekeningVraag: true, rangeSave: true });
  const ms = performance.now() - t0;
  clearInterval(timer);
  sample();
  await source.close();
  await doc._rangeSource?.close?.();
  assert.equal(ok, true, 'the save by range wrote');
  return { ms, peak: peak - base, base, written, source, doc };
}

function firstMarkups() {
  const base = { author: 'Field engineer' };
  const tray = createAnnotation({ ...base, page: 1, type: 'polyline', points: [{ x: 300, y: 400 }, { x: 1500, y: 400 }, { x: 1500, y: 1200 }],
    color: '#0f766e', strokeColor: '#0f766e', subject: 'Cable tray 600 mm' });
  const run = createPolylengthMeasurement([{ x: 300, y: 1500 }, { x: 2200, y: 1500 }, { x: 2200, y: 1900 }]);
  run.page = 1; run.subject = 'Feeder F-12';
  const area = createAnnotation({ ...base, page: 2, type: 'measureArea', points: [{ x: 600, y: 300 }, { x: 1800, y: 300 },
    { x: 1800, y: 1100 }, { x: 600, y: 1100 }], strokeColor: '#ff0000', subject: 'Hall A' });
  const dist = createAnnotation({ ...base, page: 2, type: 'measureDistance', startX: 200, startY: 1300, endX: 2600, endY: 1300,
    strokeColor: '#ff0000', subject: 'Busway run' });
  const cloud = createAnnotation({ ...base, page: SHEETS[2], type: 'cloud', x: 900, y: 900, width: 500, height: 300,
    color: '#dc2626', strokeColor: '#dc2626', subject: 'RFI 17' });
  return [tray, run, area, dist, cloud];
}

// The markups the second save adds, made once (their ids are random): each
// run gets a copy, so a comparison sees the same ids.
const photo = createAnnotation({ author: 'Field engineer', page: SHEETS[2], type: 'box', x: 1600, y: 1200, width: 200, height: 140,
  color: '#ea580c', strokeColor: '#ea580c', subject: 'Damaged ladder' });
photo.capturePhotos = [makePhoto(exifJpeg('2026:11:20 08:30:00'), { name: 'IMG_0412.jpg', mimeType: 'image/jpeg',
  width: 4032, height: 3024, date: '2026-11-20T08:30:00' })];
const ADDED = [photo, createAnnotation({ author: 'Field engineer', page: 2, type: 'measureDistance', startX: 300, startY: 1700,
  endX: 2700, endY: 1700, strokeColor: '#ff0000', subject: 'Busway run (revised)' })];
const FIRST = firstMarkups();

function secondEdits(models) {
  const out = models.filter((m) => m.subject !== 'Busway run');
  const tray = out.find((m) => m.subject === 'Cable tray 600 mm');
  tray.points = tray.points.map((p) => ({ x: p.x + 25, y: p.y - 12.5 }));
  out.push(...structuredClone(ADDED));
  return out;
}

function tools(file, pages) {
  const have = (t) => spawnSync(t, ['-v'], { encoding: 'utf8' }).error === undefined;
  if (have('qpdf')) {
    const t0 = performance.now();
    const r = spawnSync('qpdf', ['--check', file], { encoding: 'utf8', maxBuffer: 1 << 26 });
    log(`  qpdf --check: exit ${r.status} in ${((performance.now() - t0) / 1000).toFixed(1)} s${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  }
  if (have('pdfinfo')) {
    const r = spawnSync('pdfinfo', [file], { encoding: 'utf8' });
    log(`  pdfinfo: ${/Pages:\s+(\d+)/.exec(r.stdout)?.[1]} pages (exit ${r.status})`);
  }
  if (have('pdftoppm')) {
    for (const p of pages) {
      const r = spawnSync('pdftoppm', ['-r', '10', '-f', String(p), '-l', String(p), file, path.join(DIR, `render-${p}`)], { encoding: 'utf8' });
      log(`  pdftoppm page ${p}: exit ${r.status}${r.stderr ? ` ${r.stderr.trim().split('\n')[0]}` : ''}`);
    }
  }
}

mkdirSync(DIR, { recursive: true });
try {
  const src = path.join(DIR, 'set.pdf');
  const t0 = performance.now();
  // Other programs' markups only on sheets not read in the session (a
  // read sheet's markups are in the model and would be compared there).
  const made = await H.writeLargeSet(src, { pages: PAGES, contentBytes: Math.round(PAGE_MB * MiB), xrefStream: FORM === 'stream',
    formsPerPage: FORMS, annotsPerPage: ANNOTS, annotsFrom: SHEETS[2] + 1 });
  log(`set: ${PAGES} pages, ${(made.length / MiB).toFixed(0)} MiB (${FORM}), ${made.objects} objects, `
    + `written in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  if (process.argv.includes('--only-set')) {
    log(`kept at ${src}`);
    process.exit(0);
  }

  const out1 = path.join(DIR, 'saved-1.pdf');
  const first = await saveByRange(src, structuredClone(FIRST), out1);
  log(`save 1 (5 markups on pages ${SHEETS.join(', ')}): ${(first.ms / 1000).toFixed(2)} s, peak ${(first.peak / MiB).toFixed(1)} MiB above `
    + `a ${(first.base / MiB).toFixed(0)} MiB baseline; read ${(first.source.bytesRead / MiB).toFixed(1)} MiB in ${first.source.reads} reads; `
    + `appended ${first.written.increment} bytes`);
  tools(out1, SHEETS);

  const out2 = path.join(DIR, 'saved-2.pdf');
  const second = await saveByRange(out1, secondEdits(first.doc.annotations), out2);
  log(`save 2 (move 1, delete 1, add 2 with a photo): ${(second.ms / 1000).toFixed(2)} s, peak ${(second.peak / MiB).toFixed(1)} MiB above `
    + `a ${(second.base / MiB).toFixed(0)} MiB baseline; read ${(second.source.bytesRead / MiB).toFixed(1)} MiB in ${second.source.reads} reads; `
    + `appended ${second.written.increment} bytes, ${second.written.check.freed} freed`);
  tools(out2, SHEETS);
  log(`max RSS of this process: ${(process.resourceUsage().maxRSS / 1024).toFixed(0)} MiB`);

  if (COMPARE) {
    // The whole-file save of the same edits, from the same file and models.
    rmSync(out1, { force: true });
    const bytes = new Uint8Array(readFileSync(src));
    let saved;
    globalThis.__saverTest = { impl: {
      getCachedPdfBytes: () => bytes,
      writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
    } };
    openDocument(structuredClone(FIRST), { filePath: 'C:/large/whole.pdf' });
    recalculateAllMeasurements();
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
    const whole1 = new Uint8Array(saved);
    const models = secondEdits(state.documents[0].annotations);
    openDocument(models, { filePath: 'C:/large/whole.pdf' });
    globalThis.__saverTest.impl.getCachedPdfBytes = () => whole1;
    recalculateAllMeasurements();
    assert.equal(await savePDF(null, { zonderHandtekeningVraag: true }), true);
    const whole2 = new Uint8Array(saved);
    assert.deepEqual(await H.savedContent(new Uint8Array(readFileSync(out2))), await H.savedContent(whole2));
    log('compare: every markup, appearance, measurement, scale and attachment as the whole-file save wrote it');
  }
} finally {
  if (!process.argv.includes('--keep') && !process.argv.includes('--only-set')) rmSync(DIR, { recursive: true, force: true });
}
