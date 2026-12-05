// A pop-over for a finger (js/core/tablet-options.js): opens beside the
// button it belongs to, fully on the screen. A tap anywhere else closes it
// and does nothing more (it lands on the layer, not on the page), as does
// Esc. Tablet only.

import { Portal } from 'solid-js/web';
import { createSignal, onCleanup, onMount } from 'solid-js';
import { placePopover } from '../../../core/tablet-options.js';

export default function TabletPopover(props) {
  const [pos, setPos] = createSignal(null);
  let panel;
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
  onMount(() => {
    place();
    window.addEventListener('keydown', key, true);
    window.addEventListener('resize', props.onClose);
  });
  onCleanup(() => {
    window.removeEventListener('keydown', key, true);
    window.removeEventListener('resize', props.onClose);
  });
  return (
    <Portal>
      <div class="tablet-pop-layer" onClick={(e) => { if (e.target === e.currentTarget) props.onClose(); }}
        onContextMenu={(e) => e.preventDefault()}>
        <div class={`tablet-pop ${props.class || ''}`} id={props.id} ref={panel} role={props.role || 'dialog'} aria-label={props.label}
          style={pos() ? { left: `${pos().left}px`, top: `${pos().top}px`, 'max-height': `${pos().maxHeight}px` } : { visibility: 'hidden' }}>
          {props.children}
        </div>
      </div>
    </Portal>
  );
}
