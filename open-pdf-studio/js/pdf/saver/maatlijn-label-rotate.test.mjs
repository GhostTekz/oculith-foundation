// The value text of a length (measureDistance, text above the line) reads as
// the screen shows it on the page AS DISPLAYED: along the line, left to right,
// or from below/the right when the line is (nearly) vertical, also on a
// /Rotate 90, 180 or 270 sheet. Before, the saved text was made readable for
// the unrotated page, so another reader showed it upside down on /Rotate 270
// (and 180). The /Rect holds the turned text, and an unrotated page writes
// what it did before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMeasureDistanceAP, maatLabelHoeken } from './appearance-vectors.js';
import { leesbareHoek } from '../../annotations/maat-label.js';

// App space (y down) of the unrotated page frame to PDF space.
const X = (x) => x + 36, Y = (y) => 768 - y;
const RAD = Math.PI / 180;

// A PDF-space direction as the page is displayed (y down), /Rotate turning clockwise.
function shown([dx, dy], rot) {
  switch (rot) {
    case 90: return [dy, dx];
    case 180: return [-dx, dy];
    case 270: return [-dy, -dx];
    default: return [dx, -dy];
  }
}
const textMatrix = (content) => {
  const m = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) Tm\n/.exec(content);
  assert.ok(m, 'a text matrix');
  return m.slice(1).map(Number);
};
const line = (deg, len = 200) => ({
  startX: 300, startY: 400, endX: 300 + Math.cos(deg * RAD) * len, endY: 400 + Math.sin(deg * RAD) * len,
});
const build = (geo, rot) => buildMeasureDistanceAP({ ...geo, X, Y, strokeColorHex: '#ff0000', lineWidth: 1,
  borderStyle: 'solid', text: '14140', fontSize: 12, startHead: 'openCircle', endHead: 'openCircle', headSize: 12,
  ...(rot === undefined ? {} : { draaiing: rot * RAD }) });

const ANGLES = [0, 20, 45, 89, 90, 100, 135, 180, 200, 270, 300];

test('a length label reads as the screen shows it on every page rotation', () => {
  for (const rot of [0, 90, 180, 270]) {
    for (const deg of ANGLES) {
      const geo = line(deg);
      const [a, b] = textMatrix(build(geo, rot).content);
      // The line's direction on the displayed sheet, and the screen's reading rule there.
      const ld = shown([X(geo.endX) - X(geo.startX), Y(geo.endY) - Y(geo.startY)], rot);
      const want = leesbareHoek(Math.atan2(ld[1], ld[0]));
      const [tx, ty] = shown([a, b], rot);
      const got = Math.atan2(ty, tx);
      const diff = Math.abs(Math.atan2(Math.sin(got - want), Math.cos(got - want)));
      assert.ok(diff < 1e-3, `/Rotate ${rot}, line ${deg}°: text at ${(got / RAD).toFixed(1)}°, screen ${(want / RAD).toFixed(1)}°`);
    }
  }
});

test('on /Rotate 270 a horizontal length reads left to right with up as up', () => {
  // The device case: Tm [0 1 -1 0 …] showed the value upside down below the line.
  const geo = line(90); // vertical in page space: horizontal on the displayed sheet
  const [a, b, c, d] = textMatrix(build(geo, 270).content);
  const dir = shown([a, b], 270), up = shown([c, d], 270);
  assert.ok(dir[0] > 0.999, `baseline runs right: ${dir}`);
  assert.ok(up[1] < -0.999, `up is up: ${up}`);
});

test('the corners the saver keeps in the /Rect are where the turned text is drawn', () => {
  for (const rot of [90, 180, 270]) {
    for (const deg of [0, 90, 200]) {
      const geo = line(deg);
      const opts = { text: '14140', ...geo, offsetX: 0, offsetY: 0, fontSize: 12, marge: 8, draaiing: rot * RAD };
      const [a, b, , , e, f0] = textMatrix(buildMeasureDistanceAP({ ...geo, X, Y, text: '14140', fontSize: 12, marge: 8,
        draaiing: rot * RAD, strokeColorHex: '#ff0000', lineWidth: 1, borderStyle: 'solid' }).content);
      const hoeken = maatLabelHoeken(opts).map((h) => [X(h.x), Y(h.y)]);
      // The baseline start (Tm origin) lies on the corner edge at the descender,
      // and the baseline direction runs along the corners.
      const [p0, , p2] = hoeken; // t=0 descender, t=0 top, t=tw descender
      const along = [p2[0] - p0[0], p2[1] - p0[1]];
      const n = Math.hypot(...along);
      assert.ok(Math.abs(along[0] / n - a) < 1e-3 && Math.abs(along[1] / n - b) < 1e-3, `rot ${rot} line ${deg}: corners follow the text`);
      const fromStart = Math.hypot(e - p0[0], f0 - p0[1]);
      assert.ok(Math.abs(fromStart - 12 * 0.21) < 0.02, `rot ${rot} line ${deg}: baseline start at the descender (${fromStart})`);
    }
  }
});

test('an unrotated page writes the same appearance as without a rotation', () => {
  for (const deg of ANGLES) {
    const geo = line(deg);
    assert.equal(build(geo, 0).content, build(geo).content, `line ${deg}°`);
    assert.equal(build(geo, 360).content.replace(/-0 /g, '0 '), build(geo).content.replace(/-0 /g, '0 '), `line ${deg}°, /Rotate 360`);
  }
});
