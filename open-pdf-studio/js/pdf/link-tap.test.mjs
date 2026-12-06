// A finger tap on a link in the PDF (link-tap.js): which tap follows a link,
// and which link a tap is on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  tapFollowsLink, pickLink, LINK_HIT_DP, TAP_MAKES_NOTHING_TOOLS, PEN_FOLLOW_TOOLS,
  createPenLinkTap, blocksNativeLinkClick, NATIVE_CLICK_GUARD_MS,
} from './link-tap.js';
import { pointerRole, TAP_SLOP_PX, TAP_MAX_MS } from '../input/pointer-policy.js';

const rect = (left, top, width, height) => ({ left, top, width, height });

test('a finger that navigates follows a link under any tool', () => {
  for (const tool of ['select', 'hand', 'draw', 'box', 'count', 'measureDistance', 'textbox', 'eraser', 'polyline', 'stamp']) {
    assert.equal(tapFollowsLink({ role: 'touch-navigate', tool }), true, tool);
  }
  // With a pen seen on the tablet, a finger navigates with every tool (Auto), and always with Select and Hand.
  const penSeen = { fingerDraw: 'auto', penSeen: true };
  assert.equal(pointerRole({ pointerType: 'touch' }, penSeen, { tool: 'draw', tablet: true }), 'touch-navigate');
  assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'always' }, { tool: 'select', tablet: true }), 'touch-navigate');
});

test('a finger that draws: the tool comes first, except where a tap makes nothing or a dot', () => {
  assert.equal(pointerRole({ pointerType: 'touch' }, { fingerDraw: 'always' }, { tool: 'draw', tablet: true }), 'touch-draw');
  for (const tool of TAP_MAKES_NOTHING_TOOLS) assert.equal(tapFollowsLink({ role: 'touch-draw', tool }), true, tool);
  // A tap places something with these: the tool gets it.
  for (const tool of ['count', 'textbox', 'callout', 'comment', 'stamp', 'signature', 'mask', 'line', 'arrow', 'polyline',
    'measureDistance', 'measureArea', 'eraser', 'hyperlink', 'parametricSymbol', 'calibrationPick', 'raceway', 'photoMove']) {
    assert.equal(tapFollowsLink({ role: 'touch-draw', tool }), false, tool);
  }
  // A Tool Chest preset places itself on a tap, also with a box or the pen.
  assert.equal(tapFollowsLink({ role: 'touch-draw', tool: 'box', preset: true }), false);
  assert.equal(tapFollowsLink({ role: 'touch-draw', tool: 'draw', preset: true }), false);
  // No tool that places a point per tap (pen-touch-input.js POINT_TOOLS) is among them.
  for (const tool of ['measureArea', 'measurePerimeter', 'measurePolylength', 'measureAngle', 'polyline', 'cloudPolyline',
    'count', 'calibrationPick', 'spline', 'splineArrow', 'raceway']) assert.equal(TAP_MAKES_NOTHING_TOOLS.includes(tool), false, tool);
});

test('the pen follows a link only with Select or Hand; the mouse never through a tool', () => {
  assert.deepEqual([...PEN_FOLLOW_TOOLS], ['select', 'hand']);
  for (const tool of ['select', 'hand']) assert.equal(tapFollowsLink({ role: 'pen', tool }), true, tool);
  for (const tool of ['draw', 'box', 'circle', 'count', 'textbox', 'measureDistance', 'measureArea', 'measureAngle', 'polyline', 'eraser', 'stamp', '']) {
    assert.equal(tapFollowsLink({ role: 'pen', tool }), false, tool);
  }
  for (const tool of ['draw', 'box', 'select', 'hand', 'count']) assert.equal(tapFollowsLink({ role: 'mouse', tool }), false, tool);
  assert.equal(tapFollowsLink(), false);
});

