// The app's own derived /Measure on a UserUnit sheet that a save by range
// does not rewrite (the sheet was not read in this session).
//
// Up to v.53 the derived /Measure of a measurement (ext-natief.js
// measureVoorMeting, marked /OPS_RevuMeasure) gave /X per model point; on a
// sheet with /UserUnit u another reader turning /L into a length got the
// value divided by u (an area by u^2). A sheet that is read and saved again
// is rewritten from the model with /X per PDF unit. A sheet of a large set
// that was never read keeps its markups as the file has them, so its old
// factor stayed. This corrects that factor, and only that, where it is
// certain to be the app's own old one:
// - the sheet's /UserUnit is a number other than 1, and it was not read;
// - the markup is one of the app's measurements (/OPS_Subtype distance,
//   area or perimeter) with its value (/OPS_MeasureValue) and its exact
//   geometry (/OPS_ExactV1), no cut-outs (an area with /OPS_Holes is left);
// - the geometry in the PDF (/L, /Vertices) is that exact geometry, to the
//   rounding of a page-space round trip (exact-values.js): a markup another
//   program moved or reshaped is left alone;
// - its /Measure is the app's derived one (/OPS_RevuMeasure, /RL, one /X
//   number format) whose /X /C and /R are, number for number and character
//   for character, what the old writer made from that value and geometry.
// Then /X /C and /R become what measureVoorMeting writes for the sheet's
// UserUnit; nothing else changes. A /Measure without the marker (another
// program's, or the app's own scale) is never touched. Everything read is
// in the save's small document (page dictionaries and markups): no read of
// the file, no page content.

import { PDFDict, PDFArray, PDFName, PDFNumber, PDFString, PDFHexString } from 'pdf-lib';
import { schaalVanMeting } from './ext-natief.js';
import { readExactValues, EXACT_VALUES_KEY } from '../exact-values.js';

const N = (s) => PDFName.of(s);
const KINDS = new Set(['measureDistance', 'measureArea', 'measurePerimeter']);
// As exact-values.js applies the kept values.
const TOLERANCE = 1e-6;
const close = (read, kept) => Number.isFinite(read) && Number.isFinite(kept)
  && Math.abs(read - kept) <= TOLERANCE * Math.max(1, Math.abs(kept));
// As measureVoorMeting rounds.
const rond = (x) => Math.round(x * 1e9) / 1e9;

const text = (v) => (v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : null);
const number = (v) => (v instanceof PDFNumber ? v.asNumber() : null);
const numbers = (arr) => (arr instanceof PDFArray ? arr.asArray().map(number) : null);

/**
 * The model of a measurement markup as far as its factor needs it, from
 * its kept values, when the PDF geometry is that geometry; else null.
 * `toModel(x, y)`: a page-space point in model points.
 */
function measurementOf(dict, kind, toModel) {
  const value = number(dict.get(N('OPS_MeasureValue')));
  const kept = readExactValues(dict.get(N(EXACT_VALUES_KEY)));
  if (!(value > 0) || !kept) return null;
  if (kind === 'measureDistance') {
    const l = numbers(dict.lookup(N('L')));
    const k = [kept.startX, kept.startY, kept.endX, kept.endY];
    if (!l || l.length !== 4 || l.some((x) => x === null) || k.some((x) => typeof x !== 'number')) return null;
    // As the loader reads a dimension (maatlijn-uit-bestand.js): with a
    // non-zero /LL, /L holds the base points (leaderStart/End) and the
    // dimension line (start/end) is /L moved by /LL across it.
    const ll = number(dict.get(N('LL')));
    const ends = [];
    if (ll) {
      const base = [kept.leaderStartX, kept.leaderStartY, kept.leaderEndX, kept.leaderEndY];
      if (base.some((x) => typeof x !== 'number')) return null;
      const angle = Math.atan2(l[3] - l[1], l[2] - l[0]);
      const px = -Math.sin(angle) * ll; const py = Math.cos(angle) * ll;
      ends.push([l, base], [[l[0] + px, l[1] + py, l[2] + px, l[3] + py], k]);
    } else ends.push([l, k]);
    for (const [pdf, want] of ends) {
      const a = toModel(pdf[0], pdf[1]); const b = toModel(pdf[2], pdf[3]);
      if (![a.x, a.y, b.x, b.y].every((x, i) => close(x, want[i]))) return null;
    }
    return { type: kind, measureValue: value, startX: k[0], startY: k[1], endX: k[2], endY: k[3] };
  }
  if (dict.get(N('OPS_Holes'))) return null;
  const v = numbers(dict.lookup(N('Vertices')));
  const pts = kept.points;
  if (!v || v.some((x) => x === null) || !Array.isArray(pts) || v.length !== pts.length * 2) return null;
  for (let i = 0; i < pts.length; i++) {
    const p = toModel(v[2 * i], v[2 * i + 1]);
    if (!Array.isArray(pts[i]) || !close(p.x, pts[i][0]) || !close(p.y, pts[i][1])) return null;
  }
  return { type: kind, measureValue: value, points: pts.map(([x, y]) => ({ x, y })) };
}

