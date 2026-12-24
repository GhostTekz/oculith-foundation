// Hoeveelheden — element-classificatie + veld-register (pure, geen UI-deps).
// Elk element (annotatie of native pseudo-element) krijgt een categorie en een
// set uitleesbare velden. Eén register, géén per-type code elders.

import { totalBarLengthM } from '../annotations/stavenreeks.js';
import { documentName } from '../core/document-name.js';
import { engineTotal, nettoVlakOppervlak, vlakRegion } from '../annotations/vlak-ringen.js';
import { areaState } from '../annotations/area-rule.js';
import { sampleSplineArrow } from '../annotations/spline-arrow-geometry.js';
import { veelhoekGrondvorm } from '../pdf/saver/veelhoek-grondvorm.js';

// --- Vertaalhaak -----------------------------------------------------------
// Deze module blijft puur: hij kent i18next niet. De UI-laag injecteert via
// setQuantityLabelResolver() een resolver die de sleutel opzoekt in de
// 'properties'-namespace. Zonder resolver (tests, pure aanroepen) valt elk
// label terug op de Engelse basistekst.
let translate = (_key, fallback) => fallback;

export function setQuantityLabelResolver(fn) {
  translate = typeof fn === 'function' ? fn : ((_k, f) => f);
}

/** Vertaal één hoeveelheden-sleutel met Engelse fallback. */
export function qLabel(key, fallback) {
  const out = translate(key, fallback);
  return (out == null || out === '') ? fallback : out;
}

// Engelse basisteksten per categorie + de i18n-sleutel die erbij hoort.
const CATEGORY_KEYS = {
  'text-annotation': 'textAnnotation',
  'text-built-in': 'textBuiltIn',
  'area': 'area',
  'line-based': 'lineBased',
  'count': 'count',
  'symbol': 'symbol',
  'image': 'image',
  'other': 'other',
};

export const CATEGORY_FALLBACKS = {
  'text-annotation': 'Text (annotation)',
  'text-built-in': 'Text (native)',
  'area': 'Area',
  'line-based': 'Linear',
  'count': 'Count',
  'symbol': 'Symbol',
  'image': 'Image',
  'other': 'Other',
};

/** Weergavenaam van een categorie in de actieve taal. */
export function categoryLabel(cat) {
  const sub = CATEGORY_KEYS[cat];
  if (!sub) return cat;
  return qLabel(`quantities.cat.${sub}`, CATEGORY_FALLBACKS[cat]);
}

export const CATEGORY_ORDER = [
  'area', 'line-based', 'count', 'text-annotation', 'text-built-in', 'symbol', 'image', 'other',
];

const TYPE_TO_CATEGORY = {
  textbox: 'text-annotation', callout: 'text-annotation', comment: 'text-annotation', text: 'text-annotation',
  measureArea: 'area', filledArea: 'area', box: 'area', circle: 'area', ellipse: 'area',
  polygon: 'area', cloud: 'area', cloudPolyline: 'area', scaleRegion: 'area', redaction: 'area', highlight: 'area',
  measureDistance: 'line-based', measurePerimeter: 'line-based', line: 'line-based', arrow: 'line-based',
  polyline: 'line-based', wall: 'line-based', spline: 'line-based', arc: 'line-based', draw: 'line-based', measureAngle: 'line-based',
  stavenreeks: 'line-based',
  // Betonbalk is lijnvormig: hij hoort bij de lengtes, niet bij 'overig'.
  betonbalk: 'line-based',
  count: 'count', parametricSymbol: 'symbol', stamp: 'symbol', signature: 'symbol', image: 'image',
};

/** Categorie-key van een element (pseudo-elementen kunnen __category forceren). */
export function categoryOf(el) {
  return el.__category || TYPE_TO_CATEGORY[el.type] || 'other';
}