test('a pen tap on a link: a still, short tap with Select or Hand, answered once', () => {
  for (const tool of ['select', 'hand']) {
    const tap = createPenLinkTap();
    tap.down(7, 100, 200, 1000, tool);
    tap.move(7, 104, 203);
    assert.deepEqual(tap.up(7, 103, 202, 1000 + TAP_MAX_MS), { x: 100, y: 200 }, `${tool}: followed at the point it went down`);
    assert.equal(tap.up(7, 103, 202, 1000 + TAP_MAX_MS), null, `${tool}: the same tap is not followed twice`);
  }
});

test('a pen drag across a link, a slow press, or another pen does not follow it', () => {
  const drag = createPenLinkTap();
  drag.down(1, 100, 100, 0, 'select');
  drag.move(1, 100 + TAP_SLOP_PX, 100);
  drag.move(1, 101, 100); // back to the start: still a drag
  assert.equal(drag.up(1, 101, 100, 50), null);
  const far = createPenLinkTap();
  far.down(1, 100, 100, 0, 'hand');
  assert.equal(far.up(1, 100, 100 + TAP_SLOP_PX, 50), null, 'lifted 20 px away');
  const slow = createPenLinkTap();
  slow.down(1, 100, 100, 0, 'select');
  assert.equal(slow.up(1, 100, 100, TAP_MAX_MS + 1), null, 'a press, not a tap');
  const other = createPenLinkTap();
  other.down(1, 100, 100, 0, 'select');
  assert.equal(other.up(2, 100, 100, 10), null, 'another pointer');
  const cancelled = createPenLinkTap();
  cancelled.down(1, 100, 100, 0, 'select');
  cancelled.cancel();
  assert.equal(cancelled.up(1, 100, 100, 10), null, 'cancelled');
});

test('a pen tap with a drawing or measuring tool never follows a link', () => {
  for (const tool of ['box', 'draw', 'circle', 'measureDistance', 'measureArea', 'measurePerimeter', 'count', 'textbox', 'polyline']) {
    const tap = createPenLinkTap();
    tap.down(1, 50, 50, 0, tool);
    assert.equal(tap.up(1, 50, 50, 10), null, tool);
  }
});

test('one tap, one follow: the browser\'s own click on a link right after it is not followed again', () => {
  assert.equal(blocksNativeLinkClick({ isTrusted: true, onLink: true, at: 1000 + NATIVE_CLICK_GUARD_MS - 1, followedAt: 1000 }), true);
  assert.equal(blocksNativeLinkClick({ isTrusted: true, onLink: true, at: 1000 + NATIVE_CLICK_GUARD_MS, followedAt: 1000 }), false, 'a later click is a new tap');
  assert.equal(blocksNativeLinkClick({ isTrusted: false, onLink: true, at: 1001, followedAt: 1000 }), false, 'the app\'s own follow passes');
  assert.equal(blocksNativeLinkClick({ isTrusted: true, onLink: false, at: 1001, followedAt: 1000 }), false, 'a click elsewhere passes');
  assert.equal(blocksNativeLinkClick({ isTrusted: true, onLink: true, at: 5, followedAt: -Infinity }), false, 'nothing followed yet');
});

test('the pen input wires the pen tap; the finger and mouse paths are as they were', () => {
  const src = readFileSync(new URL('../input/pen-touch-input.js', import.meta.url), 'utf8');
  assert.match(src, /penLinkTap\.down\(e\.pointerId, e\.clientX, e\.clientY, eventTime\(e\), state\.currentTool\)/, 'down, with the tool');
  assert.match(src, /if \(e\.pointerType === 'pen'\) penLinkTap\.move\(id, e\.clientX, e\.clientY\);/, 'move');
  assert.match(src, /e\.pointerType === 'pen' && !swallowed\.has\(id\) \? penLinkTap\.up\(/, 'up, not for a press that was used up');
  assert.match(src, /penLinkTap\.cancel\(\); \}/, 'cancel');
  assert.match(src, /window\.addEventListener\('click', onLinkClick, capture\)/, 'the native click guard');
  // Only tablets: the down is noted on a tablet with a drawing open.
  assert.match(src, /if \(tablet && hasDoc\(\)\) penLinkTap\.down/);
  // The finger paths: tapAt and the drawing finger's tap, unchanged.
  assert.match(src, /if \(link && \(link\.direct \|\| !markupAt\(target, x, y\)\)\) \{ followLink\(link\.el\); return; \}/);
  assert.match(src, /if \(!tapFollowsLink\(\{ role: 'touch-draw', tool, preset: !!activeDrawingToolPreset\(tool\) \}\)\) return false;/);
  // A finger's roles still decide alone.
  assert.equal(tapFollowsLink({ role: 'touch-navigate', tool: 'box' }), true);
  assert.equal(tapFollowsLink({ role: 'touch-draw', tool: 'count' }), false);
});

