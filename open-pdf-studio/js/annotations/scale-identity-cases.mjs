// The cases of scale-identity.test.mjs: constructed documents that reach
// every level of the scale order, the cases the existing scale tests use
// (schaal-op-punt.test.mjs, measurement-calibration.test.mjs,
// scale-crossing.test.mjs) and the seeded sweep of schaal-op-punt.test.mjs.
// `record(api)` runs all of them through the scale lookups and the
// measurement functions and returns what they gave, every number written
// as the sixteen hex digits of its IEEE-754 bits, so two records are equal
// only when every value is the same bit for bit and every result object has
// the same keys in the same order.
//
// No app import here: the test passes the modules in, so the same file
// records an older commit unchanged.

import { createHash } from 'node:crypto';

const PPU = (n) => 72 / (25.4 * n);

const bits = (n) => {
  const buffer = Buffer.alloc(8);
  buffer.writeDoubleBE(n);
  return `f64:${buffer.toString('hex')}`;
};

/** A copy with every number as its bits; functions and undefined dropped as JSON does. */
export function exact(value) {
  if (typeof value === 'number') return bits(value);
  if (value === undefined) return '(undefined)';
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(exact);
  const out = {};
  for (const key of Object.keys(value)) out[key] = exact(value[key]);
  return out;
}

const region = (props) => ({ type: 'scaleRegion', page: 1, units: 'mm', ...props });
const appViewport = (props) => ({ type: 'viewport', page: 1, unit: 'mm', ...props });
const bar = (props) => ({ type: 'scaleBar', unit: 'mm', ...props });
const detailVp = { x: 500, y: 100, width: 300, height: 200, pixelsPerUnit: PPU(20), unit: 'mm', ratio: '1:20' };
const plan = { x: 0, y: 0, width: 800, height: 600, pixelsPerUnit: PPU(100), unit: 'mm', ratio: '1:100' };
const sheetVp = { x: 0, y: 0, width: 800, height: 600, pixelsPerUnit: PPU(48), unit: 'ft', paginaSchaal: true, eigen: true,
  scaleRatio: 48, ratio: '1 in = 4 ft', precision: 'ft-in-16' };

const distance = (id, x1, y1, x2, y2, more = {}) => ({ id, type: 'measureDistance', page: 1, startX: x1, startY: y1, endX: x2, endY: y2, ...more });
const area = (id, points, more = {}) => ({ id, type: 'measureArea', page: 1, points: points.map(([x, y]) => ({ x, y })), ...more });
const perimeter = (id, points, more = {}) => ({ id, type: 'measurePerimeter', page: 1, points: points.map(([x, y]) => ({ x, y })), ...more });

// The measurements every named document carries: inside the detail, outside
// it, and across its edge.
const measurements = () => [
  distance('d-in', 120, 120, 280, 230),
  distance('d-out', 420, 420, 520, 470),
  distance('d-cross', 150, 150, 330, 150),
  distance('d-own', 120, 120, 280, 230, { measureScale: 2, measureUnit: 'mm' }),
  area('a-in', [[110, 110], [290, 110], [290, 240], [110, 240]]),
  area('a-cross', [[250, 200], [400, 200], [400, 320], [250, 320]]),
  perimeter('p-out', [[400, 400], [500, 400], [500, 500]]),
  perimeter('p-cross', [[150, 150], [330, 150], [330, 400]]),
];

const POINTS = [[200, 170], [150, 150], [300, 250], [100, 100], [330, 150], [600, 200], [650, 250], [450, 450], [799, 599], [-5, -5], [900, 900]];

