import { batch } from 'solid-js';
import { $RAW } from 'solid-js/store';
import { state, getActiveDocument } from '../core/state.js';
import { openDialog } from '../solid/stores/dialogStore.js';
import { redrawAnnotations, redrawContinuous } from './rendering.js';
import { getScaleFromRegion, getScaleFromRegionIn } from './scale-region.js';
import { schaalBronnen, schaalBronnenInDoorloop, metSchaalBronnen } from './schaal-bronnen.js';
import { geldigeDocumentSchaal, geldigeSchaal, paginaSchaal, paginaOfDocumentSchaal, paginaGewist, schaalMetBronUitBronnen, schaalOpPuntUitBronnen, verzamelSchaalBronnen } from './schaal-op-punt.js';
import { SCALE_SOURCE, scaleSourceWord } from './scale-source.js';
import { paginasVoorSchaal, metPaginaSchaal, migreerLegacySchaal, leesLegacySchaal, legacySchaalSleutel } from './pagina-schaal.js';
import { cloneAnnotation } from './factory.js';
import { DISPLAY_UNITS, supportsDisplayUnit, displayDenominator, displayText, formatLengthWithPrecision, implicitPrecision, otherSystemText, roundingStepIn, roundToPreferenceStep } from './measure-precision.js';
import { contactReason, engineTotal, measuredRegion, measuredRegionOf, nettoVlakOppervlak, outlineKey, outlineSlack, vlakRegion } from './vlak-ringen.js';
import { bindValueChange, currentValue, flagValueChange, valueChangeOf } from './value-change.js';
import { APPROXIMATE_MARK, earlierReading, isAreaShape, markAreaChecked, suspectReading, unsettledOutline } from './area-rule.js';
import { computeMeasureExtras, dimensionPrefix, hasMeasureExtras, MEASURE_EXTRA_OUTPUTS } from './measure-extras.js';
import { scaleWithCheck } from './calibration-record.js';
import { CROSSING_TYPES, centroidOf, choiceFor, crossingScale, hasAmbiguousMark, markAmbiguous, measurementSamplePoints, pointsPerMetre, scaleNoteText, stripAmbiguousMark } from './scale-crossing.js';
import { herrekenExtMaat, refreshFileMeasurementText } from './ext-measure.js';
import {
  recordBulkModify,
  recordModify,
  recordPageScales,
  beginUndoTransaction,
  endUndoTransaction,
} from '../core/undo-manager.js';
import { sheetUnitSystem } from './sheet-units.js';

// Share scale sources only during one synchronous pass over a drawing.
export { metSchaalBronnen as withScaleSources };

// Scale calibration: pixels per unit
// Priority: scaleRegion (innermost containing point) → viewport annotation →
//          scaleBar on the page → PDF viewport (/VP + /Measure in the file
//          itself, #400) → page scale (doc.pageScales, else a full-page /VP)
//          → per-document scale (legacy localStorage / MCP) → scaleBar
//          elsewhere → legacy global → uncalibrated PDF page points
// The point-bound part of that order lives in schaal-op-punt.js, shared
// with the light scale bridges (scale-bar.js getScaleForPoint).
// Which level answered is named to the user (scale-source.js).
export function getMeasureScale(pageNum, x, y) {
  return measureScaleWithSource(pageNum, x, y).scale;
}

/**
 * The level of the order that gives getMeasureScale(pageNum, x, y) its
 * scale, as a tag of scale-source.js ('scaleRegion', 'viewport',
 * 'scaleBar', 'pdfViewport', 'page', 'document', 'scaleBarElsewhere',
 * 'preference', 'none').
 */
export function getMeasureScaleSource(pageNum, x, y) {
  return measureScaleWithSource(pageNum, x, y).level;
}