// Vriendelijke type-namen (Engelse basistekst; vertaald via quantities.type.*).
export const TYPE_NAMES = {
  line: 'Line', arrow: 'Arrow', wall: 'Wall', box: 'Rectangle', mask: 'Mask',
  redaction: 'Redaction', circle: 'Circle', ellipse: 'Ellipse', highlight: 'Highlight',
  cloud: 'Cloud', polygon: 'Polygon', polyline: 'Polyline', cloudPolyline: 'Cloud polyline',
  spline: 'Spline', arc: 'Arc', draw: 'Freehand', filledArea: 'Filled area',
  textbox: 'Text box', callout: 'Callout', comment: 'Sticky note', text: 'Text',
  stamp: 'Stamp', signature: 'Signature', image: 'Image',
  parametricSymbol: 'Symbol', count: 'Count marker',
  measureDistance: 'Distance', measureArea: 'Area', measurePerimeter: 'Perimeter',
  measureAngle: 'Angle', scaleRegion: 'Scale region', viewport: 'Viewport',
  stavenreeks: 'Bar series',
  betonbalk: 'Concrete beam',
  scheduleTable: 'Quantities table', builtinText: 'Text',
};

/** Weergavenaam van een elementtype in de actieve taal. */
export function typeName(type) {
  const fallback = TYPE_NAMES[type];
  if (!fallback) return type;
  return qLabel(`quantities.type.${type}`, fallback);
}

// Velddefinitie. `label` is een getter zodat de tekst bij elke uitlezing in de
// actieve taal komt (en binnen een Solid-memo/render reactief blijft).
// `unitOf` is optioneel: een functie die per element de werkelijke eenheid
// teruggeeft. De engine kiest daarmee de kolomeenheid, zodat een staat niet
// langer "m²" boven millimeters kan zetten. Levert hij niets op, dan geldt de
// vaste `unit` als terugval.
// `approximateOf` is optional: whether this element's value in the column is
// only approximate (the engine marks the row and every total it is in).
const F = (key, fallback, kind, get, unit = '', dec, unitOf, approximateOf) => ({
  key, kind, unit, unitOf, get, dec,
  ...(approximateOf ? { approximateOf } : {}),
  labelKey: `quantities.field.${key}`,
  get label() { return qLabel(`quantities.field.${key}`, fallback); },
});

// Wrapper voor stavenreeks-specifieke velden binnen de gedeelde 'line-based'-
// categorie: geeft null (lege cel) voor elk ander lijnvormig element.
const srField = (get) => (el) => (el.type === 'stavenreeks' ? get(el) : null);

const MM2 = 'mm\u00B2';
const M2 = 'm\u00B2';

/**
 * Meetwaarden staan in de TEKENEENHEID van het document: bij een mm-schaal dus
 * millimeters en vierkante millimeters. Op het blad rekent formatMeasurement
 * mm² door naar m²; de staat deed dat niet en zette er tóch "m²" boven,
 * waardoor een vlak van 20 m² als 20.000.000 in de lijst kwam. Deze helper
 * past exact dezelfde omrekening toe en geeft de eenheid die er echt bij hoort.
 *
 * Zonder bekende eenheid wordt er niets omgerekend en levert hij `unit: null`.
 */
export function normaliseerMeting(value, unit) {
  if (typeof value !== 'number' || Number.isNaN(value)) return null;
  if (unit === MM2) return { value: value / 1e6, unit: M2 };
  return { value, unit: unit || null };
}

// Getekende vlakken (dus niet de meet-vlakken, die hun exacte waarde al
// dragen) waarvan de oppervlakte uit de geometrie volgt. scaleRegion valt er
// bewust buiten: dat is een hulpobject, geen hoeveelheid.
const GEOMETRISCHE_VLAKKEN = new Set([
  'filledArea', 'polygon', 'cloud', 'cloudPolyline',
  'box', 'mask', 'redaction', 'highlight', 'circle', 'ellipse',
]);

