// A generic electrical starter symbol set for counting on plans: receptacles,
// switches, light fixtures, power distribution, low voltage, fire alarm and
// a few common devices. Drawn new for this editor in its own plain style:
// a 24-unit design square, the symbol's colour for lines and marks, white
// fill, Helvetica for letters. They register as count symbols
// (count-symbols.js), so a placed symbol is a count in its category, and the
// saved PDF carries the same vector drawing. The Tool Chest shows them as
// built-in sets of count tools, one set per group (installStarterToolSets).

import { registerCountSymbol, getCountSymbol } from './count-symbols.js';

const WHITE = '#ffffff';
const LW = 1.8;

function design(ctx, box, paint) {
  const s = Math.min(box.width, box.height);
  ctx.save();
  ctx.translate(box.width / 2, box.height / 2);
  ctx.scale(s / 24, s / 24);
  ctx.lineJoin = 'miter';
  ctx.lineCap = 'butt';
  ctx.setLineDash([]);
  ctx.lineWidth = LW;
  paint(box.color || '#e11d48');
  ctx.restore();
}

// Small drawing vocabulary (all within the PDF recorder's subset).
const ink = (ctx, col, w = LW) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke(); };
const paper = (ctx) => { ctx.fillStyle = WHITE; ctx.fill(); };
const solid = (ctx, col) => { ctx.fillStyle = col; ctx.fill(); };
function circle(ctx, x, y, r) { ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.closePath(); }
function box(ctx, x, y, w, h) { ctx.beginPath(); ctx.rect(x, y, w, h); }
function poly(ctx, pts, close = true) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  if (close) ctx.closePath();
}
function lines(ctx, segs, col, w = LW) {
  ctx.beginPath();
  for (const [x1, y1, x2, y2] of segs) { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); }
  ink(ctx, col, w);
}
function label(ctx, text, x, y, size, col) {
  ctx.fillStyle = col;
  ctx.font = `bold ${size}px Helvetica, Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(text, x, y + size * 0.36);
}
// A circle with letters: the plain device-with-letters form.
const lettered = (text, size = 10, r = 9.5) => (ctx, col) => {
  circle(ctx, 0, 0, r); paper(ctx); ink(ctx, col);
  label(ctx, text, 0, 0, size, col);
};
// A square with letters (fire alarm and control devices).
const squareLettered = (text, size = 9, half = 9) => (ctx, col) => {
  box(ctx, -half, -half, half * 2, half * 2); paper(ctx); ink(ctx, col);
  label(ctx, text, 0, 0, size, col);
};
const duplex = (ctx, col, r = 6.5) => {
  circle(ctx, 0, 0, r); paper(ctx); ink(ctx, col);
  lines(ctx, [[-10.5, -2.3, 10.5, -2.3], [-10.5, 2.3, 10.5, 2.3]], col);
};

/**
 * The set: [{ group, id, en, nl, paint(ctx, col) }]. Ids are stable (saved
 * PDFs name them in /OPS_SymbolId).
 */
export const STARTER_SYMBOLS = Object.freeze([
  // Receptacles
  { group: 'receptacles', id: 'elec.rec.duplex', en: 'Duplex receptacle', nl: 'Dubbele wandcontactdoos', paint: (ctx, col) => duplex(ctx, col) },
  { group: 'receptacles', id: 'elec.rec.gfci', en: 'GFCI receptacle', nl: 'Wandcontactdoos met aardlek', paint: (ctx, col) => {
    duplex(ctx, col, 6); label(ctx, 'GFCI', 0, -9.2, 5.2, col);
  } },
  { group: 'receptacles', id: 'elec.rec.quad', en: 'Quad receptacle', nl: 'Viervoudige wandcontactdoos', paint: (ctx, col) => {
    circle(ctx, 0, 0, 7); paper(ctx); ink(ctx, col);
    lines(ctx, [[-10.5, -2.3, 10.5, -2.3], [-10.5, 2.3, 10.5, 2.3], [-2.3, -10.5, -2.3, 10.5], [2.3, -10.5, 2.3, 10.5]], col);
  } },
  { group: 'receptacles', id: 'elec.rec.240', en: '240 V receptacle', nl: 'Wandcontactdoos 240 V', paint: (ctx, col) => {
    circle(ctx, 0, 0, 9.5); paper(ctx); ink(ctx, col);
    poly(ctx, [[0, -6.5], [5.6, 3.2], [-5.6, 3.2]]); solid(ctx, col);
    label(ctx, '240', 0, 8.7, 4.4, col);
  } },
  { group: 'receptacles', id: 'elec.rec.floor', en: 'Floor receptacle', nl: 'Vloercontactdoos', paint: (ctx, col) => {
    box(ctx, -10, -10, 20, 20); paper(ctx); ink(ctx, col);
    duplex(ctx, col, 5.5);
  } },
  { group: 'receptacles', id: 'elec.rec.special', en: 'Special purpose outlet', nl: 'Bijzonder aansluitpunt', paint: (ctx, col) => {
    circle(ctx, 0, 0, 8.5); paper(ctx); ink(ctx, col);
    circle(ctx, 0, 0, 3.2); solid(ctx, col);
  } },
  // Switches
  { group: 'switches', id: 'elec.sw.single', en: 'Single-pole switch', nl: 'Enkelpolige schakelaar', paint: (ctx, col) => label(ctx, 'S', 0, 0.5, 17, col) },
  { group: 'switches', id: 'elec.sw.3way', en: '3-way switch', nl: 'Wisselschakelaar', paint: (ctx, col) => {
    label(ctx, 'S', -2.5, 0, 16, col); label(ctx, '3', 6.5, 5, 8.5, col);
  } },
  { group: 'switches', id: 'elec.sw.4way', en: '4-way switch', nl: 'Kruisschakelaar', paint: (ctx, col) => {
    label(ctx, 'S', -2.5, 0, 16, col); label(ctx, '4', 6.5, 5, 8.5, col);
  } },
  { group: 'switches', id: 'elec.sw.dimmer', en: 'Dimmer switch', nl: 'Dimmer', paint: (ctx, col) => {
    label(ctx, 'S', -2.5, 0, 16, col); label(ctx, 'D', 6.8, 5, 8.5, col);
  } },
  { group: 'switches', id: 'elec.sw.occupancy', en: 'Occupancy sensor', nl: 'Aanwezigheidsdetector', paint: (ctx, col) => {
    circle(ctx, 0, 0, 9.5); paper(ctx); ink(ctx, col);
    label(ctx, 'OS', 0, 0, 8.5, col);
    lines(ctx, [[-6.7, -6.7, -9.5, -9.5], [6.7, -6.7, 9.5, -9.5]], col, 1.2);
  } },
  // Lighting
  { group: 'lighting', id: 'elec.lt.2x4', en: '2x4 troffer', nl: 'Inbouwarmatuur 2x4', paint: (ctx, col) => {
    box(ctx, -11, -5.5, 22, 11); paper(ctx); ink(ctx, col);
    lines(ctx, [[-11, 5.5, 11, -5.5]], col, 1.3);
  } },
  { group: 'lighting', id: 'elec.lt.2x2', en: '2x2 troffer', nl: 'Inbouwarmatuur 2x2', paint: (ctx, col) => {
    box(ctx, -8, -8, 16, 16); paper(ctx); ink(ctx, col);
    lines(ctx, [[-8, 8, 8, -8]], col, 1.3);
  } },
  { group: 'lighting', id: 'elec.lt.downlight', en: 'Downlight', nl: 'Downlight', paint: (ctx, col) => {
    circle(ctx, 0, 0, 7.5); paper(ctx); ink(ctx, col);
    circle(ctx, 0, 0, 3); solid(ctx, col);
  } },
  { group: 'lighting', id: 'elec.lt.strip', en: 'Strip light', nl: 'Lijnverlichting', paint: (ctx, col) => {
    box(ctx, -11.5, -2.8, 23, 5.6); paper(ctx); ink(ctx, col);
    lines(ctx, [[-11.5, 0, 11.5, 0]], col, 1);
  } },
  { group: 'lighting', id: 'elec.lt.wallpack', en: 'Wall pack', nl: 'Gevelarmatuur', paint: (ctx, col) => {
    ctx.beginPath(); ctx.moveTo(-9, 2); ctx.arc(0, 2, 9, Math.PI, 0, true); ctx.closePath(); solid(ctx, col);
    lines(ctx, [[-11.5, 2, 11.5, 2]], col, 2.2);
  } },
  { group: 'lighting', id: 'elec.lt.sconce', en: 'Wall sconce', nl: 'Wandlamp', paint: (ctx, col) => {
    ctx.beginPath(); ctx.moveTo(-8, 2); ctx.arc(0, 2, 8, Math.PI, 0, true); ctx.closePath(); paper(ctx); ink(ctx, col);
    lines(ctx, [[-11.5, 2, 11.5, 2]], col, 2.2);
  } },
  { group: 'lighting', id: 'elec.lt.exit', en: 'Exit sign', nl: 'Vluchtwegaanduiding', paint: (ctx, col) => {
    box(ctx, -11, -6, 22, 12); paper(ctx); ink(ctx, col);
    label(ctx, 'EXIT', 0, 0, 6.6, col);
  } },
  { group: 'lighting', id: 'elec.lt.emergency', en: 'Emergency light', nl: 'Noodverlichting', paint: (ctx, col) => {
    box(ctx, -10, -3, 20, 9); paper(ctx); ink(ctx, col);
    circle(ctx, -5, -5, 3.3); paper(ctx); ink(ctx, col, 1.4);
    circle(ctx, 5, -5, 3.3); paper(ctx); ink(ctx, col, 1.4);
    label(ctx, 'EM', 0, 2, 5.5, col);
  } },
  { group: 'lighting', id: 'elec.lt.pole', en: 'Site pole light', nl: 'Mastarmatuur', paint: (ctx, col) => {
    circle(ctx, 0, 0, 4.5); solid(ctx, col);
    lines(ctx, [[0, 0, 0, -10.5], [-5, -10.5, 5, -10.5]], col, 1.8);
    box(ctx, -3, 6.5, 6, 3); solid(ctx, col);
  } },
  // Power and distribution
  { group: 'power', id: 'elec.pw.panel', en: 'Panelboard', nl: 'Verdeelinrichting', paint: (ctx, col) => {
    box(ctx, -11, -5, 22, 10); paper(ctx); ink(ctx, col);
    poly(ctx, [[-11, 5], [11, -5], [11, 5]]); solid(ctx, col);
  } },
  { group: 'power', id: 'elec.pw.transformer', en: 'Transformer', nl: 'Transformator', paint: (ctx, col) => {
    circle(ctx, -3.8, 0, 6.5); paper(ctx); ink(ctx, col);
    circle(ctx, 3.8, 0, 6.5); ink(ctx, col);
  } },
  { group: 'power', id: 'elec.pw.disconnect', en: 'Disconnect switch', nl: 'Werkschakelaar', paint: (ctx, col) => {
    box(ctx, -9, -9, 18, 18); paper(ctx); ink(ctx, col);
    lines(ctx, [[-5, 5, 5, -5]], col, 2);
    circle(ctx, -5, 5, 1.6); solid(ctx, col);
  } },
  { group: 'power', id: 'elec.pw.jbox', en: 'Junction box', nl: 'Lasdoos', paint: lettered('J', 12, 8.5) },
  { group: 'power', id: 'elec.pw.motor', en: 'Motor', nl: 'Motor', paint: lettered('M', 11, 9) },
  { group: 'power', id: 'elec.pw.ground', en: 'Ground', nl: 'Aarding', paint: (ctx, col) => {
    lines(ctx, [[0, -10, 0, -1], [-9, -1, 9, -1], [-6, 3.5, 6, 3.5], [-3, 8, 3, 8]], col, 2);
  } },
  { group: 'power', id: 'elec.pw.ev', en: 'EV charger', nl: 'Laadpunt', paint: squareLettered('EV', 9) },
  { group: 'power', id: 'elec.pw.meter', en: 'Meter', nl: 'Meter', paint: (ctx, col) => {
    circle(ctx, 0, 0, 9.5); paper(ctx); ink(ctx, col);
    label(ctx, 'kWh', 0, 0, 6.2, col);
  } },
  // Low voltage
  { group: 'lowVoltage', id: 'elec.lv.data', en: 'Data outlet', nl: 'Data-aansluiting', paint: (ctx, col) => {
    poly(ctx, [[0, -9.5], [9.5, 7], [-9.5, 7]]); paper(ctx); ink(ctx, col);
  } },
  { group: 'lowVoltage', id: 'elec.lv.phone', en: 'Telephone outlet', nl: 'Telefoonaansluiting', paint: (ctx, col) => {
    poly(ctx, [[0, -9.5], [9.5, 7], [-9.5, 7]]); solid(ctx, col);
  } },
  { group: 'lowVoltage', id: 'elec.lv.dataPhone', en: 'Data/telephone outlet', nl: 'Data-/telefoonaansluiting', paint: (ctx, col) => {
    poly(ctx, [[0, -9.5], [0, 7], [-9.5, 7]]); solid(ctx, col);
    poly(ctx, [[0, -9.5], [9.5, 7], [-9.5, 7]]); ink(ctx, col);
  } },
  { group: 'lowVoltage', id: 'elec.lv.wap', en: 'Wireless access point', nl: 'Draadloos toegangspunt', paint: (ctx, col) => {
    circle(ctx, 0, 0, 10); paper(ctx); ink(ctx, col);
    circle(ctx, 0, 4.5, 1.6); solid(ctx, col);
    ctx.beginPath(); ctx.arc(0, 4.5, 4.5, Math.PI * 1.25, Math.PI * 1.75); ink(ctx, col, 1.4);
    ctx.beginPath(); ctx.arc(0, 4.5, 7.5, Math.PI * 1.25, Math.PI * 1.75); ink(ctx, col, 1.4);
  } },
  { group: 'lowVoltage', id: 'elec.lv.tv', en: 'TV outlet', nl: 'Antenne-aansluiting', paint: (ctx, col) => {
    poly(ctx, [[0, -9.5], [9.5, 7], [-9.5, 7]]); paper(ctx); ink(ctx, col);
    label(ctx, 'TV', 0, 2.5, 5.6, col);
  } },
  { group: 'lowVoltage', id: 'elec.lv.camera', en: 'Security camera', nl: 'Camera', paint: (ctx, col) => {
    box(ctx, -9, -4, 13, 8); paper(ctx); ink(ctx, col);
    poly(ctx, [[4, -1.5], [10, -4.5], [10, 4.5], [4, 1.5]]); solid(ctx, col);
  } },
  // Fire alarm
  { group: 'fireAlarm', id: 'elec.fa.pull', en: 'Pull station', nl: 'Handbrandmelder', paint: squareLettered('F', 12) },
  { group: 'fireAlarm', id: 'elec.fa.hornStrobe', en: 'Horn/strobe', nl: 'Flitser met sirene', paint: (ctx, col) => {
    box(ctx, -10, -8, 20, 16); paper(ctx); ink(ctx, col);
    poly(ctx, [[-10, -8], [10, -8], [-10, 8]]); solid(ctx, col);
    label(ctx, 'HS', 3, 3, 6.4, col);
  } },
  { group: 'fireAlarm', id: 'elec.fa.strobe', en: 'Strobe', nl: 'Flitser', paint: (ctx, col) => {
    box(ctx, -10, -8, 20, 16); paper(ctx); ink(ctx, col);
    poly(ctx, [[-10, -8], [10, -8], [-10, 8]]); solid(ctx, col);
    label(ctx, 'S', 4, 3, 7.5, col);
  } },
  { group: 'fireAlarm', id: 'elec.fa.smoke', en: 'Smoke detector', nl: 'Rookmelder', paint: lettered('SD', 8.5) },
  { group: 'fireAlarm', id: 'elec.fa.heat', en: 'Heat detector', nl: 'Warmtemelder', paint: lettered('HD', 8.5) },
  { group: 'fireAlarm', id: 'elec.fa.co', en: 'CO detector', nl: 'CO-melder', paint: lettered('CO', 8.5) },
  { group: 'fireAlarm', id: 'elec.fa.duct', en: 'Duct detector', nl: 'Kanaalrookmelder', paint: squareLettered('DD', 8.5) },
  { group: 'fireAlarm', id: 'elec.fa.panel', en: 'Fire alarm control panel', nl: 'Brandmeldcentrale', paint: (ctx, col) => {
    box(ctx, -11.5, -6, 23, 12); paper(ctx); ink(ctx, col, 2.2);
    label(ctx, 'FACP', 0, 0, 5.6, col);
  } },
  // Controls and devices
  { group: 'devices', id: 'elec.dv.thermostat', en: 'Thermostat', nl: 'Thermostaat', paint: lettered('T', 12, 8.5) },
  { group: 'devices', id: 'elec.dv.fan', en: 'Ceiling fan', nl: 'Plafondventilator', paint: (ctx, col) => {
    circle(ctx, 0, 0, 3); solid(ctx, col);
    for (let k = 0; k < 3; k++) {
      ctx.save(); ctx.rotate((k * 2 * Math.PI) / 3);
      ctx.beginPath(); ctx.ellipse(0, -7, 2.6, 5, 0, 0, Math.PI * 2); ctx.closePath(); paper(ctx); ink(ctx, col, 1.4);
      ctx.restore();
    }
  } },
  { group: 'devices', id: 'elec.dv.pushbutton', en: 'Push button', nl: 'Drukknop', paint: (ctx, col) => {
    circle(ctx, 0, 0, 6.5); paper(ctx); ink(ctx, col);
    circle(ctx, 0, 0, 2.4); solid(ctx, col);
  } },
  { group: 'devices', id: 'elec.dv.photocell', en: 'Photocell', nl: 'Schemerschakelaar', paint: (ctx, col) => {
    circle(ctx, 0, 0, 9); paper(ctx); ink(ctx, col);
    label(ctx, 'PC', 0, 0, 8, col);
  } },
  { group: 'devices', id: 'elec.dv.timeclock', en: 'Time clock', nl: 'Schakelklok', paint: (ctx, col) => {
    box(ctx, -9, -9, 18, 18); paper(ctx); ink(ctx, col);
    circle(ctx, 0, 0, 5.5); ink(ctx, col, 1.3);
    lines(ctx, [[0, 0, 0, -4], [0, 0, 3, 1.5]], col, 1.3);
  } },
]);

export const STARTER_GROUPS = Object.freeze(['receptacles', 'switches', 'lighting', 'power', 'lowVoltage', 'fireAlarm', 'devices']);

// Whether a symbol writes letters (a stub context counts fillText calls).
function paintsText(paint) {
  let text = 0;
  let paths = 0;
  const stub = new Proxy({}, {
    get: (_t, key) => (key === 'fillText' ? () => { text += 1; }
      : key === 'stroke' || key === 'fill' ? () => { paths += 1; } : () => {}),
    set: () => true,
  });
  try { paint(stub, '#000000'); } catch { /* counted so far */ }
  return { hasText: text > 0, textOnly: text > 0 && paths === 0 };
}

let registered = false;

/** Registers the set as count symbols (once). */
export function registerStarterSymbols() {
  if (registered) return STARTER_SYMBOLS.length;
  registered = true;
  for (const s of STARTER_SYMBOLS) {
    registerCountSymbol({ id: s.id, label: s.nl, labelEn: s.en, group: s.group, starter: true, ...paintsText(s.paint),
      draw: (ctx, b) => design(ctx, b, (col) => s.paint(ctx, col)) });
  }
  return STARTER_SYMBOLS.length;
}

/** Default colour per group, so a takeoff shows trades apart at a glance. */
export const GROUP_COLORS = Object.freeze({
  receptacles: '#2563eb', switches: '#7c3aed', lighting: '#d97706', power: '#dc2626',
  lowVoltage: '#0891b2', fireAlarm: '#be123c', devices: '#4d7c0f',
});

/**
 * Tool Chest sets for the starter symbols: one set per group, each tool a
 * count tool whose category is the symbol's name. `groupName(group)` and
 * `symbolName(symbol)` give the translated names.
 */
export function starterToolSets({ groupName = (g) => g, symbolName = (s) => s.en, prefix = 'Electrical' } = {}) {
  registerStarterSymbols();
  return STARTER_GROUPS.map((group) => ({
    name: `${prefix}: ${groupName(group)}`,
    tools: STARTER_SYMBOLS.filter((s) => s.group === group && getCountSymbol(s.id)).map((s) => ({
      tool: 'count', name: symbolName(s), subject: symbolName(s),
      style: { markerStyle: 'symbol', symbolId: s.id, symbolSize: 22, showNumber: false,
        countCategory: symbolName(s), color: GROUP_COLORS[group], strokeColor: GROUP_COLORS[group] },
    })),
  }));
}
