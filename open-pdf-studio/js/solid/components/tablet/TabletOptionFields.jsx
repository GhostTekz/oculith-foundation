// The properties row's colour and number fields on a tablet
// (js/core/tablet-options.js). A field is one button that shows the current
// value; a tap opens a pop-over under it:
//
// - colour: the palette as swatches of one touch target each, with No fill
//   (where the field has one) and More Colors;
// - number (line width, opacity, text size): the presets as buttons, and
//   - / + to walk them. Nothing is typed and nothing is as small as the
//   desktop's drop-down arrow.
//
// One tap opens, one tap sets: a preset or a swatch closes the pop-over,
// - / + keep it open. The desktop keeps its own fields (PropertiesToolbar).

import { For, Show, createSignal, createEffect, on, onCleanup } from 'solid-js';
import TabletPopover from './TabletPopover.jsx';
import { Swatch, SwatchChip } from './TabletSwatch.jsx';
import { PALETTE_COLUMNS } from '../../stores/formatStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { stepPresetRun, canStep, valueLabel } from '../../../core/tablet-options.js';
import { selectionRev, stepperWrite, stepRunLive } from '../../stores/propertiesStore.js';

const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || '');

export function TabletColorField(props) {
  const { t } = useTranslation('properties');
  const [anchor, setAnchor] = createSignal(null);
  let custom, palette, customTarget;
  const close = () => {
    anchor()?.focus({ preventScroll: true });
    setAnchor(null);
  };
  // A keyboard user can move between colours without nudging a selection
  // underneath. Keep one colour in the tab order, then No fill and More.
  createEffect(on(selectionRev, () => setAnchor(null), { defer: true }));
  createEffect(() => {
    if (!anchor()) return;
    const buttons = [...palette.querySelectorAll('[data-color]')];
    const focus = (index) => {
      for (const [i, button] of buttons.entries()) button.tabIndex = i === index ? 0 : -1;
      buttons[index]?.focus({ preventScroll: true });
      if (!props.compact) buttons[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };
    // The portal becomes visible after its position has been measured.
    queueMicrotask(() => {
      if (anchor()) focus(Math.max(0, buttons.findIndex((b) => b.classList.contains('selected'))));
    });
    const key = (e) => {
      if (e.key === 'Tab') {
        const actions = [...palette.parentElement.querySelectorAll('[data-action]')];
        const stops = [buttons.find((b) => b.tabIndex === 0), ...actions];
        const current = stops.indexOf(document.activeElement);
        e.preventDefault();
        e.stopImmediatePropagation();
        const next = current < 0 ? (e.shiftKey ? stops.length - 1 : 0) : current + (e.shiftKey ? -1 : 1);
        stops[(next + stops.length) % stops.length].focus();
        return;
      }
      // After a finger tap, touch focus returns to the dialog. Start
      // arrow navigation from the current swatch in that case.
      const index = document.activeElement === palette.parentElement
        ? buttons.findIndex((b) => b.tabIndex === 0) : buttons.indexOf(document.activeElement);
      const rows = PALETTE_COLUMNS[0].length;
      const delta = { ArrowDown: 1, ArrowUp: -1, ArrowRight: rows, ArrowLeft: -rows }[e.key];
      if (!delta) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (index >= 0) focus((index + delta + buttons.length) % buttons.length);
    };
    window.addEventListener('keydown', key, true);
    onCleanup(() => window.removeEventListener('keydown', key, true));
  });
  const chooseCustom = (e) => {
    if (!props.disabled && (!props.compact || customTarget === selectionRev()) &&
        e.target.value !== current()) props.onChange(e.target.value);
  };
  const current = () => (typeof props.color === 'string' ? props.color.toLowerCase() : props.color);
  const chipKind = () => (!props.color ? 'none' : props.color === 'mixed' ? 'mixed' : undefined);
  return (
    <>
      <button type="button" class="tablet-opt-btn tablet-opt-color" style={props.style}
        title={props.label} classList={{ 'ptb-swatch': props.compact, none: !props.color, mixed: props.color === 'mixed', text: props.kind === 'text' }}
        data-option={props.option} data-value={props.color || 'none'} aria-haspopup="dialog" aria-expanded={String(!!anchor())}
        aria-label={props.label} disabled={props.disabled}
        onClick={(e) => setAnchor(anchor() ? null : e.currentTarget)}>
        <Show when={props.kind === 'text'}><span class="tablet-opt-letter" aria-hidden="true">A</span></Show>
        <SwatchChip color={props.color} kind={chipKind()} />
        <Show when={props.compact}><span class="ptb-caret" innerHTML={lucide('chevron-down')} /></Show>
      </button>
      <input ref={custom} type="color" class="tablet-opt-native" tabIndex={-1} aria-hidden="true"
        onInput={chooseCustom} onChange={chooseCustom} />
      <Show when={anchor()}>
        <TabletPopover anchor={anchor()} compact={props.compact} onClose={close} class="tablet-opt-pop" id={`tablet-opt-${props.option}`} label={props.label}>
          <div class="tablet-opt-title">{props.label}
            <Show when={props.compact && isHex(props.color)}><code>{props.color.toUpperCase()}</code></Show>
          </div>
          <div ref={palette} class="tablet-palette" role="listbox" aria-label={props.label}
            style={{ '--tablet-palette-rows': PALETTE_COLUMNS[0].length }}>
            <For each={PALETTE_COLUMNS}>{(column) => (
              <For each={column}>{(color) => (
                <Swatch role="option" color={color} selected={current() === color}
                  onPick={(c) => { close(); props.onChange(c); }} />
              )}</For>
            )}</For>
          </div>
          <div class="tablet-opt-actions">
            <Show when={props.onNone}>
              <button type="button" class="tablet-opt-action" data-action="none" aria-pressed={String(!props.color)}
                onClick={() => { close(); props.onNone(); }}>
                <span class="tablet-opt-icon" innerHTML={lucide('square-x')} />
                <span>{t('toolbar.noFill')}</span>
              </button>
            </Show>
            <button type="button" class="tablet-opt-action" data-action="custom"
              onClick={() => { close(); customTarget = selectionRev(); custom.value = isHex(props.color) ? props.color : '#000000'; custom.click(); }}>
              <span class="tablet-opt-icon" innerHTML={lucide('blend')} />
              <span>{t('moreColors')}</span>
            </button>
          </div>
        </TabletPopover>
      </Show>
    </>
  );
}

export function TabletNumberField(props) {
  const { t } = useTranslation('common');
  const [anchor, setAnchor] = createSignal(null);
  const close = () => setAnchor(null);
  const value = () => props.value();
  const suffix = () => props.suffix || '';
  // Counted from the value the stepping began with, so - after + gives a
  // value between two presets back (tablet-options.js stepPresetRun).
  let run = null;
  const step = (dir) => {
    const tap = stepPresetRun(run, value(), dir, props.presets, props.fallback);
    run = tap.run;
    // Told apart from a typed value (propertiesStore.js stepperWrite): the
    // step back to where the run began puts back exactly what was stored.
    stepperWrite(tap.back && stepRunLive() ? 'return' : 'step', () => props.onChange(tap.next));
  };
  // A line as thick as the width (line width only), up to what a button shows.
  const Sample = (p) => (
    <Show when={props.sample === 'line'}>
      <span class="tablet-opt-line" style={{ height: `${Math.max(1, Math.min(Number(p.value) || 0, 14))}px`, opacity: Number(p.value) > 0 ? 1 : 0.25 }} />
    </Show>
  );
  return (
    <>
      <button type="button" class="tablet-opt-btn tablet-opt-number" style={props.style}
        data-option={props.option} data-value={String(value())} aria-haspopup="dialog" aria-expanded={String(!!anchor())}
        aria-label={`${props.label}: ${valueLabel(value(), suffix())}`} disabled={props.disabled}
        onClick={(e) => setAnchor(anchor() ? null : e.currentTarget)}>
        <Show when={props.icon}><span class="tablet-opt-icon" innerHTML={props.icon} /></Show>
        <Sample value={value()} />
        <span class="tablet-opt-value">{valueLabel(value(), suffix())}</span>
      </button>
      <Show when={anchor()}>
        <TabletPopover anchor={anchor()} onClose={close} class="tablet-opt-pop" id={`tablet-opt-${props.option}`} label={props.label}>
          <div class="tablet-opt-title">{props.label}</div>
          <div class="tablet-stepper" role="group" aria-label={props.label}>
            <button type="button" class="tablet-step" data-step="-1" aria-label={t('tablet.decrease', { name: props.label })}
              disabled={!canStep(value(), -1, props.presets)} onClick={() => step(-1)} innerHTML={lucide('minus')} />
            <output class="tablet-step-value" aria-live="polite">{valueLabel(value(), suffix())}</output>
            <button type="button" class="tablet-step" data-step="1" aria-label={t('tablet.increase', { name: props.label })}
              disabled={!canStep(value(), +1, props.presets)} onClick={() => step(+1)} innerHTML={lucide('plus')} />
          </div>
          <div class="tablet-presets" role="listbox" aria-label={props.label}>
            <For each={props.presets}>{(preset) => (
              <button type="button" class="tablet-preset" role="option" data-preset={preset}
                aria-selected={String(value() === preset)} classList={{ selected: value() === preset }}
                onClick={() => { close(); props.onChange(preset); }}>
                <Sample value={preset} />
                <span>{valueLabel(preset, suffix())}</span>
              </button>
            )}</For>
          </div>
        </TabletPopover>
      </Show>
    </>
  );
}
