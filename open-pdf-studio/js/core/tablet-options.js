// Tool options and tool picking on a tablet: the decisions behind the
// pop-overs of the tool strip (its More grid) and of the properties row
// (colour, line width, opacity, text size). No Solid and no DOM, so the node
// tests cover them. Desktop never reaches any of it.
//
// - a tool behind More that was used last keeps a place on the strip, so
//   the second use is one tap;
// - a pop-over opens beside its button, fully on the screen, never under
//   the button it belongs to;
// - a number is set by a tap on a preset or on - / +, never by typing.

/** Space kept between a pop-over and the screen edge or its button (dp). */
export const POPOVER_MARGIN_DP = 8;
/** Columns of the More grid: labelled tiles, three across. */
export const MORE_GRID_COLUMNS = 3;

/**
 * The strip with a "last used" slot. `fit` is fitStrip()'s { visible,
 * overflow }; `recent` the tool behind More used last (or null); `keep` the
 * number of leading tools that never give way (Select, Hand, Pen).
 *
 * When tools overflow, the last visible tool's place is that slot: it shows
 * `recent` when that tool is in the grid, else the tool that was there.
 * Returns { visible, slot, grid }: `visible` without the slot's tool, `slot`
 * the tool shown in it (null: no slot), `grid` the More grid: the slot's
 * own tool and every overflow tool, in the strip's order, the same whichever
 * tool is in the slot.
 */
export function stripWithRecent(fit, recent = null, { keep = 3 } = {}) {
  const tools = (list) => list.filter((e) => e !== '|');
  const overflow = tools(fit.overflow);
  const shown = tools(fit.visible);
  if (!overflow.length || shown.length <= keep) return { visible: [...fit.visible], slot: null, grid: overflow };
  const last = shown[shown.length - 1];
  const visible = fit.visible.slice(0, fit.visible.lastIndexOf(last));
  while (visible[visible.length - 1] === '|') visible.pop();
  const grid = [last, ...overflow];
  return { visible, slot: grid.includes(recent) ? recent : last, grid };
}

/**
 * Where a pop-over of `size` { width, height } goes for a button at `anchor`
 * { left, top, right, bottom } in a `viewport` { width, height }: { left,
 * top, maxHeight }. `side`: 'below' (under the button, its left edges
 * aligned), 'left' or 'right' (beside it, centred on it). It is moved to
 * stay `margin` px inside the screen; one taller than the screen gets a
 * maxHeight and scrolls.
 */
export function placePopover(anchor, size, viewport, { side = 'below', margin = POPOVER_MARGIN_DP } = {}) {
  const maxHeight = Math.max(0, viewport.height - 2 * margin);
  const height = Math.min(size.height, maxHeight);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, Math.max(lo, hi)));
  let left;
  let top;
  if (side === 'below') {
    left = anchor.left;
    top = anchor.bottom + margin;
    // No room under the button: above it.
    if (top + height > viewport.height - margin && anchor.top - margin - height >= margin) top = anchor.top - margin - height;
  } else {
    left = side === 'left' ? anchor.left - margin - size.width : anchor.right + margin;
    top = (anchor.top + anchor.bottom) / 2 - height / 2;
  }
  return {
    left: Math.round(clamp(left, margin, viewport.width - margin - size.width)),
    top: Math.round(clamp(top, margin, viewport.height - margin - height)),
    maxHeight: Math.round(maxHeight),
  };
}

/**
 * The next value on a ladder of presets: `dir` +1 the next higher one, -1
 * the next lower. A value between two presets moves to the neighbour in
 * that direction; at an end it stays. 'mixed' or no number starts at
 * `fallback`.
 */
export function stepPreset(value, dir, presets, fallback = presets[0]) {
  const ladder = [...presets].sort((a, b) => a - b);
  const v = Number(value);
  if (value === 'mixed' || value === null || value === undefined || value === '' || Number.isNaN(v)) return fallback;
  if (dir > 0) return ladder.find((p) => p > v) ?? ladder[ladder.length - 1];
  return [...ladder].reverse().find((p) => p < v) ?? ladder[0];
}

