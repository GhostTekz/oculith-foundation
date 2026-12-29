// A banner over the sheet when the page is measured with a scale that
// disagrees with its title block, or borrows the document scale while other
// pages carry different ones (annotations/scale-mismatch.js). Shown while
// measuring or when the page has measurements; Review opens Set Scale with
// the printed scale filled in; Dismiss hides it for these scales.
import { createEffect, createMemo, createSignal, on, Show } from 'solid-js';
import { $RAW } from 'solid-js/store';
import { state, getActiveDocument } from '../../../core/state.js';
import { noteProblem } from '../../../core/problem-log.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { pageScaleMismatch, mismatchText, mismatchKey } from '../../../annotations/scale-mismatch.js';

const MEASURE_TYPES = /^(measure|area|perimeter|volume|angle|count|raceway|dimension)/u;
const [dismissed, setDismissed] = createSignal(new Set());

export default function ScaleMismatchBanner() {
  const { t } = useTranslation('common');
  const info = createMemo(() => {
    const doc = getActiveDocument();
    if (!doc?.pdfDoc) return null;
    const page = doc.currentPage || 1;
    // Read the reactive sources the check depends on.
    void doc.pageScales; void doc.measureScale; void doc.scaleProposals; void doc.detectedScale;
    const tool = String(state.currentTool || '');
    // The markups are scanned raw, following only the list's length: through
    // the store every page of markups loading re-read each markup's fields.
    const list = doc.annotations || [];
    void list.length;
    const measuring = tool.startsWith('measure') || (list[$RAW] || list).some((a) => a?.page === page && MEASURE_TYPES.test(String(a.type)) && a.type !== 'count');
    if (!measuring) return null;
    let m = null;
    try { m = pageScaleMismatch(doc, page); } catch { m = null; }
    const key = mismatchKey(doc.id, page, m);
    return m && !dismissed().has(key) ? { m, key, page } : null;
  });
  // How often it shows and what is done about it, in the problem log.
  createEffect(on(() => info()?.key, (key) => { if (key) noteProblem('scale.mismatch', { did: 'shown' }); }));
  const review = async () => {
    noteProblem('scale.mismatch', { did: 'reviewed' });
    const { showSetScaleDialog } = await import('../../../annotations/measurement.js');
    showSetScaleDialog(info()?.page);
  };
  const dismiss = () => {
    noteProblem('scale.mismatch', { did: 'dismissed' });
    setDismissed(new Set([...dismissed(), info()?.key]));
  };

  return (
    <Show when={info()}>
      <div class="scale-mismatch" role="alert">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" /><path d="M12 9v4" /><path d="M12 17h.01" />
        </svg>
        <span class="scale-mismatch-text">{mismatchText(info().m, t)}</span>
        <button type="button" class="pref-btn pref-btn-primary" id="scale-mismatch-review" onClick={review}>{t('scaleMismatch.review')}</button>
        <button type="button" class="pref-btn" onClick={dismiss}>{t('scaleMismatch.dismiss')}</button>
      </div>
    </Show>
  );
}
