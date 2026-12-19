// Exact entry in the Properties pane (propertiesStore.js, core/selection-bar.js
// stepField): what a number field shows is never what gets stored unless the
// user changed it. For every number field of the pane:
//  - the shown text committed as it stands leaves the markup bit-identical;
//  - + then -, and ten + then ten -, leave the stored value bit-identical;
//  - a typed value stores exactly the expected number, in the scale and unit
//    in force when it is typed: nothing stored earlier is ever put back
//    because the same text was shown before;
//  - text that is no number changes nothing.
// The fields are driven as the tablet pane drives them: the field's text is
// the store's shown value, - and + go through stepField with the field's own
// step, min and max and write through stepperWrite, typing is updateAnnotProp.
import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';

register('../../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../../core/app-test-hooks.mjs');
installeerBrowserStubs();
const { state } = await import('../../core/state.js');
const { createAnnotation } = await import('../../annotations/factory.js');
const { storeShowProperties, storeShowMultiSelection, storeHideProperties, annotProps, updateAnnotProp, exactShown, stepperWrite, stepRunLive, endStepRun } = await import('./propertiesStore.js');
const { comboCommit } = await import('../components/preferences/combo-shown.js');
const { stepField } = await import('../../core/selection-bar.js');
const { entryDecimalMark } = await import('../../core/typed-number.js');

let seq = 0;
function select(...specs) {
  const list = specs.map((spec) => createAnnotation({ page: 1, color: '#ff0000', ...spec }));
  state.documents = [{ id: `exact-${++seq}`, currentPage: 1, annotations: list, selectedAnnotations: list, selectedAnnotation: list[0] }];
  state.activeDocumentIndex = 0;
  if (list.length === 1) storeShowProperties(list[0]); else storeShowMultiSelection(list);
  return list.length === 1 ? list[0] : list;
}
const stored = (a) => { const { modifiedAt, modifiedBy, ...rest } = JSON.parse(JSON.stringify(a)); return JSON.stringify(rest); };
const whole = (a) => JSON.stringify(a);

/** A number field of the pane: its text, typing, and - / + as the pane's buttons do them. */
function field(key, attrs = {}) {
  let run = null;
  const shown = () => String(annotProps[key] ?? '');
  return {
    shown,
    type: (text) => { run = null; endStepRun(); return updateAnnotProp(key, text); },
    leave() { run = null; endStepRun(); },
    tap(dir) {
      const now = () => ({ shown: shown(), exact: exactShown(key), dir, ...attrs });
      let tap = stepField(run, now());
      if (tap && tap.run.n === 0 && run?.viaStore && !stepRunLive()) { run = null; tap = stepField(null, now()); }
      if (!tap) return false;
      const back = tap.run.n === 0;
      stepperWrite(back ? 'return' : 'step', () => updateAnnotProp(key, tap.next));
      if (back) { run = null; return true; }
      const exact = exactShown(key);
      run = { ...tap.run, last: exact != null ? exact : shown(), viaStore: stepRunLive() };
      return true;
    },
  };
}

const image = { type: 'image', x: 10, y: 20, width: 123.456789, height: 61.7283945, originalWidth: 400, originalHeight: 200,
  rotation: 0, cropLeft: 0.125, cropTop: 0.0333, cropRight: 0.2, cropBottom: 0 };
const region = { type: 'scaleRegion', x: 50, y: 50, width: 333.3333333333333, height: 141.7322834645669, scaleString: '1:100', units: 'm' };
const box = { type: 'box', x: 100, y: 100, width: 80, height: 40, strokeColor: '#ff0000', lineWidth: 0.35, opacity: 0.333, rotation: 12.25,
  hatchPattern: 'diagonal-left', hatchScale: 87.5, hatchAngle: 33.3 };
