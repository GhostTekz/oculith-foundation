// The measured points of a selected Length, Polylength, Area or run
// (conduit, tray, wireway, pipe, duct), each as X and Y in the drawing's
// units: read exactly as stored, and entered exactly. A typed value moves
// the stored point exactly there; what is shown is rounded, what is stored
// never is (annotations/measured-points.js, measured-points-entry.js).
//
// One state and one behaviour, two layouts: the section of the desktop
// Properties panel (fields with arrow-key steps), and the block of the
// tablet's Properties pane (every field a touch target with - and +).

import { For, Show, createSignal } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { getActiveDocument } from '../../../core/state.js';
import { annotProps, panelMode, selectionRev } from '../../stores/propertiesStore.js';
import { hasMeasuredPoints, measuredPoints, formatCoord, toCoord, parseCoord } from '../../../annotations/measured-points.js';
import { coordScale, moveMeasuredPoint, enterMeasuredPoint, steppedCoord } from '../../../annotations/measured-points-entry.js';
import CollapsibleSection from './CollapsibleSection.jsx';

// Where the coordinates count from: the page's top left (as the status
// bar), the measurement's first point, or the 2D cursor.
const [coordOrigin, setCoordOrigin] = createSignal('page');

/** The selected measurement's points and what entering one does. */
function useMeasuredPoints() {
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
  const moved = (a) => {
    import('../../../ui/panels/properties-panel.js').then((m) => m.showProperties(a)).catch(() => {});
    setRev(rev() + 1);
  };
  // Steps count from the STORED value where the stepping began: - after +
  // gives that value back exactly (as the box size does).
  let run = null; // { id, i, axis, base, n, last }
  const step = (i, axis, dir) => {
    const a = ann(); const p = points()[i];
    if (!a || !p || a.locked || fixed(i)) return;
    const cur = p[axis];
    const sc = coordScale(a);
    // A run belongs to one axis of one point at one scale: anything else starts anew.
    if (!run || run.id !== a.id || run.i !== i || run.axis !== axis || run.last !== cur || run.k !== sc.k || run.unit !== sc.unit) {
      run = { id: a.id, i, axis, base: cur, n: 0, last: cur, k: sc.k, unit: sc.unit };
    }
    run.n += dir;
    if (moveMeasuredPoint(a, i, axis, steppedCoord(a, run.base, run.n))) moved(a);
    run.last = points()[i]?.[axis];
  };
  // Text that is what the field shows writes nothing (the shown value is
  // rounded; the stored point is not). Text that is no coordinate stays in
  // the field, marked, for the user to correct: nothing is stored.
  const [problem, setProblem] = createSignal(null); // 'i:axis' of the field whose text is no coordinate
  const invalid = (i, axis) => problem() === `${i}:${axis}`;
  const clearProblem = (i, axis) => { if (invalid(i, axis)) setProblem(null); };
  const commit = (i, axis, raw, input) => {
    const a = ann();
    run = null; // leaving the field ends a run of steps
    const text = String(raw ?? '').trim();
    if (!a || fixed(i) || !text || text === shown(i, axis)) {
      setProblem(null);
      if (input) input.value = shown(i, axis);
      return;
    }
    if (parseCoord(text, coordScale(a).unit) == null) { setProblem(`${i}:${axis}`); return; }
    setProblem(null);
    if (enterMeasuredPoint(a, i, axis, text, origin(a))) moved(a);
    if (input) input.value = shown(i, axis);
  };
  return { ann, cursor2D, points, scale, shown, fixed, locked, step, commit, invalid, clearProblem };
}

function OriginOptions(props) {
  const { t } = useTranslation('common');
  return (
    <>
      <option value="page">{t('tabletSelection.originPage')}</option>
      <option value="first">{t('tabletSelection.originFirst')}</option>
      <Show when={props.cursor}>
        <option value="cursor">{t('tabletSelection.originCursor')}</option>
      </Show>
    </>
  );
}

