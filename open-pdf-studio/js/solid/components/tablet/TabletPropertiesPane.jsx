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
// above their fields so nothing scrolls sideways. A Length, Polylength or
// Area also lists its measured points as coordinates to enter exactly.

import { For, Show, createEffect, createSignal, on, onCleanup, onMount } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { getActiveDocument } from '../../../core/state.js';
import { toolStripSide } from '../../stores/tabletStore.js';
import { tabletPropertiesOpen, closeTabletProperties, openTabletProperties } from '../../stores/tabletSelection.js';
import { annotProps, panelMode, selectionRev, updateAnnotProp } from '../../stores/propertiesStore.js';
import { panelShown } from '../../stores/leftPanelStore.js';
import { tabletMarkupsOpen, toggleTabletMarkups } from './TabletMarkupsPane.jsx';
import { getTypeDisplayName } from '../../../utils/helpers.js';
import { getMeasureScale, measurementScaleOf } from '../../../annotations/measurement.js';
import {
  hasMeasuredPoints, measuredPoints, placeMeasuredPoint, coordPrecision, coordStep, formatCoord, parseCoord,
  toCoord, fromCoord,
} from '../../../annotations/measured-points.js';
import { refreshMeasuredValue } from '../../../annotations/transforms.js';
import { cloneAnnotation } from '../../../annotations/factory.js';
import { recordModify } from '../../../core/undo-manager.js';
import { klemMaat } from '../../../annotations/minimummaat.js';
import { propertiesDock, propertiesPaneSize, stepValue } from '../../../core/selection-bar.js';
import PropertiesPanel from '../properties-panel/PropertiesPanel.jsx';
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

// Where the coordinates of measured points count from: the page's top left
// (as the status bar), the measurement's first point, or the 2D cursor.
const [coordOrigin, setCoordOrigin] = createSignal('page');

/** The scale a measurement's coordinates are in: { k (points per unit), unit, precision }. */
function coordScale(a) {
  if (a.type === 'measureDistance' && Number(a.measureScale) > 0) {
    // A dimension with a scale of its own (value = points x measureScale).
    return { k: 1 / Number(a.measureScale), unit: a.measureUnit || 'mm', precision: coordPrecision(a.measureUnit || 'mm', undefined, a.measurePrecision) };
  }
  const sc = measurementScaleOf(a)?.scale || getMeasureScale(a.page);
  const calibrated = sc && sc.calibrated !== false && sc.pixelsPerUnit > 0;
  const unit = calibrated ? sc.unit : 'pt';
  const k = calibrated ? sc.pixelsPerUnit : 1;
  return { k, unit, precision: coordPrecision(unit, calibrated ? sc.precision : undefined, a.measurePrecision) };
}

/**
 * The measured points of a selected Length, Polylength or Area, each as X
 * and Y in the drawing's units, with - and + (one shown step) and typed
 * entry. A typed value moves the stored point exactly there; what is shown
 * is rounded, what is stored never is.
 */
