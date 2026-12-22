import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../core/app-test-hooks.mjs', import.meta.url);
register('../pdf/saver-test-hooks.mjs', import.meta.url, { data: { real: ['js/pdf/loader.js'] } });
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../core/state.js');
const { addLayer } = await import('./annotatie-lagen.js');
const { distanceLabelEdit: open, applyDistanceLabelEdit: apply } = await import('./distance-label-edit.js');

function drawing(props = {}, scale = { unit: 'ft', pixelsPerUnit: 12 }) {
  state.preferences = { ...state.preferences, measureScale: null, measureRounding: 'none',
    measureDisplayUnit: 'auto', measureDualUnits: false };
  const line = { id: 'line', type: 'measureDistance', page: 1, startX: 10, startY: 40, endX: 70, endY: 40,
    measureUnit: 'ft', measurePixels: 60, measureValue: 5, measureText: `5'-0"`, ...props };
  state.documents = [{ id: 'drawing', currentPage: 1, viewMode: 'single', pdfDoc: { numPages: 1 },
    pageDims: { 1: { widthPt: 900, heightPt: 600 } }, pageScales: { 1: scale },
    annotations: [line], selectedAnnotation: line, selectedAnnotations: [line] }];
  state.activeDocumentIndex = 0;
  const doc = state.documents[0];
  return { doc, a: doc.annotations[0] };
}

function rejects(a, doc, text, reason, initial) {
  const before = JSON.stringify(doc);
  const result = apply(a, text, doc, initial);
  assert.equal(result.ok, false, String(text));
  assert.equal(result.reason, reason, String(text));
  assert.ok(result.message);
  assert.equal(JSON.stringify(doc), before, 'rejected input changes nothing');
}

test('a 3:4:5 baseline doubles at four points per foot, retaining its drafting offset', () => {
  const { doc, a } = drawing({ startY: 20, endX: 40, endY: 60,
    leaderStartX: 14, leaderStartY: 17, leaderEndX: 44, leaderEndY: 57,
    measurePixels: 50, measureValue: 12.5, textOffsetX: -3, textOffsetY: 7,
    measurePrecision: 3, dimShowUnit: false }, { pixelsPerUnit: 4, unit: 'ft' });
  const field = open(a, doc);
  assert.equal(field.text, `12'-6"`);
  assert.deepEqual(apply(a, '25', doc, field), { ok: true, changed: true });
  assert.deepEqual([a.startX, a.startY, a.endX, a.endY], [10, 20, 70, 100]);
  assert.deepEqual([a.leaderStartX, a.leaderStartY, a.leaderEndX, a.leaderEndY], [14, 17, 74, 97]);
  assert.deepEqual([a.measureValue, a.measurePixels, a.measureUnit, a.measureText], [25, 100, 'ft', `25'-0"`]);
  assert.deepEqual([a.textOffsetX, a.textOffsetY, a.measurePrecision, a.dimShowUnit], [-3, 7, 3, false]);
  assert.deepEqual(doc.pageScales[1], { pixelsPerUnit: 4, unit: 'ft' });
});

test('one point per inch, with decimals, fractions, jobsite shorthand and metric input', () => {
  for (const [text, inches] of [
    ['12.5', 150], ['12 6', 150], [`12'-6 1/2"`, 150.5], ['12′ 6 1/2″', 150.5],
    ['12 ft 6 in', 150], ['150"', 150], ['11/16"', 0.6875],
    ['3810 mm', 150], ['381 cm', 150], ['3.81 m', 150], ['3,81 m', 150],
  ]) {
    const { doc, a } = drawing();
    assert.equal(apply(a, text, doc).changed, true, text);
    assert.equal(a.endX, 10 + inches, text);
    assert.equal(a.measurePixels, inches, text);
    assert.equal(a.measureValue, inches / 12, text);
    assert.equal(a.measureUnit, 'ft', text);
  }
});

