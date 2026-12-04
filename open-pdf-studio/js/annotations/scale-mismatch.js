// Scale-mismatch warning: the scale a page is measured with disagrees with
// the scale its title block prints ("SCALE: 1/4" = 1'-0"" read by
// scale-proposals.js), or the page has no scale of its own and borrows the
// document's while other pages carry different scales of their own. A
// warning only: it never changes a scale (K-004); the user reviews it.

import { schaalOpPunt, paginaSchaal } from './schaal-op-punt.js';
import { ratioFromPixelsPerUnit, formatRatio } from './scale-entry.js';

export const SCALE_TOLERANCE = 0.02; // 2 %: rounding of printed and calibrated scales

const differ = (a, b, tol) => Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 && Math.abs(a / b - 1) > tol;

/**
 * The comparison on plain numbers (1:N denominators). Returns null or
 *   { kind: 'titleBlock', applied, printed, printedText }
 *   { kind: 'borrowed', applied, others: [N, …] }
 */
export function compareScales({ applied, appliedFrom, printed, printedText = '', ownRatios = [], tolerance = SCALE_TOLERANCE }) {
  if (!Number.isFinite(applied) || applied <= 0) return null;
  if (differ(applied, printed, tolerance)) return { kind: 'titleBlock', applied, printed, printedText };
  if (appliedFrom === 'document' && !(Number.isFinite(printed) && printed > 0)) {
    const others = [...new Set(ownRatios.filter((r) => differ(r, applied, tolerance)).map((r) => Math.round(r * 100) / 100))];
    if (others.length) return { kind: 'borrowed', applied, others };
  }
  return null;
}

/** The printed scale of a page: its title-block proposal (any status), or page 1's detected scale. */
function printedScale(doc, page) {
  const p = doc?.scaleProposals?.[page]?.pageScale;
  if (p && Number(p.ratio) > 0 && p.status !== 'rejected') return { ratio: Number(p.ratio), text: p.text || p.sourceText || '' };
  if (page === 1 && Number(doc?.detectedScale?.ratio) > 0) return { ratio: Number(doc.detectedScale.ratio), text: doc.detectedScale.scaleText || '' };
  return null;
}

/** The mismatch of one page of a document (see compareScales), or null. */
export function pageScaleMismatch(doc, page, { pageCount = 0 } = {}) {
  if (!doc || !(page > 0)) return null;
  const scale = schaalOpPunt(doc, page, NaN, NaN);
  if (!scale || !['page', 'document'].includes(scale.method)) return null; // regions and viewports are point-specific
  const applied = ratioFromPixelsPerUnit(scale.pixelsPerUnit, scale.unit);
  const printed = printedScale(doc, page);
  const ownRatios = [];
  const n = pageCount || doc.pdfDoc?.numPages || 0;
  for (let p = 1; p <= n; p++) {
    if (p === page) continue;
    const own = paginaSchaal(doc, p);
    const r = own ? ratioFromPixelsPerUnit(own.pixelsPerUnit, own.unit) : null;
    if (r) ownRatios.push(r);
  }
  return compareScales({ applied, appliedFrom: scale.method, printed: printed?.ratio, printedText: printed?.text, ownRatios });
}

/** A short text for the warning (t: common translations). */
export function mismatchText(m, t) {
  if (!m) return '';
  if (m.kind === 'titleBlock') {
    return t('scaleMismatch.titleBlock', { applied: formatRatio(m.applied), printed: formatRatio(m.printed), text: m.printedText || formatRatio(m.printed) });
  }
  return t('scaleMismatch.borrowed', { applied: formatRatio(m.applied), others: m.others.map(formatRatio).join(', ') });
}

/** A key so a dismissed warning stays dismissed for the same scales. */
export const mismatchKey = (docId, page, m) => (m ? `${docId}:${page}:${m.kind}:${Math.round(m.applied * 100)}:${Math.round((m.printed || 0) * 100)}` : '');