function MeasuredPoints() {
  const { t } = useTranslation('common');
  const [rev, setRev] = createSignal(0);
  const ann = () => {
    rev(); selectionRev(); void annotProps.id; void annotProps.measureText;
    if (panelMode() !== 'annotation') return null;
    const sel = getActiveDocument()?.selectedAnnotations || [];
    return sel.length === 1 && hasMeasuredPoints(sel[0]) ? sel[0] : null;
  };
  const cursor2D = (a) => {
    const c = getActiveDocument()?.cursor2D;
    return c && c.page === a.page && Number.isFinite(c.x) && Number.isFinite(c.y) ? c : null;
  };
  const origin = (a) => {
    if (coordOrigin() === 'first') return measuredPoints(a)[0];
    if (coordOrigin() === 'cursor' && cursor2D(a)) return cursor2D(a);
    return { x: 0, y: 0 };
  };
  const points = () => { const a = ann(); return a ? measuredPoints(a) : []; };
  const scale = () => { const a = ann(); return a ? coordScale(a) : null; };
  const shown = (i, axis) => {
    const a = ann(); const sc = scale(); const p = points()[i];
    if (!a || !sc || !p) return '';
    return formatCoord(toCoord(p, origin(a), sc.k)[axis], sc.unit, sc.precision);
  };
  // The origin's own point (Point 1 as the origin) is 0, 0 and not entered.
  const fixed = (i) => coordOrigin() === 'first' && i === 0;
  const locked = () => !!ann()?.locked;

  const place = (i, axis, value) => {
    const a = ann();
    if (!a || a.locked || !Number.isFinite(value)) return;
    const p = points()[i];
    if (!p) return;
    const next = { ...p, [axis]: value };
    if (next.x === p.x && next.y === p.y) return;
    const before = cloneAnnotation(a);
    if (!placeMeasuredPoint(a, i, next.x, next.y)) return;
    refreshMeasuredValue(a);
    recordModify(a.id, before, a);
    import('../../../ui/panels/properties-panel.js').then((m) => m.showProperties(a)).catch(() => {});
    setRev(rev() + 1);
  };
  // Steps count from the STORED value where the stepping began: - after +
  // gives that value back exactly (as the box size does).
  let run = null; // { id, i, axis, base, n, last }
  const step = (i, axis, dir) => {
    const a = ann(); const sc = scale(); const p = points()[i];
    if (!a || !sc || !p || a.locked) return;
    const cur = p[axis];
    if (!run || run.id !== a.id || run.i !== i || run.axis !== axis || run.last !== cur) run = { id: a.id, i, axis, base: cur, n: 0, last: cur };
    run.n += dir;
    const value = run.n === 0 ? run.base : run.base + run.n * coordStep(sc.unit, sc.precision) * sc.k;
    place(i, axis, value);
    run.last = points()[i]?.[axis];
  };
  const commit = (i, axis, raw, input) => {
    const a = ann(); const sc = scale();
    const v = sc ? parseCoord(raw, sc.unit) : null;
    if (!a || v == null) { if (input) input.value = shown(i, axis); return; }
    place(i, axis, fromCoord(v, origin(a)[axis], sc.k));
    if (input) input.value = shown(i, axis);
  };

  const Field = (p) => {
    const name = () => t('tabletSelection.pointAxis', { n: p.i + 1, axis: p.axis.toUpperCase() });
    const off = () => locked() || fixed(p.i);
    return (
      <div class="property-group tpp-size tpp-coord">
        <label for={`tpp-pt-${p.i}-${p.axis}`}>{name()}</label>
        <button type="button" class="tpp-step tpp-step-down" id={`tpp-pt-${p.i}-${p.axis}-down`} disabled={off()}
          aria-label={t('tabletSelection.decrease', { name: name() })} innerHTML={lucide('minus')}
          onClick={() => step(p.i, p.axis, -1)} />
        <input type="text" inputmode="decimal" id={`tpp-pt-${p.i}-${p.axis}`} value={shown(p.i, p.axis)} disabled={off()}
          onChange={(e) => commit(p.i, p.axis, e.currentTarget.value, e.currentTarget)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
        <button type="button" class="tpp-step tpp-step-up" id={`tpp-pt-${p.i}-${p.axis}-up`} disabled={off()}
          aria-label={t('tabletSelection.increase', { name: name() })} innerHTML={lucide('plus')}
          onClick={() => step(p.i, p.axis, 1)} />
      </div>
    );
  };

  return (
    <Show when={ann()}>
      <div class="tpp-size-block tpp-points" id="tpp-points">
        <div class="tpp-points-head">
          <span class="tpp-points-title">{t('tabletSelection.measuredPoints')}</span>
          <label class="tpp-points-origin">
            <span>{t('tabletSelection.coordOrigin')}</span>
            <select id="tpp-points-origin" value={coordOrigin()} onChange={(e) => setCoordOrigin(e.currentTarget.value)}>
              <option value="page">{t('tabletSelection.originPage')}</option>
              <option value="first">{t('tabletSelection.originFirst')}</option>
              <Show when={ann() && cursor2D(ann())}>
                <option value="cursor">{t('tabletSelection.originCursor')}</option>
              </Show>
            </select>
          </label>
          <p class="tpp-points-hint" id="tpp-points-hint">{t('tabletSelection.coordHint', { unit: scale()?.unit || '' })}</p>
        </div>
        <For each={points()}>
          {(_, i) => (
            <div class="tpp-point" data-point={i()}>
              <Field i={i()} axis="x" />
              <Field i={i()} axis="y" />
            </div>
          )}
        </For>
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
          <MeasuredPoints />
          <PropertiesPanel />
        </div>
      </section>
    </Show>
  );
}
