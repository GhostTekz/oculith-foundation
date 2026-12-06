// The colour swatch of the tablet layout: one component wherever a finger
// picks a colour (the selection bar's colour menu, the tool options' colour
// pop-over, the bar above the keyboard while text is typed).
//
// One size: a touch target of 48 dp (80 dp in glove mode, --tt) with the
// colour drawn 4 dp inside it, so the chips of neighbouring swatches are
// 8 dp apart while the targets leave no dead strip between them. The chosen
// colour has a ring in the accent colour.
//
// SwatchChip is the same chip where a button shows the colour in use (the
// selection bar's colour button, a colour field of the tool options).

import { splitProps } from 'solid-js';

/** Whether `a` and `b` are the same colour as written (#rrggbb, any case). */
export function sameColor(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * A colour to pick.
 * props: color (#rrggbb), selected, onPick(color), label (default the colour),
 *   role ('option' | 'menuitemradio' | undefined: a toggle button), class,
 *   and any data-* attribute.
 */
export function Swatch(props) {
  const [own, rest] = splitProps(props, ['color', 'selected', 'onPick', 'label', 'role', 'class']);
  const state = () => {
    const on = String(!!own.selected);
    if (own.role === 'option') return { 'aria-selected': on };
    if (own.role === 'menuitemradio' || own.role === 'radio') return { 'aria-checked': on };
    return { 'aria-pressed': on };
  };
  return (
    <button type="button" class={`tablet-swatch${own.class ? ` ${own.class}` : ''}`} classList={{ selected: !!own.selected }}
      role={own.role} data-color={own.color} aria-label={own.label || own.color} {...state()} {...rest}
      onClick={() => own.onPick?.(own.color)}>
      <span class="tablet-swatch-chip" style={{ 'background-color': own.color }} />
    </button>
  );
}

/**
 * The colour in use, on a button. props: color (#rrggbb, or null), kind
 * ('none' | 'mixed' when there is no single colour), class.
 */
export function SwatchChip(props) {
  return (
    <span class={`tablet-chip${props.class ? ` ${props.class}` : ''}`}
      classList={{ none: props.kind === 'none', mixed: props.kind === 'mixed' }}
      style={props.color && !props.kind ? { 'background-color': props.color } : undefined} />
  );
}