test('the first display unit governs bare numbers without changing the calibrated unit', () => {
  const { doc, a } = drawing({ measureDisplayUnit: 'in' }, { pixelsPerUnit: 0.5, unit: 'mm' });
  state.preferences.measureDisplayUnit = 'm';
  state.preferences.measureDualUnits = true;
  assert.equal(open(a, doc).unit, 'in');
  assert.equal(apply(a, '12.5', doc).changed, true);
  assert.equal(a.measureValue, 317.5);
  assert.equal(a.endX, 168.75);
  assert.equal(a.measureUnit, 'mm');
  assert.equal(a.measureText, '12 1/2" (318 mm)');
  assert.equal(open(a, doc).text, '12 1/2"');
  assert.equal(apply(a, '6 1/2', doc).changed, true);
  assert.equal(a.measureValue, 165.1);
  assert.equal(a.measureDisplayUnit, 'in');
  assert.equal(state.preferences.measureDisplayUnit, 'm');
  assert.equal(state.preferences.measureDualUnits, true);
});

test('a per-markup override is units per point and a reversed line stays reversed', () => {
  const { doc, a } = drawing({ startX: 600, endX: 300, measureScale: 2, measureUnit: 'mm',
    measurePrecision: 1 }, null);
  state.preferences.measureDisplayUnit = 'm';
  assert.equal(open(a, doc).unit, 'm');
  assert.equal(apply(a, '0.750', doc).changed, true);
  assert.deepEqual([a.startX, a.endX, a.measureScale, a.measureUnit, a.measureValue, a.measureText],
    [600, 225, 2, 'mm', 750, '0.750 m']);
});

test('preflight before selection and unchanged rounded text never quantize the stored length', () => {
  const { doc, a } = drawing({ endX: 70.01 });
  doc.selectedAnnotations = [];
  doc.selectedAnnotation = null;
  const before = JSON.stringify(a);
  const field = open(a, doc);
  assert.equal(field.text, `5'-0"`);
  rejects(a, doc, '10', 'selection');
  doc.selectedAnnotation = a;
  doc.selectedAnnotations = [a];
  assert.deepEqual(apply(a, field.text, doc, field), { ok: true, changed: false });
  assert.equal(JSON.stringify(a), before);
});

test('invalid or incomplete lengths do not round, truncate, or move the endpoint', () => {
  const { doc, a } = drawing();
  for (const text of ['', ' ', '0', '0 ft', '0/4"', '-1', '1/0"', '2.3m junk', '7pt', '1e2', 'NaN',
    'Infinity', '12 constructor', "10'-", "12' 14\"", '5 9/8"', '9'.repeat(450), '0.' + '0'.repeat(40) + '5']) {
    rejects(a, doc, text, 'invalid');
  }
});

test('a calibration must be real, supported and unambiguous even after lengthening', () => {
  for (const scale of [null, { unit: 'ft', pixelsPerUnit: 0 }, { unit: 'in', pixelsPerUnit: Infinity },
    { unit: 'pt', pixelsPerUnit: 1 }, { unit: 'yd', pixelsPerUnit: 10 }]) {
    const { doc, a } = drawing({}, scale);
    rejects(a, doc, '6', 'scale');
  }
  for (const measureScale of [0, -1, NaN, Infinity]) {
    const { doc, a } = drawing({ measureScale });
    rejects(a, doc, '8', 'scale');
  }
  const { doc, a } = drawing();
  doc.annotations.push({ type: 'scaleRegion', id: 'detail', page: 1, x: 100, y: 0, width: 400,
    height: 150, scaleString: '1:100', units: 'mm' });
  assert.ok(open(a, doc).ok, 'original 60 point segment is left of the second scale');
  rejects(a, doc, '10', 'scale');
  a.endX = 120;
  rejects(a, doc, '4', 'scale');
});

test('unknown page sizes, points outside the page and out-of-bounds leaders are refused', () => {
  const { doc, a } = drawing();
  rejects(a, doc, '75', 'bounds');
  doc.pageDims[1].rotation = 90;
  rejects(a, doc, '55', 'bounds');
  doc.pageDims = {};
  rejects(a, doc, '10', 'bounds');

  // The diagonal would end at (898, 598); its leader would end at (902, 595).
  const b = drawing({ startX: 838, startY: 518, endX: 868, endY: 558,
    leaderStartX: 842, leaderStartY: 515, leaderEndX: 872, leaderEndY: 555 },
    { pixelsPerUnit: 4, unit: 'ft' });
  rejects(b.a, b.doc, '25', 'bounds');
});

