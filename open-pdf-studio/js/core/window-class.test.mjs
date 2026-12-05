import assert from 'node:assert/strict';
import test from 'node:test';
import { COMPACT_MAX_DP, EXPANDED_MIN_DP, appWindowSize, paneDock, windowSizeClass } from './window-class.js';
import { dockMode } from '../ui/panels/tablet-markups-model.js';
import { propertiesDock } from './selection-bar.js';

test('window size classes at their Android boundaries', () => {
  assert.equal(COMPACT_MAX_DP, 600);
  assert.equal(EXPANDED_MIN_DP, 840);
  assert.equal(windowSizeClass(360), 'compact');
  assert.equal(windowSizeClass(599), 'compact');
  assert.equal(windowSizeClass(599.5), 'compact');
  assert.equal(windowSizeClass(600), 'medium');
  assert.equal(windowSizeClass(839), 'medium');
  assert.equal(windowSizeClass(839.9), 'medium');
  assert.equal(windowSizeClass(840), 'expanded');
  assert.equal(windowSizeClass(1280), 'expanded');
  assert.equal(windowSizeClass(0), 'expanded', 'an unknown size keeps the roomiest layout');
  assert.equal(windowSizeClass(NaN), 'expanded');
});

test('a tablet in split screen: the window, not the screen, picks the class', () => {
  // A 1280 x 800 dp tablet, landscape, half of a 50/50 split: 640 dp wide.
  assert.equal(windowSizeClass(1280 / 2), 'medium');
  // A third of the screen: compact. Portrait 800 dp: medium.
  assert.equal(windowSizeClass(Math.floor(1280 / 3)), 'compact');
  assert.equal(windowSizeClass(800), 'medium');
});

test('Markups and Properties dock alike for every width', () => {
  for (let w = 300; w <= 1400; w += 1) {
    assert.equal(dockMode(w), paneDock(w), `markups at ${w}`);
    assert.equal(propertiesDock(w), paneDock(w), `properties at ${w}`);
  }
  assert.deepEqual([paneDock(599), paneDock(600), paneDock(839), paneDock(840)], ['sheet', 'bottom', 'bottom', 'side']);
});

test('the window size comes from the layout viewport, not the screen or the keyboard', () => {
  const win = { innerWidth: 640, innerHeight: 800, screen: { width: 1280, height: 800 },
    visualViewport: { width: 640, height: 420 } };
  assert.deepEqual(appWindowSize(win), { width: 640, height: 800 });
  assert.deepEqual(appWindowSize({ document: { documentElement: { clientWidth: 500, clientHeight: 700 } } }), { width: 500, height: 700 });
  assert.deepEqual(appWindowSize({ visualViewport: { width: 410, height: 600 } }), { width: 410, height: 600 });
  assert.deepEqual(appWindowSize(undefined), { width: 0, height: 0 });
});
