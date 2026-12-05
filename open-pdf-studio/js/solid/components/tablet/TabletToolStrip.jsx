// The tablet tool strip (js/core/tablet-layout.js): one column of tools docked
// on the writing hand's side of the page. Select and Hand, the markup and
// measure tools used most, then undo and redo. Its buttons sit in the middle
// of the edge, away from the screen corners; what does not fit goes behind
// More: a grid of labelled tiles beside the strip. The tool behind More that
// was used last keeps the place above More (js/core/tablet-options.js), so
// using it again is one tap. Every button runs a registry command, as the
// ribbon does.

import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from 'solid-js';
import {
  getCommand, commandLabel, isCommandEnabled, isCommandChecked, runCommand, commandsVersion,
} from '../../commands/registry.js';
import TabletPopover from './TabletPopover.jsx';
import { lucide } from '../../data/lucideIcons.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { STRIP_TOOLS, STRIP_FIXED, TABLET_ICONS, GLOVE_MUST, fitStrip, stripMetrics, gloveStripLayout } from '../../../core/tablet-layout.js';
import { stripWithRecent, MORE_GRID_COLUMNS } from '../../../core/tablet-options.js';
import { gloveMode, toolStripSide } from '../../stores/tabletStore.js';
import { state } from '../../../core/state.js';
import { savePreferences } from '../../../core/preferences.js';
import { fingerDraws } from '../../../input/pointer-policy.js';

/** Does a finger draw now (Preferences > Pen and touch, Auto resolved)? */
export const fingerDrawsNow = () => fingerDraws(state.preferences || {}, { tablet: true });

/** The strip's finger-draw button: on -> Never, off -> Always (overrides Auto). */
export function toggleFingerDraw() {
  if (!state.preferences) return;
  state.preferences.fingerDraw = fingerDrawsNow() ? 'never' : 'always';
  savePreferences();
}

function FingerDrawButton() {
  const { t } = useTranslation('common');
  const on = () => fingerDrawsNow();
  const label = () => t(on() ? 'tablet.fingerDrawOn' : 'tablet.fingerDrawOff');
  return (
    <button type="button" class="tablet-strip-btn tablet-finger-draw" classList={{ active: on() }}
      aria-pressed={String(on())} aria-label={label()} data-tip={label()} data-finger-draw={on() ? 'on' : 'off'}
      onClick={toggleFingerDraw} innerHTML={on() ? TABLET_ICONS.fingerDraw : TABLET_ICONS.fingerPan} />
  );
}

// The tool behind More used last: kept on this tablet across sessions.
const RECENT_KEY = 'ocudraw.tablet.recentTool';
const readRecent = () => { try { return localStorage.getItem(RECENT_KEY) || null; } catch { return null; } };
const writeRecent = (id) => { try { localStorage.setItem(RECENT_KEY, id); } catch { /* private storage: this session only */ } };

const GAP_PX = 9;     // a separator
const PAD_PX = 16;    // kept free at each end of the column (corners)

function StripButton(props) {
  const { t } = useTranslation('common');
  const cmd = () => getCommand(props.id);
  const label = () => commandLabel(cmd(), t);
  const checked = () => isCommandChecked(cmd());
  return (
    <button type="button" class="tablet-strip-btn" classList={{ active: !!checked() }}
      data-command={props.id} aria-label={label()} data-tip={label()} data-tip-key={cmd().shortcut || ''}
      aria-pressed={checked() === undefined ? undefined : String(!!checked())}
      disabled={!isCommandEnabled(cmd())}
      onClick={() => runCommand(props.id)}
      innerHTML={cmd().icon || lucide('square')} />
  );
}

/** A tile of the More grid: the tool's icon over its name. */
function MoreTile(props) {
  const { t } = useTranslation('common');
  const cmd = () => getCommand(props.id);
  const checked = () => !!isCommandChecked(cmd());
  return (
    <button type="button" class="tablet-more-tile" classList={{ active: checked() }} role="menuitemradio"
      data-command={props.id} aria-checked={String(checked())} disabled={!isCommandEnabled(cmd())}
      onClick={() => { props.onPick(); runCommand(props.id); }}>
      <span class="tablet-more-icon" innerHTML={cmd().icon || lucide('square')} />
      <span class="tablet-more-label">{commandLabel(cmd(), t)}</span>
    </button>
  );
}

