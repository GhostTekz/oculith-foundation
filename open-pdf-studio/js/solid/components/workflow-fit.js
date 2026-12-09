// How the workflow toolbar's tool row (WorkflowBar.jsx) fits its width.
// Pure, so node tests it (workflows.test.mjs).

// Widths of the tool row (styles/workflow-bar.css): an icon-only button and
// the gap after it, a separator with its margins, the More button.
export const ICON_BUTTON_PX = 31;
export const SEPARATOR_PX = 13;
export const MORE_PX = 76;
export const ROW_PADDING_PX = 8;

/**
 * How the tool row fits `available` px: { compactFrom, visibleCount }.
 * groups: [{ full: width with labels, count: tools }] in order; iconPx,
 * separatorPx and morePx: the widths on screen (default: the desktop's). Groups from
 * compactFrom on show icons only (Infinity = none); tools from visibleCount
 * on move into More (Infinity = none). Pure, for tests.
 */
export function planFit({ available, groups, iconPx = ICON_BUTTON_PX, separatorPx = SEPARATOR_PX, morePx = MORE_PX }) {
  // The tablet's buttons are touch targets (48 px, not 31): the caller
  // passes the widths it measured, else these are the desktop's.
  const ICON = iconPx > 0 ? iconPx : ICON_BUTTON_PX;
  const SEP = separatorPx > 0 ? separatorPx : SEPARATOR_PX;
  const MORE = morePx > 0 ? morePx : MORE_PX;
  const icons = (g) => g.count * ICON;
  const seps = Math.max(0, groups.length - 1) * SEP;
  for (let from = groups.length; from >= 0; from--) {
    const width = seps + groups.reduce((sum, g, i) => sum + (i < from ? g.full : icons(g)), 0);
    if (width <= available) return { compactFrom: from === groups.length ? Infinity : from, visibleCount: Infinity };
  }
  // Icons only and still too wide: cut tools off the end, room for More.
  const room = available - MORE;
  let used = 0;
  let index = 0;
  for (let gi = 0; gi < groups.length; gi++) {
    if (gi > 0) used += SEP;
    for (let k = 0; k < groups[gi].count; k++) {
      if (used + ICON > room) return { compactFrom: 0, visibleCount: Math.max(1, index) };
      used += ICON;
      index++;
    }
  }
  return { compactFrom: 0, visibleCount: Infinity };
}

/**
 * The fit of a row with groups that stay together (a group marked `menu`:
 * the runs on a tablet). While every tool shows, with or without labels,
 * nothing changes. When tools would move into More, a `menu` group leaves
 * the row whole instead and one button with its name, `menuPx` wide,
 * stands at the end of the row beside More: its tools are two taps away at
 * any width, never at the end of More's list. The rest is fitted in the
 * room that is left.
 * groups: [{ full, count, menu?, menuPx? }]; gapPx: the space between a
 * menu button and its neighbour. Returns planFit's { compactFrom,
 * visibleCount }, counted over the groups that stay on the row, and
 * `collapsed`: the indexes (in `groups`) of the groups shown as a button.
 * Pure, for tests.
 */
export function planFitWithMenus({ available, groups, gapPx = 0, ...sizes }) {
  const whole = planFit({ available, groups, ...sizes });
  const collapsed = groups.map((g, i) => (g.menu && g.count > 0 ? i : -1)).filter((i) => i >= 0);
  if (whole.visibleCount === Infinity || !collapsed.length) return { ...whole, collapsed: [] };
  const more = sizes.morePx > 0 ? sizes.morePx : MORE_PX;
  const taken = collapsed.reduce((sum, i) => sum + (groups[i].menuPx > 0 ? groups[i].menuPx : more) + gapPx, 0);
  const rest = groups.filter((_, i) => !collapsed.includes(i));
  return { ...planFit({ available: available - taken, groups: rest, ...sizes }), collapsed };
}