test('a small link has a 48 dp target centred on it', () => {
  assert.equal(LINK_HIT_DP, 48);
  const small = rect(100, 100, 20, 10); // centre (110, 105): target x 86..134, y 81..129
  assert.deepEqual(pickLink({ x: 110, y: 105 }, [small]), { index: 0, direct: true });
  assert.deepEqual(pickLink({ x: 87, y: 82 }, [small]), { index: 0, direct: false });
  assert.deepEqual(pickLink({ x: 134, y: 129 }, [small]), { index: 0, direct: false });
  assert.equal(pickLink({ x: 85, y: 105 }, [small]), null);
  assert.equal(pickLink({ x: 110, y: 130 }, [small]), null);
  // A wide, low link: the target grows in height only.
  const wide = rect(100, 100, 200, 12); // centre y 106: y 82..130
  assert.deepEqual(pickLink({ x: 290, y: 84 }, [wide]), { index: 0, direct: false });
  assert.equal(pickLink({ x: 302, y: 106 }, [wide]), null, 'not wider than the link');
  // A link as large as a target gets no more room.
  const large = rect(100, 100, 48, 48);
  assert.equal(pickLink({ x: 99, y: 120 }, [large]), null);
});

test('the wider target never takes a tap from a neighbouring link: inside a link wins, else the nearer centre', () => {
  // Two callouts 30 dp apart: their 48 dp targets overlap between them.
  const a = rect(100, 100, 16, 16); // centre (108, 108)
  const b = rect(130, 100, 16, 16); // centre (138, 108)
  assert.deepEqual(pickLink({ x: 120, y: 108 }, [a, b]), { index: 0, direct: false }, 'nearer to a');
  assert.deepEqual(pickLink({ x: 126, y: 108 }, [a, b]), { index: 1, direct: false }, 'nearer to b');
  assert.deepEqual(pickLink({ x: 131, y: 108 }, [a, b]), { index: 1, direct: true }, 'inside b, though within the target of a');
  assert.deepEqual(pickLink({ x: 131, y: 108 }, [b, a]), { index: 0, direct: true });
  // Inside a large link, right beside a small one: the large link's own.
  const sheet = rect(200, 200, 300, 40);
  const detail = rect(505, 210, 12, 12);
  assert.deepEqual(pickLink({ x: 498, y: 216 }, [sheet, detail]), { index: 0, direct: true });
  assert.deepEqual(pickLink({ x: 502, y: 216 }, [sheet, detail]), { index: 1, direct: false });
  // Overlapping links: the one on top, as a click gets it.
  const under = rect(0, 0, 100, 100);
  const over = rect(40, 40, 20, 20);
  assert.deepEqual(pickLink({ x: 50, y: 50 }, [under, over]), { index: 1, direct: true });
  assert.deepEqual(pickLink({ x: 50, y: 50 }, [over, under]), { index: 1, direct: true });
});

test('no links, empty rectangles and far taps give nothing', () => {
  assert.equal(pickLink({ x: 1, y: 1 }, []), null);
  assert.equal(pickLink({ x: 1, y: 1 }, null), null);
  assert.equal(pickLink({ x: 5, y: 5 }, [rect(0, 0, 0, 10), null]), null);
  assert.equal(pickLink({ x: 500, y: 500 }, [rect(0, 0, 10, 10)]), null);
});
