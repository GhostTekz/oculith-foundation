// The choice between snap points against gate 90's candidate
// (fixtures/snap-intersections-gate90.mjs, kept unchanged), on many random
// sets of candidates with ties, coincident points, apparent crossings and
// broken-line ends, for the mouse, a pen and a finger:
// - every pick but a measuring one (no options, a drawing tool, a finger in
//   a drawing tool, Calibrate's drawing-first pick) gives the same snap to
//   the last bit, and so does a measuring pick on candidates that are not
//   marked as the drawing's;
// - a measuring pick (aimAtEnds) gives what the old choice gives once every
//   point that is not the drawing's and lies farther than the drawing's
//   nearest point is left out, and never such a point.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as now from './snap-intersections.js';
import * as gate90 from './fixtures/snap-intersections-gate90.mjs';

let seed = 90210;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const KINDS = ['endpoint', 'endpoint', 'corner', 'intersection', 'apparent', 'center', 'quadrant', 'midpoint', 'midpoint'];
const POINTERS = ['mouse', 'pen', 'touch'];
const { COINCIDENT_PT } = now;

function randomSet() {
  const n = 1 + Math.floor(rnd() * 9);
  const out = [];
  for (let i = 0; i < n; i++) {
    // A coarse lattice gives ties; a few points come twice or within COINCIDENT_PT.
    const x = Math.round((rnd() * 24 - 12) * 4) / 4;
    const y = Math.round((rnd() * 24 - 12) * 4) / 4;
    const kind = KINDS[Math.floor(rnd() * KINDS.length)];
    const c = kind === 'apparent' ? { x, y, type: 'intersection', apparent: true } : { x, y, type: kind };
    if (rnd() < 0.5) c.drawing = true;
    out.push(c);
    if (rnd() < 0.2) out.push({ ...c, x: c.x + (rnd() < 0.5 ? 0 : COINCIDENT_PT / 2), type: rnd() < 0.5 ? 'endpoint' : c.type, drawing: rnd() < 0.5 ? true : undefined });
  }
  for (const c of out) if (c.drawing === undefined) delete c.drawing;
  const breaks = out.filter((c) => c.type === 'endpoint' && rnd() < 0.2).map((c) => ({ x: c.x, y: c.y }));
  const px = Math.round((rnd() * 8 - 4) * 4) / 4;
  const py = Math.round((rnd() * 8 - 4) * 4) / 4;
  const radius = [3, 6, 12, 24][Math.floor(rnd() * 4)];
  return { out, breaks, px, py, radius };
}

const scoreOf = (c, px, py, pointer) => {
  const d = Math.hypot(px - c.x, py - c.y);
  return pointer !== 'touch' && c.apparent ? d * 1.25 : d;
};

test('every pick but a measuring one gives gate 90\'s snap, to the last bit', () => {
  const OPTIONS = [undefined, null, {}, { aimAtEnds: false }, { drawingFirst: false }, { drawingFirst: true },
    { aimAtEnds: true, drawingFirst: true }];
  let runs = 0;
  for (let k = 0; k < 20000; k++) {
    const { out, breaks, px, py, radius } = randomSet();
    const plain = out.map(({ drawing, ...c }) => c);
    for (const pointer of POINTERS) {
      for (const options of OPTIONS) {
        for (const cands of [out, plain]) {
          assert.deepEqual(now.pickSnapCandidate(px, py, cands, radius, pointer, breaks, options),
            gate90.pickSnapCandidate(px, py, cands, radius, pointer, breaks, options),
            `${pointer} ${JSON.stringify(options)} ${JSON.stringify({ cands, breaks, px, py, radius })}`);
        }
      }
      // A measuring pick on candidates not marked as the drawing's: as before.
      assert.deepEqual(now.pickSnapCandidate(px, py, plain, radius, pointer, breaks, { aimAtEnds: true }),
        gate90.pickSnapCandidate(px, py, plain, radius, pointer, breaks, { aimAtEnds: true }));
      runs++;
    }
  }
  assert.equal(runs, 60000);
});

test('a measuring pick is the old choice without the points farther than the drawing\'s nearest, and never one of them', () => {
  let changed = 0;
  let total = 0;
  for (let k = 0; k < 20000; k++) {
    const { out, breaks, px, py, radius } = randomSet();
    for (const pointer of POINTERS) {
      const inReach = out.filter((c) => Math.hypot(px - c.x, py - c.y) <= radius);
      const reach = Math.min(Infinity, ...inReach.filter((c) => c.drawing).map((c) => scoreOf(c, px, py, pointer)));
      const kept = out.filter((c) => c.drawing || !(scoreOf(c, px, py, pointer) > reach + COINCIDENT_PT));
      const got = now.pickSnapCandidate(px, py, out, radius, pointer, breaks, { aimAtEnds: true });
      assert.deepEqual(got, gate90.pickSnapCandidate(px, py, kept, radius, pointer, breaks, { aimAtEnds: true }),
        `${pointer} ${JSON.stringify({ out, breaks, px, py, radius })}`);
      if (got.snapped) {
        const at = (c) => c.x === got.x && c.y === got.y;
        // The point taken is a drawing point, or one that was as near as the drawing's nearest.
        assert.ok(inReach.some((c) => at(c) && (c.drawing || scoreOf(c, px, py, pointer) <= reach + COINCIDENT_PT)),
          `${pointer} ${JSON.stringify({ got, out, px, py, radius })}`);
      }
      const old = gate90.pickSnapCandidate(px, py, out, radius, pointer, breaks, { aimAtEnds: true });
      if (JSON.stringify(old) !== JSON.stringify(got)) changed++;
      total++;
    }
  }
  // The sets exercise the rule: a fair share of picks change, most do not.
  assert.ok(changed > total * 0.02 && changed < total * 0.5, `changed ${changed} of ${total}`);
});