const arrow = { type: 'arrow', startX: 10, startY: 10, endX: 200, endY: 90, headSize: 7.5, lineWidth: 1.25, opacity: 0.667 };
const textbox = { type: 'textbox', x: 10, y: 10, width: 200, height: 60, text: 'Panel LP-2', fontSize: 10.5, lineSpacing: 1.15 };
const length = { type: 'measureDistance', startX: 100, startY: 100, endX: 460, endY: 100, measureScale: 37.5, measureUnit: 'mm',
  measureDepth: 2.4375, measureDepthUnit: 'm', measureSlopeMode: 'grade', measureSlope: 2.0833 };
const bar = { type: 'scaleBar', x: 40, y: 40, width: 283.4645669291339, height: 14.5, totalUnits: 10, unit: 'm', divisions: 4,
  pixelsPerUnit: 28.34645669291339 };

// Every number field of the pane: the markup it belongs to, its key, the
// attributes of its <input>, a value to type and what that must store.
const FIELDS = [
  { name: 'image width (pt)', spec: image, key: 'imageWidth', attrs: { step: 'any', min: '0.01' }, type: '150.125', expect: (a) => a.width === 150.125 },
  { name: 'image height (pt)', spec: image, key: 'imageHeight', attrs: { step: 'any', min: '0.01' }, type: '75,5', expect: (a) => a.height === 75.5 },
  { name: 'image crop left (%)', spec: image, key: 'cropLeft', attrs: { step: '1', min: '0', max: '90' }, type: '15', expect: (a) => a.cropLeft === 0.15 },
  { name: 'image crop top (%)', spec: image, key: 'cropTop', attrs: { step: '1', min: '0', max: '90' }, type: '7', expect: (a) => a.cropTop === 0.07 },
  { name: 'image crop right (%)', spec: image, key: 'cropRight', attrs: { step: '1', min: '0', max: '90' }, type: '25', expect: (a) => a.cropRight === 0.25 },
  { name: 'scale region width (m)', spec: region, key: 'scaleRegionWidth', attrs: { step: '1', min: '1' }, type: '12.5',
    expect: (a) => a.width === 12.5 * (72 / 0.0254 / 100) },
  { name: 'scale region height (m)', spec: region, key: 'scaleRegionHeight', attrs: { step: '1', min: '1' }, type: '6',
    expect: (a) => a.height === 6 * (72 / 0.0254 / 100) },
  { name: 'opacity (%)', spec: box, key: 'opacity', attrs: { step: '1', min: '0', max: '100' }, type: '45', expect: (a) => a.opacity === 0.45 },
  { name: 'line width (pt)', spec: box, key: 'lineWidth', attrs: { step: 'any', min: '0' }, type: '0.7', expect: (a) => a.lineWidth === 0.7 },
  { name: 'rotation (deg)', spec: box, key: 'rotation', attrs: { step: '1', min: '-360', max: '360' }, type: '22.5', expect: (a) => a.rotation === 22.5 },
  { name: 'hatch scale (%)', spec: box, key: 'hatchScale', attrs: { step: '1', min: '1' }, type: '62.5', expect: (a) => a.hatchScale === 62.5 },
  { name: 'hatch angle (deg)', spec: box, key: 'hatchAngle', attrs: { step: '1' }, type: '67.5', expect: (a) => a.hatchAngle === 67.5 },
  { name: 'head size (pt)', spec: arrow, key: 'headSize', attrs: { step: '1', min: '1', max: '40' }, type: '9.25', expect: (a) => a.headSize === 9.25 },
  { name: 'text size (pt)', spec: textbox, key: 'textFontSize', attrs: { step: '1', min: '1' }, type: '11.5', expect: (a) => a.fontSize === 11.5 },
  { name: 'measure scale', spec: length, key: 'measureScale', attrs: { step: '0.001', min: '0' }, type: '48.125', expect: (a) => a.measureScale === 48.125 },
  { name: 'depth / height for a wall area or volume', spec: length, key: 'measureDepth', attrs: { step: 'any', min: '0' }, type: '3.0625',
    expect: (a) => a.measureDepth === 3.0625 },
  { name: 'slope', spec: length, key: 'measureSlope', attrs: { step: 'any', min: '0' }, type: '4.1667', expect: (a) => a.measureSlope === 4.1667 },
  { name: 'scale bar length (units)', spec: bar, key: 'scaleBarTotalUnits', attrs: { step: '1', min: '1' }, type: '12.5', expect: (a) => a.totalUnits === 12.5 },
  { name: 'scale bar divisions', spec: bar, key: 'scaleBarDivisions', attrs: { step: '1', min: '1', max: '20' }, type: '8', expect: (a) => a.divisions === 8 },
  { name: 'scale bar height (pt)', spec: bar, key: 'scaleBarHeight', attrs: { step: 'any', min: '4', max: '100' }, type: '18.25', expect: (a) => a.height === 18.25 },
];

