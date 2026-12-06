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
import { annotProps, panelMode, selectionRev, updateAnnotProp } from '../../stores/propertiesStore.js';
import { panelShown } from '../../stores/leftPanelStore.js';
import { tabletMarkupsOpen, toggleTabletMarkups } from './TabletMarkupsPane.jsx';
import { getTypeDisplayName } from '../../../utils/helpers.js';
import { getMeasureScale } from '../../../annotations/measurement.js';
import { klemMaat } from '../../../annotations/minimummaat.js';
import { propertiesDock, propertiesPaneSize, stepValue } from '../../../core/selection-bar.js';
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
 */
function installSteppers(root, t) {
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
      // Steps count from the value the stepping began with (kept on the
      // field): back to zero steps gives that value back exactly, also an
      // empty ("automatic") field, which a step never turns into a number
      // nobody chose. From empty, + gives the first step above the minimum.
      const raw = input.value;
      if (input.dataset.tppLast !== raw) { input.dataset.tppBase = raw; input.dataset.tppN = '0'; }
      const n = Number(input.dataset.tppN || 0) + dir;
      const base = input.dataset.tppBase ?? '';
      let next;
      if (n === 0) next = base;
      else if (base.trim() === '') {
        if (n < 0) return; // nothing below "automatic"
        const lo = Number.isFinite(Number.parseFloat(input.min)) ? Number.parseFloat(input.min) : 0;
        next = String(lo);
        for (let i = 0; i < n; i++) next = String(stepValue(next, 1, { step: input.step, min: input.min, max: input.max }));
      } else {
        next = String(stepValue(input.value, dir, { step: input.step, min: input.min, max: input.max }));
      }
      input.dataset.tppN = String(n);
      commitInput(input, next);
      input.dataset.tppLast = input.value;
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
  const observer = new MutationObserver(sync);
  observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'readonly'] });
  sync();
  return () => observer.disconnect();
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
  const shown = (key) => { rev(); const a = box(); if (!a) return ''; const n = a[key] / scale(a).k; return Number.isFinite(n) ? String(Number(n.toPrecision(6))) : ''; };
  // A step goes from the STORED size, one shown unit at a time, counted
  // from where the stepping began: − after + gives back the stored value
  // exactly, and the 6 digits shown never round what is stored.
  let run = null; // { id, key, base, n, last }
  const step = (key, dir) => {
    const a = box();
    if (!a || a.locked) return;
    const k = scale(a).k;
    if (!run || run.id !== a.id || run.key !== key || a[key] !== run.last) run = { id: a.id, key, base: a[key], n: 0, last: a[key] };
    const n = run.n + dir;
    const next = n === 0 ? run.base : run.base + n * k;
    if (!(next >= k)) return; // never below one unit
    run.n = n;
    updateAnnotProp(key, klemMaat(next));
    run.last = box()?.[key];
    setRev(rev() + 1);
  };
  const commit = (key, raw) => {
    const a = box();
    const v = Number.parseFloat(String(raw).replace(',', '.'));
    if (a && !a.locked && Number.isFinite(v) && v > 0) updateAnnotProp(key, klemMaat(v * scale(a).k));
    setRev(rev() + 1);
  };
  const Field = (p) => (
    <div class="property-group tpp-size">
      <label for={`tpp-size-${p.key}`}>{t(`tabletSelection.${p.key}`)} ({box() ? scale(box()).unit : ''})</label>
      <button type="button" class="tpp-step tpp-step-down" id={`tpp-${p.key}-down`} disabled={box()?.locked}
        aria-label={t('tabletSelection.decrease', { name: t(`tabletSelection.${p.key}`) })} innerHTML={lucide('minus')}
        onClick={() => step(p.key, -1)} />
      <input type="text" inputmode="decimal" id={`tpp-size-${p.key}`} value={shown(p.key)} disabled={box()?.locked}
        onChange={(e) => commit(p.key, e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
      <button type="button" class="tpp-step tpp-step-up" id={`tpp-${p.key}-up`} disabled={box()?.locked}
        aria-label={t('tabletSelection.increase', { name: t(`tabletSelection.${p.key}`) })} innerHTML={lucide('plus')}
        onClick={() => step(p.key, 1)} />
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