/**
 * Corrects the app's own old derived /Measure on the UserUnit sheets of
 * `pdfDoc` that `isRead(pageNumber)` says were not read (see the top of
 * this file). Changes the markup dictionaries in place (the save appends
 * them). Returns { sheets, markups, corrected, left, ms }: UserUnit sheets
 * looked at, markups looked at, factors corrected, the app's derived
 * factors left as they were (with why, per reason).
 */
export function correctDerivedMeasures(pdfDoc, { isRead = () => false } = {}) {
  const t0 = performance.now();
  const out = { sheets: 0, markups: 0, corrected: 0, left: {} };
  const leave = (why) => { out.left[why] = (out.left[why] || 0) + 1; };
  const context = pdfDoc.context;
  const pages = pdfDoc.getPages();
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const u = number(page.node.get(N('UserUnit')));
    if (u === null || !(u > 0) || u === 1 || isRead(i + 1)) continue;
    const annots = page.node.lookup(N('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    out.sheets += 1;
    const crop = page.getCropBox();
    const top = crop.y + crop.height;
    // A page-space point in model points, as the loader reads one (the
    // inverse of the saver's convertX / convertY).
    const toModel = (x, y) => ({ x: (x - crop.x) * u, y: (top - y) * u });
    for (const ref of annots.asArray()) {
      const dict = context.lookup(ref);
      if (!(dict instanceof PDFDict)) continue;
      const kind = text(dict.get(N('OPS_Subtype')));
      if (!KINDS.has(kind)) continue;
      const measure = dict.lookup(N('Measure'));
      if (!(measure instanceof PDFDict) || measure.get(N('OPS_RevuMeasure')) === undefined) continue;
      out.markups += 1;
      const x = measure.lookup(N('X'));
      const x0 = x instanceof PDFArray && x.size() === 1 ? x.lookup(0) : null;
      const c = x0 instanceof PDFDict ? number(x0.get(N('C'))) : null;
      const unit = x0 instanceof PDFDict ? text(x0.get(N('U'))) : null;
      const label = text(measure.get(N('R')));
      if (measure.get(N('Subtype')) !== N('RL') || c === null || unit === null || label === null) { leave('form'); continue; }
      const model = measurementOf(dict, kind, toModel);
      if (!model) { leave('geometry'); continue; }
      const f = schaalVanMeting(model);
      if (!(f > 0)) { leave('geometry'); continue; }
      const now = rond(f * u);
      if (c === now && label === `1 pt = ${now} ${unit}`) { leave('right'); continue; }
      const old = rond(f);
      if (c !== old || label !== `1 pt = ${old} ${unit}`) { leave('other'); continue; }
      x0.set(N('C'), PDFNumber.of(now));
      measure.set(N('R'), PDFString.of(`1 pt = ${now} ${unit}`));
      out.corrected += 1;
    }
  }
  out.ms = performance.now() - t0;
  return out;
}
