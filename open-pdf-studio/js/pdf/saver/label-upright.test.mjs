// The value labels of area, perimeter (with its segment labels), angle and
// raceway measurements are drawn upright for the page as displayed, as the
// screen draws them, also on a /Rotate 90, 180 or 270 page. Before, they were
// written along PDF +x, so another reader showed them sideways or upside
// down on a rotated sheet. A turned label grows the /Rect and appearance box
// so it is not cut off across a narrow shape. On an unrotated page the
// appearance is byte for byte what it was.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PDFDocument, PDFName } from 'pdf-lib';
import { buildMeasureAreaAP, buildPolylineMeasureAP, buildRacewayAP } from './appearance-vectors.js';
import { attachVectorAP } from './vector-ap.js';
import { racewayDrawing, racewayLabelPlace } from '../../annotations/raceway.js';

// App space (y down) of the unrotated page frame to PDF space, CropBox origin (36, 24).
const X = (x) => x + 36, Y = (y) => 768 - y;
const ring = [{ x: 100, y: 100 }, { x: 244, y: 100 }, { x: 244, y: 208 }, { x: 100, y: 208 }];
const hole = [{ x: 136, y: 127 }, { x: 172, y: 127 }, { x: 172, y: 154 }, { x: 136, y: 154 }];
const run = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 260 }];

const builders = {
  area: (extra) => buildMeasureAreaAP({ points: ring, holes: [hole], X, Y, strokeColorHex: '#0000ff', lineWidth: 2,
    borderStyle: 'dashed', hatchPattern: 'diagonal-left', hatchColorHex: '#ff0000', hatchScale: 100, hatchAngle: 0,
    text: '180.00 ft²', ...extra }),
  perimeter: (extra) => buildPolylineMeasureAP({ points: run, X, Y, strokeColorHex: '#ff0000', lineWidth: 1,
    borderStyle: 'solid', text: `30'-0"`, extraLabels: [{ text: `16'-8"`, x: 200, y: 92 }, { text: `13'-4"`, x: 308, y: 180 }], ...extra }),
  angle: (extra) => buildPolylineMeasureAP({ points: run, X, Y, strokeColorHex: '#ff0000', lineWidth: 1,
    borderStyle: 'solid', text: '90.0°', ...extra }),
  pipe: (extra) => buildRacewayAP({ drawing: racewayDrawing(run, { kind: 'pipe' }, null, null), X, Y,
    strokeColorHex: '#000000', lineWidth: 1, text: `CW 30'-0"`, label: racewayLabelPlace(run, 8), ...extra }),
  tray: (extra) => buildRacewayAP({ drawing: racewayDrawing(run, { kind: 'tray' }, 1, null), X, Y,
    strokeColorHex: '#000000', lineWidth: 1, text: `TRAY 12" 30'-0"`, label: racewayLabelPlace(run, 14), ...extra }),
};
// Each label's text as the builders write it, in order.
const LABELS = {
  area: ['180.00 ft\\262'], perimeter: [`30'-0"`, `16'-8"`, `13'-4"`], angle: ['90.0\\260'],
  pipe: [`CW 30'-0"`], tray: [`TRAY 12" 30'-0"`],
};
// sha256 of each appearance at 18d2411, before page rotation reached the labels.
const BEFORE = {
  area: '7d4332685a2b4395d50a8d45f5f11c6dddfebd993863784643b11f0283fe1fc0',
  perimeter: 'cef93c32decec2314c1a97475fd8cd95e88473dc40dfed0aa02643727a3d3ec5',
  angle: '6c4ed22bcf78afc2dad69e128540b82d001e600218299eacedf9518c6e49149c',
  pipe: 'cd5be1f8cded14c6e62edff059ca3141a2e644c99612dc0d86ea9e96583ca2fc',
  tray: 'd2a724c868a206e23be0d7d6b48917c9add302d4f356805fefc0e692d35f27f6',
};

// The plated labels: per white plate, the transform turning it (identity
// when none) and the string it shows.
function platedLabels(content) {
  const out = [];
  let at = 0;
  while ((at = content.indexOf('q\n1 1 1 rg\n', at)) >= 0) {
    const before = content.slice(0, at);
    const cm = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) cm\n$/.exec(before);
    const tj = /\((.*)\) Tj\n/.exec(content.slice(at));
    out.push({ frame: cm ? cm.slice(1).map(Number) : [1, 0, 0, 1, 0, 0], text: tj[1] });
    at += 1;
  }
  return out;
}
// A PDF-space direction as the page is displayed (y down), /Rotate turning clockwise.
function shown([dx, dy], rot) {
  switch (rot) {
    case 90: return [dy, dx];
    case 180: return [-dx, dy];
    case 270: return [-dy, -dx];
    default: return [dx, -dy];
  }
}
const z = (v) => v.map((n) => n + 0);

test('an unrotated page keeps every label appearance byte for byte', () => {
  for (const [kind, build] of Object.entries(builders)) {
    for (const extra of [{}, { pageRot: 0 }, { pageRot: 360 }]) {
      const built = build(extra);
      assert.equal(createHash('sha256').update(built.content).digest('hex'), BEFORE[kind], `${kind} ${JSON.stringify(extra)}`);
      assert.deepEqual(Object.keys(built).sort(), ['content', 'needsFont'], `${kind}: no box to grow`);
    }
  }
});