/** @returns {Array<{name:string, preference?:object|null, doc:() => object}>} */
export function namedCases() {
  const everything = (leave = []) => {
    const has = (name) => !leave.includes(name);
    return {
      currentPage: 1,
      annotations: [
        ...(has('region') ? [region({ id: 'r1', x: 100, y: 100, width: 200, height: 150, scaleString: '1:25', label: 'Detail 3' })] : []),
        ...(has('viewport') ? [appViewport({ id: 'v1', x: 300, y: 100, width: 150, height: 150, pixelsPerUnit: PPU(50) })] : []),
        ...(has('bar') ? [bar({ id: 'b1', page: 1, pixelsPerUnit: PPU(200), unit: 'cm' })] : []),
        ...(has('barElsewhere') ? [bar({ id: 'b3', page: 3, pixelsPerUnit: PPU(250) })] : []),
        ...measurements(),
      ],
      pdfViewports: has('pdfViewport') ? { 1: [detailVp] } : {},
      pageScales: has('page') ? { 1: { pixelsPerUnit: PPU(100), unit: 'mm', method: 'ratio', precision: 0 } } : {},
      measureScale: has('document') ? { pixelsPerUnit: PPU(75), unit: 'mm' } : null,
    };
  };
  const preference = { pixelsPerUnit: PPU(500), unit: 'mm' };
  return [
    // measurement-calibration.test.mjs
    { name: 'nothing set', doc: () => ({ currentPage: 1, annotations: measurements(), measureScale: null }) },
    { name: 'invalid bar and invalid document scale', doc: () => ({ currentPage: 1, measureScale: { pixelsPerUnit: Infinity, unit: 'mm' },
      annotations: [{ type: 'scaleBar', page: 1, pixelsPerUnit: null, unit: '' }, ...measurements()] }) },
    { name: 'unsupported document and preference units', preference: { pixelsPerUnit: 4, unit: 'yards' },
      doc: () => ({ currentPage: 1, annotations: measurements(), measureScale: { pixelsPerUnit: 2, unit: 'furlongs' } }) },
    { name: 'document scale without a unit', doc: () => ({ currentPage: 1, annotations: measurements(), measureScale: { pixelsPerUnit: 2 } }) },
    { name: 'document scale and a region in cm', doc: () => ({ currentPage: 1, measureScale: { pixelsPerUnit: 2, unit: 'mm' },
      annotations: [region({ id: 'region', x: 0, y: 0, width: 100, height: 100, scaleString: '1:100', units: 'cm' }), ...measurements()] }) },
    { name: 'document scale in feet', doc: () => ({ currentPage: 1, annotations: measurements(), measureScale: { pixelsPerUnit: 2, unit: 'ft' } }) },
    // schaal-op-punt.test.mjs
    { name: 'PDF viewports over the document scale', doc: () => ({ currentPage: 1, annotations: measurements(),
      measureScale: { pixelsPerUnit: PPU(100), unit: 'mm' }, pdfViewports: { 1: [plan, detailVp] } }) },
    { name: 'PDF viewport with its own outline', doc: () => ({ currentPage: 1, annotations: measurements(),
      measureScale: { pixelsPerUnit: PPU(100), unit: 'mm' },
      pdfViewports: { 1: [plan, { ...detailVp, veelhoek: [[500, 100], [800, 100], [500, 300]] }] } }) },
    { name: 'app viewport before the PDF viewport', doc: () => ({ currentPage: 1, pdfViewports: { 1: [detailVp] },
      annotations: [appViewport({ x: 500, y: 100, width: 300, height: 200, pixelsPerUnit: PPU(50) }), ...measurements()] }) },
    { name: 'bar on the page before the PDF viewport', doc: () => ({ currentPage: 1, pdfViewports: { 1: [detailVp] },
      annotations: [bar({ page: 1, pixelsPerUnit: PPU(200), unit: 'cm' }), ...measurements()] }) },
    { name: 'bar on another page after the PDF viewport', doc: () => ({ currentPage: 1, pdfViewports: { 1: [detailVp] },
      annotations: [bar({ page: 3, pixelsPerUnit: PPU(200) }), ...measurements()] }) },
    { name: 'bar on another page after the document scale', doc: () => ({ currentPage: 1,
      measureScale: { pixelsPerUnit: PPU(100), unit: 'mm' }, annotations: [bar({ page: 3, pixelsPerUnit: PPU(200) }), ...measurements()] }) },
    { name: 'bar on another page alone', doc: () => ({ currentPage: 1, annotations: [bar({ page: 3, pixelsPerUnit: PPU(200) }), ...measurements()] }) },
    { name: 'unsupported document unit does not mask a bar elsewhere', doc: () => ({ currentPage: 1,
      measureScale: { pixelsPerUnit: 2, unit: 'furlongs' }, annotations: [bar({ page: 2, pixelsPerUnit: 4, unit: 'ft' }), ...measurements()] }) },
    { name: 'invalid sources beside valid ones', doc: () => ({ currentPage: 1, annotations: [
      appViewport({ x: 0, y: 0, width: 100, height: 100, pixelsPerUnit: null, unit: '' }),
      appViewport({ x: 10, y: 10, width: 80, height: 80, pixelsPerUnit: 2, unit: 'cm' }),
      bar({ page: 1, pixelsPerUnit: Infinity }), bar({ page: 1, pixelsPerUnit: 4, unit: 'ft' }), ...measurements()] }) },
    // scale-crossing.test.mjs
    { name: 'page 1:100 with a detail region', doc: () => ({ currentPage: 1, measureScale: null,
      pageScales: { 1: { pixelsPerUnit: PPU(100), unit: 'mm', method: 'ratio' } },
      annotations: [region({ id: 'r1', x: 100, y: 100, width: 200, height: 150, scaleString: '1:20', label: 'Detail 3' }),
        ...measurements(),
        distance('d-chosen-page', 150, 150, 330, 150, { measureScaleChoice: { source: 'page', ppm: PPU(100) * 1000 } }),
        distance('d-chosen-region', 150, 150, 330, 150, { measureScaleChoice: { source: 'region:r1' } }),
        distance('d-chosen-stale', 150, 150, 330, 150, { measureScaleChoice: { source: 'viewport', ppm: 5 } })] }) },
    // Every level of the order, one taken away at a time.
    { name: 'all nine levels', preference, doc: () => everything() },
    { name: 'no bar on the page', preference, doc: () => everything(['bar']) },
    { name: 'no bar on the page, no page scale', preference, doc: () => everything(['bar', 'page']) },
    { name: 'no bar on the page, no page or document scale', preference, doc: () => everything(['bar', 'page', 'document']) },
    { name: 'only the preference and local scales', preference, doc: () => everything(['bar', 'page', 'document', 'barElsewhere']) },
    { name: 'only the preference', preference, doc: () => everything(['region', 'viewport', 'pdfViewport', 'bar', 'page', 'document', 'barElsewhere']) },
    { name: 'preference without a unit', preference: { pixelsPerUnit: 3 },
      doc: () => everything(['region', 'viewport', 'pdfViewport', 'bar', 'page', 'document', 'barElsewhere']) },
    { name: 'only local scales', doc: () => everything(['bar', 'page', 'document', 'barElsewhere']) },
    { name: 'page scale cleared', preference, doc: () => ({ ...everything(['bar']), pageScales: { 1: null } }) },
    { name: 'page scale cleared, bar on the page', preference, doc: () => ({ ...everything(), pageScales: { 1: null } }) },
    { name: 'sheet scale from the file', preference, doc: () => ({ ...everything(['bar', 'page']), pdfViewports: { 1: [sheetVp, detailVp] } }) },
    { name: 'sheet scale from the file behind one set here', preference, doc: () => ({ ...everything(['bar']), pdfViewports: { 1: [sheetVp, detailVp] } }) },
    { name: 'two bars in the document', doc: () => ({ currentPage: 1, annotations: [
      bar({ id: 'b2', page: 2, pixelsPerUnit: PPU(10) }), bar({ id: 'b3', page: 3, pixelsPerUnit: PPU(250) }), ...measurements()] }) },
    { name: 'one bar, on the page', doc: () => ({ currentPage: 1, annotations: [bar({ id: 'b1', page: 1, pixelsPerUnit: PPU(10), unit: 'in' }), ...measurements()] }) },
  ];
}