for (const f of FIELDS) {
  test(`${f.name}: the shown text committed unchanged leaves the markup bit-identical`, () => {
    const a = select(f.spec);
    const before = whole(a);
    const fld = field(f.key, f.attrs);
    fld.type(fld.shown());
    assert.equal(whole(a), before);
  });

  test(`${f.name}: + then -, - then +, and ten each way give the stored value back exactly`, () => {
    for (const taps of [[1, -1], [-1, 1], [...Array(10).fill(1), ...Array(10).fill(-1)], [...Array(10).fill(-1), ...Array(10).fill(1)]]) {
      const a = select(f.spec);
      const before = stored(a);
      const fld = field(f.key, f.attrs);
      const text = fld.shown();
      let moved = 0;
      let back = 0;
      // As many taps back as the taps out that did something (a limit stops a tap).
      for (const dir of taps.slice(0, taps.length / 2)) if (fld.tap(dir)) moved++;
      if (moved) assert.notEqual(stored(a), before, 'a step changes the stored value');
      for (const dir of taps.slice(taps.length / 2)) { if (back < moved && fld.tap(dir)) back++; }
      assert.equal(back, moved);
      assert.equal(stored(a), before, `${taps.join(' ')}`);
      assert.equal(fld.shown(), text, 'and the field shows what it showed');
    }
  });

  test(`${f.name}: a typed ${f.type} is stored exactly, and text that is no number changes nothing`, () => {
    const a = select(f.spec);
    field(f.key, f.attrs).type(f.type);
    assert.ok(f.expect(a), `${f.type} stored as ${JSON.stringify(a)}`);
    for (const junk of ['abc', '12abc', "12' 6\"", '1 1/2', '--3', '1.2.3']) {
      const b = select(f.spec);
      const before = stored(b);
      field(f.key, f.attrs).type(junk);
      assert.equal(stored(b), before, `${junk} must not be read in part`);
    }
  });
}

test('a step counts from the stored value, not from the rounded one a field shows', () => {
  const a = select(image);
  const w = field('imageWidth', { step: 'any', min: '0.01' });
  assert.equal(w.shown(), '123.46', 'the field shows two decimals');
  w.tap(1);
  assert.equal(a.width, 124.456789, 'one more than the stored 123.456789, not 124.46');
  w.tap(1);
  assert.equal(a.width, 125.456789);
  w.tap(-1); w.tap(-1);
  assert.equal(a.width, 123.456789);

  const c = field('cropLeft', { step: '1', min: '0', max: '90' });
  assert.equal(c.shown(), '13', '12.5 % shows as 13');
  c.tap(1);
  assert.equal(a.cropLeft, 0.135, '12.5 % and one, not 14 %');
  c.tap(-1);
  assert.equal(a.cropLeft, 0.125);
});