for (const rot of [90, 180, 270]) {
  test(`every label reads left to right, same text, on a /Rotate ${rot} page`, () => {
    for (const [kind, build] of Object.entries(builders)) {
      const labels = platedLabels(build({ pageRot: rot }).content);
      assert.deepEqual(labels.map((l) => l.text), LABELS[kind], `${kind}: the label text is unchanged`);
      assert.deepEqual(platedLabels(build({}).content).map((l) => l.text), LABELS[kind]);
      for (const { frame: [a, b, c, d] } of labels) {
        assert.deepEqual(z(shown([a, b], rot)), [1, 0], `${kind}: baseline runs right on screen`);
        assert.deepEqual(z(shown([c, d], rot)), [0, -1], `${kind}: text up is screen up`);
      }
    }
  });

  test(`the area label turns about the same anchor on a /Rotate ${rot} page`, () => {
    const [{ frame }] = platedLabels(builders.area({ pageRot: rot }).content);
    assert.deepEqual(frame.slice(4), [X(172), Y(154)], 'the centroid of the outer ring');
  });

  test(`a pipe's service abbreviations are never upside down on a /Rotate ${rot} page`, () => {
    const content = builders.pipe({ pageRot: rot }).content;
    const tms = [...content.matchAll(/(-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) (-?[\d.e-]+) Tm\n\((.*)\) Tj/g)];
    assert.equal(tms.length, 2);
    for (const m of tms) {
      assert.equal(m[7], 'CW');
      const [dx, dy] = shown([Number(m[1]), Number(m[2])], rot);
      // Upside down means running right to left on screen; straight up or down is readable.
      assert.ok(dx > -1e-9, `readable: screen direction ${dx}, ${dy}`);
    }
  });
}

test('a label turned across a narrow shape grows the /Rect and appearance box to hold it', async () => {
  // 200 x 12 in the page frame: on a /Rotate 90 page the label runs across the 12.
  const thin = [{ x: 100, y: 300 }, { x: 300, y: 300 }, { x: 300, y: 312 }, { x: 100, y: 312 }];
  const rect = [X(100) - 2, Y(312) - 2, X(300) + 2, Y(300) + 2];
  const build = (pageRot) => buildMeasureAreaAP({ points: thin, X, Y, strokeColorHex: '#0000ff', lineWidth: 1,
    borderStyle: 'solid', hatchPattern: 'none', text: '33.33 ft²', pageRot });
  const doc = await PDFDocument.create();
  const attach = (built) => {
    const annot = doc.context.obj({ Type: 'Annot', Subtype: 'Polygon', Rect: rect });
    attachVectorAP(doc.context, annot, built, rect);
    const ap = doc.context.lookup(annot.lookup(PDFName.of('AP')).get(PDFName.of('N')));
    const nums = (o) => o.asArray().map((n) => n.asNumber());
    return { rect: nums(annot.lookup(PDFName.of('Rect'))), bbox: nums(ap.dict.lookup(PDFName.of('BBox'))), matrix: nums(ap.dict.lookup(PDFName.of('Matrix'))) };
  };

  const flat = attach(build(0));
  assert.deepEqual(flat, { rect, bbox: rect, matrix: [1, 0, 0, 1, -rect[0], -rect[1]] }, 'unrotated: unchanged');

  const turned = build(90);
  const lb = turned.labelBounds;
  assert.ok(lb[1] < rect[1] && lb[3] > rect[3], 'the turned label is taller than the shape');
  const grown = attach(turned);
  assert.deepEqual(grown.rect, grown.bbox, 'the box follows the /Rect');
  assert.deepEqual(grown.matrix, [1, 0, 0, 1, -grown.rect[0], -grown.rect[1]]);
  assert.ok(grown.rect[0] <= lb[0] && grown.rect[1] <= lb[1] && grown.rect[2] >= lb[2] && grown.rect[3] >= lb[3], 'label inside');
  assert.ok(grown.rect[0] <= rect[0] && grown.rect[2] >= rect[2], 'shape still inside');
  // The plate drawn in the turned frame lies inside the reported bounds.
  const [{ frame: [a, b, c, d, e, f] }] = platedLabels(turned.content);
  const plate = /(-?[\d.]+) (-?[\d.]+) (-?[\d.]+) (-?[\d.]+) re f\n/.exec(turned.content.slice(turned.content.indexOf('1 1 1 rg'))).slice(1).map(Number);
  for (const [lx, ly] of [[plate[0], plate[1]], [plate[0] + plate[2], plate[1] + plate[3]]]) {
    const px = a * lx + c * ly + e, py = b * lx + d * ly + f;
    assert.ok(px >= lb[0] - 1e-9 && px <= lb[2] + 1e-9 && py >= lb[1] - 1e-9 && py <= lb[3] + 1e-9, `plate corner ${px}, ${py}`);
  }
});
