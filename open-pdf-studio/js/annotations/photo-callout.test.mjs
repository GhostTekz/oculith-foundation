import test from 'node:test';
import assert from 'node:assert/strict';
import * as pc from './photo-callout.js';

if (typeof globalThis.localStorage?.getItem !== 'function') {
  const m = new Map();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k),
  } });
}

const box = { x: 100, y: 100, width: 120, height: 90 };

test('the leader leaves the box at the corner or edge middle nearest the tip', () => {
  assert.deepEqual(pc.leaderStart(box, { x: 40, y: 260 }), { x: 100, y: 190 }, 'lower left: the corner');
  assert.deepEqual(pc.leaderStart(box, { x: 160, y: 300 }), { x: 160, y: 190 }, 'straight below: the bottom middle');
  assert.deepEqual(pc.leaderStart(box, { x: 400, y: 145 }), { x: 220, y: 145 }, 'to the right: the right middle');
  assert.deepEqual(pc.leaderStart(box, { x: 160, y: 20 }), { x: 160, y: 100 }, 'above: the top middle');
  assert.equal(pc.leaderStart(box, { x: 150, y: 150 }), null, 'a tip inside the box: no leader');
});

test('corner grips keep the photo proportions and the opposite corner', () => {
  const r = box.width / box.height;
  const br = pc.aspectResize(box, 'br', 60, 0);
  assert.equal(br.width, 180);
  assert.ok(Math.abs(br.width / br.height - r) < 1e-9);
  assert.deepEqual([br.x, br.y], [100, 100]);
  const tl = pc.aspectResize(box, 'tl', -30, -60);
  assert.ok(Math.abs(tl.width / tl.height - r) < 1e-9);
  assert.ok(Math.abs(tl.x + tl.width - 220) < 1e-9 && Math.abs(tl.y + tl.height - 190) < 1e-9, 'bottom right stays');
  assert.ok(tl.height > 145, 'the larger move wins');
  const tiny = pc.aspectResize(box, 'tr', -500, 500);
  assert.equal(tiny.width, pc.CALLOUT_MIN, 'never smaller than the minimum');
  assert.ok(Math.abs(tiny.y + tiny.height - 190) < 1e-9, 'bottom left stays');
});

test('bounds hold the box with its white margin, the tip, the arrowhead and its halo; without a leader only the box', () => {
  const ann = { ...box, arrowX: 40, arrowY: 260, lineWidth: 1 };
  const b = pc.calloutBounds(ann);
  const m = pc.arrowSize(ann) + pc.CALLOUT_HALO + pc.leaderWidth(ann);
  assert.equal(pc.leaderWidth(ann), 1.5, 'never under 1.5 pt');
  assert.deepEqual(b, { x: 40 - m, y: 100 - pc.CALLOUT_MARGIN, width: 220 + pc.CALLOUT_MARGIN - (40 - m), height: 260 + m - (100 - pc.CALLOUT_MARGIN) });
  const M = pc.CALLOUT_MARGIN;
  assert.deepEqual(pc.calloutBounds({ ...ann, leader: false }), { x: 100 - M, y: 100 - M, width: 120 + 2 * M, height: 90 + 2 * M });
});

test('a new callout is moved so its tip is not under the snackbar or a bar', () => {
  const { box: b, anchor } = pc.calloutPlacement({ x: 300, y: 200 }, 160, 4 / 3);
  const roomy = { x: 0, y: 0, width: 1000, height: 800 };
  assert.deepEqual(pc.shiftIntoView(b, anchor, roomy), { box: b, anchor }, 'inside: unchanged');
  const low = { x: 0, y: 0, width: 1000, height: 300 };
  const moved = pc.shiftIntoView(b, anchor, low);
  assert.ok(moved.anchor.y <= 300 - 300 * 0.04 + 1e-9, `tip above the snackbar band (${moved.anchor.y})`);
  assert.ok(Math.abs((moved.anchor.y - anchor.y) - (moved.box.y - b.y)) < 1e-9, 'the box moves with it');
  assert.ok(moved.box.y >= 0, 'the box stays in the view');
  const narrow = pc.shiftIntoView(b, anchor, { x: 200, y: 0, width: 800, height: 800 });
  assert.ok(narrow.anchor.x >= 200, 'not under a bar on the left');
  assert.deepEqual(pc.shiftIntoView(b, anchor, null), { box: b, anchor });
});