// Oppervlakte in pixels². Boogsegmenten (bulge) worden als rechte segmenten
// benaderd — de meet-vlakken, waar het op aankomt, gaan niet langs dit pad.
// Een extra ring is een gat (trekt af) of een los deel (telt op); die indeling
// komt uit vlak-ringen.js — dezelfde regel die het scherm en het opgeslagen
// bestand volgen (GitHub #457).
function pixelArea(el) {
  // A polygonal takeoff may carry the desktop engine's net area. Rectangles,
  // circles, ellipses, and rectangular clouds keep their exact formulas.
  // While it is the total of the outline the shape has now (engineTotal).
  if (el.type === 'filledArea' || el.type === 'polygon' || el.type === 'cloudPolyline') {
    const engine = engineTotal(el);
    if (engine !== null) return engine;
  }
  const pts = Array.isArray(el.points) ? el.points : null;
  if (pts && pts.length >= 3) return nettoVlakOppervlak(pts, el.holes);
  const w = Math.abs(el.width || 0), h = Math.abs(el.height || 0);
  // A regular polygon is kept as its box: measure the polygon drawn in it,
  // not the box around it.
  if (el.type === 'polygon' && w > 0 && h > 0 && Number.isFinite(el.x) && Number.isFinite(el.y)) {
    const ring = veelhoekGrondvorm(el);
    if (ring.length >= 3) return nettoVlakOppervlak(ring, undefined);
  }
  if (w > 0 && h > 0) {
    return (el.type === 'circle' || el.type === 'ellipse')
      ? Math.PI * (w / 2) * (h / 2)
      : w * h;
  }
  return null;
}

/**
 * Whether the area this schedule gives an element is only approximate: its
 * outline was too heavy to resolve, or the polygon boolean failed, so the
 * number is the sum of its rings and overlapping parts may count twice. The
 * same state the label on the sheet marks with "≈ " (area-rule.js
 * areaState); the value itself is not touched here.
 */
export function areaApproximate(el) {
  if (!el) return false;
  if (el.type === 'measureArea') return typeof el.measureValue === 'number' && areaState(el) === 'approximate';
  if (!GEOMETRISCHE_VLAKKEN.has(el.type)) return false;
  // The paths of pixelArea, in its order.
  if ((el.type === 'filledArea' || el.type === 'polygon' || el.type === 'cloudPolyline')
      && engineTotal(el) !== null) return false;
  const pts = Array.isArray(el.points) ? el.points : null;
  if (pts && pts.length >= 3) {
    const region = vlakRegion(pts, el.holes);
    return !region.invalid && !region.exact;
  }
  return false;
}

// Zonder aangeleverde schaal is geometrie in PDF-paginapunten. Een schaal
// zonder eenheid is echter onvolledig: die mag geen punten of meters claimen.
function geometryUnit(el) {
  if (el.__pxPerUnit == null) return 'pt';
  return Number.isFinite(el.__pxPerUnit) && el.__pxPerUnit > 0
    ? (el.__unit || null) : null;
}

// Oppervlakte + eenheid van een vlak-element.
function areaMeting(el) {
  if (el.type === 'measureArea') {
    return typeof el.measureValue === 'number'
      ? normaliseerMeting(el.measureValue, el.measureUnit)
      : null;
  }
  // Getekende vormen droegen tot nu toe géén oppervlakte: de kolom bleef leeg.
  // De store verrijkt ze met de opgeloste schaal (__pxPerUnit/__unit), net als
  // bij de lengte-kolom, zodat hier een echte hoeveelheid uit komt.
  if (!GEOMETRISCHE_VLAKKEN.has(el.type)) return null;
  const px2 = pixelArea(el);
  if (px2 == null) return null;
  const ppu = (typeof el.__pxPerUnit === 'number' && el.__pxPerUnit > 0) ? el.__pxPerUnit : 1;
  const unit = geometryUnit(el);
  return normaliseerMeting(px2 / (ppu * ppu), unit ? unit + '\u00B2' : null);
}

function areaValue(el) {
  const m = areaMeting(el);
  return m ? m.value : null;
}

function areaUnit(el) {
  const m = areaMeting(el);
  return m ? m.unit : null;
}

const isArc = (el) => el.type === 'arc' && el.radius > 0
  && [el.centerX, el.centerY, el.startAngle, el.endAngle].every(Number.isFinite);

// The angle an arc markup turns through, as it is drawn (clockwise on the page, from its start to its end).
function arcSweep(el) {
  const turn = 2 * Math.PI;
  const sweep = el.endAngle - el.startAngle;
  return sweep >= turn ? turn : ((sweep % turn) + turn) % turn;
}

/**
 * A point on the drawn shape, to look up the page scale there (scale regions
 * and viewports depend on the place): the middle of a line or a box, the
 * mean of its points, the middle of an arc.
 */
