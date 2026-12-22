// Which tools ask the snap for ends first (snap-aim.js): every tool that
// measures, so a pick a few pixels off a dimension end takes the end, not the
// midpoint of its terminator tick (snap-intersections.js pickSnapCandidate).

import assert from 'node:assert/strict';
import test from 'node:test';
import { snapOptionsForTool, snapOptionsForGrip, AIM_AT_ENDS } from './snap-aim.js';
import { pickSnapCandidate } from './snap-intersections.js';

const MEASURING = ['measureDistance', 'measurePolylength', 'measurePerimeter', 'measureArea', 'measureVolume',
  'addHole', 'measureAngle', 'measureArc', 'measureRadius3', 'radius', 'diameter', 'scaleMeasure',
  'dimChainAdd', 'calibrationPick'];

test('every measuring tool aims at ends; drawing and markup tools keep the nearest point', () => {
  for (const tool of MEASURING) assert.deepEqual(snapOptionsForTool(tool), { aimAtEnds: true }, tool);
  for (const tool of ['line', 'polyline', 'arc', 'shape', 'select', 'count', 'dynamicFill', 'raceway', 'spline', undefined, null]) {
    assert.equal(snapOptionsForTool(tool), undefined, String(tool));
  }
});

test('options a tool passes itself win over its default', () => {
  const own = { aimAtEnds: false };
  assert.equal(snapOptionsForTool('measureDistance', own), own);
  assert.equal(snapOptionsForTool('line', AIM_AT_ENDS), AIM_AT_ENDS);
});

test('with a measuring tool a tick end wins over the nearer tick midpoint; with a drawing tool the nearest wins', () => {
  const tick = { x: 669.24, y: 1058.52, type: 'midpoint' };
  const end = { x: 670.32, y: 1059.6, type: 'endpoint' };
  const at = [668.3, 1058.9];
  assert.equal(pickSnapCandidate(...at, [tick, end], 4, 'mouse', null, snapOptionsForTool('measureDistance')).type, 'endpoint');
  assert.equal(pickSnapCandidate(...at, [tick, end], 4, 'mouse', null, snapOptionsForTool('line')).type, 'midpoint');
});

test('a grip that moves a measured point snaps as its measuring tool; every other grip keeps the nearest point', () => {
  const bare = { type: 'measureDistance', startX: 0, startY: 0, endX: 10, endY: 0 };
  const leadered = { ...bare, leaderStartX: 0, leaderStartY: 5, leaderEndX: 10, leaderEndY: 5 };
  assert.equal(snapOptionsForGrip(bare, 'line_start'), AIM_AT_ENDS);
  assert.equal(snapOptionsForGrip(bare, 'line_end'), AIM_AT_ENDS);
  assert.equal(snapOptionsForGrip(leadered, 'leader_start'), AIM_AT_ENDS);
  assert.equal(snapOptionsForGrip(leadered, 'leader_end'), AIM_AT_ENDS);
  // A Length with extension lines: its line grips move the offset only.
  for (const h of ['line_start', 'line_end', 'line_mid', 'label_move']) assert.equal(snapOptionsForGrip(leadered, h), undefined, h);
  for (const type of ['measurePerimeter', 'measureArea', 'measureAngle']) {
    assert.equal(snapOptionsForGrip({ type, points: [] }, 'polyline_node_2'), AIM_AT_ENDS, type);
    assert.equal(snapOptionsForGrip({ type, points: [] }, 'label_move'), undefined, type);
  }
  assert.equal(snapOptionsForGrip({ type: 'measureArea', points: [] }, 'polyline_node_hole_0_1'), AIM_AT_ENDS);
  assert.equal(snapOptionsForGrip({ type: 'measurePerimeter', measureKind: 'polylength' }, 'polyline_node_0'), AIM_AT_ENDS);
  // A run, a line, a polyline, a count, a box: the nearest point.
  assert.equal(snapOptionsForGrip({ type: 'measurePerimeter', measureKind: 'raceway' }, 'polyline_node_0'), undefined);
  for (const [type, h] of [['line', 'line_end'], ['polyline', 'polyline_node_0'], ['count', 'polyline_node_0'], ['box', 'br']]) {
    assert.equal(snapOptionsForGrip({ type }, h), undefined, type);
  }
  assert.equal(snapOptionsForGrip(null, 'line_end'), undefined);
  assert.equal(snapOptionsForGrip(bare, null), undefined);
});