// The sweep of schaal-op-punt.test.mjs, with page scales added.
function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PAGES = [1, 2, 3];

function randomDocument(r) {
  const pick = (list) => list[Math.floor(r() * list.length)];
  const annotations = [];
  const count = Math.floor(r() * 40);
  for (let i = 0; i < count; i++) {
    const type = pick(['box', 'line', 'viewport', 'viewport', 'scaleBar', 'scaleRegion', 'measureArea']);
    const w = pick([0, 10, 50, 50, 200]);
    annotations.push({
      id: `a${i}`, type, page: pick([1, 2, 3, undefined, NaN, '1']),
      x: Math.floor(r() * 300), y: Math.floor(r() * 300), width: w, height: pick([w, 10, 50, 200]),
      pixelsPerUnit: pick([PPU(20), PPU(50), PPU(100), 0.5, 0, null]), unit: pick(['mm', 'cm', 'ft', '']),
      scaleString: pick(['1:50', '1:100', '']), units: pick(['mm', 'm']),
    });
  }
  const pdfViewports = r() < 0.5 ? {} : {
    1: [{ x: 0, y: 0, width: 150, height: 150, pixelsPerUnit: PPU(75), unit: 'mm' }],
    2: [
      { x: 100, y: 100, width: 200, height: 200, pixelsPerUnit: PPU(25), unit: 'cm' },
      { x: 120, y: 120, width: 50, height: 50, pixelsPerUnit: PPU(10), unit: 'mm' },
    ],
    3: [{ x: 0, y: 0, width: 300, height: 300, pixelsPerUnit: PPU(96), unit: 'ft', paginaSchaal: true }],
  };
  const measureScale = pick([null, undefined, { pixelsPerUnit: 0, unit: 'mm' }, { pixelsPerUnit: PPU(200) }, { pixelsPerUnit: PPU(100), unit: 'm' }]);
  const pageScales = pick([undefined, {}, { 1: null }, { 2: { pixelsPerUnit: PPU(40), unit: 'in', method: 'ratio', precision: 2 } },
    { 1: { pixelsPerUnit: PPU(30), unit: 'mm' }, 3: null }]);
  return { currentPage: pick(PAGES), annotations, pdfViewports, measureScale, pageScales };
}