test('a box is kept inside the sheet', () => {
  const sheet = { width: 500, height: 400 };
  assert.deepEqual(pc.keepInside({ ...box, x: -20, y: 350 }, sheet), { ...box, x: 0, y: 310 });
  assert.deepEqual(pc.keepInside({ ...box, x: 450 }, sheet).x, 380);
  assert.deepEqual(pc.keepInside(box, null), box, 'no sheet size: as it is');
});

test('placing: the box centred, the tip to the lower left; from a pin, the tip on its point', () => {
  const { box: b, anchor } = pc.calloutPlacement({ x: 300, y: 200 }, 160, 4 / 3);
  assert.ok(Math.abs(b.x + b.width / 2 - 300) < 1e-9 && Math.abs(b.y + b.height / 2 - 200) < 1e-9);
  assert.ok(Math.abs((b.height - 2 * pc.CALLOUT_PADDING) - 120) < 1e-9, 'image area in the photo proportions');
  assert.ok(anchor.x < b.x && anchor.y > b.y + b.height, 'lower left of the box');
  const at = pc.calloutAtAnchor({ x: 50, y: 60 }, 160, 4 / 3, { width: 1000, height: 800 });
  assert.deepEqual(at.anchor, { x: 50, y: 60 });
  assert.ok(at.box.y >= 0, 'pushed onto the sheet');
  assert.deepEqual(pc.photoSpot({ type: 'photoCallout', ...box, arrowX: 7, arrowY: 9 }), { x: 7, y: 9 });
  assert.deepEqual(pc.photoSpot({ type: 'comment', x: 10, y: 20, width: 30, height: 40 }), { x: 25, y: 60 });
});

test('a callout about a markup: the box beside it inside the view, the tip on it', () => {
  const sheet = { width: 1200, height: 900 };
  const view = { x: 100, y: 50, width: 1000, height: 700 };
  const inView = (b) => b.x >= view.x && b.y >= view.y && b.x + b.width <= view.x + view.width && b.y + b.height <= view.y + view.height;
  const apart = (b, m) => b.x >= m.x + m.width || b.x + b.width <= m.x || b.y >= m.y + m.height || b.y + b.height <= m.y;
  // Room all round: up and to the right, the tip on the nearest corner of the markup.
  const rect = { x: 400, y: 300, width: 100, height: 60 };
  const a = pc.calloutBeside(rect, 200, 4 / 3, { sheet, safe: view });
  assert.deepEqual(a.box, { x: 570, y: 68, width: 200, height: 160 });
  assert.deepEqual(a.anchor, { x: 500, y: 300 });
  assert.ok(inView(a.box) && apart(a.box, rect));
  // A point: as a callout stands by its own point.
  const p = pc.calloutBeside({ x: 400, y: 300, width: 0, height: 0 }, 200, 4 / 3, { sheet });
  assert.deepEqual(p, pc.calloutAtAnchor({ x: 400, y: 300 }, 200, 4 / 3, sheet));
  // In the top right corner of the view: the first side with room (below, to the left).
  const corner = { x: 900, y: 60, width: 100, height: 60 };
  const c = pc.calloutBeside(corner, 200, 4 / 3, { sheet, safe: view });
  assert.ok(inView(c.box) && apart(c.box, corner), JSON.stringify(c.box));
  assert.deepEqual(c.anchor, { x: 900, y: 120 }, 'the corner of the markup nearest to the box');
  // At the right edge, mid height: to the left, the tip on the middle of that side.
  const right = { x: 980, y: 300, width: 110, height: 200 };
  const r = pc.calloutBeside(right, 200, 4 / 3, { sheet, safe: view });
  assert.ok(inView(r.box) && apart(r.box, right), JSON.stringify(r.box));
  assert.equal(r.anchor.x, 980);
  assert.ok(r.anchor.y >= 300 && r.anchor.y <= 500);
  // A markup that fills the view: the box inside the view all the same, the tip on the middle of the markup.
  const big = { x: 110, y: 60, width: 980, height: 680 };
  const f = pc.calloutBeside(big, 200, 4 / 3, { sheet, safe: view });
  assert.ok(inView(f.box), JSON.stringify(f.box));
  assert.deepEqual(f.anchor, { x: 600, y: 400 });
  // A markup outside the view: the box in the view, the tip still on the markup.
  const off = { x: 1150, y: 800, width: 40, height: 40 };
  const o = pc.calloutBeside(off, 200, 4 / 3, { sheet, safe: { x: 100, y: 50, width: 600, height: 400 } });
  assert.ok(o.box.x >= 100 && o.box.x + 200 <= 700 && o.box.y >= 50 && o.box.y + 160 <= 450, JSON.stringify(o.box));
  assert.deepEqual(o.anchor, { x: 1150, y: 800 });
  // A line: the tip on the line itself, not on the empty corner of its bounds.
  const l = pc.calloutBeside({ x: 300, y: 300, width: 200, height: 200 }, 200, 4 / 3, { sheet, line: [{ x: 300, y: 300 }, { x: 500, y: 500 }] });
  assert.ok(Math.abs(l.anchor.x - l.anchor.y) < 1e-9 && l.anchor.x >= 300 && l.anchor.x <= 500, JSON.stringify(l.anchor));
  // Never off the sheet, with or without a view.
  const e = pc.calloutBeside({ x: 1100, y: 10, width: 90, height: 40 }, 200, 4 / 3, { sheet });
  assert.ok(e.box.x >= 0 && e.box.y >= 0 && e.box.x + 200 <= 1200 && e.box.y + 160 <= 900, JSON.stringify(e.box));
  // The photo's proportions decide the box (padding included), as for any new callout.
  assert.equal(a.box.height, pc.calloutPlacement({ x: 0, y: 0 }, 200, 4 / 3).box.height);
  // Without a sheet or a view the first side is taken.
  assert.deepEqual(pc.calloutBeside(rect, 200, 4 / 3).box, a.box);
});

