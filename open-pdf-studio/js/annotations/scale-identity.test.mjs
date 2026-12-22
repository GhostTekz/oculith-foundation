// Naming the source of a scale changes no value. The record in
// scale-identity-golden.json was written by this file on the commit before
// the source was named (git: the parent of the commit that added it); the
// same cases are run here and compared with it bit for bit: every scale a
// lookup returns, every measured value, unit and label, every result's keys,
// the scale a crossing measurement resolves to and what a recalculation
// stores on a markup.
//
// To write the record again (only on a commit whose values are the
// reference): SCALE_IDENTITY_WRITE=1 node js/annotations/scale-identity.test.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';

register('../core/app-test-hooks.mjs', import.meta.url);
const { installeerBrowserStubs } = await import('../core/app-test-hooks.mjs');
installeerBrowserStubs();

const { state } = await import('../core/state.js');
const api = {
  state,
  measurement: await import('./measurement.js'),
  scaleRegion: await import('./scale-region.js'),
  schaalOpPunt: await import('./schaal-op-punt.js'),
  scaleEntry: await import('./scale-entry.js'),
  scaleBar: await import('./scale-bar.js'),
};
const { record, namedCases } = await import('./scale-identity-cases.mjs');

const GOLDEN = new URL('./scale-identity-golden.json', import.meta.url);

// The record keeps one SHA-256 per section of each case (the full text of
// the values is about a megabyte): the serialized section, numbers as bits,
// keys in the order the code returned them.
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const live = record(api);
const now = {
  named: Object.fromEntries(Object.entries(live.named).map(([name, sections]) => [name,
    Object.fromEntries(Object.entries(sections).map(([section, value]) => [section, digest(value)]))])),
  sweep: live.sweep,
};

if (process.env.SCALE_IDENTITY_WRITE === '1') {
  writeFileSync(GOLDEN, `${JSON.stringify(now, null, 1)}\n`);
}

const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));

test('the record covers every named case', () => {
  assert.deepEqual(Object.keys(golden.named), namedCases().map((c) => c.name));
  for (const sections of Object.values(golden.named)) {
    assert.deepEqual(Object.keys(sections), ['points', 'pages', 'measured', 'resolved', 'stored']);
  }
});

for (const name of Object.keys(golden.named)) {
  test(`same scales and values, bit for bit: ${name}`, () => {
    assert.deepEqual(now.named[name], golden.named[name]);
  });
}

test('same scales and values over the seeded sweep', () => {
  assert.equal(golden.sweep.lookups, 7500);
  assert.deepEqual(now.sweep, golden.sweep);
});

test('the record reaches every level of the order', () => {
  // By the tags and values the lookups return today, in the "all nine
  // levels" family of cases.
  const at = (name, key) => live.named[name].points[key].active.getMeasureScale;
  assert.equal(at('all nine levels', '1:200,170').method, 'scaleRegion');
  assert.equal(at('all nine levels', '1:330,150').method, 'viewport');
  assert.equal(at('all nine levels', '1:450,450').method, 'scaleBar');
  assert.equal(at('no bar on the page', '1:600,200').method, 'pdfViewport');
  assert.equal(at('no bar on the page', '1:450,450').method, 'page');
  assert.equal(at('no bar on the page, no page scale', '1:450,450').method, 'document');
  assert.equal(at('no bar on the page, no page or document scale', '1:450,450').method, 'scaleBar');
  assert.equal(at('only the preference', '1:450,450').calibrated, true);
  assert.equal(at('only the preference', '1:450,450').method, undefined);
  assert.equal(at('page scale cleared', '1:450,450').calibrated, false);
  assert.equal(at('nothing set', '1:450,450').calibrated, false);
  // A different number at each level, so a level taken for another shows.
  const values = ['all nine levels|1:200,170', 'all nine levels|1:330,150', 'all nine levels|1:450,450', 'no bar on the page|1:600,200',
    'no bar on the page|1:450,450', 'no bar on the page, no page scale|1:450,450',
    'no bar on the page, no page or document scale|1:450,450', 'only the preference|1:450,450', 'nothing set|1:450,450']
    .map((k) => at(...k.split('|')).pixelsPerUnit);
  assert.equal(new Set(values).size, 9);
});