export function scaleAnchor(a) {
  if (typeof a.startX === 'number' && typeof a.endX === 'number') {
    return { x: (a.startX + a.endX) / 2, y: (a.startY + a.endY) / 2 };
  }
  if (typeof a.x === 'number' && typeof a.y === 'number'
      && typeof a.width === 'number' && typeof a.height === 'number') {
    return { x: a.x + a.width / 2, y: a.y + a.height / 2 };
  }
  const pts = [a.points, a.path, a.controlPoints].find((list) => Array.isArray(list) && list.length);
  if (pts) {
    const cx = pts.reduce((s, p) => s + (p.x ?? 0), 0) / pts.length;
    const cy = pts.reduce((s, p) => s + (p.y ?? 0), 0) / pts.length;
    return { x: cx, y: cy };
  }
  if (isArc(a)) {
    // The middle of the drawn arc: its centre can lie far outside the detail it is in.
    const mid = a.startAngle + arcSweep(a) / 2;
    return { x: a.centerX + a.radius * Math.cos(mid), y: a.centerY + a.radius * Math.sin(mid) };
  }
  return { x: 0, y: 0 };
}

// Som van de pixel-lengtes van de segmenten van een element. Ondersteunt zowel
// start/eind-geometrie (line/arrow) als een points-array (polyline/wand/spline/
// arc/pen). Retourneert null als er geen bruikbare geometrie is.
function pixelLength(el) {
  if (typeof el.startX === 'number' && typeof el.endX === 'number'
      && typeof el.startY === 'number' && typeof el.endY === 'number') {
    return Math.hypot(el.endX - el.startX, el.endY - el.startY);
  }
  if (isArc(el)) return el.radius * arcSweep(el);
  // A spline keeps the clicked points; its length is that of the curve drawn through them.
  const pts = Array.isArray(el.points) ? el.points
    : Array.isArray(el.path) ? el.path
      : Array.isArray(el.controlPoints) && el.controlPoints.length >= 3 ? sampleSplineArrow(el.controlPoints) : null;
  if (pts && pts.length >= 2) {
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (!a || !b) continue;
      total += Math.hypot((b.x ?? 0) - (a.x ?? 0), (b.y ?? 0) - (a.y ?? 0));
    }
    return total;
  }
  return null;
}

// Lengte in meter (schaal-eenheid) voor een lijnvormig element.
// Meet-annotaties dragen hun waarde al in `measureValue`. Gewone lijnen/pijlen
// (en points-lijnen) hebben die niet: bereken de pixel-lengte uit de coördinaten
// en reken om via de meegegeven schaal (`__pxPerUnit`, in px per schaal-eenheid).
// De store verrijkt elementen met deze schaal, net zoals de meet-tools dat doen
// (zie annotations/measurement.js getMeasureScale). Zonder schaal (bv. in tests
// die 1 px = 1 unit aannemen) valt `__pxPerUnit` terug op 1.
function lengthMeting(el) {
  if ((el.type === 'measureDistance' || el.type === 'measurePerimeter')
      && typeof el.measureValue === 'number') {
    return normaliseerMeting(el.measureValue, el.measureUnit || el.__unit || null);
  }
  const px = pixelLength(el);
  if (px == null) return null;
  const ppu = (typeof el.__pxPerUnit === 'number' && el.__pxPerUnit > 0) ? el.__pxPerUnit : 1;
  return normaliseerMeting(px / ppu, geometryUnit(el));
}

function lengthValue(el) {
  const m = lengthMeting(el);
  return m ? m.value : null;
}

function lengthUnit(el) {
  const m = lengthMeting(el);
  return m ? m.unit : null;
}
// Leesbare naam voor een afbeelding/stempel: expliciete stempelnaam, anders de
// bestandsnaam uit een gekoppeld pad, anders het label. Puur (geen IO).
function imageName(el) {
  if (el.stampName) return el.stampName;
  const p = el.linkedPath || el.fileName || '';
  const base = documentName(String(p));
  return base || el.label || el.subject || '';
}
function realArea(el) {
  const a = areaValue(el);
  if (a == null) return null;
  const d = el.dakhoek || 0;
  return d ? a / Math.cos(d * Math.PI / 180) : a;
}

