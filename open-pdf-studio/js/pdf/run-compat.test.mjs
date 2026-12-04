// Runs and editors released before the MEP runs (docs/foundation/FILE-FORMAT.md).
//
// Those editors read /OPS_MeasureExtra with their own catalogue: an unknown
// run kind, conduit type, tray style or mark is normalised to EMT, ladder or
// nothing and written back on save. A private key they do not know is carried
// through their save untouched (saver/unmodeled-annotation-keys.js). So a run
// they could not read exactly is stored under /OPS_RunV1 only.
//
// Fixtures (synthetic sheet, /Rotate 90 with an offset CropBox):
//   fixtures/mep-runs-v1.pdf  saved by this editor: a plain EMT run (old
//     form) and seven runs older editors cannot read (ENT with a junction box
//     and a 45° riser, trough tray with a loading depth, gutter with a support
//     spacing, a sloped sanitary main with a wye branch, chilled water, a
//     mitered duct).
//   fixtures/mep-runs-v1-resaved-by-older-editor.pdf  the same file opened,
//     recalculated and saved by the editor before the MEP runs (the source at
//     the commit this work started from, same save path as the 2026.68
//     releases). It showed the seven as plain perimeter measurements.

import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { installRunTestHooks, openDocument, save, reopenRuns, storedRunData } from './run-roundtrip.testhulp.mjs';

const m = await installRunTestHooks();
const { normalizeRaceway } = await import('../annotations/raceway.js');
const QUARTER_INCH = { pixelsPerUnit: 18, unit: 'ft' };
const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));

const EXPECTED = new Map([
  ['legacy-emt', { kind: 'conduit', conduitType: 'EMT', tradeSize: '3/4', trueSize: false, marks: { 2: 'pull' }, tag: 'F-1' }],
  ['ent', { kind: 'conduit', conduitType: 'ENT', tradeSize: '1', trueSize: false, marks: { 0: 'jbox', 1: 'up45' } }],
  ['trough', { kind: 'tray', trayStyle: 'trough', widthIn: 18, railIn: 6, rungIn: 9, loadDepthIn: 4 }],
  ['gutter', { kind: 'wireway', wirewayType: 'gutter', widthIn: 8, heightIn: 8, hangerFt: 4 }],
  ['san', { kind: 'pipe', service: 'SAN', material: 'CI-NH', size: '4', trueSize: false, slope: { value: 0.25, unit: 'inft' }, marks: { 0: 'cleanout' }, tag: 'SAN-1' }],
  ['san-wye', { kind: 'pipe', service: 'SAN', material: 'CI-NH', size: '2', trueSize: false, branchOf: { id: 'san', at: { x: 300, y: 300 } } }],
  ['chws', { kind: 'pipe', service: 'CHWS', material: 'STL40', size: '3', trueSize: false, insulationIn: 1.5, marks: { 1: 'v-bfly' } }],
  ['duct', { kind: 'duct', service: 'SA', shape: 'rect', widthIn: 30, heightIn: 14, elbowStyle: 'mitered', material: 'Galvanized', gauge: '24', linerIn: 1, marks: { 0: 'd-fd' } }],
]);

