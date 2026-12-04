// One tooltip for the shell's toolbars: any element with data-tip (the
// label), optional data-tip-key (its shortcut, shown as keys) and
// data-tip-desc (a line of help) gets a token-styled tooltip after a short
// hover, or when it gets the keyboard focus (:focus-visible), below it (above
// near the bottom edge). No animation; it hides on leave, blur, press, scroll
// and Esc. Mounted once in App.jsx.

import { For, Show, createSignal, onCleanup, onMount } from 'solid-js';
import { Portal } from 'solid-js/web';
import { shortcutParts } from '../commands/shortcut-display.js';

const DELAY_MS = 450;
// A tooltip shown less than this long ago makes the next one show at once
// (moving along a toolbar).
const WARM_MS = 600;

export default function TooltipLayer() {
  const [tip, setTip] = createSignal(null);
  let timer = 0;
  let current = null;
  let hiddenAt = 0;
  let el;

  const place = (target) => {
    const r = target.getBoundingClientRect();
    return { target, label: target.dataset.tip, keys: target.dataset.tipKey || '', desc: target.dataset.tipDesc || '', r };
  };
  const hide = () => {
    clearTimeout(timer);
    if (tip()) hiddenAt = performance.now();
    current = null;
    setTip(null);
  };
  // The last pen or finger event. The browser re-sends hover as a "mouse"
  // pointerover when the layout moves under a still pointer, so shortly
  // after a pen or finger a mouse-type pointerover is that pen or finger.
  let penOrTouchAt = -Infinity;
  const onPenOrTouch = (e) => { if (e.pointerType === 'pen' || e.pointerType === 'touch') penOrTouchAt = performance.now(); };
  const onOver = (e) => {
    // Tooltips follow the mouse only: a hovering pen previews where it
    // lands on the page and a finger has no hover.
    onPenOrTouch(e);
    if (e.pointerType && e.pointerType !== 'mouse') { hide(); return; }
    if (performance.now() - penOrTouchAt < 1500) { hide(); return; }
    show(e.target.closest?.('[data-tip]'));
  };
  // Keyboard focus shows the same label (NN/g: "support both mouse and
  // keyboard hover"); a click's focus does not.
  const onFocusIn = (e) => {
    const target = e.target.closest?.('[data-tip]');
    if (target && target.matches?.(':focus-visible')) show(target);
  };
  const onFocusOut = (e) => { if (current && e.target === current) hide(); };
  const show = (target) => {
    if (target === current) return;
    hide();
    if (!target || !target.dataset.tip) return;
    current = target;
    const warm = performance.now() - hiddenAt < WARM_MS;
    timer = setTimeout(() => {
      if (current !== target || !target.isConnected) return;
      setTip(place(target));
      // Again once the tooltip has its size, to keep it inside the window.
      requestAnimationFrame(() => { if (current === target) setTip(place(target)); });
    }, warm ? 0 : DELAY_MS);
  };
  const onKey = (e) => { if (e.key === 'Escape') hide(); };

  onMount(() => {
    document.addEventListener('pointerover', onOver, true);
    document.addEventListener('pointermove', onPenOrTouch, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', onFocusOut, true);
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('scroll', hide, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', hide);
    onCleanup(() => {
      document.removeEventListener('pointerover', onOver, true);
      document.removeEventListener('pointermove', onPenOrTouch, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', onFocusOut, true);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('scroll', hide, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', hide);
      clearTimeout(timer);
    });
  });

  // Below the element, kept inside the window; above it near the bottom.
  const style = () => {
    const t = tip();
    const w = Math.min(320, Math.max(80, el?.offsetWidth || 160));
    const h = el?.offsetHeight || 28;
    const left = Math.max(4, Math.min(t.r.left + t.r.width / 2 - w / 2, window.innerWidth - w - 4));
    const below = t.r.bottom + 6;
    const top = below + h > window.innerHeight - 4 ? Math.max(4, t.r.top - h - 6) : below;
    return { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` };
  };

  return (
    <Show when={tip()}>
      <Portal>
        <div class="ox-tooltip" role="tooltip" ref={el} style={style()}>
          <div class="ox-tooltip-head">
            <span class="ox-tooltip-label">{tip().label}</span>
            <Show when={tip().keys}>
              <span class="ox-tooltip-keys"><For each={shortcutParts(tip().keys)}>{(k) => <kbd>{k}</kbd>}</For></span>
            </Show>
          </div>
          <Show when={tip().desc}><div class="ox-tooltip-desc">{tip().desc}</div></Show>
        </div>
      </Portal>
    </Show>
  );
}
