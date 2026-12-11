// Opslaan van een maat (measureDistance) als /Line /IT /LineDimension.
//
// Eigen maten en plattegrondmaten worden opgeslagen zoals vastgelegd in
// ../fixtures/maatlijn-eigen-opslag.json. Een gezette tekstgrootte gaat mee
// als OPS_FontSize; een maat zonder grootte schrijft die sleutel niet.

import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';

import { maatlijnAnnotatie } from './maatlijn-opslaan.js';
import { PLATTEGROND_MAATSTIJL } from '../../plattegrond/maatvoering.js';

const VASTGELEGD = JSON.parse(readFileSync(new URL('../fixtures/maatlijn-eigen-opslag.json', import.meta.url), 'utf8'));

/** Woordenboek (zonder /M, de opslagtijd) en appearance als tekstregels. */
function vastleggen(annotDict, context) {
  const opVolgorde = (paren) => paren.map(([k, v]) => [k.toString(), v]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const regels = [];
  for (const [k, v] of opVolgorde(annotDict.entries())) {
    if (k === '/M' || k === '/AP') continue;
    regels.push(`${k} ${v.toString()}`);
  }
  const ap = annotDict.get(PDFName.of('AP'));
  if (ap) {
    const n = context.lookup(context.lookup(ap).get(PDFName.of('N')));
    for (const [k, v] of opVolgorde(n.dict.entries())) regels.push(`AP${k} ${v.toString()}`);
    regels.push(...Buffer.from(n.getContents()).toString('latin1').split('\n').map((r) => `AP| ${r}`));
  }
  return regels;
}

const GEVALLEN = {
  'eigen maat met schaal en hulplijnen': {
    type: 'measureDistance', startX: 100, startY: 200, endX: 300, endY: 200,
    leaderStartX: 100, leaderStartY: 240, leaderEndX: 300, leaderEndY: 240,
    strokeColor: '#ff0000', color: '#ff0000', lineWidth: 1, startHead: 'closed', endHead: 'closed', headSize: 12,
    measureText: '2000 mm', measureScale: 10, measureUnit: 'mm', measurePrecision: 0, author: 'User', opacity: 1,
  },
  'plattegrondmaat': {
    type: 'measureDistance', ...PLATTEGROND_MAATSTIJL,
    startX: 50, startY: 400, endX: 320, endY: 400,
    leaderStartX: 50, leaderStartY: 460, leaderEndX: 320, leaderEndY: 460,
    dimOvershootEnds: 'start', opsKettingId: 'ketting-1', opsMaatRol: 'chain',
    measureText: '1550 mm', measureScale: 5.74, measureUnit: 'mm', author: 'User',
  },
  'staande eigen maat met versleepte tekst': {
    type: 'measureDistance', startX: 400, startY: 100, endX: 400, endY: 300,
    strokeColor: '#0000ff', lineWidth: 0.5, startHead: 'openCircle', endHead: 'openCircle', headSize: 8,
    measureText: '200 mm', textOffsetX: 5, textOffsetY: -3, fontSize: 7, author: 'Tekenaar',
  },
  'schuine maat uit een oud bestand': {
    type: 'measureDistance', startX: 10, startY: 10, endX: 90, endY: 70,
    strokeColor: '#ff0000', lineWidth: 1, headSize: 12, measureText: '100 mm', opacity: 0.8,
  },
  'eigen maat met lijndikte 0 en dimExtension uit': {
    type: 'measureDistance', startX: 100, startY: 500, endX: 250, endY: 500,
    leaderStartX: 100, leaderStartY: 480, leaderEndX: 250, leaderEndY: 480,
    strokeColor: '#00aa00', lineWidth: 0, startHead: 'open', endHead: 'closed', headSize: 10,
    dimExtension: false, measureText: '150', dimShowUnit: false,
  },
};

/** Opslaan zoals saver.js: x ongewijzigd, y omgeklapt op een pagina van 792 hoog. */
async function opgeslagen(ann) {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  const context = doc.context;
  const annotDict = maatlijnAnnotatie({
    ann, context, convertX: (x) => x, convertY: (y) => 792 - y,
    opacity: ann.opacity !== undefined ? ann.opacity : 1, borderWidth: ann.lineWidth ?? 2,
  });
  return vastleggen(annotDict, context);
}

for (const [naam, ann] of Object.entries(GEVALLEN)) {
  test(`${naam}: opgeslagen zoals altijd`, async () => {
    assert.deepEqual(await opgeslagen(ann), VASTGELEGD[naam]);
  });
}

test('saver.js slaat een maat op met maatlijnAnnotatie', () => {
  const bron = readFileSync(new URL('../saver.js', import.meta.url), 'utf8');
  assert.ok(bron.includes('annotDict = maatlijnAnnotatie({'), 'de tak voor measureDistance');
});

// A dimension whose value text was dragged off the line (the label grip,
// textOffset): the /Rect, and with it the /AP BBox, holds the text where the
// /AP draws it. It held only the room above the line, so other viewers cut
// the moved text off (a length of another program, its text dragged 70 pt
// down on the tablet: the text at y 259.8, the /Rect from y 300.8).
for (const [naam, extra] of Object.entries({
  'dragged 70 pt below the line': { textOffsetX: 0, textOffsetY: 70 },
  'dragged 90 pt above and to the right': { textOffsetX: 120, textOffsetY: -90 },
  'dragged along a slanted line': { startX: 150, startY: 470, endX: 400, endY: 300, textOffsetX: -60, textOffsetY: 80 },
})) {
  test(`a dimension with its text ${naam}: the /Rect and /AP BBox hold the text`, async () => {
    const ann = {
      type: 'measureDistance', startX: 150, startY: 470, endX: 450, endY: 470,
      strokeColor: '#ff0000', lineWidth: 1, measureText: '33.3 ft', author: 'Reviewer', ...extra,
    };
    const regels = await opgeslagen(ann);
    const getallen = (r) => r.replace(/[^\d.\s-]/g, ' ').trim().split(/\s+/).map(Number);
    const rect = getallen(regels.find((r) => r.startsWith('/Rect ')));
    const bbox = getallen(regels.find((r) => r.startsWith('AP/BBox ')));
    assert.deepEqual(bbox, rect, 'the BBox is the Rect');
    const tm = getallen(regels.find((r) => / Tm$/.test(r)).slice(3));
    const [a, b, c, d, x, y] = tm;
    const fs = 11, tw = '33.3 ft'.length * fs * 0.55;
    // The text's box in PDF space: along (a, b) by its width, across (c, d) from the descender to its size.
    for (const t of [0, tw]) {
      for (const u of [-fs * 0.21, fs]) {
        const px = x + a * t + c * u, py = y + b * t + d * u;
        assert.ok(px >= rect[0] && px <= rect[2] && py >= rect[1] && py <= rect[3],
          `text corner (${px.toFixed(1)}, ${py.toFixed(1)}) inside the Rect ${rect.map((v) => v.toFixed(1)).join(' ')}`);
      }
    }
    // The line itself stays where it is (/L) and inside too.
    const l = getallen(regels.find((r) => r.startsWith('/L ')));
    assert.deepEqual(l, [ann.startX, 792 - ann.startY, ann.endX, 792 - ann.endY]);
  });
}