// Gemeenschappelijke velden voor élke categorie. 'count' (=1 per rij) levert
// Revit-stijl tellingen via groeperen + subtotalen.
const COMMON = [
  F('category', 'Category', 'text', el => categoryLabel(categoryOf(el))),
  F('type', 'Type', 'text', el => typeName(el.type)),
  F('page', 'Page', 'number', el => el.page || 1, '', 0),
  // measureName is de naam die je in het eigenschappenpaneel aan een
  // meet-vlak geeft ("Woonkamer"). Die stond nergens in de staat, waardoor de
  // Label-kolom voor oppervlaktes altijd leeg bleef.
  F('label', 'Label', 'text', el => el.label || el.measureName || el.subject || ''),
  F('color', 'Color', 'text', el => el.color || el.strokeColor || el.fillColor || ''),
  F('ifcCategory', 'IFC category', 'text', el => el.ifcCategory || ''),
  // Space path ("Room ▸ Closet") from the Spaces panel (spaces/model.js withSpacePaths).
  F('space', 'Space', 'text', el => el.__space || ''),
  F('count', 'Count', 'number', () => 1, '', 0),
];

export const FIELD_REGISTRY = {
  'area': [...COMMON,
    F('area', 'Area', 'number', areaValue, '', undefined, areaUnit, areaApproximate),
    F('dakhoek', 'Roof pitch', 'number', el => el.dakhoek || 0, '°', 0),
    F('realArea', 'Actual area', 'number', realArea, '', undefined, areaUnit, areaApproximate),
  ],
  'line-based': [...COMMON,
    F('length', 'Length', 'number', lengthValue, '', undefined, lengthUnit),
    // Wapening (stavenreeks): stuks + strekkende meter. Deze getters geven
    // null voor gewone lijnvormige elementen, zodat die cellen leeg blijven.
    F('barCount', 'Bar count', 'number', srField(el => el.count || 0), '', 0),
    F('barDiameter', 'Diameter', 'number', srField(el => el.diameter || 0), 'mm', 0),
    F('barLength', 'Bar length', 'number', srField(el => el.barLengthMm || 0), 'mm', 0),
    F('totalBarLength', 'Total bar length', 'number', srField(totalBarLengthM), 'm'),
  ],
  'count': [...COMMON,
    F('countCat', 'Count category', 'text', el => el.__countCatName || el.categoryId || ''),
  ],
  'text-annotation': [...COMMON,
    F('text', 'Content', 'text', el => el.text || ''),
    F('fontSize', 'Size', 'number', el => el.fontSize || 0, 'pt', 0),
    F('fontFamily', 'Font', 'text', el => el.fontFamily || ''),
  ],
  'text-built-in': [...COMMON,
    F('text', 'Content', 'text', el => el.text || ''),
    F('fontSize', 'Size', 'number', el => Math.round((el.fontSize || 0) * 10) / 10, 'pt', 1),
  ],
  'symbol': [...COMMON,
    F('thumbnail', 'Preview', 'image', el => el.imageData || null),
    F('symbolId', 'Symbol', 'text', el => el.symbolId || el.stampType || el.stampName || ''),
  ],
  'image': [...COMMON,
    F('thumbnail', 'Preview', 'image', el => el.imageData || null),
    F('imageName', 'File name', 'text', imageName),
    F('width', 'Width', 'number', el => el.originalWidth || el.width || 0, 'px', 0),
    F('height', 'Height', 'number', el => el.originalHeight || el.height || 0, 'px', 0),
  ],
  'other': [...COMMON],
};

/** Unie van velddefinities over geselecteerde categorieën, uniek op key (eerste wint). */
export function fieldsForCategories(cats) {
  const m = new Map();
  for (const c of (cats || [])) {
    for (const f of (FIELD_REGISTRY[c] || [])) {
      if (!m.has(f.key)) m.set(f.key, f);
    }
  }
  return [...m.values()];
}

/** Eén velddefinitie op key, binnen de geselecteerde categorieën. */
export function fieldByKey(cats, key) {
  return fieldsForCategories(cats).find(f => f.key === key) || null;
}