test('a typed value is the typed value: the text a field showed before stores what it says', () => {
  const a = select(image);
  const w = field('imageWidth', { step: 'any', min: '0.01' });
  w.type('1'); w.type('12'); w.type('124');
  assert.equal(a.width, 124);
  w.type('123.46');
  assert.equal(a.width, 123.46, 'not the 123.456789 that was stored when the field showed 123.46');
  // Also after a run of steps, and after selecting something else and coming back.
  const b = select({ ...box, opacity: 0.555 });
  const o = field('opacity', { step: '1', min: '0', max: '100' });
  assert.equal(o.shown(), '56');
  o.tap(1);
  assert.equal(b.opacity, 0.57);
  o.type('60');
  storeHideProperties();
  storeShowProperties(b);
  o.type('56');
  assert.equal(b.opacity, 0.56, 'typed 56 is 56 %, not the 0.555 behind an earlier 56');
});

test('a typed size is read at the scale and unit in force now, never put back from an earlier one', () => {
  const M100 = 72 / 0.0254 / 100; // points per metre at 1:100
  const M50 = 72 / 0.0254 / 50;
  const a = select(region);
  const w = field('scaleRegionWidth', { step: '1', min: '1' });
  assert.equal(w.shown(), '11.8', '333.33 pt at 1:100');
  w.type('20');
  assert.equal(a.width, 20 * M100);
  updateAnnotProp('scaleRegionScale', '1:50');
  w.type('11.8');
  assert.equal(a.width, 11.8 * M50, '11.8 m at 1:50 is 668.98 pt, not the 333.33 pt of before');
  // The unit changed in between.
  const b = select(region);
  const wb = field('scaleRegionWidth', { step: '1', min: '1' });
  wb.type('20');
  updateAnnotProp('scaleRegionUnits', 'ft');
  wb.type('11.8');
  assert.equal(b.width, 11.8 * (72 * 12 / 100), '11.8 ft at 1:100');
  // The scale set from outside the pane (a dialog writes the markup itself).
  const c = select(region);
  const wc = field('scaleRegionWidth', { step: '1', min: '1' });
  wc.type('20');
  c.scaleString = '1:50';
  wc.type('11.8');
  assert.equal(c.width, 11.8 * M50);
});

test('a run of steps ends when the scale, the unit or the markup changes: - then steps from what is stored now', () => {
  const M50 = 72 / 0.0254 / 50;
  for (const change of [
    (a) => updateAnnotProp('scaleRegionScale', '1:50'),
    (a) => { a.scaleString = '1:50'; storeShowProperties(a); },
  ]) {
    const a = select(region);
    const w = field('scaleRegionWidth', { step: '1', min: '1' });
    w.tap(1);
    const stepped = a.width;
    change(a);
    w.tap(-1);
    assert.notEqual(a.width, region.width, 'the 333.33 pt of the old scale is not put back');
    assert.ok(Math.abs(a.width - (stepped - M50)) < 1e-9, `one metre at 1:50 less than what was stored: ${a.width}`);
  }
  // Something else wrote the stepped value in between (a drag, an undo).
  const img = select(image);
  const w = field('imageWidth', { step: 'any', min: '0.01' });
  w.tap(1);
  img.width = 200;
  storeShowProperties(img);
  w.tap(-1);
  assert.equal(img.width, 199, 'a first step down from 200');
  // The field was left, or another markup was selected and this one again.
  for (const between of [(f) => f.leave(), (f, a) => { storeHideProperties(); storeShowProperties(a); }]) {
    const a = select(image);
    const f = field('imageWidth', { step: 'any', min: '0.01' });
    f.tap(1);
    between(f, a);
    assert.equal(stepRunLive(), false);
    stepperWrite('return', () => updateAnnotProp('imageWidth', '123.46'));
    assert.equal(a.width, 124.456789, 'a step back without a run writes nothing: 123.46 is only what the field showed');
  }
});