/**
 * - and + on the ladder, counted from the value the stepping began with: a
 * value between two presets (a 2.5 pt line among 2 and 3) is a rung of its
 * own while the stepping lasts, so + then - gives 2.5 back and not 2.
 * `run` is { base, last } from the tap before, or null; the answer is
 * { run, next, back }.
 */
export function stepPresetRun(run, value, dir, presets, fallback = presets[0]) {
  const v = Number(value);
  const numeric = !(value === 'mixed' || value === null || value === undefined || value === '' || Number.isNaN(v));
  if (!numeric) return { run: null, next: fallback };
  const live = !!run && run.last === v;
  if (!live) run = { base: v, last: v };
  const ladder = presets.includes(run.base) ? presets : [...presets, run.base];
  const next = stepPreset(v, dir, ladder, fallback);
  // `back`: this tap takes a run that had moved back to the value it began with.
  return { run: { base: run.base, last: next }, next, back: live && v !== run.base && next === run.base };
}

/** Can `value` still move in `dir` on the ladder? (for disabling - / +). */
export function canStep(value, dir, presets) {
  const v = Number(value);
  if (value === 'mixed' || Number.isNaN(v)) return true;
  return dir > 0 ? v < Math.max(...presets) : v > Math.min(...presets);
}

/** The text of a number button: '2 pt', '100 %', '—' when mixed. */
export function valueLabel(value, suffix = '') {
  if (value === 'mixed' || value === null || value === undefined || value === '') return '—';
  return suffix ? `${value} ${suffix}` : String(value);
}

/**
 * The tablet's order of the properties row: what an operator changes most
 * comes first, because what does not fit on the row moves to its second
 * line (behind the row's More options button). Ids as in
 * properties-toolbar-fields.js; 'layer' is the row's right end.
 */
export const TABLET_FIELD_ORDER = Object.freeze([
  'typeMenu', 'lineColor', 'lineWidth', 'measureDisplayUnit', 'fillColor', 'opacity', 'lineStyle',
  'fontSize', 'textColor', 'fontStyle', 'startHead', 'endHead', 'hatch',
  'fontFamily', 'textAlign', 'layer',
]);

/** The CSS `order` of a field on the tablet's properties row. */
export function tabletFieldOrder(id) {
  const i = TABLET_FIELD_ORDER.indexOf(id);
  return i < 0 ? TABLET_FIELD_ORDER.length : i;
}

/** Room the row keeps at its right end for the More options button once it wraps: the button and 8 px (styles/tablet.css). */
export const ROW_MORE_ROOM_DP = 56;

/**
 * Which fields of the tablet's properties row are on the row and which are
 * on its further lines, behind the More options button. The row is a
 * wrapping line (styles/tablet.css): it wraps when its fields, their
 * margins and the gaps between them need more than the row has inside its
 * padding; a wrapped row keeps `moreRoom` px at its right end for the
 * button, and its first line takes the fields in order while they fit.
 * `items`: [{ id?, width, marginLeft?, marginRight? }] in the row's order
 * (TABLET_FIELD_ORDER); `width`: the row's inner width with its padding.
 * Returns { wraps, row, more }: the items on the row and behind More.
 * PropertiesToolbar.jsx takes `wraps` from here; the lines themselves are
 * laid out by the stylesheet, which this follows (pure; tested).
 */
export function fitOptionsRow(items, { width, gap = 0, pad = 0, moreRoom = ROW_MORE_ROOM_DP } = {}) {
  const size = (it) => it.width + (it.marginLeft || 0) + (it.marginRight || 0);
  const need = items.reduce((sum, it) => sum + size(it), 0) + gap * Math.max(0, items.length - 1);
  if (need <= width - 2 * pad) return { wraps: false, row: [...items], more: [] };
  const room = width - pad - moreRoom;
  let used = 0;
  let count = 0;
  for (const it of items) {
    const next = used + (count ? gap : 0) + size(it);
    if (next > room && count) break;
    used = next;
    count += 1;
  }
  return { wraps: true, row: items.slice(0, count), more: items.slice(count) };
}
