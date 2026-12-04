// Issue pins survive save -> reopen -> second save with real PDF bytes on a
// plain, a rotated (90 and 270) and a cropped page: the record, the box (tip
// on the same point), the photos, and a /Text note with an appearance and
// readable /Contents for other readers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { PDFDocument, PDFName, degrees } from 'pdf-lib';

register('../core/app-test-hooks.mjs', import.meta.url);
register('./saver-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { installeerCanvas } = await import('./tekstvak-canvas.testhulp.mjs');
installeerCanvas();
const { state } = await import('../core/state.js');
const { createAnnotation } = await import('../annotations/factory.js');
const { savePDF } = await import('./saver.js');
const { convertPdfAnnotation } = await import('./loader/annotation-converter.js');
const { extractAnnotationColors } = await import('./loader/color-extraction.js');
const { loadFileAttachmentContents } = await import('./loader/capture-load.js');
const { normalizeIssue, ISSUE_KEY } = await import('../annotations/issue-pin.js');
const { pinBoxAt } = await import('../annotations/issue-pin-draw.js');
const { makePhoto } = await import('../annotations/capture.js');
const { exifJpeg } = await import('../annotations/capture.testhulp.mjs');

function openDocument(annotations) {
  state.documents = [{ id: `issue-rt-${Math.random()}`, filePath: 'C:/issues/input.pdf', pdfDoc: {},
    currentPage: 1, annotations, pageRotations: {}, _annotationPagesReady: new Set([1]), textEdits: [] }];
  state.activeDocumentIndex = 0;
}

async function save(bytes, annotations) {
  let saved;
  globalThis.__saverTest = { impl: {
    getCachedPdfBytes: () => bytes,
    writeBinaryFile: (_p, data) => { saved = data; return true; },
    writeBinaryFileAtomic: (_p, data) => { saved = data; return true; },
  } };
  openDocument(annotations);
  assert.equal(await savePDF('C:/issues/output.pdf', { zonderHandtekeningVraag: true }), true);
  return new Uint8Array(saved);
}

async function reopen(bytes) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const colors = await extractAnnotationColors(1, await PDFDocument.load(bytes.slice()));
    const annots = await page.getAnnotations();
    await loadFileAttachmentContents(annots, doc);
    const models = [];
    for (const a of annots) {
      const m = await convertPdfAnnotation(a, 1, page.getViewport({ scale: 1 }), new Map(), colors);
      if (m) models.push(m);
    }
    return { models, viewport: page.getViewport({ scale: 1 }) };
  } finally {
    await task.destroy();
  }
}

async function sheet({ rotate = 0, crop = false } = {}) {
  const doc = await PDFDocument.create();
  const p = doc.addPage([1224, 792]);
  if (rotate) p.setRotation(degrees(rotate));
  if (crop) p.setCropBox(36, 54, 1100, 700);
  return doc.save();
}

const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;

for (const variant of [{}, { rotate: 90 }, { rotate: 270 }, { crop: true }, { rotate: 90, crop: true }]) {
  test(`an issue pin round-trips twice (${JSON.stringify(variant)})`, async () => {
    const source = await sheet(variant);
    const box = pinBoxAt(300, 250, 30);
    const photo = makePhoto(exifJpeg('2026:12:03 09:10:11'), { name: 'p.jpg', mimeType: 'image/jpeg', width: 2, height: 2, date: '2026-12-03T09:10:11' });
    const issue = normalizeIssue({ kind: 'rfi', number: 4, title: 'Panel LP-2 location', status: 'inProgress', assignee: 'Architect',
      due: '2026-12-15', location: 'E-101', notes: 'See grid C/4', question: 'Move LP-2 to the east wall?', answer: 'Yes, 6 ft north', createdAt: '2026-12-03T09:00:00.000Z' });
    const pinAnn = createAnnotation({ type: 'comment', page: 1, ...box, issue, capturePhotos: [photo], color: '#dc2626', text: '' });
    const first = await save(source, [pinAnn]);

    // Other readers: a /Text note with an appearance and the summary.
    const lib = await PDFDocument.load(first);
    const annots = lib.getPage(0).node.lookup(PDFName.of('Annots')).asArray().map((r) => lib.context.lookup(r));
    const note = annots.find((d) => d.get(PDFName.of('Subtype'))?.toString() === '/Text');
    assert.ok(note, 'a /Text annotation');
    assert.ok(note.get(PDFName.of('AP')), 'with an appearance');
    assert.ok(note.get(PDFName.of(ISSUE_KEY)), 'with the record');

    const { models } = await reopen(first);
    const back = models.find((m) => m.issue);
    assert.ok(back, 'the pin comes back as an issue');
    assert.deepEqual(back.issue, issue);
    assert.ok(near(back.x, box.x) && near(back.y, box.y), `box origin ${back.x},${back.y} vs ${box.x},${box.y}`);
    assert.ok(near(back.width, box.width) && near(back.height, box.height), `box size ${back.width}x${back.height}`);
    assert.equal(back.capturePhotos?.length, 1, 'the photo stays');
    assert.match(back.text, /^RFI-4: Panel LP-2 location/);

    const second = await save(first, [back]);
    const again = (await reopen(second)).models.filter((m) => m.issue);
    assert.equal(again.length, 1, 'one pin after the second save');
    assert.deepEqual(again[0].issue, issue);
    assert.ok(near(again[0].x, box.x) && near(again[0].y, box.y));
    assert.equal(again[0].capturePhotos?.length, 1);
  });
}