test('a value a property cannot hold is refused, whoever sends it', () => {
  const a = select({ ...box, opacity: 0.5 });
  for (const bad of ['500', 500, '-5', '1e2', '100.5', 'abc']) {
    assert.equal(updateAnnotProp('opacity', bad), false, String(bad));
    assert.equal(a.opacity, 0.5);
  }
  assert.equal(updateAnnotProp('opacity', '100'), true);
  assert.equal(a.opacity, 1);
  for (const [key, bad] of [['lineWidth', '-3'], ['hatchScale', '-5'], ['hatchScale', '0'], ['headSize', '1e999'], ['lineSpacing', '0'], ['fontSize', '0']]) {
    const b = select(box);
    const before = stored(b);
    assert.equal(updateAnnotProp(key, bad), false, `${key} ${bad}`);
    assert.equal(stored(b), before);
  }
  // A thousands group is no decimal where the region's mark is a point.
  if (entryDecimalMark() === '.') {
    const c = select(image);
    assert.equal(updateAnnotProp('imageWidth', '1,234'), false, 'not 1.234 pt');
    assert.equal(c.width, 123.456789);
    assert.equal(updateAnnotProp('imageWidth', '0,125'), true);
    assert.equal(c.width, 0.125);
  }
  // 5. and +5 are plain numbers.
  const d = select(image);
  assert.equal(updateAnnotProp('imageWidth', '5.'), true);
  assert.equal(d.width, 5);
  assert.equal(updateAnnotProp('imageWidth', '+6'), true);
  assert.equal(d.width, 6);
});

test('an image rotation is stored as typed, and its field shows what is stored', () => {
  const a = select({ ...image, rotation: 12.6 });
  assert.equal(annotProps.imageRotation, 13, 'shown rounded');
  updateAnnotProp('imageRotation', '13');
  assert.equal(a.rotation, 12.6, 'the shown text writes nothing');
  updateAnnotProp('imageRotation', '14.7');
  assert.equal(a.rotation, 14.7, 'it was 14 behind a field that said 14.7');
  assert.equal(String(annotProps.imageRotation), '14.7');
  assert.equal(updateAnnotProp('imageRotation', ''), false);
  assert.equal(a.rotation, 14.7);
});

test('a combo field left as it was never moves a stored value into its range', () => {
  // The pane's combo fields: [markup, key, the field's least and most].
  for (const [spec, key, min, max] of [
    [{ ...box, hatchScale: 12.5 }, 'hatchScale', 25, 400],
    [{ ...box, hatchAngle: 225 }, 'hatchAngle', 0, 180],
    [{ ...box, lineWidth: 24 }, 'lineWidth', 0, 20],
    [{ ...box, rotation: 12.25 }, 'rotation', -360, 360],
    [{ ...box, opacity: 0.555 }, 'opacity', 0, 100],
  ]) {
    const a = select(spec);
    const before = whole(a);
    const done = comboCommit(String(annotProps[key]), String(annotProps[key]), { min, max });
    assert.deepEqual(done, { kind: 'same' }, key);
    if (done.kind === 'store') updateAnnotProp(key, done.value);
    assert.equal(whole(a), before, `${key} focused and left`);
  }
});

test('several markups: the shared shown value committed unchanged, and + then -, change none of them', () => {
  const [a, b] = select({ ...box, opacity: 0.333 }, { ...box, x: 300, opacity: 0.334 });
  assert.equal(annotProps.opacity, 33, 'both show 33 %');
  const before = [whole(a), whole(b)];
  const o = field('opacity', { step: '1', min: '0', max: '100' });
  o.type('33');
  assert.deepEqual([whole(a), whole(b)], before);
  o.tap(1);
  assert.equal(a.opacity, 0.34);
  assert.equal(b.opacity, 0.34);
  o.tap(-1);
  assert.equal(a.opacity, 0.333);
  assert.equal(b.opacity, 0.334);
});

test('an automatic value a field only shows is not stored by + then -', () => {
  const a = select({ type: 'textbox', x: 10, y: 10, width: 200, height: 60, text: 'Note' });
  const had = Object.hasOwn(a, 'fontSize') ? a.fontSize : undefined;
  const size = field('textFontSize', { step: '1', min: '1' });
  size.tap(1); size.tap(-1);
  assert.equal(Object.hasOwn(a, 'fontSize') ? a.fontSize : undefined, had);
});
