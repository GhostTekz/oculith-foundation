// The bar of "name the sheets" on a tablet (sets/sheet-naming-flow.js): the
// offer when an unnamed set opens, the two box steps with what the box reads
// on the sheet shown, and the progress of reading every page, with Cancel.
// Over the top of the page like the other tablet notices; every button is a
// full touch target. It starts under the top of the page area, so a bar of
// the sheet above the page (not editable, markups not read) stays readable
// while the offer waits for its answer.

import { Show, Switch, Match, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import { state } from '../../../core/state.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { namingFlow, answerNamingFlow, offerNamingOnOpen, namingSession } from '../../../sets/sheet-naming-flow.js';
import { noticeTop } from '../../../core/tablet-layout.js';

export default function SheetNamingBar() {
  const { t } = useTranslation('common');
  const flow = namingFlow;
  const activeDoc = () => state.documents[state.activeDocumentIndex] || null;

  // Another drawing came to the front: the step on screen belonged to the
  // one before. An unnamed set that comes to the front is offered naming.
  createEffect(on(() => [activeDoc()?.id, activeDoc()?.pdfDoc], () => {
    const doc = activeDoc();
    const f = flow();
    if (f && f.doc && f.doc !== doc) answerNamingFlow(f.step === 'offer' ? null : 'cancel');
    else if (f && !f.doc && namingSession() && namingSession().doc !== doc) answerNamingFlow('cancel');
    // Its bookmarks are read (loader.js sets this) before the names are judged.
    if (doc?.pdfDoc && typeof doc._bookmarksBron === 'string') queueMicrotask(() => { void offerNamingOnOpen(doc); });
  }));

  // While a box is dragged the bar sits in the top corner of the page area
  // on the side away from the tool strip: a title block is at the bottom or
  // on the right far more often than there, and the sheet can be moved from
  // under it with two fingers. The offer and the progress stay in the middle.
  const [corner, setCorner] = createSignal(null);
  const placeCorner = () => {
    const r = document.getElementById('pdf-container')?.getBoundingClientRect();
    if (!r) { setCorner(null); return; }
    const left = document.documentElement.dataset.hand === 'left' || state.preferences?.tabletHand === 'left';
    setCorner({ top: `${Math.round(r.top + 12)}px`, transform: 'none',
      ...(left ? { right: `${Math.round(window.innerWidth - r.right + 12)}px`, left: 'auto' } : { left: `${Math.round(r.left + 12)}px` }) });
  };
  const boxStep = () => flow()?.step === 'number' || flow()?.step === 'title';
  // The offer and the progress: in the middle, under the top of the page
  // area. A sheet bar that comes or goes moves that top (the page area
  // changes height with it), and the bar follows.
  const [top, setTop] = createSignal(null);
  const placeTop = () => {
    const at = noticeTop(document.getElementById('pdf-container')?.getBoundingClientRect().top ?? null);
    setTop(at === null ? null : { top: `${at}px` });
  };
  const place = () => { placeTop(); if (boxStep()) placeCorner(); };
  createEffect(on(() => flow()?.step, place));
  // Esc cancels a step, as Cancel does (the offer waits for its own answer).
  const onKey = (e) => {
    if (e.key !== 'Escape' || !flow() || flow().step === 'offer') return;
    if (document.querySelector('.modal-overlay, .context-menu.visible, .ws-menu-layer')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    answerNamingFlow('cancel');
  };
  let pageArea = null;
  onMount(() => {
    window.addEventListener('resize', place);
    window.addEventListener('keydown', onKey, true);
    const area = document.getElementById('pdf-container');
    if (area && typeof ResizeObserver === 'function') { pageArea = new ResizeObserver(place); pageArea.observe(area); }
  });
  onCleanup(() => { window.removeEventListener('resize', place); window.removeEventListener('keydown', onKey, true); pageArea?.disconnect(); });

  const read = () => flow()?.read || null;
  const doubt = () => (read()?.doubt === 'edge' ? t('sheetNames.readEdge') : read()?.doubt === 'mixed' ? t('sheetNames.readMixed') : '');
  const Button = (props) => (
    <button type="button" class="tablet-notice-action" id={props.id} disabled={props.disabled}
      classList={{ 'sheet-naming-primary': !!props.primary }} onClick={() => answerNamingFlow(props.answer)}>
      {props.label}
    </button>
  );

  return (
    <Show when={flow()}>
      <div class="tablet-notice sheet-naming-bar" id="sheet-naming-bar" data-step={flow().step} role="status" aria-live="polite"
        style={boxStep() && corner() ? corner() : (top() || undefined)}>
        <Switch>
          <Match when={flow().step === 'offer'}>
            <span class="tablet-notice-text" id="sheet-naming-text">
              {flow().unnamed >= flow().pageCount
                ? t('sheetNames.offerNone', { count: flow().pageCount })
                : t('sheetNames.offerSome', { unnamed: flow().unnamed, count: flow().pageCount })}
            </span>
            <Button id="sheet-naming-not-now" answer="no" label={t('sheetNames.notNow')} />
            <Button id="sheet-naming-yes" answer="yes" primary label={t('sheetNames.offerYes')} />
          </Match>
          <Match when={flow().step === 'number' || flow().step === 'title'}>
            <span class="tablet-notice-text" id="sheet-naming-text">
              <Show when={read()} fallback={
                <>
                  <span>{flow().step === 'title' ? t('sheetNames.stepTitle')
                    : flow().other ? t('sheetNames.stepNumberOther') : t('sheetNames.stepNumber')}</span>
                  <span class="sheet-naming-hint">{t('sheetNames.twoFingers')}</span>
                </>
              }>
                <Show when={read().text} fallback={<span id="sheet-naming-read" data-empty="true">{t('sheetNames.readNothing')}</span>}>
                  <span>{flow().step === 'title' ? t('sheetNames.readTitle') : t('sheetNames.readNumber')}{' '}
                    <strong id="sheet-naming-read">{read().text}</strong></span>
                </Show>
                <Show when={doubt()}><span class="sheet-naming-hint" id="sheet-naming-doubt">{doubt()}</span></Show>
                <Show when={read().text && !doubt()}><span class="sheet-naming-hint">{t('sheetNames.dragAgain')}</span></Show>
              </Show>
            </span>
            <Button id="sheet-naming-cancel" answer="cancel" label={t('cancel')} />
            <Show when={flow().step === 'title'}>
              <Button id="sheet-naming-skip" answer="skip" label={t('sheetNames.skip')} />
            </Show>
            <Button id="sheet-naming-use" answer="use" primary disabled={!read()?.text} label={t('sheetNames.useThis')} />
          </Match>
          <Match when={flow().step === 'reading'}>
            <span class="tablet-notice-text" id="sheet-naming-text">
              <span>{t('sheetNames.reading', { done: flow().done, total: flow().total })}</span>
              <progress id="sheet-naming-progress" max={flow().total} value={flow().done} />
            </span>
            <Button id="sheet-naming-cancel" answer="cancel" label={t('cancel')} />
          </Match>
        </Switch>
      </div>
    </Show>
  );
}