test('no movement of read-only, hidden, locked, malformed or specialized lengths', () => {
  for (const fields of [{ locked: true }, { readOnly: true }, { hidden: true }]) {
    const { doc, a } = drawing(fields);
    rejects(a, doc, '8', 'locked');
  }
  const { doc, a } = drawing();
  doc.pdfaCompliance = 'PDF/A';
  rejects(a, doc, '8', 'locked');
  doc.pdfADismissed = true;
  a.layer = addLayer(doc, { name: 'Locked', locked: true }).layer.id;
  rejects(a, doc, '8', 'locked');
  for (const fields of [{ measureKind: 'radius' }, { measureSlopeMode: 'grade', measureSlope: 20 },
    { measureDepth: 2 }, { extMeasure: { xFactor: 2 } }, { endX: 10 }, { endY: Infinity },
    { startY: NaN }, { leaderStartX: 10 }, { leaderStartX: 10, leaderStartY: 10, leaderEndX: 80, leaderEndY: 30 }]) {
    const d = drawing(fields);
    rejects(d.a, d.doc, '8', 'unsupported');
  }
});

test('changed scale, input unit or geometry between opening and submission invalidates the field', () => {
  const { doc, a } = drawing();
  const initial = open(a, doc);
  state.preferences.measureDisplayUnit = 'in';
  rejects(a, doc, '8', 'stale', initial);
  state.preferences.measureDisplayUnit = 'auto';
  doc.pageScales[1].pixelsPerUnit = 6;
  rejects(a, doc, '8', 'stale', initial);
  doc.pageScales[1].pixelsPerUnit = 12;
  a.startY += 1;
  rejects(a, doc, '8', 'stale', initial);
});

test('a stale tab, replaced markup, wrong markup type, or multiple selections cannot write', () => {
  const { doc, a } = drawing();
  const initial = open(a, doc);
  const replacement = { ...a };
  doc.selectedAnnotations.push(replacement);
  rejects(a, doc, '8', 'selection', initial);
  doc.selectedAnnotations = [a];
  doc.annotations = [replacement];
  rejects(a, doc, '8', 'selection', initial);
  doc.annotations = [a];
  a.type = 'line';
  rejects(a, doc, '8', 'selection', initial);
  a.type = 'measureDistance';
  drawing();
  rejects(a, doc, '8', 'selection', initial);
});

test('implicit architectural feet and explicit decimal inches take different bare numbers', () => {
  const { doc, a } = drawing({ measureUnit: 'in' }, { unit: 'in', pixelsPerUnit: 1 });
  assert.equal(open(a, doc).unit, 'ft');
  assert.equal(apply(a, '8', doc).changed, true);
  assert.deepEqual([a.measureValue, a.measureUnit, a.measureText], [96, 'in', `8'-0"`]);
  doc.pageScales[1].precision = 2;
  assert.equal(open(a, doc).unit, 'in');
  assert.equal(apply(a, '8', doc).changed, true);
  assert.deepEqual([a.measureValue, a.measureUnit, a.measureText], [8, 'in', '8.00 in']);
});

test('a stored automatic unit follows the field display, including exactly entered metric values', () => {
  const { doc, a } = drawing({ measureDisplayUnit: 'auto' }, { unit: 'ft', pixelsPerUnit: 12 });
  state.preferences.measureDisplayUnit = 'm';
  assert.equal(open(a, doc).text, '1.524 m');
  assert.equal(open(a, doc).unit, 'm');
  assert.equal(apply(a, '3.81', doc).changed, true);
  assert.deepEqual([a.measureValue, a.measureUnit, a.measureText, a.endX], [12.5, 'ft', '3.810 m', 160]);
});

test('an alternate spelling at the same representable endpoint creates no change', () => {
  const { doc, a } = drawing({ endX: 10.3 }, { unit: 'ft', pixelsPerUnit: 0.1 });
  const before = JSON.stringify(a);
  assert.deepEqual(apply(a, '36 in', doc), { ok: true, changed: false });
  assert.equal(JSON.stringify(a), before);
});

test('radius and diameter symbols stay on the drawing while the length field accepts numbers', () => {
  for (const [kind, symbol] of [['radius', 'R'], ['diameter', '⌀']]) {
    const { doc, a } = drawing({ measureDimension: kind, measureDisplayUnit: 'in', measureText: symbol + ' 60"' });
    const field = open(a, doc);
    assert.equal(field.text, '60"');
    assert.equal(apply(a, '72', doc, field).changed, true);
    assert.equal(a.measureText, symbol + ' 72"');
    assert.equal(a.measureValue, 6);
    assert.equal(a.measureUnit, 'ft');
    assert.equal(a.endX, a.startX + 72);
  }
});