/** The block of the tablet's Properties pane. */
export function MeasuredPointsTablet() {
  const { t } = useTranslation('common');
  const m = useMeasuredPoints();

  const Field = (p) => {
    const name = () => t('tabletSelection.pointAxis', { n: p.i + 1, axis: p.axis.toUpperCase() });
    const off = () => m.locked() || m.fixed(p.i);
    return (
      <div class="property-group tpp-size tpp-coord">
        <label for={`tpp-pt-${p.i}-${p.axis}`}>{name()}</label>
        <button type="button" class="tpp-step tpp-step-down" id={`tpp-pt-${p.i}-${p.axis}-down`} disabled={off()}
          aria-label={t('tabletSelection.decrease', { name: name() })} innerHTML={lucide('minus')}
          onClick={() => m.step(p.i, p.axis, -1)} />
        <input type="text" inputmode="decimal" id={`tpp-pt-${p.i}-${p.axis}`} value={m.shown(p.i, p.axis)} disabled={off()}
          aria-invalid={m.invalid(p.i, p.axis) ? 'true' : undefined}
          aria-describedby={m.invalid(p.i, p.axis) ? `tpp-pt-${p.i}-${p.axis}-problem` : undefined}
          onInput={() => m.clearProblem(p.i, p.axis)}
          onChange={(e) => m.commit(p.i, p.axis, e.currentTarget.value, e.currentTarget)}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); e.stopPropagation(); }} />
        <button type="button" class="tpp-step tpp-step-up" id={`tpp-pt-${p.i}-${p.axis}-up`} disabled={off()}
          aria-label={t('tabletSelection.increase', { name: name() })} innerHTML={lucide('plus')}
          onClick={() => m.step(p.i, p.axis, 1)} />
        <Show when={m.invalid(p.i, p.axis)}>
          <p class="tpp-problem" id={`tpp-pt-${p.i}-${p.axis}-problem`} role="alert">{t('tabletSelection.coordInvalid')}</p>
        </Show>
      </div>
    );
  };

  return (
    <Show when={m.ann()}>
      <div class="tpp-size-block tpp-points" id="tpp-points">
        <div class="tpp-points-head">
          <span class="tpp-points-title">{t('tabletSelection.measuredPoints')}</span>
          <label class="tpp-points-origin">
            <span>{t('tabletSelection.coordOrigin')}</span>
            <select id="tpp-points-origin" value={coordOrigin()} onChange={(e) => setCoordOrigin(e.currentTarget.value)}>
              <OriginOptions cursor={m.ann() && m.cursor2D(m.ann())} />
            </select>
          </label>
          <p class="tpp-points-hint" id="tpp-points-hint">{t('tabletSelection.coordHint', { unit: m.scale()?.unit || '' })}</p>
        </div>
        <For each={m.points()}>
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

/** The section of the desktop Properties panel. */
export default function MeasuredPointsSection() {
  const { t } = useTranslation('common');
  const m = useMeasuredPoints();

  const Field = (p) => {
    const name = () => t('tabletSelection.pointAxis', { n: p.i + 1, axis: p.axis.toUpperCase() });
    const onKeyDown = (e) => {
      // Enter stores the typed value; the arrows step one shown unit.
      if (e.key === 'Enter') e.currentTarget.blur();
      else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        m.step(p.i, p.axis, e.key === 'ArrowUp' ? 1 : -1);
        e.currentTarget.value = m.shown(p.i, p.axis);
      }
      e.stopPropagation();
    };
    return (
      <input type="text" inputmode="decimal" class="prop-point-coord" id={`prop-pt-${p.i}-${p.axis}`}
        aria-label={name()} title={m.invalid(p.i, p.axis) ? t('tabletSelection.coordInvalid') : name()}
        value={m.shown(p.i, p.axis)} disabled={m.locked() || m.fixed(p.i)}
        aria-invalid={m.invalid(p.i, p.axis) ? 'true' : undefined}
        onInput={() => m.clearProblem(p.i, p.axis)}
        onChange={(e) => m.commit(p.i, p.axis, e.currentTarget.value, e.currentTarget)}
        onKeyDown={onKeyDown} />
    );
  };

  return (
    <Show when={m.ann()}>
      <CollapsibleSection title={t('tabletSelection.measuredPoints')} name="measuredPoints" id="prop-measured-points">
        <div class="property-group">
          <label for="prop-points-origin">{t('tabletSelection.coordOrigin')}</label>
          <select id="prop-points-origin" value={coordOrigin()} onChange={(e) => setCoordOrigin(e.currentTarget.value)}>
            <OriginOptions cursor={m.ann() && m.cursor2D(m.ann())} />
          </select>
        </div>
        <p class="prop-points-hint" id="prop-points-hint">{t('tabletSelection.coordHint', { unit: m.scale()?.unit || '' })}</p>
        <div class="property-group prop-point prop-point-head" aria-hidden="true">
          <label />
          <span>X</span>
          <span>Y</span>
        </div>
        <For each={m.points()}>
          {(_, i) => (
            <div class="property-group prop-point" data-point={i()}>
              <label>{t('tabletSelection.pointNumber', { n: i() + 1 })}</label>
              <Field i={i()} axis="x" />
              <Field i={i()} axis="y" />
            </div>
          )}
        </For>
      </CollapsibleSection>
    </Show>
  );
}
