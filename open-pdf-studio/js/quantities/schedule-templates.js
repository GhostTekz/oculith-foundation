// Standaard schedule-sjablonen (staten) + omzetting van een engine-resultaat
// naar een tabel-annotatie. Puur, geen UI-deps. De sjablonen leiden hun
// categorieën/velden af uit categories.js zodat ze consistent blijven met de
// bestaande hoeveelheden-functionaliteit.
import { qLabel } from './categories.js';
import { APPROXIMATE_MARK } from '../annotations/area-rule.js';

// Elk sjabloon levert een config die 1-op-1 aan quantities/engine.buildSchedule
// gevoerd kan worden. `nameKey` verwijst naar i18n (namespace 'properties').
export const STANDARD_SCHEDULE_TEMPLATES = [
  {
    id: 'area',
    nameKey: 'schedules.tpl.area',
    config: {
      categories: ['area'],
      fields: ['type', 'page', 'label', 'area', 'count'],
      sort: [{ field: 'type', dir: 'asc', group: true, header: true, footer: true }],
      itemize: true,
    },
  },
  {
    id: 'length',
    nameKey: 'schedules.tpl.length',
    config: {
      categories: ['line-based'],
      fields: ['type', 'page', 'label', 'length', 'count'],
      sort: [{ field: 'type', dir: 'asc', group: true, header: true, footer: true }],
      itemize: true,
    },
  },
  {
    id: 'count',
    nameKey: 'schedules.tpl.count',
    config: {
      categories: ['count'],
      fields: ['countCat', 'page', 'count'],
      sort: [{ field: 'countCat', dir: 'asc', group: true, header: true, footer: true }],
      itemize: false,
    },
  },
  {
    id: 'symbol',
    nameKey: 'schedules.tpl.symbol',
    config: {
      categories: ['symbol'],
      fields: ['symbolId', 'page', 'count'],
      sort: [{ field: 'symbolId', dir: 'asc', group: true, header: true, footer: true }],
      itemize: false,
    },
  },
  {
    id: 'text',
    nameKey: 'schedules.tpl.text',
    config: {
      categories: ['text-annotation'],
      fields: ['text', 'page', 'count'],
      sort: [{ field: 'page', dir: 'asc', group: false }],
      itemize: true,
    },
  },
  {
    id: 'image',
    nameKey: 'schedules.tpl.image',
    config: {
      categories: ['image', 'symbol'],
      fields: ['thumbnail', 'imageName', 'page', 'count'],
      sort: [{ field: 'imageName', dir: 'asc', group: true, header: true, footer: true }],
      itemize: true,
    },
  },
  {
    id: 'full',
    nameKey: 'schedules.tpl.full',
    config: {
      categories: ['area', 'line-based', 'count', 'symbol', 'text-annotation', 'image'],
      fields: ['category', 'type', 'page', 'count'],
      sort: [{ field: 'category', dir: 'asc', group: true, header: true, footer: true }],
      itemize: true,
    },
  },
];

export function getTemplateById(id) {
  return STANDARD_SCHEDULE_TEMPLATES.find(t => t.id === id) || null;
}

// The mark of a value that is only approximate (the one the label on the
// sheet carries, area-rule.js), on a row's cell and on every total it is in.
const approx = (text, on) => (on ? `${APPROXIMATE_MARK}${text}` : text);

/**
 * The sentence under a schedule that has an approximate area, '' for none.
 * It says what happened to that outline; no build lacks the routine.
 */
export function approximateNote(r) {
  if (!r?.grandApproximate && !r?.groups?.some(g => g.approximate || g.rows?.some(row => row.approximate))) return '';
  return qLabel('quantities.approximateNote',
    '\u2248 Not measured exactly: this outline is too heavy or could not be resolved, so its rings were summed and overlapping parts may count twice. Simplify the outline for an exact area.');
}

const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => (values[k] ?? ''));
const MAX_NAMED_OVERLAPS = 5;

/**
 * The note of a schedule whose rows of one group overlap (group-net.js
 * scheduleOverlaps): which rows, the area they share, and that the totals
 * are the sums of the rows all the same. '' when none.
 */
