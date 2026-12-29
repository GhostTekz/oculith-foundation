import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { geosStatus, hasGeosEngine, loadGeosStatus, resetGeosStatus } from './geos-engine.js';

beforeEach(() => resetGeosStatus());

test('an app that loaded GEOS says so, with its version, and is asked once', async () => {
  let calls = 0;
  const ask = async () => { calls += 1; return { active: true, version: '3.14.1', reason: null }; };
  const first = loadGeosStatus(ask);
  assert.equal(hasGeosEngine(), false, 'not active before the answer');
  assert.equal(geosStatus().known, false);
  await first;
  await loadGeosStatus(ask);
  assert.equal(calls, 1);
  assert.equal(hasGeosEngine(), true);
  assert.deepEqual(geosStatus(), { known: true, active: true, version: '3.14.1', reason: null });
});

test('a missing library is inactive and keeps the reason', async () => {
  await loadGeosStatus(async () => ({ active: false, version: null, reason: 'libgeos_c.so.1 is not installed with this build' }));
  assert.equal(hasGeosEngine(), false);
  assert.match(geosStatus().reason, /not installed/);
  assert.equal(geosStatus().known, true);
});

test('an older shell without the command, an odd answer and the browser are inactive, never an error', async () => {
  await loadGeosStatus(async () => { throw new Error('Command geos_status not found'); });
  assert.equal(hasGeosEngine(), false);
  assert.match(geosStatus().reason, /not found/);
  for (const odd of [null, {}, { active: 'yes', version: '3.14.1' }, { active: true }]) {
    resetGeosStatus();
    await loadGeosStatus(async () => odd);
    assert.equal(hasGeosEngine(), false, JSON.stringify(odd));
    assert.equal(typeof geosStatus().reason, 'string');
  }
  resetGeosStatus();
  await loadGeosStatus(null);
  assert.equal(hasGeosEngine(), false);
  assert.match(geosStatus().reason, /browser/);
});