test('the point of a line nearest to another point', () => {
  const line = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }];
  assert.deepEqual(pc.nearestOnLine(line, { x: 40, y: 30 }), { x: 40, y: 0 });
  assert.deepEqual(pc.nearestOnLine(line, { x: 130, y: 60 }), { x: 100, y: 60 });
  assert.deepEqual(pc.nearestOnLine(line, { x: -50, y: -50 }), { x: 0, y: 0 }, 'an end');
  assert.deepEqual(pc.nearestOnLine([{ x: 5, y: 5 }, { x: 5, y: 5 }], { x: 9, y: 9 }), { x: 5, y: 5 }, 'a line of no length');
});

test('the size share is remembered within sane limits', () => {
  pc.rememberCalloutShare(0.4);
  assert.equal(pc.lastCalloutShare(), 0.4);
  pc.rememberCalloutShare(3);
  assert.equal(pc.lastCalloutShare(), 0.4, 'nonsense is ignored');
  localStorage.removeItem('ocudraw.photoCalloutWidth');
  assert.equal(pc.lastCalloutShare(), 0.2, 'a fifth of the view by default');
});

const measure = (t) => t.length * 5;

test('the caption wraps to two lines at most and ends in an ellipsis when it does not fit', () => {
  assert.deepEqual(pc.wrapCaption('Leak at riser', 100, measure), ['Leak at riser']);
  assert.deepEqual(pc.wrapCaption('Light L2-14 clashes with the duct', 100, measure), ['Light L2-14 clashes', 'with the duct']);
  const two = pc.wrapCaption('Light L2-14 clashes with the supply duct above the ceiling grid', 100, measure);
  assert.equal(two.length, 2);
  assert.ok(two.every((l) => measure(l) <= 100), 'each line fits');
  assert.ok(two[1].endsWith('…'), 'the rest is cut with an ellipsis');
  const long = pc.wrapCaption('Aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 50, measure);
  assert.equal(long.length, 2, 'a long word is broken');
  assert.ok(long.every((l) => measure(l) <= 50));
  assert.ok(long[1].endsWith('…'));
  assert.deepEqual(pc.wrapCaption('  ', 100, measure), []);
  assert.deepEqual(pc.wrapCaption('One two', 100, measure, 1), ['One two']);
});

test('the caption strip comes from the first photo, sits clear of the frame, and can be switched off', () => {
  const ann = { ...box, capturePhotos: [{ caption: ' Leak at riser ' }, { caption: 'x' }] };
  assert.equal(pc.calloutCaption(ann), 'Leak at riser');
  assert.equal(pc.calloutCaption({ ...ann, caption: false }), '');
  const one = pc.calloutLayout(ann, 1);
  assert.equal(one.caption.height, pc.CAPTION_GAP + pc.CAPTION_LINE + pc.CAPTION_BOTTOM);
  assert.ok(box.y + box.height - one.caption.baselines[0] >= pc.CAPTION_BOTTOM, 'at least 3.5 pt under the text');
  assert.equal(one.image.y + one.image.height, one.caption.y, 'the strip starts under the photo');
  const two = pc.calloutLayout(ann, 2);
  assert.equal(two.caption.baselines.length, 2);
  assert.ok(two.image.height < one.image.height);
  assert.equal(pc.calloutLayout(ann, 0).caption, null);
  assert.equal(pc.calloutLayout(ann, 0).image.height, 90 - 2 * pc.CALLOUT_PADDING);
});

test('the appearance draws the leader, arrowhead, white box, photo, caption and frame', () => {
  const ann = { ...box, arrowX: 40, arrowY: 260, color: '#ff0000', capturePhotos: [{ caption: 'Leak (riser)' }] };
  const b = pc.calloutBounds(ann);
  const ap = pc.photoCalloutAppearance(ann, b, { width: 400, height: 300 });
  assert.match(ap, /1 0 0 RG/);
  assert.match(ap, / l S/, 'the leader');
  assert.match(ap, /^q\n1 J\n1 j\n1 1 1 RG\n4\.5 w\n/, 'a white halo under the leader first, 1.5 pt each side');
  assert.match(ap, /\n1\.5 w\n/, 'the leader at 1.5 pt');
  assert.match(ap, / l h S\n/, 'the arrowhead halo');
  assert.match(ap, / l h f/, 'a filled arrowhead');
  assert.match(ap, /1 1 1 rg/, 'the white box');
  assert.match(ap, /\/Img Do/);
  assert.match(ap, /\(Leak \\\(riser\\\)\) Tj/, 'the caption, its brackets escaped');
  assert.match(ap, /re S\nQ$/, 'the frame last (one photo: no badge)');
  const longCap = pc.photoCalloutAppearance({ ...ann, capturePhotos: [{ caption: 'Light L2-14 clashes with the supply duct above the ceiling grid near the riser' }] }, b, null);
  assert.equal((longCap.match(/ Tj/g) || []).length, 2, 'two caption lines');
  assert.match(longCap, /\\205\) Tj/, 'the ellipsis in WinAnsi');
  const two = pc.photoCalloutAppearance({ ...ann, capturePhotos: [{}, {}] }, b, null);
  assert.match(two, /\(2\) Tj/, 'two photos: the count badge');
  // In the form, y is up: the tip (lowest on the page) is near y = 0.
  const tipY = Number(/ m ([\d.]+) ([\d.]+) l S/.exec(ap)[2]);
  assert.ok(tipY < 15, `tip near the bottom (${tipY})`);
  const noLeader = pc.photoCalloutAppearance({ ...ann, leader: false }, pc.calloutBounds({ ...ann, leader: false }), null);
  assert.doesNotMatch(noLeader, / l S/);
  assert.doesNotMatch(noLeader, /\/Img Do/);
  assert.match(pc.photoCalloutAppearance({ ...ann, arrowStyle: 'dot' }, b, null), / c f/);
  assert.match(pc.photoCalloutAppearance({ ...ann, arrowStyle: 'open' }, b, null), /l [\d.]+ [\d.]+ l S\n1 1 1 rg/);
  assert.match(ap, /re f\n/, 'the white margin round the box');
});

test('the round-trip record is bounded and checked', () => {
  const rec = pc.calloutRecord({ color: '#00ff00', lineWidth: 2, leader: false, arrowStyle: 'dot', caption: false },
    [10, 20, 130, 110], [5.555, 300]);
  const back = pc.parseCalloutRecord(rec);
  assert.deepEqual(back, { box: [10, 20, 130, 110], anchor: [5.56, 300], color: '#00ff00', lineWidth: 2,
    leader: false, arrowStyle: 'dot', caption: false });
  assert.equal(pc.parseCalloutRecord('{"v":1,"box":[1,2,3],"anchor":[1,2]}'), null);
  assert.equal(pc.parseCalloutRecord('{"v":2}'), null);
  assert.equal(pc.parseCalloutRecord('not json'), null);
  assert.equal(pc.parseCalloutRecord('x'.repeat(5000)), null);
  const odd = pc.parseCalloutRecord('{"v":1,"box":[0,0,1,1],"anchor":[0,0],"color":"red","lineWidth":99,"arrowStyle":"<b>"}');
  assert.deepEqual([odd.color, odd.lineWidth, odd.arrowStyle], ['#1d4ed8', 12, 'arrow']);
});
