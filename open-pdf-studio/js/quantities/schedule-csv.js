// Hoeveelheden — CSV-export van een engine-resultaat (puur, geen UI/IO-deps).
// Kolommen → koppen, groepen → subtotaal-regels, eindtotaal. Beeldkolommen
// exporteren geen (enorme) data-URL maar een korte placeholder.
import { approximateNote, formatCell, fmtTotal, isImageCell, overlapNote } from './schedule-templates.js';
import { qLabel } from './categories.js';

function csvCell(s) {
  s = String(s ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Cel-tekst voor CSV: beeld-data-URL's worden vervangen door een placeholder
// zodat het bestand leesbaar/klein blijft. A number is written without the
// approximate mark: the mark has a column of its own (markColumns).
function textCell(row, col) {
  if (col.kind === 'image') {
    const v = row.vals[col.key];
    return isImageCell(v) ? qLabel('quantities.imageCell', '[image]') : '';
  }
  return formatCell(row.vals[col.key], col, row.approximate ? { ...row, approximate: undefined } : row);
}

// The columns with a value that is only approximate somewhere in the
// schedule (a row, a subtotal or the grand total), as a Set of keys. Each
// gets a column of its own right after it; an exact schedule gets none, so
// its CSV is what it always was.
function markColumns(r) {
  const keys = new Set(Object.keys(r.grandApproximate || {}));
  for (const g of r.groups || []) {
    for (const k of Object.keys(g.approximate || {})) keys.add(k);
    for (const row of g.rows || []) for (const k of Object.keys(row.approximate || {})) keys.add(k);
  }
  return keys;
}

/**
 * Bouw een CSV-string uit een buildSchedule-resultaat.
 * @param {object} r  resultaat van buildSchedule (columns/groups/grandTotals/itemize)
 * @returns {string}  CSV-inhoud (LF-gescheiden)
 *   Every value cell is the number as the schedule shows it. A column with
 *   an approximate value (an area whose rings were summed) is followed by a
 *   column "<name>: approximate" that holds the mark on each row and total
 *   that is approximate, and is empty elsewhere.
 */
export function scheduleResultToCsv(r) {
  if (!r || !r.columns || !r.columns.length) return '';
  const cols = r.columns;
  const marked = markColumns(r);
  const word = marked.size ? qLabel('quantities.approximateCell', '\u2248 approximate') : '';
  // One line: each column's cell, and after a marked column whether this line's value is approximate.
  const line = (cellOf, approximate) => cols.flatMap((c, i) => {
    const cell = csvCell(cellOf(c, i));
    return marked.has(c.key) ? [cell, approximate?.[c.key] ? csvCell(word) : ''] : [cell];
  }).join(',');
  const header = (c) => c.label + (c.unit ? ` (${c.unit})` : '');
  // Header: the mark's column is named after the column it marks.
  const lines = [cols.flatMap(c => marked.has(c.key)
    ? [csvCell(header(c)), csvCell(`${c.label}: ${qLabel('quantities.approximateColumn', 'approximate')}`)]
    : [csvCell(header(c))]).join(',')];
  for (const g of r.groups) {
    if (g.key !== null) lines.push(csvCell(`${g.key} (${g.rows.length})`));
    if (r.itemize) {
      for (const row of g.rows) lines.push(line((c) => textCell(row, c), row.approximate));
    }
    lines.push(line((c, i) => i === 0 ? qLabel('quantities.subtotal', 'Subtotal') : fmtTotal(g.subtotals[c.key], c), g.approximate));
  }
  lines.push(line((c, i) => i === 0 ? qLabel('quantities.grandTotal', 'Grand total') : fmtTotal(r.grandTotals[c.key], c), r.grandApproximate));
  // A schedule with an approximate area says what the mark means, in a
  // last line of its own; a schedule without one is unchanged.
  const note = approximateNote(r);
  if (note) lines.push(csvCell(note));
  const overlaps = overlapNote(r);
  if (overlaps) lines.push(csvCell(overlaps));
  return lines.join('\n');
}