export function overlapNote(r) {
  const list = Array.isArray(r?.overlaps) ? r.overlaps : [];
  if (!list.length) return '';
  const pairs = list.slice(0, MAX_NAMED_OVERLAPS).map((o) => {
    const values = { a: String(o.rows[0]), b: String(o.rows[1]), label: o.label || '', page: String(o.page), area: o.area == null ? '' : `${o.area.toFixed(2)} ${o.unit || ''}`.trim() };
    return o.area == null
      ? fill(qLabel('quantities.overlapPairUnmeasured', 'rows {a} and {b} (“{label}”) may overlap on page {page} (an outline is too heavy to measure)'), values)
      : fill(qLabel('quantities.overlapPair', 'rows {a} and {b} (“{label}”) share {area} on page {page}'), values);
  });
  if (list.length > MAX_NAMED_OVERLAPS) {
    pairs.push(fill(qLabel('quantities.overlapMore', 'and {count} more'), { count: String(list.length - MAX_NAMED_OVERLAPS) }));
  }
  return fill(qLabel('quantities.overlapNote', 'Takeoffs of one kind overlap: {pairs}. Totals are the sum of the rows, so a shared area is in each row that covers it.'),
    { pairs: pairs.join('; ') });
}

// --- Cel-formattering (gelijk aan SchedulePanel zodat plaatsen consistent is) ---
export function formatCell(val, col, row) {
  if (val == null || val === '') return '';
  // Beeldkolom: geef de rauwe data-URL door zodat de canvas-renderer (en de
  // HTML-tabel) er een echte thumbnail van kan tekenen.
  if (col && col.kind === 'image') return String(val);
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return '';
    const text = val.toFixed(col.decimals ?? 0);
    // Mixed or unknown measurement units have no shared column heading.
    // Put the unit beside each value in every preview and export instead.
    const marked = approx(text, row?.approximate?.[col.key] === true);
    if (typeof col.unitOf === 'function' && !col.unit) {
      return `${marked} ${row?.units?.[col.key] || qLabel('quantities.unitUnknown', '(unit unknown)')}`;
    }
    return marked;
  }
  return String(val);
}

/** True als een cel-string een teken-bare afbeelding (data-URL) is. */
export function isImageCell(s) {
  return typeof s === 'string' && s.startsWith('data:image');
}

/**
 * A subtotal or grand total. `approximate` is the group's (or the result's
 * grand) approximate columns: a total that includes an approximate value
 * carries the mark too.
 */
export function fmtTotal(val, col, approximate = null) {
  if (val == null) return col?.unitConflict
    ? qLabel('quantities.mixedUnits', 'Mixed or unknown units') : '';
  return approx(val.toFixed(col.decimals ?? 2) + (col.unit ? ` ${col.unit}` : ''), approximate?.[col?.key] === true);
}

// Zet een buildSchedule-resultaat om naar de tabel-vorm die de scheduleTable-
// annotatie rendert: { columns: string[], rows: {cells, group?, total?, grand?}[] }.
// Retourneert tevens berekende breedte/hoogte in app-space punten.
export function scheduleResultToTable(r, title) {
  const columns = r.columns.map(c => c.label + (c.unit ? ` (${c.unit})` : ''));
  const rows = [];
  for (const g of r.groups) {
    if (g.key !== null) rows.push({ group: true, cells: [`${g.key} (${g.rows.length})`] });
    if (r.itemize) {
      for (const row of g.rows) {
        rows.push({ cells: r.columns.map(c => formatCell(row.vals[c.key], c, row)) });
      }
    }
    rows.push({ total: true, cells: r.columns.map((c, i) => i === 0 ? qLabel('quantities.subtotal', 'Subtotal') : fmtTotal(g.subtotals[c.key], c, g.approximate)) });
  }
  rows.push({ total: true, grand: true, cells: r.columns.map((c, i) => i === 0 ? qLabel('quantities.grandTotal', 'Grand total') : fmtTotal(r.grandTotals[c.key], c, r.grandApproximate)) });

  const width = Math.max(300, columns.length * 90);
  const height = 24 + (rows.length + 1) * 18;
  return { columns, rows, width, height, title: title || qLabel('quantities.title', 'Quantities') };
}
