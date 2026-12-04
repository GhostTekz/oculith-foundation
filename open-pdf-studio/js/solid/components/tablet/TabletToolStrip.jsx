// The tablet tool strip (js/core/tablet-layout.js): one column of tools docked
// on the writing hand's side of the page. Select and Hand, the markup and
// measure tools used most, then undo and redo. Its buttons sit in the middle
// of the edge, away from the screen corners; what does not fit goes into a
// More menu. Every button runs a registry command, as the ribbon does.

import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import {
  getCommand, commandLabel, isCommandEnabled, isCommandChecked, runCommand, commandsVersion,
} from '../../commands/registry.js';
import { openPanelMenu } from '../panels/PanelMenu.jsx';
import { lucide } from '../../data/lucideIcons.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { STRIP_TOOLS, STRIP_FIXED, TABLET_ICONS, fitStrip, touchTargetDp } from '../../../core/tablet-layout.js';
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

export default function TabletToolStrip() {
  const { t } = useTranslation('common');
  const [height, setHeight] = createSignal(10000);
  const known = (id) => id === '|' || !!getCommand(id);
  const tools = createMemo(() => { commandsVersion(); return STRIP_TOOLS.filter(known); });
  const fixed = createMemo(() => { commandsVersion(); return STRIP_FIXED.filter(known); });
  const fitted = createMemo(() => {
    const target = touchTargetDp(gloveMode());
    // The fixed part: the finger-draw button, a separator, undo and redo;
    // and one target left free at the bottom (out of the corner).
    const available = height() - 2 * PAD_PX - (fixed().length + 2) * target - 2 * GAP_PX;
    return fitStrip(tools(), available, { target, gap: GAP_PX });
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

  const openMore = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const items = fitted().overflow.map((id) => {
      if (id === '|') return { separator: true };
      const cmd = getCommand(id);
      return {
        label: commandLabel(cmd, t), icon: cmd.icon, checked: isCommandChecked(cmd),
        disabled: !isCommandEnabled(cmd), run: () => runCommand(id),
      };
    });
    // Beside the strip, toward the page.
    const x = toolStripSide() === 'right' ? r.left - 264 : r.right + 4;
    openPanelMenu(x, r.top, items);
  };

  return (
    <nav class="tablet-strip" ref={bind} data-side={toolStripSide()} role="toolbar"
      aria-orientation="vertical" aria-label={t('tablet.toolStrip')}>
      <div class="tablet-strip-column">
        <For each={fitted().visible}>{(id) => (
          <Show when={id !== '|'} fallback={<span class="tablet-strip-sep" role="separator" />}>
            <StripButton id={id} />
          </Show>
        )}</For>
        <Show when={fitted().overflow.length}>
          <button type="button" class="tablet-strip-btn tablet-strip-more" aria-haspopup="menu"
            aria-label={t('tablet.moreTools')} data-tip={t('tablet.moreTools')}
            data-overflow={fitted().overflow.filter((id) => id !== '|').join(' ')}
            onClick={openMore} innerHTML={TABLET_ICONS.more} />
        </Show>
        <span class="tablet-strip-sep" role="separator" />
        <FingerDrawButton />
        <Show when={fixed().length}>
          <span class="tablet-strip-sep" role="separator" />
          <For each={fixed()}>{(id) => <StripButton id={id} />}</For>
        </Show>
      </div>
    </nav>
  );
}