export default function TabletToolStrip() {
  const { t } = useTranslation('common');
  const [height, setHeight] = createSignal(10000);
  const known = (id) => id === '|' || !!getCommand(id);
  const tools = createMemo(() => { commandsVersion(); return STRIP_TOOLS.filter(known); });
  const fixed = createMemo(() => { commandsVersion(); return STRIP_FIXED.filter(known); });
  const metrics = createMemo(() => stripMetrics(gloveMode(), tools(), height(), { fixedCount: fixed().length + 1, pad: PAD_PX, gap: GAP_PX }));
  const fitted = createMemo(() => {
    const { target, spacing } = metrics();
    // The fixed part: the finger-draw button, a separator, undo and redo;
    // and one target left free at the bottom (out of the corner).
    const available = height() - 2 * PAD_PX - (fixed().length + 2) * (target + spacing) - 2 * GAP_PX;
    return fitStrip(tools(), available, { target, gap: GAP_PX, spacing });
  });
  // Glove mode: one or two columns (core/tablet-layout.js gloveStripLayout).
  const current = createMemo(() => { commandsVersion(); state.currentTool; return tools().find((id) => id !== '|' && isCommandChecked(getCommand(id))) || null; });
  const [recent, setRecent] = createSignal(readRecent());
  // The strip with the place above More for the tool behind More used last.
  const slotted = createMemo(() => stripWithRecent(fitted(), recent(), { keep: GLOVE_MUST.length }));
  const gloveOptions = () => ({ fixedCount: fixed().length + 1, pad: PAD_PX });
  // Glove mode keeps the current tool on the strip; while that is Select,
  // Hand or Pen, the tool behind More used last has that place.
  const gloveBase = createMemo(() => (gloveMode() ? gloveStripLayout(tools(), height(), gloveOptions()) : null));
  const glove = createMemo(() => {
    if (!gloveMode()) return null;
    const base = gloveBase();
    const now = current();
    const kept = now && !base.overflow.includes(now) && base.overflow.includes(recent()) ? recent() : now;
    return gloveStripLayout(tools(), height(), { ...gloveOptions(), current: kept });
  });
  const overflowIds = () => (glove() ? glove().overflow : slotted().grid);
  // A tool behind More became the current one (from the grid, the ribbon or
  // the Tool Chest): it is the one used last.
  createEffect(() => {
    const now = current();
    if (!now) return;
    const behind = untrack(() => (gloveMode() ? gloveBase().overflow : slotted().grid));
    if (behind.includes(now) && untrack(recent) !== now) { setRecent(now); writeRecent(now); }
  });

  let observer = null;
  const bind = (el) => {
    observer?.disconnect();
    if (!el) return;
    observer = new ResizeObserver(() => setHeight(el.clientHeight));
    observer.observe(el);
    setHeight(el.clientHeight);
  };
  onCleanup(() => observer?.disconnect());

  // More: a grid of labelled tiles beside the strip, toward the page.
  const [moreAnchor, setMoreAnchor] = createSignal(null);
  const closeMore = () => setMoreAnchor(null);
  const More = () => (
    <button type="button" class="tablet-strip-btn tablet-strip-more" aria-haspopup="menu"
      aria-expanded={String(!!moreAnchor())}
      aria-label={t('tablet.moreTools')} data-tip={t('tablet.moreTools')}
      data-overflow={overflowIds().join(' ')}
      onClick={(e) => setMoreAnchor(moreAnchor() ? null : e.currentTarget)} innerHTML={TABLET_ICONS.more} />
  );
  const Fixed = () => (
    <>
      <span class="tablet-strip-sep" role="separator" />
      <FingerDrawButton />
      <Show when={fixed().length}>
        <span class="tablet-strip-sep" role="separator" />
        <For each={fixed()}>{(id) => <StripButton id={id} />}</For>
      </Show>
    </>
  );

  return (
    <nav class="tablet-strip" ref={bind} data-side={toolStripSide()} role="toolbar"
      aria-orientation="vertical" aria-label={t('tablet.toolStrip')}
      data-target={glove() ? 96 : metrics().target} data-columns={glove()?.columns || 1} data-corner={glove() && !glove().corner ? '0' : '1'}
      data-fit={glove() ? glove().outer.length + glove().inner.length : slotted().visible.filter((id) => id !== '|').length + (slotted().slot ? 1 : 0)}
      style={{ '--tt-strip': `${glove() ? 96 : metrics().target}px`, '--tt-strip-gap': `${glove() ? 20 : metrics().spacing}px` }}>
      <Show when={glove()} fallback={
        <div class="tablet-strip-column">
          <For each={slotted().visible}>{(id) => (
            <Show when={id !== '|'} fallback={<span class="tablet-strip-sep" role="separator" />}>
              <StripButton id={id} />
            </Show>
          )}</For>
          <Show when={slotted().slot} keyed>{(id) => <span class="tablet-strip-recent" data-recent={id}><StripButton id={id} /></span>}</Show>
          <Show when={slotted().grid.length}><More /></Show>
          <Fixed />
        </div>
      }>
        {/* The inner column (toward the page) first in the DOM; CSS puts the outer one at the screen edge. */}
        <Show when={glove().columns === 2}>
          <div class="tablet-strip-column tablet-strip-inner">
            <For each={glove().inner}>{(id) => <StripButton id={id} />}</For>
            <Show when={glove().overflow.length}><More /></Show>
          </div>
        </Show>
        <div class="tablet-strip-column tablet-strip-outer">
          <For each={glove().outer}>{(id) => <StripButton id={id} />}</For>
          <Show when={glove().columns === 1 && glove().overflow.length}><More /></Show>
          <Fixed />
        </div>
      </Show>
      <Show when={moreAnchor()}>
        <TabletPopover anchor={moreAnchor()} side={toolStripSide() === 'right' ? 'left' : 'right'} onClose={closeMore}
          id="tablet-more-tools" class="tablet-more" role="menu" label={t('tablet.moreTools')}>
          <div class="tablet-more-grid" style={{ '--tablet-more-columns': Math.min(MORE_GRID_COLUMNS, overflowIds().length) }}>
            <For each={overflowIds()}>{(id) => <MoreTile id={id} onPick={closeMore} />}</For>
          </div>
        </TabletPopover>
      </Show>
    </nav>
  );
}