/**
 * Run every case. `api` is the modules under test:
 * { state, measurement, scaleRegion, schaalOpPunt, scaleEntry, scaleBar }.
 * @returns {{named: Record<string, object>, sweep: {lookups:number, sha256:string}}}
 */
export function record(api) {
  const { state, measurement: m, scaleRegion, schaalOpPunt: sp, scaleEntry, scaleBar } = api;
  const open = (doc, preference = null) => {
    doc.id = doc.id || `identity-${state.documents.length}-${Math.random()}`;
    state.documents = [doc, { id: 'other', currentPage: 1, annotations: [] }];
    state.activeDocumentIndex = 0;
    state.preferences.measureScale = preference;
    state.preferences.measureDisplayUnit = 'auto';
    state.preferences.measureDualUnits = false;
    state.preferences.measureRounding = undefined;
    scaleRegion.invalidateScaleRegionCache();
  };
  const background = () => { state.activeDocumentIndex = 1; scaleRegion.invalidateScaleRegionCache(); };
  const foreground = () => { state.activeDocumentIndex = 0; scaleRegion.invalidateScaleRegionCache(); };

  const lookups = (doc, page, x, y) => {
    foreground();
    const active = {
      schaalOpPunt: sp.schaalOpPunt(doc, page, x, y),
      getScaleForPoint: scaleBar.getScaleForPoint(page, x, y),
      getScaleFromRegion: scaleRegion.getScaleFromRegion(page, x, y),
      getMeasureScale: m.getMeasureScale(page, x, y),
      getMeasureScaleIn: m.getMeasureScaleIn(doc, page, x, y),
    };
    background();
    const other = { getMeasureScaleIn: m.getMeasureScaleIn(doc, page, x, y) };
    foreground();
    return { active, other };
  };

  const named = {};
  for (const c of namedCases()) {
    const doc = c.doc();
    open(doc, c.preference ?? null);
    const out = { points: {}, pages: {}, measured: {}, resolved: {}, stored: {} };
    for (const page of [1, 2, 3]) {
      for (const [x, y] of POINTS) out.points[`${page}:${x},${y}`] = exact(lookups(doc, page, x, y));
      out.pages[page] = exact({
        getMeasureScale: m.getMeasureScale(page),
        status: scaleEntry.pageScaleStatus(doc, page, state.preferences.measureScale),
      });
    }
    out.pages.none = exact(m.getMeasureScale());
    for (const ann of doc.annotations) {
      let result = null;
      if (ann.type === 'measureDistance') result = m.calculateDistance(ann.startX, ann.startY, ann.endX, ann.endY, ann.page, ann.measureScaleChoice || null);
      if (ann.type === 'measureArea') result = m.calculateArea(ann.points, ann.holes, ann.page, ann.measureScaleChoice || null);
      if (ann.type === 'measurePerimeter') result = m.calculatePerimeter(ann.points, ann.page, ann.measureScaleChoice || null);
      if (!result) continue;
      out.measured[ann.id] = exact({ result, text: m.formatMeasurement(result) });
      const resolved = m.measurementScaleOf(ann);
      out.resolved[ann.id] = exact(resolved && { ...resolved, options: resolved.options.map((o) => ({ ...o })) });
      background();
      const elsewhere = m.measurementScaleOf(ann, doc);
      foreground();
      out.resolved[`${ann.id} (background tab)`] = exact(elsewhere && { scale: elsewhere.scale, crossing: elsewhere.crossing, ambiguous: elsewhere.ambiguous });
    }
    // What a recalculation stores on each measurement.
    m.recalculateAllMeasurements();
    for (const ann of state.documents[0].annotations) {
      if (!String(ann.type).startsWith('measure')) continue;
      out.stored[ann.id] = exact({
        measureValue: ann.measureValue, measureUnit: ann.measureUnit, measureText: ann.measureText,
        measureCalibrated: ann.measureCalibrated, measureScale: ann.measureScale, measureScaleChoice: ann.measureScaleChoice,
      });
    }
    named[c.name] = out;
  }

  const hash = createHash('sha256');
  const r = seeded(491);
  let count = 0;
  for (let d = 0; d < 300; d++) {
    const doc = randomDocument(r);
    const preference = r() < 0.3 ? { pixelsPerUnit: PPU(500), unit: 'mm' } : null;
    open(doc, preference);
    for (let p = 0; p < 25; p++) {
      const page = PAGES[Math.floor(r() * PAGES.length)];
      const x = Math.floor(r() * 320) - 10;
      const y = Math.floor(r() * 320) - 10;
      hash.update(JSON.stringify(exact(lookups(doc, page, x, y))));
      hash.update(JSON.stringify(exact(m.calculateDistance(x, y, x + 37, y + 11, page))));
      count++;
    }
    for (const page of PAGES) {
      hash.update(JSON.stringify(exact([m.getMeasureScale(page), scaleEntry.pageScaleStatus(doc, page, preference)])));
    }
    hash.update(JSON.stringify(exact(m.getMeasureScale())));
  }
  state.documents = [];
  state.activeDocumentIndex = -1;
  state.preferences.measureScale = null;
  return { named, sweep: { lookups: count, sha256: hash.digest('hex') } };
}
