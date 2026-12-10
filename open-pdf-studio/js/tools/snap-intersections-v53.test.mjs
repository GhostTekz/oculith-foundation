// The crossing snap against the version before the pair budget
// (fixtures/snap-intersections-v53.mjs, kept unchanged): where that version
// tested every segment in reach, the point stored is the same to the last
// bit; and one crossing stores one point from whichever side it is aimed at.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as now from './snap-intersections.js';
import * as v53 from './fixtures/snap-intersections-v53.mjs';

let seed = 12345;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

// A 20 pt grid over 400 pt, every third column line broken at the crossings;
// with `hatch`, dense 45 degree hatching 0.6 pt apart, a markup's two edges
// and an ellipse.
function sheet(hatch) {
  const items = [];
  for (let k = 0; k <= 20; k++) {
    const c = k * 20;
    if (k % 3 === 0) for (let s = 0; s < 20; s++) items.push({ x1: c, y1: s * 20 + 1.5, x2: c, y2: s * 20 + 18.5 });
    else items.push({ x1: c, y1: 0, x2: c, y2: 400 });
    items.push({ x1: 0, y1: c, x2: 400, y2: c });
  }
  if (hatch) {
    for (let o = -200; o <= 200; o += 0.6) items.push({ x1: 100, y1: 100 + o, x2: 300, y2: 300 + o });
    items.push({ x1: 205, y1: 195, x2: 255, y2: 195, group: 'm1' }, { x1: 255, y1: 195, x2: 255, y2: 245, group: 'm1' });
    items.push({ kind: 'ellipse', cx: 240, cy: 240, rx: 15, ry: 9, group: 'e1' });
  }
  return items;
}

const GAP = 4;
const pick = (m, px, py, items, radius, pointer, cap) => {
  const breaks = [];
  const c = m.crossingCandidates(px, py, items, radius, { gap: GAP, breaks, ...(cap ? { cap } : {}) });
  return m.pickSnapCandidate(px, py, c, radius, pointer, breaks);
};
const inReach = (px, py, items, reach) => items.filter((it) => {
  if (it.kind === 'ellipse') {
    return Math.abs(Math.hypot((px - it.cx) / it.rx, (py - it.cy) / it.ry) - 1) * Math.min(it.rx, it.ry) <= reach;
  }
  const dx = it.x2 - it.x1;
  const dy = it.y2 - it.y1;
  const t = Math.max(0, Math.min(1, ((px - it.x1) * dx + (py - it.y1) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (it.x1 + t * dx), py - (it.y1 + t * dy)) <= reach;
}).length;
const samePoint = (a, b) => Object.is(a.x, b.x) && Object.is(a.y, b.y) && a.snapped === b.snapped && a.type === b.type;

for (const hatch of [false, true]) {
  test(`${hatch ? 'dense hatching' : 'a plain grid'}: every pick where all segments in reach were tested is the old one, bit for bit; the rest is the exhaustive search's`, () => {
    const items = sheet(hatch);
    let uncut = 0;
    let cut = 0;
    for (let i = 0; i < 1500; i++) {
      const px = i % 2 ? Math.round(rnd() * 20) * 20 + (rnd() - 0.5) * 12 : rnd() * 400;
      const py = i % 2 ? Math.round(rnd() * 20) * 20 + (rnd() - 0.5) * 12 : rnd() * 400;
      for (const [radius, pointer] of [[8, 'touch'], [5, 'pen'], [3, 'mouse']]) {
        const got = pick(now, px, py, items, radius, pointer);
        if (inReach(px, py, items, radius + GAP) <= v53.INTERSECTION_SEGMENT_CAP) {
          uncut++;
          const was = pick(v53, px, py, items, radius, pointer);
          assert.ok(samePoint(got, was), `(${px}, ${py}) r ${radius}: ${JSON.stringify(got)} vs ${JSON.stringify(was)}`);
        } else {
          cut++;
          const all = pick(v53, px, py, items, radius, pointer, Infinity);
          assert.ok(samePoint(got, all), `(${px}, ${py}) r ${radius}: ${JSON.stringify(got)} vs exhaustive ${JSON.stringify(all)}`);
        }
      }
    }
    assert.ok(uncut > 1000, `uncut ${uncut}`);
    if (hatch) assert.ok(cut > 100, `cut ${cut}`);
  });
}

test('one crossing stores one point, from whichever of 16 sides it is aimed at', () => {
  const items = [];
  for (let k = 0; k <= 20; k++) items.push({ x1: k * 20, y1: 0, x2: k * 20, y2: 400 }, { x1: 0, y1: k * 20, x2: 400, y2: k * 20 });
  for (let gx = 1; gx < 20; gx++) {
    for (let gy = 1; gy < 20; gy++) {
      const seen = new Set();
      for (let a = 0; a < 16; a++) {
        const px = gx * 20 + 3 * Math.cos((a * Math.PI) / 8);
        const py = gy * 20 + 3 * Math.sin((a * Math.PI) / 8);
        const p = pick(now, px, py, items, 8, 'touch');
        assert.equal(p.type, 'intersection');
        seen.add(`${p.x},${p.y}`);
      }
      assert.equal(seen.size, 1, `crossing (${gx * 20}, ${gy * 20}): ${[...seen].join(' | ')}`);
    }
  }
});