// getMeasureScale with the level that answered beside the scale. The scale
// object is built exactly as before; the level is not put on it.
function measureScaleWithSource(pageNum, x, y) {
  // 1. Check scaleRegion (innermost) — highest priority when a point is given
  if (pageNum != null && x != null && y != null) {
    const regionScale = getScaleFromRegion(pageNum, x, y);
    if (regionScale) return { scale: { ...regionScale, calibrated: true }, level: SCALE_SOURCE.region };
    const active = getActiveDocument();
    const sb = active ? schaalMetBronUitBronnen(schaalBronnen(active), active, pageNum, x, y) : null;
    if (sb) return { scale: { ...sb.scale, calibrated: true }, level: sb.level };
  } else {
    // No point specified — check if any scaleBar exists (global fallback)
    const doc = getActiveDocument();
    if (doc?.annotations) {
      const scaleBars = schaalBronnen(doc).schaalbalken.filter(geldigeSchaal);
      if (scaleBars.length === 1) {
        return { scale: { pixelsPerUnit: scaleBars[0].pixelsPerUnit, unit: scaleBars[0].unit || 'mm', calibrated: true },
          level: scaleBars[0].page === (pageNum ?? doc.currentPage ?? 1) ? SCALE_SOURCE.bar : SCALE_SOURCE.barElsewhere };
      }
    }
  }
  // 2. Page scale of the current page (no point given), then the
  //    per-document scale
  const doc = getActiveDocument();
  if (pageNum == null || x == null || y == null) {
    const pageScale = paginaSchaal(doc, pageNum ?? doc?.currentPage ?? 1);
    if (pageScale) {
      return { scale: { pixelsPerUnit: pageScale.pixelsPerUnit, unit: pageScale.unit, calibrated: true,
        ...(pageScale.precision != null ? { precision: pageScale.precision } : {}) }, level: SCALE_SOURCE.page };
    }
  }
  // A page whose scale the user cleared stays uncalibrated: no document or
  // preference fallback (K-004).
  if (!paginaGewist(doc, pageNum ?? doc?.currentPage ?? 1)) {
    const docScale = geldigeDocumentSchaal(doc?.measureScale);
    if (docScale) {
      return { scale: { ...docScale, calibrated: true }, level: SCALE_SOURCE.document };
    }
  } else {
    return { scale: { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, level: SCALE_SOURCE.none };
  }
  // 3. Legacy global preference
  const ms = geldigeDocumentSchaal(state.preferences.measureScale);
  if (ms) {
    return { scale: { ...ms, calibrated: true }, level: SCALE_SOURCE.preference };
  }
  // One page-view unit is one PDF point at the displayed page scale. This is
  // useful geometry, but it is not an architectural drawing calibration.
  return { scale: { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, level: SCALE_SOURCE.none };
}

// getMeasureScale at a point of a given document: the active one goes through
// getMeasureScale; another tab (an engine result that arrives after the user
// switched tabs, a background load) is looked up in its own sources, in the
// same order, instead of in the active tab's.
export function getMeasureScaleIn(doc, pageNum, x, y) {
  return measureScaleWithSourceIn(doc, pageNum, x, y).scale;
}

/** getMeasureScaleSource at a point of a given document (see getMeasureScaleIn). */
export function getMeasureScaleSourceIn(doc, pageNum, x, y) {
  return measureScaleWithSourceIn(doc, pageNum, x, y).level;
}

function measureScaleWithSourceIn(doc, pageNum, x, y) {
  if (!doc || doc === getActiveDocument()) return measureScaleWithSource(pageNum, x, y);
  const regionScale = getScaleFromRegionIn(doc, pageNum, x, y);
  if (regionScale) return { scale: { ...regionScale, calibrated: true }, level: SCALE_SOURCE.region };
  const point = schaalMetBronUitBronnen(verzamelSchaalBronnen(doc), doc, pageNum, x, y);
  if (point) return { scale: { ...point.scale, calibrated: true }, level: point.level };
  if (paginaGewist(doc, pageNum)) return { scale: { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, level: SCALE_SOURCE.none };
  const ms = geldigeDocumentSchaal(state.preferences.measureScale);
  if (ms) return { scale: { ...ms, calibrated: true }, level: SCALE_SOURCE.preference };
  return { scale: { pixelsPerUnit: 1, unit: 'pt', calibrated: false }, level: SCALE_SOURCE.none };
}

// Snap an endpoint so that the distance from (fromX,fromY) to the result
// is rounded to the nearest N measured units (N from preferences).  Returns { x, y }.
// The scale is the one at the midpoint of the segment on `pageNum` (default:
// the current page) — the same source calculateDistance uses for the label,
// so a segment inside a PDF viewport or scale region snaps to round measured
// values instead of round paper points (#400).
export function snapDistanceTo10(fromX, fromY, toX, toY, pageNum) {
  const dx = toX - fromX, dy = toY - fromY;
  const pixelDist = Math.sqrt(dx * dx + dy * dy);
  if (pixelDist === 0) return { x: toX, y: toY };
  const step = state.preferences.measureCtrlSnap || 10;
  const page = pageNum ?? getActiveDocument()?.currentPage ?? 1;
  const ms = getMeasureScale(page, (fromX + toX) / 2, (fromY + toY) / 2);
  const measuredValue = pixelDist / ms.pixelsPerUnit;
  const snappedValue = Math.max(Math.round(measuredValue / step) * step, step);
  const ratio = (snappedValue * ms.pixelsPerUnit) / pixelDist;
  return { x: fromX + dx * ratio, y: fromY + dy * ratio };
}

// The display precision of the scale a measurement used (Set Scale), as a
// spread: absent when the scale has none, so default formatting stays.
function precisionOf(scale) {
  return scale?.precision != null ? { precision: scale.precision } : {};
}

// The scale of a measurement on `pageNum` from all its points
// (scale-crossing.js): the scale at the reference point when every point
// has the same one; with points under different scales, the scale the
// markup's `choice` names, else the reference point's scale marked
// ambiguous. Without a page the page-wide scale, as before.
// `doc` is the document the measurement is in (default the active one; a
// background tab is looked up in its own sources).
export function measurementScaleAt(pageNum, points, reference, choice = null, doc = getActiveDocument()) {
  return measurementScaleWithSource(pageNum, points, reference, choice, doc).resolved;
}

// measurementScaleAt with the level of the scale it settled on beside it.
function measurementScaleWithSource(pageNum, points, reference, choice, doc) {
  if (pageNum == null || !Array.isArray(points) || !points.length) {
    const page = measureScaleWithSource();
    return { resolved: { scale: page.scale, crossing: false, ambiguous: false, options: [], chosen: null }, level: page.level };
  }
  // The level of every scale object handed out below, by the object.
  const levels = new Map();
  const scaleAt = (x, y) => {
    const found = measureScaleWithSourceIn(doc, pageNum, x, y);
    levels.set(found.scale, found.level);
    return found.scale;
  };
  const resolve = () => {
    // A page without a scale that covers only part of it (a scale region,
    // a viewport): every point has the page's scale, one lookup does.
    if (!pageHasLocalScales(doc, pageNum)) {
      const at = reference || points[0];
      return { scale: scaleAt(at.x, at.y), crossing: false, ambiguous: false, options: [], chosen: null };
    }
    return crossingScale({ points, reference, choice, scaleAt });
  };
  // One collection of the scale sources for every point (not one per
  // point); inside a running pass (recalculateAllMeasurements) its own.
  const resolved = schaalBronnenInDoorloop(doc) ? resolve() : metSchaalBronnen(resolve);
  return { resolved, level: levels.get(resolved.scale) ?? SCALE_SOURCE.none };
}

/**
 * The level that gives a measurement its scale (a tag of scale-source.js):
 * 'markup' for a measurement with a scale of its own (a /Measure from the
 * file, a per-markup override), else the level of the scale
 * measurementScaleOf settles on: with points under different scales the
 * chosen one, else the reference point's. Null for a markup that is not a
 * distance, an area or a perimeter, or that has no points.
 */
export function measurementScaleSourceOf(ann, doc = getActiveDocument()) {
  if (!ann || !CROSSING_TYPES.includes(ann.type)) return null;
  if (ann.extMeasure || (ann.type === 'measureDistance' && Number(ann.measureScale) > 0)) return SCALE_SOURCE.markup;
  const { page, points, reference } = measurementSamplePoints(ann);
  if (!points.length) return null;
  return measurementScaleWithSource(page, points, reference, ann.measureScaleChoice, doc).level;
}

/** The word for measurementScaleSourceOf ("viewport", "bar", "legacy", …), '' for none. */
export function measurementScaleSourceWord(ann, t, doc = getActiveDocument()) {
  return scaleSourceWord(measurementScaleSourceOf(ann, doc), t);
}

export { SCALE_SOURCE, scaleSourceWord } from './scale-source.js';

// Whether a part of the page can have a scale of its own: a scale region,
// an app viewport or a PDF viewport smaller than the page.
function pageHasLocalScales(doc, pageNum) {
  if (!doc) return false;
  const bronnen = schaalBronnen(doc);
  if (bronnen.gebieden.get(pageNum)?.length || bronnen.viewports.get(pageNum)?.length) return true;
  const pdfViewports = doc.pdfViewports?.[pageNum];
  return Array.isArray(pdfViewports) && pdfViewports.some(v => v && v.paginaSchaal !== true);
}

/** The scale resolution of a measurement annotation (its vertices, its stored choice). */
export function measurementScaleOf(ann, doc = getActiveDocument()) {
  if (!ann || !CROSSING_TYPES.includes(ann.type)) return null;
  // A measurement with a scale of its own (an external editor's /Measure, a
  // per-markup override) is not read from the page's scales.
  if (ann.extMeasure || (ann.type === 'measureDistance' && Number(ann.measureScale) > 0)) return null;
  const { page, points, reference } = measurementSamplePoints(ann);
  if (!points.length) return null;
  return measurementScaleAt(page, points, reference, ann.measureScaleChoice, doc);
}

// What a measurement result carries about crossing scales: nothing when its
// points share one scale, so a plain result keeps its old shape.
function crossingOf(resolved) {
  if (!resolved.crossing) return {};
  return { crossing: true, ambiguous: resolved.ambiguous, scaleOptions: resolved.options.map(o => o.scale) };
}

// Calculate distance between two points
// Optionally pass pageNum to resolve the scale from both ends and the
// midpoint (scale regions, viewports, the page scale); `choice` is the
// markup's measureScaleChoice when its ends lie under different scales.
export function calculateDistance(x1, y1, x2, y2, pageNum, choice = null) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const pixelDist = Math.sqrt(dx * dx + dy * dy);
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const resolved = measurementScaleAt(pageNum, [{ x: x1, y: y1 }, { x: x2, y: y2 }], { x: midX, y: midY }, choice);
  const scale = resolved.scale;
  return {
    value: pixelDist / scale.pixelsPerUnit,
    unit: scale.unit,
    pixels: pixelDist,
    calibrated: scale.calibrated,
    ...precisionOf(scale),
    ...crossingOf(resolved),
  };
}

// Boogsegmenten: de zuivere rekenkant staat in arc-points.js, zodat ook
// headless modules (vlak-ringen.js) hem kunnen gebruiken. Hier opnieuw
// geexporteerd omdat de tekenlaag ze al via measurement.js haalt.
export { arcControlPoint, expandArcPoints } from './arc-points.js';

// Calculate area of a polygon, with the extra rings subtracted (holes) or
// added (separate parts). Welke ring wat is bepaalt vlak-ringen.js \u2014 dezelfde
// regel die het scherm, de hoeveelheden en de opgeslagen appearance volgen
// (GitHub #457). Boogsegmenten worden daarbij uitgeklapt tot rechte stukjes.
// Optionally pass pageNum to resolve the scale from every vertex (rings
// included) and the centroid; `choice` as in calculateDistance.
// `live: true` while the pointer is still moving: a heavy outline then
// answers at once with the sum of its rings, marked `approximate`; the
// committed shape is measured in full (vlak-ringen.js vlakRegion).
// `approximate` also marks a committed outline that could not be measured
// exactly, and `invalid` one with no area to give (formatMeasurement shows both).
export function calculateArea(points, holes, pageNum, choice = null, { live = false } = {}) {
  if (!points || points.length < 3) return { value: 0, unit: 'px\u00B2', pixels: 0 };

  const region = measuredRegion(points, holes, { live });
  const area = region.area;

  const { points: samples, reference } = measurementSamplePoints({ type: 'measureArea', points, holes });
  const resolved = measurementScaleAt(pageNum, samples, reference, choice);
  const scale = resolved.scale;
  const scaledArea = area / (scale.pixelsPerUnit * scale.pixelsPerUnit);
  return {
    value: scaledArea,
    unit: scale.unit + '\u00B2',
    pixels: area,
    calibrated: scale.calibrated,
    ...areaMarks(region),
    ...crossingOf(resolved),
  };
}

// How an area's number is to be read, for formatMeasurement.
function areaMarks(region) {
  if (region.invalid) return { invalid: true };
  return region.exact ? {} : { approximate: true };
}

/** The mark in front of an area that is only approximately measured (area-rule.js). */
export { APPROXIMATE_MARK };
/** The label of an area whose outline has no area to give. */
export const INVALID_AREA_TEXT = 'Outline not valid';

// Calculate perimeter of a polyline
// Optionally pass pageNum to resolve the scale from every vertex and the
// centroid; `choice` as in calculateDistance.
export function calculatePerimeter(points, pageNum, choice = null) {
  if (!points || points.length < 2) return { value: 0, unit: 'px', pixels: 0 };

  let totalPixels = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const dx = points[i + 1].x - points[i].x;
    const dy = points[i + 1].y - points[i].y;
    totalPixels += Math.sqrt(dx * dx + dy * dy);
  }

  const resolved = measurementScaleAt(pageNum, points, centroidOf(points), choice);
  const scale = resolved.scale;
  return {
    value: totalPixels / scale.pixelsPerUnit,
    unit: scale.unit,
    pixels: totalPixels,
    calibrated: scale.calibrated,
    ...precisionOf(scale),
    ...crossingOf(resolved),
  };
}

// Apply the measurement rounding preference: a step in millimetres,
// converted to the measurement's own unit (10 mm is 0.01 m or 0.0328 ft).
// Areas, volumes, angles and page points are not rounded by it.
function applyRounding(value, unit) {
  return roundToPreferenceStep(value, unit, state.preferences.measureRounding);
}

// Dimension-label formatter (maatlijnen): same as formatMeasurement, but in
// mm the unit suffix is OMITTED — NL drafting convention writes "436", not
// "436 mm" (mm is the implied drawing unit). Other units keep their suffix.
export function formatDimensionText(measurement) {
  const s = formatMeasurement(measurement?.ambiguous ? { ...measurement, ambiguous: false } : measurement);
  const shown = (measurement?.unit || 'mm') === 'mm' ? s.replace(/\s*mm$/, '') : s;
  return measurement?.ambiguous ? markAmbiguous(shown) : shown;
}

// Format measurement for display
// Default: mm → no decimals; m/cm → 1 decimal; ft/in → 2 decimals
// Distances in mm >= 1000 are automatically shown as meters
// Area measurements in mm² are automatically converted to m² for readability
// A measurement whose points lie under different scales, without a chosen
// one (scale-crossing.js), gets the ambiguity marker after its value.
export function formatMeasurement(measurement) {
  if (measurement?.invalid) return INVALID_AREA_TEXT;
  const text = formatMeasurementWithOther(measurement);
  const marked = measurement?.approximate ? `${APPROXIMATE_MARK}${text}` : text;
  return measurement?.ambiguous ? markAmbiguous(marked) : marked;
}

function formatMeasurementWithOther(measurement) {
  const base = formatMeasurementIn(measurement);
  if (measurement?.calibrated === false || !state.preferences?.measureDualUnits) return base;
  const other = otherSystemText(measurement.value, measurement.unit,
    measurement.displayUnit || state.preferences.measureDisplayUnit || 'auto', displayDenominator(measurement.precision));
  return other ? `${base} (${other})` : base;
}

// The reading in the chosen display unit, else the scale's own unit.
function formatMeasurementIn(measurement) {
  const display = measurement?.displayUnit || state.preferences?.measureDisplayUnit;
  if (measurement?.calibrated !== false && display && display !== 'auto') {
    const shown = displayText(measurement.value, measurement.unit, display, displayDenominator(measurement.precision));
    if (shown) return shown;
  }
  if (measurement?.calibrated === false) {
    const value = Number.isFinite(measurement.value) ? measurement.value : 0;
    return `Scale not set · ${Number(value.toFixed(2))} ${measurement.unit || 'pt'}`;
  }
  let val = applyRounding(measurement.value, measurement.unit);
  let unit = measurement.unit || 'mm';

  // Precision chosen in Set Scale (decimals, inch fractions, feet-inches)
  // for lengths, feet-inches for an imperial length without one; areas and
  // angles keep the defaults below.
  const withPrecision = formatLengthWithPrecision(val, unit, implicitPrecision(measurement.precision, unit));
  if (withPrecision != null) return withPrecision;

  // Keep mm as mm — common architectural/CAD convention. Whole numbers only
  // (no decimals) — millimeters are already the smallest practical unit.
  if (unit === 'mm') {
    return `${Math.round(val)} ${unit}`;
  }

  // Always convert mm² areas to m²
  if (unit === 'mm\u00B2') {
    val = val / 1000000;
    unit = 'm\u00B2';
  }
  // ... and mm³ volumes to m³
  if (unit === 'mm\u00B3') {
    val = val / 1e9;
    unit = 'm\u00B3';
  }

  // Recalculate suffix after unit conversion
  const suffix = unit === 'px' ? '' : ` ${unit}`;
  // A rounded length shows the decimals its step needs (10 mm in m: 2).
  const rounded = roundingStepIn(state.preferences.measureRounding, unit);
  if (rounded) return `${val.toFixed(rounded.decimals)}${suffix}`;
  // Default formatting per unit
  if (unit === 'm\u00B2') return `${val.toFixed(2)}${suffix}`;
  if (unit === 'm') return `${val.toFixed(2)}${suffix}`;
  if (unit === 'cm\u00B2') return `${val.toFixed(2)}${suffix}`;
  if (unit === 'cm') return `${val.toFixed(1)}${suffix}`;
  if (unit === 'ft\u00B2' || unit === 'in\u00B2') return `${val.toFixed(2)}${suffix}`;
  // Volumes in cubic feet with cubic yards beside them (concrete, fill).
  if (unit === 'ft\u00B3') return `${val.toFixed(2)}${suffix} (${(val / 27).toFixed(2)} yd\u00B3)`;
  if (unit === 'ft' || unit === 'in') return `${val.toFixed(2)}${suffix}`;
  if (unit === '°') return `${val.toFixed(1)}${suffix}`;
  if (val < 0.01) return `0${suffix}`;
  if (val < 1) return `${val.toFixed(2)}${suffix}`;
  return `${val.toFixed(2)}${suffix}`;
}

// One scale dialog (Set Scale, SetScaleDialog.jsx) serves every entry point:
// the ribbon and status bar, the Calibrate pick, a measurement line's
// context menu and the scale bar tool.
//
// Its Calibrate button closes it while the two-point pick runs; the draft
// (pages, units, precision) waits here and comes back when the pick
// completes. A cancelled pick drops it (the pick tool's onDeactivate).
let setScaleDraft = null;

export function rememberSetScaleDraft(draft) {
  setScaleDraft = draft ? { ...draft } : null;
}

export function forgetSetScaleDraft() {
  setScaleDraft = null;
}

// Set Scale with a reference length (PDF points) from the Calibrate pick or
// a measurement line: the dialog fills it in as the paper length.
export function showCalibrationDialog(referencePixelLength, options = {}) {
  const draft = setScaleDraft;
  setScaleDraft = null;
  const doc = getActiveDocument();
  const sheetUnits = sheetUnitSystem(doc, Number(options.pageNum) || doc?.currentPage || 1);
  openDialog('setScale', { ...(draft ? { draft } : {}), ...(sheetUnits ? { sheetUnits } : {}), ...options,
    referencePixelLength: referencePixelLength || null });
}

// "Set Scale", prefilled with a scale found in the drawing text (only a
// suggestion until Apply).
export function showSetScaleDialog(pageNum) {
  const doc = getActiveDocument();
  const page = Number.isInteger(pageNum) && pageNum > 0 ? pageNum : (doc?.currentPage || 1);
  // The page's own proposal first (scale-proposals.js), else the scale read from page 1.
  const proposal = doc?.scaleProposals?.[page]?.pageScale;
  const detected = proposal?.status === 'pending' ? proposal : (doc?.scaleProposals?.[page] ? null : doc?.detectedScale);
  const detectedRatio = paginaOfDocumentSchaal(doc, page) ? null : (detected?.ratio || null);
  setScaleDraft = null;
  const detectedImperial = detectedRatio ? detected?.imperial === true : false;
  openDialog('setScale', { detectedRatio, detectedImperial, pageNum: page });
}

const MEASUREMENT_TYPES = ['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle'];

// Other markups that keep a value measured at the scale where they lie (an
// edition's own measured markups). Each follower is
// `{ follows(annotation), recalculate(annotation, doc) }`: `follows` says
// whether a markup keeps such a value, `recalculate` writes it again at the
// scale there now. They are recalculated with the measurements, in the same
// undo step as the scale change that moved them.
const scaleFollowers = new Set();

/** Add a follower (see above). Returns a function that removes it. */
export function registerScaleFollower(follower) {
  if (typeof follower?.follows !== 'function' || typeof follower?.recalculate !== 'function') return () => {};
  scaleFollowers.add(follower);
  return () => scaleFollowers.delete(follower);
}

function followerOf(annotation) {
  for (const follower of scaleFollowers) {
    try { if (follower.follows(annotation)) return follower; }
    catch (error) { console.warn('[measurement] scale follower failed:', error); }
  }
  return null;
}

/**
 * Whether a markup's stored value follows the scale where it lies: a
 * measurement, or a markup a follower keeps (registerScaleFollower). A scale
 * change snapshots these for its undo step.
 */
export function followsScale(annotation) {
  return MEASUREMENT_TYPES.includes(annotation?.type) || !!followerOf(annotation);
}

// Set the scale of some pages (or clear it with null), recalculate every
// measurement and record both as one undo step. `pages` is 'all', 'current'
// (the default) or a list of page numbers. Every scale entry point
// (Calibrate, Set Scale, the line context menu) goes through here so the
// existing measurements never keep a stale value. The scale is stored per
// page in doc.pageScales and written to the PDF as /VP + /Measure on save
// (pdf/pagina-schaal-vp.js), not to localStorage.
export function applyPageScale(scaleData, pages = 'current', { onlyTargetPages = false } = {}) {
  const doc = getActiveDocument();
  if (!doc) return;
  const targets = paginasVoorSchaal(pages, doc);
  if (!targets.length) return;
  const oldPageScales = doc.pageScales == null ? null : JSON.parse(JSON.stringify(doc.pageScales));
  // A target page without its own entry follows the PDF. Remember what that
  // was, so Undo can keep the earlier calibration if a save has since
  // replaced the PDF's scale (see undo-manager modifyPageScales).
  const followed = {};
  for (const page of targets) {
    if (oldPageScales && Object.prototype.hasOwnProperty.call(oldPageScales, page)) continue;
    followed[page] = paginaOfDocumentSchaal(doc, page);
  }
  // A scoped command must not rewrite other sheets' labels, measured
  // markups or pending area refinements as a side effect of calibration.
  const annotations = onlyTargetPages
    ? doc.annotations.filter(ann => targets.includes(ann.page || 1)) : doc.annotations;
  const measurements = annotations.filter(followsScale);
  const originals = measurements.map(annotation => cloneAnnotation(annotation));
  doc.pageScales = metPaginaSchaal(doc.pageScales, scaleData || null, targets);
  recalculateFor(doc, annotations);
  beginUndoTransaction();
  recordBulkModify(measurements, originals);
  recordPageScales(oldPageScales, doc.pageScales, followed);
  endUndoTransaction();
}

/**
 * Keep a check against a second known dimension with the calibration of
 * page `pageNum` (calibration-record.js), as one undo step. The scale is
 * not changed: a check only records the disagreement. False when the page
 * scale has no two-point calibration to keep it with.
 */
export function recordCalibrationCheck(pageNum, check, note = null) {
  const doc = getActiveDocument();
  const page = Number(pageNum);
  if (!doc || !Number.isInteger(page) || page < 1) return false;
  const next = scaleWithCheck(paginaSchaal(doc, page), check);
  if (!next) return false;
  const oldPageScales = doc.pageScales == null ? null : JSON.parse(JSON.stringify(doc.pageScales));
  const followed = {};
  if (!(oldPageScales && Object.prototype.hasOwnProperty.call(oldPageScales, page))) {
    followed[page] = paginaOfDocumentSchaal(doc, page);
  }
  doc.pageScales = metPaginaSchaal(doc.pageScales, next, [page]);
  // The check changes nothing on the drawing: its undo and redo say what they did.
  recordPageScales(oldPageScales, doc.pageScales, followed, { note });
  return true;
}

// Set scale from a known line: given its pixel length and the real-world value + unit,
// set the scale of the line's page (or `options.pages`) and recalculate the
// existing measurements.
export function setScaleFromLine(pixelLength, realValue, unit, sourceAnnotation, options = {}) {
  if (!pixelLength || pixelLength <= 0 || !realValue || realValue <= 0) return;
  if (!geldigeSchaal({ pixelsPerUnit: pixelLength / realValue, unit })) return;
  const doc = getActiveDocument();
  if (!doc) return;
  const pages = options.pages ?? [sourceAnnotation?.page || doc.currentPage || 1];
  applyPageScale({ pixelsPerUnit: pixelLength / realValue, unit, method: 'quick-scale', scaleRatio: 0 }, pages);

  // Refresh properties panel if the source line is selected
  if (sourceAnnotation && doc.selectedAnnotation === sourceAnnotation) {
    import('../bridge.js').then(m => m.storeShowProperties(sourceAnnotation));
  }
}

// Get the representative point of a measurement annotation (for scale lookup)
function getAnnotationPoint(ann) {
  if (ann.type === 'measureDistance') {
    return { page: ann.page || 1, x: (ann.startX + ann.endX) / 2, y: (ann.startY + ann.endY) / 2 };
  }
  if ((ann.type === 'measureArea' || ann.type === 'measurePerimeter') && ann.points?.length > 0) {
    // Centroid
    const cx = ann.points.reduce((s, p) => s + p.x, 0) / ann.points.length;
    const cy = ann.points.reduce((s, p) => s + p.y, 0) / ann.points.length;
    return { page: ann.page || 1, x: cx, y: cy };
  }
  if (ann.type === 'measureAngle' && ann.vertex) {
    return { page: ann.page || 1, x: ann.vertex.x, y: ann.vertex.y };
  }
  // A shape whose area the schedules read (area-rule.js): its middle.
  if (Array.isArray(ann.points) && ann.points.length > 0) {
    const cx = ann.points.reduce((s, p) => s + p.x, 0) / ann.points.length;
    const cy = ann.points.reduce((s, p) => s + p.y, 0) / ann.points.length;
    return { page: ann.page || 1, x: cx, y: cy };
  }
  if ([ann.x, ann.y, ann.width, ann.height].every(Number.isFinite)) {
    return { page: ann.page || 1, x: ann.x + ann.width / 2, y: ann.y + ann.height / 2 };
  }
  return { page: ann.page || 1, x: 0, y: 0 };
}

// Display units are independent of the physical unit in which the takeoff
// and scale are stored. Never turn a display change into a scale change.
function formatStoredValue(ann, scale, ambiguous) {
  const own = ann.type === 'measureDistance' && Number(ann.measureScale) > 0;
  const unit = ann.measureUnit || (own ? 'mm' : scale?.unit);
  let value = ann.measureValue;
  if (own && !Number.isFinite(value)) {
    value = Math.hypot(ann.endX - ann.startX, ann.endY - ann.startY) * ann.measureScale;
  }
  if (!Number.isFinite(value) || !unit || unit === 'pt' || unit === 'pt²' || unit === 'px') return;
  const measurement = { value, unit, calibrated: true, displayUnit: ann.measureDisplayUnit,
    ambiguous, ...precisionOf(own ? null : scale) };
  if (own && !ann.measureDisplayUnit && (!state.preferences?.measureDisplayUnit || state.preferences.measureDisplayUnit === 'auto')) {
    const decimals = Math.min(9, Math.max(0, ann.measurePrecision ?? 2));
    ann.measureText = value.toFixed(decimals) + (unit === 'mm' ? '' : ' ' + unit);
  } else {
    ann.measureText = ann.type === 'measureDistance' ? formatDimensionText(measurement) : formatMeasurement(measurement);
  }
}

function retainDimensionPrefix(ann) {
  const prefix = dimensionPrefix(ann);
  if (!prefix || !ann.measureText || ann.measureText.startsWith(prefix)) return;
  if (Array.isArray(ann.measureCaption) && ann.measureCaption.length && !ann.measureCaption.includes('length')) return;
  ann.measureText = prefix + ann.measureText;
}

function refreshLabel(ann, doc) {
  if (ann.extMeasure) {
    // Preserve the source scale, including rise/drop and label text.
    const display = state.preferences?.measureDisplayUnit;
    if (!refreshFileMeasurementText(ann, display) && ann.type === 'measureDistance'
        && ann.extMeasure.xFactor > 0) {
      // Some imported lines carry /Measure and a caption but no total.
      // Read the file's scale on a copy so relabelling cannot set a value.
      const copy = { ...ann };
      if (herrekenExtMaat(copy, display)) ann.measureText = copy.measureText;
    }
    return;
  }
  const resolved = measurementScaleOf(ann, doc);
  const scale = resolved?.scale;
  const ambiguous = resolved?.ambiguous || hasAmbiguousMark(ann);
  if (scale?.calibrated && (!Number.isFinite(ann.measureValue) || !ann.measureUnit)) {
    // Older files may contain only the geometry and a label.
    const copy = { ...ann };
    recalculateMeasurement(copy, doc);
    if (copy.measureText) ann.measureText = copy.measureText;
    if (copy.measureSegmentTexts) ann.measureSegmentTexts = copy.measureSegmentTexts;
  } else if (hasMeasureExtras(ann)) {
    // Sloped and segmented runs have compound captions. Copy only the
    // formatted labels back, never derived geometry or quantities.
    const copy = { ...ann };
    applyMeasureExtras(copy, ambiguous ? { ...scale, ambiguous } : scale, doc?.annotations, { displayOnly: true });
    ann.measureText = copy.measureText;
    if (copy.measureSegmentTexts) ann.measureSegmentTexts = copy.measureSegmentTexts;
  } else {
    formatStoredValue(ann, scale, ambiguous);
  }
  retainDimensionPrefix(ann);
}

// Never infer a quantity from a caption: it can be rounded or user-authored.
// A stored reading with a physical unit is enough even without a page scale.
export function canDisplayMeasurement(ann, doc = getActiveDocument()) {
  if (!CROSSING_TYPES.includes(ann?.type)) return false;
  if (ann.id === '__tool-defaults__') return true;
  const distance = ann.type === 'measureDistance';
  const file = ann.extMeasure;
  const own = distance && ann.measureScale > 0;
  const stored = Number.isFinite(ann.measureValue);
  if (file || own || (stored && ann.measureUnit)) {
    const unit = file ? (ann.type === 'measureArea' ? file.area?.unit || file.xUnit + '²' : file.xUnit)
      : ann.measureUnit || 'mm';
    if (!supportsDisplayUnit(unit)) return false;
    return stored || (distance && (file ? file.xFactor > 0 : own)
      && [ann.startX, ann.startY, ann.endX, ann.endY].every(Number.isFinite));
  }
  const scale = measurementScaleOf(ann, doc)?.scale;
  return !!scale?.calibrated && supportsDisplayUnit(scale.unit);
}

export function setMarkupDisplayUnit(ann, unit) {
  if (!CROSSING_TYPES.includes(ann?.type) || !DISPLAY_UNITS.includes(unit)) return;
  if (unit === 'auto') delete ann.measureDisplayUnit;
  else ann.measureDisplayUnit = unit;
  if (ann.id !== '__tool-defaults__') refreshLabel(ann, getActiveDocument());
}

export function refreshMeasurementLabels() {
  const doc = getActiveDocument();
  if (!doc) return;
  batch(() => metSchaalBronnen(() => {
    for (const ann of doc.annotations) {
      if (!CROSSING_TYPES.includes(ann?.type) || showsFiledValue(ann, doc)) continue;
      refreshLabel(ann, doc);
    }
  }));
  if (doc.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

// Recalculate all measurement annotations after scale change
// Each annotation gets its scale from its position (scaleBar region awareness)
export function recalculateAllMeasurements() {
  const doc = getActiveDocument();
  if (doc) recalculateFor(doc, doc.annotations);
}

/** The same for one open drawing, active or not. */
export function recalculateMeasurementsOf(doc) {
  if (doc) recalculateFor(doc, doc.annotations);
}

function recalculateFor(doc, annotations) {
  // One pass: the scale sources are collected once instead of once per
  // annotation, and the measurement updates reach the reactive views as one
  // change instead of four per annotation (#491).
  batch(() => metSchaalBronnen(() => recalculateMeasurementsIn(doc, annotations)));
  // The batch above stores the shoelace total. The desktop engine replaces
  // it when it is linked; the import stays dynamic so this module does not
  // load the command wrapper while the wrapper is still loading us.
  void import('./geos-area.js').then((mod) => mod.scheduleAreaRefine(annotations));

  // Redraw canvas
  if (getActiveDocument()?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }
}

function recalculateMeasurementsIn(doc, annotations) {
  for (const ann of annotations) {
    // A markup a follower keeps (registerScaleFollower): its value at the scale there now.
    const follower = scaleFollowers.size && !MEASUREMENT_TYPES.includes(ann?.type) ? followerOf(ann) : null;
    if (follower) {
      try { follower.recalculate(ann, doc); }
      catch (error) { console.warn('[measurement] scale follower failed:', error); }
    }
    // A value kept from the file stays until its own points or a scale
    // under them change: a scale set on another page, a region drawn
    // elsewhere, a display setting are not its business.
    // A stored distance with an explicit units-per-point override is independent
    // of sheet and region scale changes. Its own editor updates its value.
    if (ann.type === 'measureDistance' && !ann.extMeasure && Number(ann.measureScale) > 0 && Number.isFinite(ann.measureValue)) continue;
    if (showsFiledValue(ann, doc)) continue;
    recalculateMeasurement(ann, doc);
  }
}

function recalculateMeasurement(ann, doc) {
  // An area read from a file whose number may still be an earlier rule's
  // (area-rule.js suspectReading: not vouched for, not settled by the
  // review) is about to get today's value: whenever that happens, it is flagged.
  let before = null;
  if (ann?.type === 'measureArea' && !ann.extMeasure && Number.isFinite(ann.measureValue) && !valueChangeOf(ann)) {
    const reading = suspectReading(ann, ann.measureValue);
    // Or one whose number the file showed was measured over another outline
    // (area-rule.js unsettledOutline) and that could not be compared yet.
    const note = reading ? null : unsettledOutline(ann);
    const reason = reading ? reading.candidates[0].reason : note?.reason;
    if (reason) {
      before = { value: ann.measureValue, unit: ann.measureUnit ?? '', text: ann.measureText ?? '', reason, note };
    }
  }
  recalculateMeasurementValue(ann, doc);
  if (ann?.type === 'measureArea') {
    markAreaChecked(ann);
    // The number is this outline's now: its note has nothing left to say.
    // (Taken off the markup itself, so a snapshot made from here on, for
    // undo or a copy, does not bring it back.)
    if (ann.outlineNote !== undefined) delete ann.outlineNote;
  }
  if (before) flagOverwrittenArea(ann, before);
}

function recalculateMeasurementValue(ann, doc) {
  // A the external editor measurement keeps the scale the external editor stored on it.
  if (herrekenExtMaat(ann, state.preferences?.measureDisplayUnit)) return;
  // Recalculated: the value is no longer the file's own.
  if (ann.measureFiled !== undefined) delete ann.measureFiled;
  const pt = getAnnotationPoint(ann);
  // A distance, area or perimeter reads its scale from all its points.
  const resolved = measurementScaleOf(ann, doc);
  const scale = resolved ? resolved.scale : getMeasureScaleIn(doc, pt.page, pt.x, pt.y);
  const ambiguous = !!resolved?.ambiguous;

  if (ann.type === 'measureDistance') {
    const pixels = ann.measurePixels || Math.sqrt(
      (ann.endX - ann.startX) ** 2 + (ann.endY - ann.startY) ** 2
    );
    const value = pixels / scale.pixelsPerUnit;
    ann.measureValue = value;
    ann.measureUnit = scale.unit;
    ann.measureScale = undefined; // Clear legacy per-annotation scale so formatMeasurement uses the scaleBar
    ann.measureText = formatDimensionText({ value, unit: scale.unit, calibrated: scale.calibrated, ambiguous, ...precisionOf(scale) });
  } else if (ann.type === 'measureArea') {
    if (ann.points && ann.points.length >= 3) {
      // Use position-aware scale directly instead of calculateArea's global fallback;
      // de ringindeling (gat of extra deel) is dezelfde als in calculateArea.
      // With the desktop engine's total for an outline the built-in routine
      // could not measure (geos-area.js), while it is this outline's.
      const region = measuredRegionOf(ann);
      const netPixelArea = region.area;
      const scaledArea = netPixelArea / (scale.pixelsPerUnit * scale.pixelsPerUnit);
      const areaUnit = scale.unit + '\u00B2';
      ann.measureValue = scaledArea;
      ann.measureUnit = areaUnit;
      ann.measureScale = undefined;
      ann.measureText = formatMeasurement({ value: scaledArea, unit: areaUnit, calibrated: scale.calibrated, ambiguous, ...areaMarks(region) });
    }
  } else if (ann.type === 'measurePerimeter') {
    if (ann.points && ann.points.length >= 2) {
      // Use position-aware scale directly
      let totalPixels = 0;
      for (let i = 0; i < ann.points.length - 1; i++) {
        const dx = ann.points[i + 1].x - ann.points[i].x;
        const dy = ann.points[i + 1].y - ann.points[i].y;
        totalPixels += Math.sqrt(dx * dx + dy * dy);
      }
      const value = totalPixels / scale.pixelsPerUnit;
      ann.measureValue = value;
      ann.measureUnit = scale.unit;
      ann.measureScale = undefined;
      ann.measureText = formatMeasurement({ value, unit: scale.unit, calibrated: scale.calibrated, ambiguous, ...precisionOf(scale) });
    }
  }
  // An area's extras (slope, depth) start from the same total as its value.
  const pixelArea = ann.type === 'measureArea' && Array.isArray(ann.points) && ann.points.length >= 3
    ? measuredRegionOf(ann).area : undefined;
  applyMeasureExtras(ann, ambiguous ? { ...scale, ambiguous } : scale, doc.annotations, { pixelArea });
}

// Depth, slope, polylength/arc/volume values and the caption (measure-extras.js).
// Only annotations that use one of them are touched.
// A raceway branch also gets the document's runs (its tee / cross / reducer).
function applyMeasureExtras(ann, scale, annotations = ann?.raceway?.branchOf ? documentAnnotationsOf(ann) : undefined,
    { pixelArea, displayOnly = false } = {}) {
  const patch = computeMeasureExtras(ann, scale, {
    displayOnly,
    formatMeasurement: (m) => formatMeasurement({ ...m, displayUnit: ann.measureDisplayUnit }),
    formatDimensionText: (m) => formatDimensionText({ ...m, displayUnit: ann.measureDisplayUnit }),
    annotations,
    ...(Number.isFinite(pixelArea) ? { pixelArea } : {}),
  });
  if (patch) {
    Object.assign(ann, patch);
    // Points under different scales and none chosen (scale-crossing.js).
    if (scale?.ambiguous && typeof ann.measureText === 'string') ann.measureText = markAmbiguous(ann.measureText);
  }
  // Extras switched off: no stale wall area, volume or segment values.
  else {
    for (const key of MEASURE_EXTRA_OUTPUTS) if (ann[key] !== undefined) delete ann[key];
    const display = ann.measureDisplayUnit || state.preferences?.measureDisplayUnit;
    if (!ann.extMeasure && display && display !== 'auto') formatStoredValue(ann, scale, scale?.ambiguous);
  }
  retainDimensionPrefix(ann);
}

/** The annotations of the document holding `ann` (the active one for a new annotation). */
export function documentAnnotationsOf(ann) {
  const doc = (state.documents || []).find((d) => d?.annotations?.includes?.(ann));
  return (doc || getActiveDocument())?.annotations || [];
}

// A reactive read wraps the annotation. Later writes on the raw object
// leave that reader on the first value it saw (the shoelace total).
function storeProxy(object) {
  if (!object || typeof object !== 'object') return object;
  for (const key of Object.getOwnPropertySymbols(object)) {
    const proxy = object[key];
    if (proxy && typeof proxy === 'object' && proxy[$RAW] === object) return proxy;
  }
  return object;
}

/** The open document that holds `ann`, or null. */
function documentOf(ann) {
  return (state.documents || []).find((d) => d?.annotations?.includes?.(ann)) || null;
}

/**
 * Keep the desktop engine's page-point total on a measured area whose
 * outline the built-in routine could not measure exactly, and store the
 * value that total gives: the same recalculation as every other (scale from
 * all the area's points, extras from the same total), so a later
 * recalculation, the label's mark and the scale found back from the stored
 * value (ext-natief.js schaalVanMeting) all read that total while the
 * outline stays as it was measured (vlak-ringen.js engineTotal). The scale
 * is the one at the area in its OWN document (`doc`, else the document that
 * holds it), not the tab in front when the result arrives.
 * `fromFile`: the area was just read from a file and holds the file's
 * number; a change of that number is flagged (value-change.js) whenever
 * its label changes with it.
 * Returns false when nothing changed, including an external-file
 * measurement and an outline the built-in routine measures exactly.
 */
export function writeEngineArea(ann, pixels, doc = null, { fromFile = false } = {}) {
  if (!ann || ann.type !== 'measureArea' || typeof pixels !== 'number' || !Number.isFinite(pixels)) return false;
  const owner = doc || documentOf(ann) || documentOf(storeProxy(ann)) || getActiveDocument();
  ann = storeProxy(ann);
  if (ann.extMeasure) return false;
  if (!Array.isArray(ann.points) || ann.points.length < 3) return false;
  const builtIn = vlakRegion(ann.points, ann.holes);
  // Measured exactly here: the engine has nothing to add.
  if (builtIn.exact || builtIn.invalid) return false;
  const key = outlineKey(ann.points, ann.holes);
  if (ann.enginePixels === pixels && ann.engineOutline === key) return false;
  const before = { value: ann.measureValue, unit: ann.measureUnit, text: ann.measureText };
  ann.enginePixels = pixels;
  ann.engineOutline = key;
  if (!owner) return true;
  // A number the file shows under scales with none chosen stays the file's.
  if (showsFiledValue(ann, owner)) return true;
  batch(() => metSchaalBronnen(() => recalculateMeasurementValue(ann, owner)));
  markAreaChecked(ann);
  ann.modifiedAt = new Date().toISOString();
  if (fromFile && Number.isFinite(before.value) && !valueChangeOf(ann) && ann.measureText !== before.text
      && !(ann.measureUnit === before.unit && sameNumber(ann.measureValue, before.value))) {
    // The file's number was the sum of the rings (marked approximate): say
    // what the engine's region differs by.
    const reason = contactReason(ann.points, ann.holes);
    if (flagValueChange(ann, { reason, from: before.value, unit: before.unit, text: before.text })) {
      void import('./value-change-notice.js').then((m) => m.noteFlaggedLater(ann)).catch(() => {});
    }
  }
  return true;
}

/**
 * Bring stored labels in line with the scales under each measurement's
 * points (scale-crossing.js), for markups read from a file: one saved
 * before crossings were marked shows its value without the (?) although its
 * points lie under two scales. Only the marker changes, and only on a
 * measurement whose marker disagrees: it is added to the label, or taken
 * off it. The value, the unit, the digits of the label and everything else
 * stay as filed: reading a file never changes a number. A value filed by
 * another rule than today's ("6350" for a line that today reads 1270)
 * shows as "6350 (?)" and is saved so; it is recalculated when the person
 * acts on the measurement or on a scale (a point moved, a scale set, the
 * scale that applies picked in Properties), as an ordinary change with
 * undo. No undo step here: this is reading the file. Returns the number
 * relabelled; the active document is redrawn when any were.
 * A marker is added as soon as two scales are found under the points. It is
 * taken away only once the file's scales have been read: a page's markups
 * can be read before them, and until then "no second scale here" says
 * nothing about the file, so the label and the value stay the file's.
 * A page load hands over the objects it pushed, not the store's view of
 * them. The label is read and written through the store all the same: a
 * label written on the object itself never reaches a reader that already
 * followed it, and the store then keeps answering the file's text.
 * @param {object} doc
 * @param {Array<object>} [annotations]  the markups just read (default: all of `doc`)
 */
export function syncCrossingLabels(doc, annotations = doc?.annotations) {
  if (!doc || !Array.isArray(annotations) || !annotations.length) return 0;
  const scalesRead = fileScalesRead(doc);
  let changed = 0;
  batch(() => metSchaalBronnen(() => {
    for (const model of annotations) {
      if (!model || !CROSSING_TYPES.includes(model.type) || model.extMeasure) continue;
      const ann = storeProxy(model);
      if (ann.type === 'measureDistance' && Number(ann.measureScale) > 0) continue; // its own scale
      const resolved = measurementScaleOf(ann, doc);
      // Marked: crossing with no scale chosen. Not crossing (any more), or
      // a scale chosen: a stray marker from an earlier save goes.
      const wanted = !!resolved?.crossing && resolved.ambiguous;
      if (wanted !== labelMarked(ann) && (wanted || scalesRead) && typeof ann.measureText === 'string') {
        ann.measureText = wanted ? markAmbiguous(ann.measureText) : stripAmbiguousMark(ann.measureText);
        changed += 1;
      }
      // A marked value that today's rule would not give is the file's own
      // (measureFiled, below); known again each time the file is read.
      noteFiledValue(ann, doc, wanted ? resolved : null);
    }
  }));
  if (changed && doc === getActiveDocument()) {
    if (doc.viewMode === 'continuous') redrawContinuous();
    else redrawAnnotations();
  }
  return changed;
}

// ── A value kept from the file ──────────────────────────────────────────────
// A crossing measurement with no scale chosen whose stored value is not what
// today's rule gives (a file from before the rule, or made by hand: "6350"
// where today reads 1270) shows the file's own value, marked (?). The markup
// then carries `measureFiled`: the state that value belongs to, its own
// points and the scales under them. It lives in memory only (never written
// to the file) and is found again at each open by comparing the stored
// value with today's. While the state is the same the whole-drawing
// recalculation passes the measurement by; once a point of it moved or a
// scale under its points was set, changed or removed the state differs and
// it is recalculated like any other. A recalculation of the measurement
// itself (the scale picked in Properties) drops the note, and a value
// written by an edit no longer matches it.

// The state a kept value belongs to, as text: the value itself, the points,
// and each scale under them with the number of points it covers. A value
// written by any edit no longer matches it.
function filedState(ann, resolved) {
  const { page, points } = measurementSamplePoints(ann);
  const scales = resolved.options.map((o) => [o.id, pointsPerMetre(o.scale), o.scale?.unit ?? null, o.count]);
  return JSON.stringify([ann.type, page, ann.measureValue, ann.measureUnit ?? null,
    points.map((p) => [p.x, p.y]), Number(ann.measurePixels) || 0, scales]);
}

// Note, or drop the note, that `ann` shows the file's own value. `resolved`:
// its crossing with no scale chosen, or null when it is not one.
function noteFiledValue(ann, doc, resolved) {
  let filed = false;
  if (resolved && Number.isFinite(ann.measureValue)) {
    const today = cloneAnnotation(ann);
    delete today.measureFiled;
    recalculateMeasurementValue(today, doc);
    filed = today.measureUnit !== ann.measureUnit || !sameNumber(today.measureValue, ann.measureValue);
  }
  if (filed) {
    const state = filedState(ann, resolved);
    if (ann.measureFiled !== state) ann.measureFiled = state;
  } else if (ann.measureFiled !== undefined) delete ann.measureFiled;
}

// ── An area an earlier rule got wrong ───────────────────────────────────────
// An area used to be the sum of its parts minus its cut-outs, ring by ring:
// parts that overlap were counted twice, an outline that crosses itself
// cancelled part of its own area, and a ring entered twice was nested in
// itself (area-region.js, area-rule.js). A build that linked the native
// engine lost an island inside a cut-out instead, and a regular polygon was
// scheduled as the box around it. A file saved then holds such a number, or
// its schedules gave one. The rule here: no such number changes without the
// markup saying so. Each is recalculated and carries a note of the value it
// had (value-change.js) until the person acknowledges it.
//
// Which markups: the geometry decides, in page units squared, before any
// scale or label is looked at (area-rule.js earlierReading). An outline the
// earlier rules read as today's does is never touched: nothing about its
// value, label or bytes changes. For the others:
//   * a file written with today's rule says so beside the number
//     (/OPS_AreaRuleV1, model `areaVouch`): nothing to do;
//   * a measurement whose stored value is an earlier total at the scale
//     under it today is recalculated and flagged now;
//   * one whose value is the corrected total is fine;
//   * one that cannot be told (no scale yet, another unit, another scale) is
//     left as the file has it, and stays unsettled: the moment a
//     recalculation gives it today's value, it is flagged then
//     (recalculateMeasurement, flagOverwrittenArea), whenever that is, also
//     when that recalculation comes before this review. A save before then
//     writes the number without the note, so the next open looks again;
//   * a shape with no stored value (filled area, polygon, cloud polyline)
//     is flagged with its earlier and its present area.
// A change the label does not show (a sliver of overlap below the display
// precision) is made without a flag.
//
// The same holds for a number that was measured over another outline than
// the file holds, where the file itself shows that (area-rule.js
// unsettledOutline: a kept curve that no longer fits the polygon beside
// it). Such an area is compared at the scale under it once the file's
// scales are read, and only at a scale that is the file's own
// (reviewNotedArea): a number that is the area of the outline is passed by
// and stays exactly as filed; one that is not is recalculated and flagged;
// one that cannot be compared (a scale this machine supplies, another unit)
// stays as filed and is flagged by the recalculation that replaces it. A
// measured area with nothing in its file that shows this is never looked
// at: a curved area saved before the curve was kept reads as a straight one
// and cannot be told from one.

/**
 * Recalculate and flag the areas of `annotations` an earlier rule measured
 * differently. Returns the markups flagged by this call.
 * Safe to call again: a flagged, checked or already correct area is passed by.
 */
export function reviewStoredAreas(doc, annotations = doc?.annotations) {
  if (!doc || !Array.isArray(annotations) || !annotations.length) return [];
  const flagged = [];
  batch(() => metSchaalBronnen(() => {
    for (const model of annotations) {
      if (!model || model.extMeasure) continue;
      const stored = model.type === 'measureArea';
      if (!stored && !isAreaShape(model)) continue;
      const ann = storeProxy(model);
      // A record read from the file belongs to this markup; one that no
      // longer speaks for the value shown is the past.
      bindValueChange(ann);
      if (ann.valueChange && !valueChangeOf(ann)) delete ann.valueChange;
      if (ann.valueChange) continue;
      const reading = earlierReading(ann);
      if (!reading && !(stored && unsettledOutline(ann))) continue;
      // The file says today's rule made this number.
      if (sameNumber(ann.areaVouch, currentValue(ann))) continue;
      if (stored) {
        // An earlier rule's number first; then, where the number is still
        // the one its outline note speaks for, that note.
        if ((reading && reviewStoredArea(ann, doc, reading)) || reviewNotedArea(ann, doc)) flagged.push(model);
      } else if (flagShapeArea(ann, doc, reading)) flagged.push(model);
    }
  }));
  return flagged;
}

// One stored area the earlier rules read differently: flag it, pass it, or
// remember that it could not be told. Returns whether it was flagged.
function reviewStoredArea(ann, doc, reading) {
  if (!Number.isFinite(ann.measureValue)) return false;
  // Already settled by a recalculation (flagged there if it changed).
  if (!suspectReading(ann, ann.measureValue)) return false;
  const from = { value: ann.measureValue, unit: ann.measureUnit, text: ann.measureText };
  // A crossing measurement that shows the file's own value keeps it; the
  // recalculation that one day replaces it flags it.
  if (showsFiledValue(ann, doc)) return false;
  // Points under different scales with none chosen: no one scale to compare
  // at, whether or not the crossing mark was given yet (the same answer in
  // either order, as for an outline note below).
  const crossing = measurementScaleOf(ann, doc);
  if (crossing?.crossing && crossing.ambiguous) return false;
  const today = cloneAnnotation(ann);
  delete today.measureFiled;
  recalculateMeasurementValue(today, doc);
  const comparable = Number.isFinite(today.measureValue) && today.measureUnit === ann.measureUnit && reading.current > 0;
  if (comparable) {
    // The same comparison in the value's own unit: page units squared times
    // one factor (the scale, a slope), so the bound scales with it.
    const perPixel = today.measureValue / reading.current;
    const same = (a, b) => Math.abs(a - b) <= reading.tolerance * Math.abs(perPixel) + 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
    if (same(ann.measureValue, today.measureValue)) { markAreaChecked(ann); return false; }
    const rule = reading.candidates.find((c) => same(ann.measureValue, c.area * perPixel));
    if (rule) {
      recalculateMeasurementValue(ann, doc);
      markAreaChecked(ann);
      // A change the label does not show is not worth a flag.
      if (ann.measureText === from.text) return false;
      return !!flagValueChange(ann, { reason: rule.reason, from: from.value, unit: from.unit, text: from.text });
    }
  }
  // Cannot be told here. The value stays the file's; the recalculation
  // that replaces it flags it.
  return false;
}

// ── A number measured over another outline ──────────────────────────────────
// (area-rule.js unsettledOutline: the file showed that its outline was
// changed where the number may not have followed.)

// The bound within which a stored value is the area of its outline, in the
// value's own unit: the arithmetic bound of the region and, for rings that
// are nested or apart (their area is the plain sum the note's `slack` was
// derived for) and stay apart by more than that rounding can move them
// (vlak-ringen.js outlineSlack), the rounding of the coordinates in the
// file; both times the factor from page units squared to the value's unit.
function outlineBound(ann, region, note, perPixel, a, b) {
  const slack = region.plain ? outlineSlack(ann.points, ann.holes, note.slack) : 0;
  return (region.tolerance + slack) * Math.abs(perPixel) + 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

// Whether the scale under every point of `ann` is the file's own: a scale
// region, a viewport, a scale bar on the sheet, a /VP viewport of the PDF or
// the sheet's scale in the file; or, where the file gives none, no scale at
// all (the value is in page units). A scale that this machine supplies (the
// document-wide scale kept beside the file's path, the preference, a sheet
// scale set or migrated here and not yet in the file, a scale bar on
// another sheet standing in) says nothing about the file: a value compared
// at it would be judged by a scale it was never measured at.
function scaleIsTheFiles(ann, doc) {
  const { page, points, reference } = measurementSamplePoints(ann);
  const samples = reference ? [...points, reference] : points;
  if (!samples.length) return false;
  const sources = schaalBronnen(doc);
  const ownSheetScale = !!doc.pageScales && Object.prototype.hasOwnProperty.call(doc.pageScales, page);
  const filed = { pdfViewports: doc.pdfViewports };
  return samples.every(({ x, y }) => {
    let own = getScaleFromRegionIn(doc, page, x, y);
    if (!own) {
      own = schaalOpPuntUitBronnen(sources, filed, page, x, y);
      // Standing in from another sheet, or behind a sheet scale set here.
      if (own?.method === 'scaleBar' && !geldigeSchaal(sources.balkOpPagina.get(page))) own = null;
      if (own?.method === 'page' && ownSheetScale) own = null;
    }
    const used = getMeasureScaleIn(doc, page, x, y);
    if (!own) return used?.calibrated === false;
    return used?.calibrated === true && used.pixelsPerUnit === own.pixelsPerUnit && used.unit === own.unit;
  });
}

// One stored area whose outline note is open: pass it, flag it, or leave it
// for the recalculation that replaces it. Returns whether it was flagged.
//   * It can be compared only once the file's scales are read and the scale
//     under it is the file's own (scaleIsTheFiles), in the value's unit.
//   * A value within the bound of the outline's area is the outline's: it
//     stays exactly as filed and the note is closed.
//   * Any other value is recalculated and flagged, whether or not its label
//     reads the same: a stored value never changes without its markup
//     saying so.
function reviewNotedArea(ann, doc) {
  const note = unsettledOutline(ann);
  if (!note || !Number.isFinite(ann.measureValue) || valueChangeOf(ann)) return false;
  if (showsFiledValue(ann, doc) || !fileScalesRead(doc) || !scaleIsTheFiles(ann, doc)) return false;
  // Points under different scales with none chosen: no one scale the
  // number was measured at. It stays as filed, whether or not its label has
  // been given its crossing mark yet (syncCrossingLabels), and the
  // recalculation that replaces it flags it.
  const resolved = measurementScaleOf(ann, doc);
  if (resolved?.crossing && resolved.ambiguous) return false;
  const region = measuredRegionOf(ann);
  if (!region.exact || !(region.area > 0)) return false;
  const today = cloneAnnotation(ann);
  delete today.measureFiled;
  recalculateMeasurementValue(today, doc);
  if (!Number.isFinite(today.measureValue) || today.measureUnit !== ann.measureUnit) return false;
  const from = { value: ann.measureValue, unit: ann.measureUnit, text: ann.measureText };
  const perPixel = today.measureValue / region.area;
  if (Math.abs(from.value - today.measureValue) <= outlineBound(ann, region, note, perPixel, from.value, today.measureValue)) {
    delete ann.outlineNote;
    return false;
  }
  recalculateMeasurementValue(ann, doc);
  markAreaChecked(ann);
  delete ann.outlineNote;
  return !!flagValueChange(ann, { reason: note.reason, from: from.value, unit: from.unit, text: from.text });
}

// A recalculation just replaced the number of an area that may have held
// an earlier rule's. `unchecked`: what it held, and why the rules differ.
function flagOverwrittenArea(ann, unchecked) {
  if (valueChangeOf(ann) || !Number.isFinite(ann.measureValue)) return;
  if (unchecked.note) {
    // An outline note: flagged whatever the label reads, unless the new
    // number is the old one within the bound of the outline's area (it was
    // the outline's all along; only comparable in the same unit).
    const region = measuredRegionOf(ann);
    if (ann.measureUnit === unchecked.unit && region.exact && region.area > 0
        && Math.abs(ann.measureValue - unchecked.value)
          <= outlineBound(ann, region, unchecked.note, ann.measureValue / region.area, ann.measureValue, unchecked.value)) return;
  } else if (ann.measureText === unchecked.text) {
    // The same label as before: nothing the person can see changed.
    return;
  }
  if (flagValueChange(ann, { reason: unchecked.reason, from: unchecked.value, unit: unchecked.unit, text: unchecked.text })) {
    // Not at open: tell the document's bar and schedules (value-change-notice.js).
    void import('./value-change-notice.js').then((m) => m.noteFlaggedLater(ann)).catch(() => {});
  }
}

// A shape whose area the schedules read from its geometry: what it read
// under the earlier rule and what it reads now, at the scale under it.
function flagShapeArea(ann, doc, reading) {
  const pt = getAnnotationPoint(ann);
  const scale = getMeasureScaleIn(doc, pt.page, pt.x, pt.y);
  const perUnit = scale?.pixelsPerUnit > 0 ? scale.pixelsPerUnit : 1;
  const unit = `${scale?.unit || 'pt'}\u00B2`;
  const shown = (pixels) => formatMeasurement({ value: pixels / (perUnit * perUnit), unit, calibrated: scale?.calibrated });
  const rule = reading.candidates[0];
  if (shown(rule.area) === shown(reading.current)) return false;
  // In page units squared: a shape has no stored value of its own.
  return !!flagValueChange(ann, { reason: rule.reason, from: rule.area, unit: 'page\u00B2', text: shown(rule.area) });
}

/**
 * After an edit of an area is committed (geos-area.js scheduleAreaRefine):
 * a label made while the pointer moved may be the quick sum of a heavy
 * outline. Measure it in full now. Returns the area's state then
 * (area-rule.js areaState): null, 'approximate' or 'invalid'.
 */
export function settleCommittedArea(ann, doc = null) {
  if (!ann || ann.type !== 'measureArea' || ann.extMeasure) return null;
  if (!Array.isArray(ann.points) || ann.points.length < 3) return null;
  const owner = doc || documentOf(ann) || documentOf(storeProxy(ann)) || getActiveDocument();
  ann = storeProxy(ann);
  const region = vlakRegion(ann.points, ann.holes);
  const marked = typeof ann.measureText === 'string'
    && (ann.measureText.startsWith(APPROXIMATE_MARK) || ann.measureText === INVALID_AREA_TEXT);
  const inexact = region.invalid || (!region.exact && engineTotal(ann) === null);
  if (marked !== inexact && owner && !showsFiledValue(ann, owner)) {
    batch(() => metSchaalBronnen(() => recalculateMeasurement(ann, owner)));
  }
  return region.invalid ? 'invalid' : inexact ? 'approximate' : null;
}

/** The label of a shape's present area at the scale under it (for a flagged shape). */
export function shapeAreaText(ann, doc = getActiveDocument()) {
  const pixels = currentValue(ann);
  if (!isAreaShape(ann) || !Number.isFinite(pixels)) return '';
  const pt = getAnnotationPoint(ann);
  const scale = getMeasureScaleIn(doc, pt.page, pt.x, pt.y);
  const perUnit = scale?.pixelsPerUnit > 0 ? scale.pixelsPerUnit : 1;
  return formatMeasurement({ value: pixels / (perUnit * perUnit), unit: `${scale?.unit || 'pt'}\u00B2`, calibrated: scale?.calibrated });
}

// Two stored values that are the same number (a value read back from a PDF
// number can differ in its last bits).
function sameNumber(a, b) {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

/**
 * Whether a measurement shows the value its file gave it, by another rule
 * than today's (see above): still marked, with its points and the scales
 * under them as they were when the file was read.
 */
export function showsFiledValue(ann, doc = getActiveDocument()) {
  if (!ann || typeof ann.measureFiled !== 'string' || !CROSSING_TYPES.includes(ann.type)) return false;
  if (!hasAmbiguousMark(ann)) return false;
  const resolved = measurementScaleOf(ann, doc);
  return !!resolved?.crossing && resolved.ambiguous && filedState(ann, resolved) === ann.measureFiled;
}

// Whether the file's scales are in the model: its page scales and viewports
// and, last, its named regions (named-viewports.js neemEigenViewportsOver,
// from the open's whole-file read). Not yet, or the read failed: false.
function fileScalesRead(doc) {
  return doc?._eigenViewportsGelezen === true;
}

function labelMarked(ann) {
  return hasAmbiguousMark(ann);
}

/**
 * The scale note of a measurement for exports and totals: { ambiguous,
 * text } (scale-crossing.js scaleNoteText) when its points lie under
 * different scales, else null. A label with the marker whose scales cannot
 * be looked up (another file) still reads as ambiguous.
 */
export function measurementScaleNote(ann, doc = getActiveDocument()) {
  const resolved = measurementScaleOf(ann, doc);
  if (resolved?.crossing) return { ambiguous: resolved.ambiguous, text: scaleNoteText(resolved) };
  return hasAmbiguousMark(ann) ? { ambiguous: true, text: 'ambiguous' } : null;
}

/**
 * The scale that applies to a measurement whose points lie under different
 * scales: `optionId` is one of measurementScaleOf(ann).options (its id), or
 * null to clear the choice (the value is ambiguous again). Stored on the
 * markup (measureScaleChoice, saved with it), recalculated, one undo step.
 * Returns true when the markup changed.
 */
export function chooseMeasurementScale(target, optionId) {
  const doc = getActiveDocument();
  // The document's own markup (a save can replace the objects a panel holds).
  const ann = target?.id == null ? null : doc?.annotations.find(a => a?.id === target.id);
  if (!doc || !ann) return false;
  let choice = null;
  if (optionId != null) {
    const resolved = measurementScaleOf(ann);
    const option = resolved?.crossing ? resolved.options.find(o => o.id === optionId) : null;
    if (!option) return false;
    choice = choiceFor(option);
  }
  if (JSON.stringify(choice) === JSON.stringify(ann.measureScaleChoice ?? null)) return false;
  const before = cloneAnnotation(ann);
  if (choice) ann.measureScaleChoice = choice;
  else delete ann.measureScaleChoice;
  batch(() => metSchaalBronnen(() => recalculateMeasurement(ann, doc)));
  ann.modifiedAt = new Date().toISOString();
  recordModify(ann.id, before, cloneAnnotation(ann));
  if (doc.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
  return true;
}

// Recompute the extras of one measurement after an edit (geometry, depth,
// slope, caption) with the scale at its own location.
export function refreshMeasureExtras(ann) {
  if (!ann) return;
  const resolved = measurementScaleOf(ann);
  if (resolved) {
    applyMeasureExtras(ann, resolved.ambiguous ? { ...resolved.scale, ambiguous: true } : resolved.scale);
    return;
  }
  const pt = getAnnotationPoint(ann);
  applyMeasureExtras(ann, getMeasureScale(pt.page, pt.x, pt.y));
}

// LocalStorage key for the old per-document scale. Page scales now live in
// the PDF (/VP); this store is only read to migrate old files, and still
// written for the document-level fallback (scale bars, MCP).
function scaleStorageKey(filePath) {
  return legacySchaalSleutel(filePath);
}

// Migrate the old localStorage document scale of THIS document to page
// scales once its PDF viewports are read: every page without a page scale
// (in memory or a full-page /VP in the file) gets it, marked 'legacy', and
// the next save writes it into the PDF. Without a page count (the PDF could
// not be read) it stays the document-wide fallback, as before.
export function migrateDocumentScale(doc, pageCount) {
  if (!doc || !doc.filePath) return;
  const legacy = leesLegacySchaal(doc.filePath);
  if (!legacy) return;
  if (pageCount > 0) {
    migreerLegacySchaal(doc, legacy, pageCount);
    if (JSON.stringify(doc.measureScale) === JSON.stringify(legacy)) doc.measureScale = null;
  } else if (!doc.measureScale) {
    doc.measureScale = legacy;
  }
}

// Save the measure scale of the given (or active) document to localStorage.
// A caller that works on a specific document (loadPDF, also for background
// tabs) must pass it, or the scale of the tab in front is what gets stored.
export function saveDocumentScale(doc) {
  if (!doc) doc = getActiveDocument();
  if (!doc || !doc.filePath) return;
  const ms = doc.measureScale;
  if (ms) {
    try {
      localStorage.setItem(scaleStorageKey(doc.filePath), JSON.stringify(ms));
    } catch { /* quota exceeded or private mode */ }
  } else {
    localStorage.removeItem(scaleStorageKey(doc.filePath));
  }
}
