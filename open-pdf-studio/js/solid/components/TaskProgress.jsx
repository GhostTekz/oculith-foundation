// The progress card of long work (js/core/task-progress.js): the Oculith
// mark, the task, a determinate bar for the whole of it and one for the step
// running, where it is ("Sheet 3 of 38 · Tray"), the time it has taken and,
// once steady, the time left. Cancel (or Esc on the card) stops it.
//
// TaskProgressLayer holds the cards of the drawing area (bottom right; the
// drawing stays usable) and the centred card over the app (work the user
// waits on). PanelTasks sits at the foot of a panel and holds the cards of
// the work that panel started while the panel is on screen.
import { For, Show, createMemo, createSignal, onCleanup, onMount, createEffect } from 'solid-js';
import { Portal } from 'solid-js/web';
import { edition } from '../../editions/active.js';
import {
  anchorPanel, captionOf, isLong, overallShare, percentOf, placeOf, shownTasks, stepLineOf, stepShare, timeLineOf,
} from '../../core/task-progress.js';

// The elapsed time ticks while any card shows.
const [now, setNow] = createSignal(Date.now());
let ticker = 0;
let tickUsers = 0;
function useTicker() {
  tickUsers += 1;
  if (!ticker) ticker = setInterval(() => setNow(Date.now()), 500);
  setNow(Date.now());
  onCleanup(() => {
    tickUsers -= 1;
    if (!tickUsers && ticker) { clearInterval(ticker); ticker = 0; }
  });
}

function Bar(props) {
  const share = () => props.share();
  return (
    <div class="ox-task-bar" classList={{ 'ox-task-bar-step': !!props.step, 'ox-task-bar-any': share() == null }}
      role="progressbar" aria-label={props.label} aria-valuemin="0" aria-valuemax="100"
      aria-valuenow={percentOf(share(), props.ended?.()) ?? undefined} aria-valuetext={props.text?.() || undefined}
      data-task-bar={props.step ? 'step' : 'overall'}>
      <span class="ox-task-fill" style={share() == null ? undefined : { transform: `scaleX(${share()})` }} />
    </div>
  );
}

/**
 * One card. `task()` the current snapshot; `large` for the centred card, which is modal while its work runs
 * and no longer once it has ended: the keys pressed while it says so (Ctrl+Z right after the work) are the
 * drawing's again (global-key-guard.js), not taken by a card that only waits to go.
 */
