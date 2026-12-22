// What the Length tool tells the user matches the clicks it takes
// (measurement-tool.js): with a mouse, start, end, then a third click that
// picks the side of the dimension line; with a pen or finger the end makes
// it; Esc after two points keeps it (measure-axis.js). The status bar shows
// statusbar.json tools.<tool> while the tool is active (StatusBar.jsx).

import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { shouldCommitMeasurementOnLeave } from './measure-axis.js';

const locale = (lng) => JSON.parse(readFileSync(new URL(`../i18n/locales/${lng}/statusbar.json`, import.meta.url), 'utf8'));
// The user guide is docs/foundation/GUIDE.md here and docs/GUIDE.md in the published editor.
const guidePath = ['../../../docs/foundation/GUIDE.md', '../../../docs/GUIDE.md'].map((p) => new URL(p, import.meta.url)).find((u) => existsSync(u));
const guide = readFileSync(guidePath, 'utf8');

test('the status bar says the Length tool needs a click for the side, and that Esc keeps two points', () => {
  assert.equal(shouldCommitMeasurementOnLeave('measureDistance', 2), true, 'Esc after two points keeps the length');
  const en = locale('en').tools.measureDistance;
  assert.equal(typeof en, 'string');
  assert.match(en, /start/i);
  assert.match(en, /end/i);
  assert.match(en, /side/i);
  assert.match(en, /Esc/);
  const nl = locale('nl').tools.measureDistance;
  assert.equal(typeof nl, 'string');
  assert.match(nl, /Esc/);
});

test('the guide describes the same clicks', () => {
  const row = guide.split('\n').find((l) => l.startsWith('| Length |'));
  assert.ok(row, 'the Length row');
  assert.match(row, /side/i);
  assert.match(row, /Esc/);
  assert.match(row, /pen or finger/i);
});
