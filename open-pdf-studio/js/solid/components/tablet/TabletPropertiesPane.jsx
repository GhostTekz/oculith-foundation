// The Properties panel on a tablet (the desktop keeps it in a panel host).
// Decisions: js/core/selection-bar.js (propertiesDock, stepValue).
//
// It docks by window width, as the window size classes ask: 840 dp and
// wider a side pane that pushes the drawing aside, on the side away from the
// writing hand; 600-839 dp a pane under the drawing; narrower a sheet over
// it. No scrim while docked: the drawing stays live, so a colour or a width
// shows on the markup as it is picked, and a tap on another markup shows
// that one's properties. The body is the same Properties panel as on the
// desktop (one markup or several), laid out for a finger: every field one
// touch target, - and + beside every number, colour swatches 48 dp, labels
// above their fields so nothing scrolls sideways. A Length, Polylength,
// Area or run also lists its measured points as coordinates to enter exactly
// (properties-panel/MeasuredPointsSection.jsx, shared with the desktop).

import { Show, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { getActiveDocument } from '../../../core/state.js';
import { toolStripSide } from '../../stores/tabletStore.js';
import { tabletPropertiesOpen, closeTabletProperties, openTabletProperties } from '../../stores/tabletSelection.js';
import { annotProps, panelMode, selectionRev, updateAnnotProp, exactShown, stepperWrite, stepRunLive, endStepRun } from '../../stores/propertiesStore.js';
import { panelShown } from '../../stores/leftPanelStore.js';
import { tabletMarkupsOpen, toggleTabletMarkups } from './TabletMarkupsPane.jsx';
import { getTypeDisplayName } from '../../../utils/helpers.js';
import { getMeasureScale } from '../../../annotations/measurement.js';
import { klemMaat } from '../../../annotations/minimummaat.js';
import { propertiesDock, propertiesPaneSize, stepField } from '../../../core/selection-bar.js';
import { shownSize, stepSize, enteredSize, LENGTH_UNITS } from '../../../core/box-size-entry.js';
import PropertiesPanel from '../properties-panel/PropertiesPanel.jsx';
import { MeasuredPointsTablet } from '../properties-panel/MeasuredPointsSection.jsx';
import { windowWidth, windowHeight } from '../../stores/windowClassStore.js';

// The app window (not the screen), from the one listener of windowClassStore.
const width = windowWidth;
const height = windowHeight;
const dock = () => propertiesDock(width());

/** Tell a field's own handlers about a value set by a - or + button. */
function commitInput(input, value) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (set) set.call(input, String(value)); else input.value = String(value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

/**
 * - and + beside every number field of the pane (a finger cannot hit the
 * browser's spin arrows, and typing needs the keyboard over the drawing).
 * The fields come and go with the selection, so the buttons are added to
 * whatever number field is there and removed with it.
 *
 * A step counts from the STORED value where the stepping began, never from
 * what a field happens to show (core/selection-bar.js stepField): a field
 * that shows a rounded value names its property in data-prop, and the store
 * gives the value behind it (exactShown). The buttons write through
 * stepperWrite, so the store knows a step from a typed value: only the step
 * back to zero puts back what was stored when the stepping began, also an
 * empty ("automatic") field. A typed value is always the typed value.
 */
function installSteppers(root, t) {
  const runs = new WeakMap();
  const exactOf = (input) => (input.dataset.prop ? exactShown(input.dataset.prop) : null);
  const make = (input, dir) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `tpp-step tpp-step-${dir < 0 ? 'down' : 'up'}`;
    b.innerHTML = lucide(dir < 0 ? 'minus' : 'plus');
    const name = input.closest('.property-group')?.querySelector('label')?.textContent?.trim() || '';
    b.setAttribute('aria-label', t(dir < 0 ? 'tabletSelection.decrease' : 'tabletSelection.increase', { name }));
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (input.disabled || input.readOnly) return;
      const now = () => ({ shown: input.value, exact: exactOf(input), dir, step: input.step, min: input.min, max: input.max });
      let run = runs.get(input) || null;
      let tap = stepField(run, now());
      // Back at zero steps the store puts back what was stored. When its run
      // has ended (the scale changed, something else wrote the markup), there
      // is nothing exact to go back to: the tap is a first step from what is
      // stored now.
      if (tap && tap.run.n === 0 && run?.viaStore && !stepRunLive()) { run = null; tap = stepField(null, now()); }
      if (!tap) return;
      const back = tap.run.n === 0;
      stepperWrite(back ? 'return' : 'step', () => commitInput(input, tap.next));
      if (back) { runs.delete(input); return; }
      const exact = exactOf(input);
      runs.set(input, { ...tap.run, last: exact != null ? exact : input.value, viaStore: stepRunLive() });
    });
    return b;
  };
  const sync = () => {
    for (const input of root.querySelectorAll('input[type=number]:not([data-tpp-step])')) {
      if (input.closest('.tpp-size')) continue;
      input.dataset.tppStep = '1';
      input.setAttribute('inputmode', 'decimal');
      input.before(make(input, -1));
      input.after(make(input, 1));
    }
    for (const b of root.querySelectorAll('button.tpp-step')) {
      if (b.closest('.tpp-size')) continue;
      const input = b.classList.contains('tpp-step-down') ? b.nextElementSibling : b.previousElementSibling;
      if (!input?.matches?.('input[type=number]')) { b.remove(); continue; }
      // Only on a change: writing the same value would wake the observer again.
      const off = input.disabled || input.readOnly;
      if (b.disabled !== off) b.disabled = off;
    }
  };
  // A field entered or left ends its run of steps: what is typed next is a typed value.
  const leave = (e) => { if (e.target?.matches?.('input')) { runs.delete(e.target); endStepRun(); } };
  root.addEventListener('focusin', leave);
  root.addEventListener('focusout', leave);
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'readonly'] });
  sync();
  return () => { observer.disconnect(); root.removeEventListener('focusin', leave); root.removeEventListener('focusout', leave); };
}