function TaskCard(props) {
  const t = () => props.task();
  useTicker();
  let card;
  const share = () => overallShare(t());
  const step = () => stepShare(t());
  const stepped = () => t().steps > 1;
  // What a screen reader hears: the task, each new step and how it ended, not every sheet.
  const said = createMemo(() => {
    const x = t();
    if (x.ended === 'done') return `${x.title}: done.`;
    if (x.ended === 'stopped') return `${x.title}: stopped.`;
    if (x.ended === 'failed') return `${x.title} stopped${x.error ? `: ${x.error}` : ''}.`;
    if (x.cancelling) return `${x.title}: stopping.`;
    return [x.title, stepLineOf(x), x.stepLabel].filter(Boolean).join(': ');
  });
  const onKey = (e) => {
    if (e.key !== 'Escape' || !t().cancellable) return;
    e.preventDefault();
    e.stopPropagation();
    t().cancel();
  };
  // The centred card takes the focus (Esc cancels it at once) and is moved by its head.
  const [shift, setShift] = createSignal({ x: 0, y: 0 });
  let before = null;
  onMount(() => {
    if (!props.large) return;
    before = document.activeElement;
    (card.querySelector('[data-task-cancel]') || card).focus({ preventScroll: true });
  });
  // The focus goes back where it was, unless the user moved it elsewhere meanwhile: as soon as the work ends
  // (its card may stay a moment longer, saying how it ended), and again when the card goes.
  const giveBack = () => {
    const at = document.activeElement;
    if (props.large && before?.isConnected && (!at || at === document.body || card?.contains(at))) before.focus?.({ preventScroll: true });
  };
  createEffect(() => { if (t().ended) giveBack(); });
  onCleanup(giveBack);
  const startMove = (e) => {
    if (!props.large || e.button !== 0 || e.target.closest('button')) return;
    const from = { x: e.clientX - shift().x, y: e.clientY - shift().y };
    const head = e.currentTarget;
    head.setPointerCapture?.(e.pointerId);
    const move = (m) => setShift({ x: m.clientX - from.x, y: m.clientY - from.y });
    const up = () => { head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up); };
    head.addEventListener('pointermove', move);
    head.addEventListener('pointerup', up);
    head.addEventListener('pointercancel', up);
  };
  const titleId = () => `${t().id}-title`;
  return (
    <section ref={card} class="ox-task" classList={{ 'ox-task-lg': !!props.large, 'ox-task-ended': !!t().ended, 'ox-task-failed': t().ended === 'failed' }}
      data-task-ended={t().ended || undefined}
      role={props.large ? 'alertdialog' : 'group'} aria-modal={props.large && !t().ended ? 'true' : undefined} aria-labelledby={titleId()}
      tabindex="-1" data-task-progress={t().id} data-task-place={props.place} onKeyDown={onKey}
      style={props.large ? { transform: `translate(${shift().x}px, ${shift().y}px)` } : undefined}>
      <header class="ox-task-head" onPointerDown={startMove}>
        <img class="ox-task-mark" src={edition.logoPath} alt="" draggable={false} />
        <div class="ox-task-names">
          <span class="ox-task-brand">{edition.productName}</span>
          <span class="ox-task-title" id={titleId()} title={t().title} data-task-title>{t().title}</span>
        </div>
        <Show when={t().cancellable && !t().ended}>
          <button type="button" class="ox-task-btn ox-task-cancel" data-task-cancel disabled={t().cancelling}
            title={t().cancelTitle || `${t().cancelLabel} (Esc)`} onClick={() => t().cancel()}>
            {t().cancelling ? 'Stopping…' : t().cancelLabel}
          </button>
        </Show>
        <Show when={t().ended && isLong(t(), now())}>
          <button type="button" class="ox-task-btn" data-task-close title="Close this notice" onClick={() => t().close()}>Close</button>
        </Show>
      </header>
      <Bar share={share} ended={() => t().ended} label={`${t().title}: overall`} text={() => (stepped() ? stepLineOf(t()) : captionOf(t()))} />
      <div class="ox-task-line">
        <span class="ox-task-where" data-task-where>{stepped() ? stepLineOf(t()) : captionOf(t())}</span>
        <Show when={share() != null}><span class="ox-task-pct" data-task-pct>{percentOf(share(), t().ended)}%</span></Show>
      </div>
      <Show when={stepped()}>
        <Bar share={step} ended={() => t().ended} step label={`${t().title}: this step`} text={() => captionOf(t())} />
        <div class="ox-task-line">
          <span class="ox-task-where" data-task-caption title={captionOf(t())}>{captionOf(t())}</span>
        </div>
      </Show>
      <Show when={t().ended === 'failed' ? t().error : t().detail}>
        <div class="ox-task-detail" data-task-detail title={t().ended === 'failed' ? t().error : t().detail}>{t().ended === 'failed' ? t().error : t().detail}</div>
      </Show>
      <div class="ox-task-foot">
        <span class="ox-task-time" data-task-time>{timeLineOf(t(), now())}</span>
        {/* Waited-on work past two minutes can go on while the user works. */}
        <Show when={props.large && !t().ended && isLong(t(), now())}>
          <button type="button" class="ox-task-btn" data-task-background title="Keep it running in the corner of the drawing and use the app meanwhile"
            onClick={() => t().background()}>Run in background</button>
        </Show>
      </div>
      <span class="ox-task-said" role="status" aria-live="polite">{said()}</span>
    </section>
  );
}

function Cards(props) {
  const ids = createMemo(() => shownTasks().filter((t) => props.where(t)).map((t) => t.id));
  const byId = (id) => shownTasks().find((t) => t.id === id);
  return (
    <For each={ids()}>{(id) => {
      // The card goes as its task leaves the list; until then it follows the latest snapshot.
      const [last, setLast] = createSignal(byId(id));
      createEffect(() => { const next = byId(id); if (next) setLast(next); });
      return <TaskCard task={last} large={props.large} place={props.place} />;
    }}</For>
  );
}

/** At the foot of panel `panel`: the cards of the work it started. */
export function PanelTasks(props) {
  onMount(() => onCleanup(anchorPanel(props.panel)));
  const has = () => shownTasks().some((t) => t.panel === props.panel && placeOf(t) === 'panel');
  return (
    <Show when={has()}>
      <div class="ox-task-panel" data-task-panel={props.panel}>
        <Cards where={(t) => t.panel === props.panel && placeOf(t) === 'panel'} place="panel" />
      </div>
    </Show>
  );
}

/** The drawing area's cards and the centred card. */
export default function TaskProgressLayer() {
  const corner = () => shownTasks().some((t) => placeOf(t) === 'canvas');
  const centre = () => shownTasks().some((t) => placeOf(t) === 'center');
  return (
    <>
      <Show when={corner()}>
        <div class="ox-task-corner" data-task-corner>
          <Cards where={(t) => placeOf(t) === 'canvas'} place="canvas" />
        </div>
      </Show>
      <Show when={centre()}>
        <Portal>
          <div class="ox-task-scrim" data-task-scrim>
            <Cards where={(t) => placeOf(t) === 'center'} place="center" large />
          </div>
        </Portal>
      </Show>
    </>
  );
}