function checkRuns(runs, label) {
  assert.equal(runs.length, EXPECTED.size, `${label}: every run reopens as a run`);
  for (const [id, rw] of EXPECTED) {
    const r = runs.find((x) => x.id === id);
    assert.ok(r, `${label}: run ${id} keeps its id`);
    assert.deepEqual(JSON.parse(JSON.stringify(r.raceway)), JSON.parse(JSON.stringify(rw)), `${label}: ${id} run object intact`);
  }
  openDocument(QUARTER_INCH, runs);
  m.recalculateAllMeasurements();
  const wye = runs.find((x) => x.id === 'san-wye');
  assert.deepEqual(wye.measureFittings, [{ angle: 'wye', count: 1 }, { angle: 'reducer', count: 1 }], `${label}: the wye is found again`);
  assert.match(runs.find((x) => x.id === 'duct').measureText, /30×14 SA, Galvanized 24 ga, 1" liner · 1 × 90° mitered, 1 × fire damper · Area /u);
}

test('which runs older editors read exactly', () => {
  const ok = (raw) => m.legacyRunCompatible(normalizeRaceway(raw));
  assert.equal(ok({ kind: 'conduit', conduitType: 'PVC80', tradeSize: '6', marks: { 0: 'up', 1: 'pull' }, tag: 'x' }), true);
  assert.equal(ok({ kind: 'tray', trayStyle: 'basket', widthIn: 12 }), true);
  for (const raw of [
    { kind: 'conduit', conduitType: 'ENT', tradeSize: '1' },
    { kind: 'conduit', conduitType: 'FMC', tradeSize: '3/8' },
    { kind: 'conduit', marks: { 1: 'jbox' } },
    { kind: 'conduit', marks: { 1: 'up45' } },
    { kind: 'conduit', hangerFt: 8 },
    { kind: 'tray', trayStyle: 'solid' },
    { kind: 'tray', loadDepthIn: 3 },
    { kind: 'tray', marks: { 0: 'cap' } },
    { kind: 'wireway' }, { kind: 'pipe' }, { kind: 'duct' },
  ]) assert.equal(ok(raw), false, JSON.stringify(raw));
});

test('this editor stores old-form runs under /OPS_MeasureExtra and newer runs under /OPS_RunV1 only', async () => {
  const stored = await storedRunData(fixture('mep-runs-v1.pdf'));
  assert.equal(stored.length, EXPECTED.size);
  for (const s of stored) {
    assert.equal(s.both, false, 'never both keys');
    const legacy = s.data.rid === 'legacy-emt';
    assert.equal(s.key, legacy ? 'OPS_MeasureExtra' : 'OPS_RunV1', `${s.data.rid} under ${s.key}`);
  }
  checkRuns(await reopenRuns(fixture('mep-runs-v1.pdf')), 'as saved');
});

test('a file opened and saved by an editor from before the MEP runs keeps every run intact', async () => {
  const resaved = fixture('mep-runs-v1-resaved-by-older-editor.pdf');
  // What the older editor wrote: the plain run in its own key; the newer runs
  // carried under /OPS_RunV1 exactly as this editor wrote them.
  const before = await storedRunData(fixture('mep-runs-v1.pdf'));
  const after = await storedRunData(resaved);
  assert.equal(after.length, EXPECTED.size);
  for (const b of before.filter((x) => x.key === 'OPS_RunV1')) {
    const a = after.find((x) => x.key === 'OPS_RunV1' && x.data.rid === b.data.rid);
    assert.ok(a, `${b.data.rid} carried through the older save`);
    assert.deepEqual(a.data.rw, b.data.rw);
  }
  checkRuns(await reopenRuns(resaved), 'after an older save');
  // Saved again here: back to one key per run, nothing duplicated.
  const runs = await reopenRuns(resaved);
  const again = await storedRunData(await save(resaved, runs, QUARTER_INCH));
  assert.equal(again.length, EXPECTED.size);
  assert.ok(again.every((s) => !s.both && s.key === (s.data.rid === 'legacy-emt' ? 'OPS_MeasureExtra' : 'OPS_RunV1')));
});

test('changing a newer run back to an old form moves it to /OPS_MeasureExtra and drops /OPS_RunV1', async () => {
  const bytes = fixture('mep-runs-v1.pdf');
  const runs = await reopenRuns(bytes);
  const ent = runs.find((x) => x.id === 'ent');
  m.setMeasureExtraProp(ent, 'raceway', { conduitType: 'EMT', marks: {} });
  const out = await storedRunData(await save(bytes, runs, QUARTER_INCH));
  const s = out.find((x) => x.data.rid === 'ent');
  assert.equal(s.key, 'OPS_MeasureExtra');
  assert.equal(s.both, false, 'the old /OPS_RunV1 is not carried over');
});
