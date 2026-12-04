// The Android versionCode only ever grows, above every earlier test build.
import assert from 'node:assert/strict';
import test from 'node:test';
import { versionCodeAt, followsLatest, BASE, PLAY_MAX } from './android-version-code.mjs';

test('one minute later is one higher; never lower', () => {
  const a = versionCodeAt(new Date(Date.UTC(2026, 11, 3, 12, 0)));
  const b = versionCodeAt(new Date(Date.UTC(2026, 11, 3, 12, 1)));
  assert.equal(b, a + 1);
  assert.equal(versionCodeAt(new Date(Date.UTC(2026, 0, 1))), BASE);
});

test('above every code Tauri derived from the version for the earlier builds', () => {
  // 2026.68.999 (a run number at the patch) would be 2026068999.
  assert.ok(versionCodeAt(new Date(Date.UTC(2026, 0, 1))) > 2026068999);
});

test("stays under Google Play's limit (2100000000) for over a century, and refuses past it", () => {
  assert.equal(PLAY_MAX, 2_100_000_000);
  assert.ok(versionCodeAt(new Date(Date.UTC(2026, 11, 3))) < PLAY_MAX);
  assert.ok(versionCodeAt(new Date(Date.UTC(2160, 0, 1))) < PLAY_MAX, 'about 139 years of minutes');
  assert.throws(() => versionCodeAt(new Date(Date.UTC(2170, 0, 1))), /Google Play's limit/);
  assert.throws(() => versionCodeAt(new Date(Date.UTC(2025, 0, 1))), /before 2026/);
});

test('a release must have a higher code than the latest published one', () => {
  assert.equal(followsLatest(2027500000, 2027400000), true);
  assert.equal(followsLatest(2027400000, 2027400000), false);
  assert.equal(followsLatest(2027300000, 2027400000), false);
  assert.equal(followsLatest(2027300000, null), true, 'the first release');
});
