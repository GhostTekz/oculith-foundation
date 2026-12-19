import { Show, createMemo, untrack } from 'solid-js';
import { state } from '../../core/state.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { pendingValueChange } from '../../annotations/value-change.js';
import {
  acknowledgeAll, acknowledgeDocumentLine, acknowledgeOne, pendingDocumentLine, pendingInDocument,
  stepValueChange, valueChangeRevision,
} from '../../annotations/value-change-notice.js';
import {
  polygonBoxLine, valueChangeActions, valueChangeStep, valueChangeSummary,
} from '../../annotations/value-change-words.js';
import { shapeAreaText } from '../../annotations/measurement.js';

// The bar above a drawing some of whose stored areas were recalculated when
// it was opened (annotations/value-change.js). It stays until every one has
// been acknowledged: it says how many, steps through them (each is selected
// and shown, with the value it had and why it changed), and acknowledges
// one or all. A document whose regular polygons were scheduled as their
// boxes gets one more line of its own, acknowledged on its own; those
// polygons are not counted among the flagged markups. Acknowledging is a
// step in the history (undo brings the flag back). Buttons only, so it
// works the same under a finger.
export default function ValueChangeBar() {
  const { t } = useTranslation('common');
  const doc = () => state.documents[state.activeDocumentIndex] || null;
  const selectedId = () => doc()?.selectedAnnotation?.id ?? null;
  const pending = createMemo(() => {
    valueChangeRevision();
    selectedId();
    const d = doc();
    // A markup deleted or pasted changes the count as well.
    void d?.annotations?.length;
    return d ? untrack(() => pendingInDocument(d)) : [];
  });
  const polygons = createMemo(() => {
    valueChangeRevision();
    const d = doc();
    void d?.annotations?.length;
    return d ? untrack(() => pendingDocumentLine(d).length) : 0;
  });
  const current = createMemo(() => {
    const id = selectedId();
    const list = pending();
    const at = id == null ? -1 : list.findIndex((a) => a.id === id);
    if (at < 0) return null;
    const record = untrack(() => pendingValueChange(list[at]));
    return record ? { index: at + 1, record, text: untrack(() => (list[at].type === 'measureArea' ? list[at].measureText : shapeAreaText(list[at], doc()))) } : null;
  });
  const words = () => valueChangeActions(t);
  const text = () => {
    const now = current();
    if (!now) return valueChangeSummary(t, pending().length);
    return valueChangeStep(t, {
      index: now.index,
      count: pending().length,
      from: now.record.text || `${now.record.from} ${now.record.unit}`.trim(),
      to: now.text,
      reason: now.record.reason,
    });
  };

  return (
    <>
    <Show when={polygons() > 0}>
      <div class="pdfa-bar value-change-bar value-change-line" role="status" aria-live="polite">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M8 1.5L1 14h14L8 1.5zm0 2.5l5.2 9H2.8L8 4zm-.5 4v3h1V8h-1zm0 4v1h1v-1h-1z" fill="currentColor"/>
        </svg>
        <span class="value-change-text">{polygonBoxLine(t)}</span>
        <button type="button" class="pdfa-bar-action" id="value-change-acknowledge-polygons" onClick={() => acknowledgeDocumentLine()}>{words().acknowledge}</button>
      </div>
    </Show>
    <Show when={pending().length > 0}>
      <div class="pdfa-bar value-change-bar" role="status" aria-live="polite">
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
          <path d="M8 1.5L1 14h14L8 1.5zm0 2.5l5.2 9H2.8L8 4zm-.5 4v3h1V8h-1zm0 4v1h1v-1h-1z" fill="currentColor"/>
        </svg>
        <span class="value-change-text">{text()}</span>
        <Show when={pending().length > 1 && current()}>
          <button type="button" class="pdfa-bar-action" id="value-change-previous" onClick={() => stepValueChange(-1)}>{words().previous}</button>
        </Show>
        <button type="button" class="pdfa-bar-action" id="value-change-next" onClick={() => stepValueChange(1)}>
          {current() ? words().next : words().review}
        </button>
        <Show when={current()}>
          <button type="button" class="pdfa-bar-action" id="value-change-acknowledge" onClick={() => acknowledgeOne()}>{words().acknowledge}</button>
        </Show>
        <button type="button" class="pdfa-bar-action" id="value-change-acknowledge-all" onClick={() => acknowledgeAll()}>{words().acknowledgeAll}</button>
      </div>
    </Show>
    </>
  );
}
