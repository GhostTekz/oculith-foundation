// A pop-over for a finger (js/core/tablet-options.js): opens beside the
// button it belongs to, fully on the screen. A tap anywhere else closes it
// and does nothing more (it lands on the layer, not on the page), as does
// Esc. Also hosts the compact desktop colour palette.

import { Portal } from 'solid-js/web';
import { createSignal, onCleanup, onMount } from 'solid-js';
import { placePopover } from '../../../core/tablet-options.js';

export default function TabletPopover(props) {
  const [pos, setPos] = createSignal(null);
  let panel;
  const opener = props.anchor;
  const place = () => {
    const a = props.anchor?.getBoundingClientRect?.();
    if (!a || !panel) return;
    setPos(placePopover(a, { width: panel.offsetWidth, height: panel.scrollHeight },
      { width: window.innerWidth, height: window.innerHeight }, { side: props.side || 'below' }));
  };
  const key = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    props.onClose();
  };
  // A keyboard attached to a tablet must operate the visible choices.
  // Stop shortcuts such as Delete before they reach the drawing. Colour
  // swatches already handle Tab and arrows in TabletOptionFields.
  const inside = (e) => {
    e.stopPropagation();
    if (e.key !== 'Tab' && !e.key?.startsWith('Arrow')) return;
    const options = [...panel.querySelectorAll('button:enabled:not([tabindex="-1"])')];
    if (!options.length) return;
    const index = options.indexOf(document.activeElement);
    const grid = panel.querySelector('.tablet-more-grid, .tablet-presets');
    const columns = grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 1;
    const step = { Tab: e.shiftKey ? -1 : 1, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = index < 0 ? (step < 0 ? -1 : 0) : index + step;
    options.at(next % options.length)?.focus();
  };
  onMount(() => {
    place();
    if (!props.compact) {
      panel.addEventListener('keydown', inside);
      queueMicrotask(() => {
        if (!panel.isConnected || panel.querySelector('.tablet-palette')) return;
        panel.querySelector('button:enabled')?.focus({ preventScroll: true });
      });
    }
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', props.onClose);
  });
  onCleanup(() => {
    panel.removeEventListener('keydown', inside);
    if (!props.compact && panel.contains(document.activeElement)) opener?.focus({ preventScroll: true });
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('resize', props.onClose);
  });
  return (
    <Portal>
      <div class="tablet-pop-layer" classList={{ 'ptb-pop-layer': props.compact }} onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}
        onContextMenu={(e) => e.preventDefault()}>
        <div class={`tablet-pop ${props.class || ''}`} id={props.id} ref={panel} tabIndex={-1} role={props.role || 'dialog'} aria-label={props.label}
          style={pos() ? { left: `${pos().left}px`, top: `${pos().top}px`, 'max-height': `${pos().maxHeight}px` } : { visibility: 'hidden' }}>
          {props.children}
        </div>
      </div>
    </Portal>
  );
}