/** Width and height of a selected rectangle, in the sheet's units, with - and +. */
function BoxSize() {
  const { t } = useTranslation('common');
  const box = () => {
    selectionRev(); void annotProps.id; void annotProps.width; void annotProps.height;
    if (panelMode() !== 'annotation' || annotProps.type !== 'box') return null;
    const sel = getActiveDocument()?.selectedAnnotations || [];
    return sel.length === 1 && sel[0].type === 'box' ? sel[0] : null;
  };
  const scale = (a) => { const ms = getMeasureScale(a.page, a.x + a.width / 2, a.y + a.height / 2); return { k: ms.pixelsPerUnit || 1, unit: ms.unit || 'pt' }; };
  const [rev, setRev] = createSignal(0);
  const [problem, setProblem] = createSignal(null); // the key of the field whose text is no length
  const shown = (key) => { rev(); const a = box(); if (!a) return ''; return shownSize(a[key], scale(a).k); };
  // A step goes from the STORED size, one shown unit at a time, counted
  // from where the stepping began: − after + gives back the stored value
  // exactly, and the 6 digits shown never round what is stored. A typed size
  // is always the typed size, at the scale in force now.
  let run = null; // core/box-size-entry.js stepSize
  // Another markup selected (also the same one again) ends a run of steps.
  createEffect(on(() => annotProps.id, () => { run = null; }, { defer: true }));
  const step = (key, dir) => {
    const a = box();
    if (!a || a.locked) return;
    const { k, unit } = scale(a);
    const tap = stepSize(run, { id: a.id, key, stored: a[key], k, unit }, dir);
    if (!tap) return; // never below one unit
    updateAnnotProp(key, klemMaat(tap.value));
    run = { ...tap.run, last: box()?.[key] };
    setProblem(null);
    setRev(rev() + 1);
  };
  const commit = (key, raw, input) => {
    const a = box();
    if (!a || a.locked) return;
    run = null; // leaving the field ends a run of steps
    const { k, unit } = scale(a);
    const entry = enteredSize(raw, { stored: a[key], k, unit });
    if (entry.kind === 'invalid') { setProblem(key); return; } // the text stays for the user to correct
    setProblem(null);
    if (entry.kind === 'store') updateAnnotProp(key, entry.value);
    setRev(rev() + 1);
    if (input) input.value = shown(key);
  };
  // Feet and inches need their marks, which the number pad does not have.
  // That is the text keyboard, so autocorrect, suggestions and capitals are off
  // (see TextEditOverlay.jsx): 12' 6" must reach the field as typed.
  const marksKeyboard = () => { const a = box(); const u = a ? scale(a).unit : ''; return u === 'ft' || u === 'in'; };
  const Field = (p) => (
    <div class="property-group tpp-size" classList={{ 'tpp-invalid': problem() === p.key }}>
      <label for={`tpp-size-${p.key}`}>{t(`tabletSelection.${p.key}`)} ({box() ? scale(box()).unit : ''})</label>
      <button type="button" class="tpp-step tpp-step-down" id={`tpp-${p.key}-down`} disabled={box()?.locked}
        aria-label={t('tabletSelection.decrease', { name: t(`tabletSelection.${p.key}`) })} innerHTML={lucide('minus')}
        onClick={() => step(p.key, -1)} />
      <input type="text" inputmode={marksKeyboard() ? 'text' : 'decimal'} autocorrect="off" autocomplete="off" autocapitalize="off"
        id={`tpp-size-${p.key}`} value={shown(p.key)} disabled={box()?.locked}
        aria-invalid={problem() === p.key ? 'true' : undefined}
        aria-describedby={problem() === p.key ? `tpp-size-${p.key}-problem` : undefined}
        onInput={() => { if (problem() === p.key) setProblem(null); }}
        onFocus={() => { run = null; }}
        onChange={(e) => commit(p.key, e.currentTarget.value, e.currentTarget)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
      <button type="button" class="tpp-step tpp-step-up" id={`tpp-${p.key}-up`} disabled={box()?.locked}
        aria-label={t('tabletSelection.increase', { name: t(`tabletSelection.${p.key}`) })} innerHTML={lucide('plus')}
        onClick={() => step(p.key, 1)} />
      <Show when={problem() === p.key}>
        <p class="tpp-problem" id={`tpp-size-${p.key}-problem`} role="alert">
          {t(LENGTH_UNITS.has(scale(box()).unit) ? 'tabletSelection.lengthInvalid' : 'tabletSelection.numberInvalid')}
        </p>
      </Show>
    </div>
  );
  return (
    <Show when={box()}>
      <div class="tpp-size-block" id="tpp-size">
        <Field key="width" />
        <Field key="height" />
      </div>
    </Show>
  );
}

/**
 * Mounted once (TabletShell): what opens and closes the pane besides its own
 * buttons. The Properties tab of the side drawer and the Properties command
 * (Alt+P, F12) show this pane instead; the Markups list and the pane take
 * the same place, so one closes the other.
 */
export function TabletPropertiesControl() {
  createEffect(() => {
    if (!panelShown('properties')) return;
    import('./TabletShell.jsx').then((m) => m.closeDrawers()).catch(() => {});
    openTabletProperties();
  });
  createEffect(on(tabletMarkupsOpen, (open) => { if (open) closeTabletProperties(); }, { defer: true }));
  createEffect(on(tabletPropertiesOpen, (open) => { if (open && tabletMarkupsOpen()) toggleTabletMarkups(false); }, { defer: true }));
  onMount(() => {
    const key = (e) => {
      if (e.key !== 'Escape' || !tabletPropertiesOpen() || dock() !== 'sheet') return;
      if (document.querySelector('.modal-overlay, .context-menu.visible')) return;
      closeTabletProperties();
    };
    window.addEventListener('keydown', key);
    onCleanup(() => window.removeEventListener('keydown', key));
  });
  return null;
}

/**
 * `slot`: 'side' (beside the drawing) or 'bottom' (under it, or the sheet).
 * App.jsx places both; the one for the current dock shows.
 */
export default function TabletPropertiesPane(props) {
  const { t } = useTranslation('common');
  const { t: tp } = useTranslation('properties');
  const mine = () => tabletPropertiesOpen() && (props.slot === 'side' ? dock() === 'side' : dock() !== 'side');
  const title = () => {
    selectionRev();
    if (panelMode() === 'multi') return t('tabletSelection.selected', { count: annotProps.multiCount || 0 });
    if (panelMode() === 'annotation' && annotProps.type) return getTypeDisplayName(annotProps.type);
    return '';
  };
  const size = () => propertiesPaneSize(dock(), width(), height());
  const style = () => (dock() === 'side' ? { width: `${size()}px` } : { height: `${size()}px` });
  let stop = null;
  const bind = (el) => { stop?.(); stop = el ? installSteppers(el, t) : null; };
  onCleanup(() => stop?.());

  return (
    <Show when={mine()}>
      <Show when={dock() === 'sheet'}>
        <div class="tpp-scrim" onClick={closeTabletProperties} />
      </Show>
      <section class={`tpp-pane tpp-${dock()}`} id="tablet-properties" data-dock={dock()} data-side={toolStripSide()}
        aria-label={tp('title')} style={style()}>
        <header class="tpp-header">
          <span class="tpp-title">{tp('title')}</span>
          <span class="tpp-what" id="tpp-what">{title()}</span>
          <button type="button" class="tpp-close" id="tpp-close" aria-label={t('tabletSelection.closeProperties')}
            onClick={closeTabletProperties} innerHTML={lucide('x')} />
        </header>
        <div class="tpp-body" ref={bind}>
          <Show when={panelMode() === 'none'}>
            <p class="tpp-empty" id="tpp-empty">{t('tabletSelection.nothingSelected')}</p>
          </Show>
          <BoxSize />
          <MeasuredPointsTablet />
          <PropertiesPanel />
        </div>
      </section>
    </Show>
  );
}
