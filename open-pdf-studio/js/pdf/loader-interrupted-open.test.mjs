// Opening a drawing whose save was interrupted (loader.js with
// core/interrupted-saves.js): the question is asked clear of the
// "Loading PDF…" panel, which lay over its buttons on a tablet.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('./loader.js', import.meta.url), 'utf8');

test('the loader asks about an interrupted save with the loading panel out of the way, and brings it back for the load', () => {
  const asking = src.slice(src.indexOf('const asking = {'), src.indexOf('};', src.indexOf('const asking = {')));
  assert.match(asking, /ask: async \(o\) => \{\s*hideLoading\(\);[\s\S]*askChoice\(o\);[\s\S]*finally \{[\s\S]*showLoading\('Loading PDF\.\.\.'\);/);
  assert.match(asking, /notify: async \(message\) => \{\s*hideLoading\(\);\s*return showMessage\(message\);/);
});

test('both questions of an open go through it: before the drawing is read, and after it did not open', () => {
  assert.match(src, /offerBeforeOpen\(\{ uri: filePath, \.\.\.asking \}\)/);
  assert.match(src, /offerAfterFailedOpen\(\{ uri: filePath, asked: journal\.asked, \.\.\.asking \}\)/);
});

test('too little room to open is its own refusal, not taken for a cut file', () => {
  const at = src.indexOf('const noRoom = !!openSpaceShortfall(');
  assert.ok(at > 0);
  assert.match(src.slice(at, at + 400), /if \(!noRoom && typeof filePath === 'string' && filePath\.startsWith\('content:\/\/'\)/);
});
