import { Show, For, Switch, Match } from 'solid-js';
import { render } from 'solid-js/web';
import { state } from '../../core/state.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { settings, setSettings, drawing } from '../../tools/raceway/session.js';
import {
  CONDUIT_TYPES, CONDUIT_TYPE_IDS, conduitSizes, TRAY_STYLES, TRAY_WIDTHS, RAIL_HEIGHTS, ALL_BEND_ANGLES, kindAngles,
  WIREWAY_TYPES,
} from '../../annotations/raceway.js';
import { WIREWAY_SIZES } from '../../annotations/runs/electrical-catalog.js';
import { BAR_MARKS, VERTICAL_ANGLES, VALVES, DAMPERS, verticalOf, fittingName } from '../../annotations/runs/fittings.js';
import { PIPE_MATERIALS, PIPE_MATERIAL_IDS, pipeSizes, INSULATION_THICKNESSES, DRAIN_SLOPES_IN_FT } from '../../annotations/runs/pipe-catalog.js';
import { PIPE_SERVICES, PIPE_SERVICE_IDS, DUCT_SERVICES, DUCT_SERVICE_IDS, isDrainService } from '../../annotations/runs/services.js';
import { DUCT_SHAPES, RECT_SIDES, ROUND_DIAMETERS, ELBOW_STYLES, DUCT_LINER_THICKNESSES } from '../../annotations/runs/duct-catalog.js';

// Options bar of the run tool: the run kind (conduit, cable tray, wireway, pipe),
// its type and size, the elbow radius, corner snapping and its angles, point
// marks, the tag, and the live run label. Floats above the status bar while
// the tool is active; mounted on first use by tools/tools/raceway-tool.js.
//
// Pen and finger: every action has a button (Undo point, Finish, Cancel), so
// nothing needs a right-click, Enter or Backspace. With a coarse pointer the
// controls are at least 48 px. The bar wraps instead of running off screen.

const coarse = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches;
const TOUCH = 48;

const barStyle = (touch) => ({
  // Centred, as wide as its controls up to the window (left 50% with a
  // translate would wrap it at half the window width).
  position: 'fixed', left: '0', right: '0', margin: '0 auto', width: 'max-content', bottom: '46px',
  display: 'flex', 'align-items': 'center', gap: 'var(--ox-sp-2, 6px)',
  padding: 'var(--ox-sp-1, 4px) var(--ox-sp-2, 8px)',
  background: 'var(--ox-surface-2, #f5f5f5)', color: 'var(--ox-text, #222)',
  border: '1px solid var(--ox-line-2, #888)', 'border-radius': 'var(--ox-r-md, 7px)',
  'box-shadow': 'var(--ox-shadow-2, 0 2px 6px rgba(0,0,0,.3))', 'z-index': 1500,
  'font-family': 'var(--ox-font, inherit)', 'font-size': 'var(--ox-fs-sm, 12px)', 'user-select': 'none',
  'max-width': 'calc(100vw - 32px)',
  // Wraps onto more rows when the run kind has more controls than fit.
  'flex-wrap': 'wrap', 'row-gap': '4px', 'justify-content': 'center',
  'white-space': touch ? 'normal' : 'nowrap',
});
const keep = (e) => e.preventDefault();

export default function RacewayBar() {
  const { t } = useTranslation('common');
  const touch = coarse();
  const btn = (active, disabled = false) => ({
    padding: '3px 8px', 'font-size': 'inherit', 'font-family': 'inherit', cursor: 'pointer',
    border: `1px solid ${active ? 'var(--ox-accent, #2f7cf6)' : 'var(--ox-line-2, #999)'}`,
    background: active ? 'var(--ox-accent-soft, #dbe8ff)' : 'var(--ox-surface-1, #fff)',
    color: 'var(--ox-text, #222)', 'border-radius': 'var(--ox-r-xs, 3px)',
    ...(touch ? { 'min-height': `${TOUCH}px`, 'min-width': `${TOUCH}px` } : {}),
    ...(disabled ? { opacity: 0.45, cursor: 'default' } : {}),
  });
  const field = {
    'font-size': 'inherit', 'font-family': 'inherit', color: 'var(--ox-text, #222)',
    background: 'var(--ox-surface-1, #fff)', border: '1px solid var(--ox-line-2, #999)',
    'border-radius': 'var(--ox-r-xs, 3px)', padding: '2px 4px',
    ...(touch ? { 'min-height': `${TOUCH}px` } : {}),
  };
  const sep = { width: '1px', 'align-self': 'stretch', background: 'var(--ox-line, #ccc)' };
  const label = { display: 'flex', 'align-items': 'center', gap: '4px', ...(touch ? { 'min-height': `${TOUCH}px` } : {}) };
  // A checkbox big enough for a finger; its label is part of the target.
  const check = touch ? { width: '22px', height: '22px' } : {};

  const s = () => settings();
  const kind = () => s().kind;
  const rw = () => s()[kind()] || {};
  const set = (patch) => setSettings({ [kind()]: patch });
  const tool = (fn) => import('../../tools/tools/raceway-tool.js').then((m) => m[fn]());
  // A branch run says which run it starts on: 'Branch from 24" Ladder tray, 4" rail · …'.
  const status = () => {
    const d = drawing();
    const base = d.text || (d.points ? t('raceway.drawing', { count: d.points }) : (d.branch ? '' : t(touch ? 'raceway.hintTouch' : 'raceway.hint')));
    return d.branch ? [t('raceway.branchFrom', { name: d.branch }), base].filter(Boolean).join(' · ') : base;
  };
  // A select over `values` (numbers or strings) that writes `key` of the run.
  const pick = (id, title, key, values, show = (v) => `${v}"`, num = true) => (
    <label style={label}>{title}
      <select data-rw={id} style={field} value={String(rw()[key])}
        onChange={(e) => set({ [key]: num ? Number(e.currentTarget.value) : e.currentTarget.value })}>
        <For each={values()}>{(v) => <option value={String(v)}>{show(v)}</option>}</For>
      </select></label>
  );
  const radiusField = () => (
    <label style={label} title={t('raceway.radiusTitle')}>{t('raceway.radius')}
      <input data-rw="radius" type="number" min="0" step="0.5" style={{ ...field, width: '52px' }}
        value={rw().radiusIn ?? ''} placeholder="std"
        onChange={(e) => set({ radiusIn: e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value) })} />
      {t('raceway.in')}</label>
  );

  const conduitControls = () => (
    <>
      {pick('type', t('raceway.type'), 'conduitType', () => CONDUIT_TYPE_IDS, (id) => CONDUIT_TYPES[id].label, false)}
      {pick('size', t('raceway.size'), 'tradeSize', () => conduitSizes(rw().conduitType), (v) => `${v}"`, false)}
      <label style={label} title={t('raceway.trueSizeTitle')}>
        <input data-rw="trueSize" type="checkbox" style={check} checked={rw().trueSize}
          onChange={(e) => set({ trueSize: e.currentTarget.checked })} />
        {t('raceway.trueSize')}</label>
      {radiusField()}
    </>
  );
  const trayControls = () => (
    <>
      {pick('style', t('raceway.style'), 'trayStyle', () => TRAY_STYLES, (v) => t(`raceway.${v}`), false)}
      {pick('width', t('raceway.width'), 'widthIn', () => TRAY_WIDTHS[rw().trayStyle] || [])}
      {pick('rail', t('raceway.rail'), 'railIn', () => RAIL_HEIGHTS[rw().trayStyle] || [])}
      <Show when={rw().trayStyle === 'ladder' || rw().trayStyle === 'singleRail'}>
        {pick('rung', t('raceway.rung'), 'rungIn', () => [6, 9, 12, 18])}
      </Show>
      {radiusField()}
    </>
  );
  const wirewayControls = () => (
    <>
      {pick('wirewayType', t('raceway.type'), 'wirewayType', () => WIREWAY_TYPES, (v) => t(`raceway.wireway_${v}`), false)}
      <label style={label}>{t('raceway.size')}
        <select data-rw="wirewaySize" style={field} value={`${rw().widthIn}x${rw().heightIn}`}
          onChange={(e) => { const [w, h] = e.currentTarget.value.split('x').map(Number); set({ widthIn: w, heightIn: h }); }}>
          <For each={[...WIREWAY_SIZES.map(([w, h]) => `${w}x${h}`), `${rw().widthIn}x${rw().heightIn}`].filter((v, i, a) => a.indexOf(v) === i)}>
            {(v) => <option value={v}>{v.replace('x', '"×')}"</option>}</For>
        </select></label>
    </>
  );

  const pipeControls = () => (
    <>
      <label style={label}>{t('raceway.service')}
        <select data-rw="service" style={field} value={rw().service}
          onChange={(e) => { const v = e.currentTarget.value; set({ service: v, material: PIPE_SERVICES[v].material }); }}>
          <For each={PIPE_SERVICE_IDS}>{(id) => <option value={id}>{`${PIPE_SERVICES[id].abbr} · ${PIPE_SERVICES[id].name}`}</option>}</For>
        </select></label>
      {pick('material', t('raceway.material'), 'material', () => PIPE_MATERIAL_IDS, (id) => PIPE_MATERIALS[id].label, false)}
      {pick('pipeSize', t('raceway.size'), 'size', () => pipeSizes(rw().material), (v) => `${v}"`, false)}
      <label style={label} title={t('raceway.trueSizeTitle')}>
        <input data-rw="trueSize" type="checkbox" style={check} checked={rw().trueSize}
          onChange={(e) => set({ trueSize: e.currentTarget.checked })} />
        {t('raceway.trueSize')}</label>
      <label style={label} title={t('raceway.insulationTitle')}>{t('raceway.insulation')}
        <select data-rw="insulation" style={field} value={rw().insulationIn == null ? '' : String(rw().insulationIn)}
          onChange={(e) => set({ insulationIn: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
          <option value="">{t('raceway.none')}</option>
          <For each={INSULATION_THICKNESSES}>{(v) => <option value={String(v)}>{v}"</option>}</For>
        </select></label>
      <Show when={isDrainService(rw().service) || rw().slope}>
        <label style={label} title={t('raceway.slopeTitle')}>{t('raceway.slope')}
          <select data-rw="slope" style={field} value={rw().slope?.unit === 'inft' ? String(rw().slope.value) : ''}
            onChange={(e) => set({ slope: e.currentTarget.value === '' ? null : { value: Number(e.currentTarget.value), unit: 'inft' } })}>
            <option value="">{t('raceway.none')}</option>
            <For each={DRAIN_SLOPES_IN_FT}>{(v) => <option value={String(v)}>{({ 0.125: '1/8', 0.25: '1/4', 0.5: '1/2' })[v]}"/ft</option>}</For>
          </select></label>
      </Show>
    </>
  );

  const ductControls = () => (
    <>
      <label style={label}>{t('raceway.service')}
        <select data-rw="ductService" style={field} value={rw().service} onChange={(e) => set({ service: e.currentTarget.value })}>
          <For each={DUCT_SERVICE_IDS}>{(id) => <option value={id}>{`${DUCT_SERVICES[id].abbr} · ${DUCT_SERVICES[id].name}`}</option>}</For>
        </select></label>
      {pick('shape', t('raceway.shape'), 'shape', () => DUCT_SHAPES, (v) => t(`raceway.shape_${v}`), false)}
      <Show when={rw().shape === 'round'} fallback={
        <>
          {pick('ductWidth', t('raceway.width'), 'widthIn', () => [...new Set([...RECT_SIDES, rw().widthIn])].sort((a, b) => a - b))}
          {pick('ductHeight', t('raceway.height'), 'heightIn', () => [...new Set([...RECT_SIDES, rw().heightIn])].sort((a, b) => a - b))}
        </>
      }>
        {pick('ductDia', t('raceway.diameter'), 'diaIn', () => [...new Set([...ROUND_DIAMETERS, rw().diaIn])].sort((a, b) => a - b))}
      </Show>
      {pick('elbowStyle', t('raceway.elbowStyle'), 'elbowStyle', () => ELBOW_STYLES, (v) => t(`raceway.elbow_${v}`), false)}
      <label style={label}>{t('raceway.liner')}
        <select data-rw="liner" style={field} value={rw().linerIn == null ? '' : String(rw().linerIn)}
          onChange={(e) => set({ linerIn: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
          <option value="">{t('raceway.none')}</option>
          <For each={DUCT_LINER_THICKNESSES}>{(v) => <option value={String(v)}>{v}"</option>}</For>
        </select></label>
      <label style={label}>{t('raceway.insulation')}
        <select data-rw="ductInsulation" style={field} value={rw().insulationIn == null ? '' : String(rw().insulationIn)}
          onChange={(e) => set({ insulationIn: e.currentTarget.value === '' ? null : Number(e.currentTarget.value) })}>
          <option value="">{t('raceway.none')}</option>
          <For each={DUCT_LINER_THICKNESSES}>{(v) => <option value={String(v)}>{v}"</option>}</For>
        </select></label>
    </>
  );

  const lastMark = () => drawing().marks?.[drawing().points - 1];
  const markOn = (m) => {
    const cur = lastMark();
    if (!cur) return false;
    const v = verticalOf(cur);
    if (m === 'valve') return VALVES.includes(cur);
    if (m === 'damper') return DAMPERS.includes(cur);
    return v ? v.dir === m : cur === m;
  };

  return (
    <Show when={state.currentTool === 'raceway'}>
      <div class="raceway-bar" role="toolbar" aria-label={t('raceway.title')} style={barStyle(touch)}>
        <span style={{ display: 'flex', gap: '2px' }} role="group" aria-label={t('raceway.kind')}>
          <For each={['conduit', 'tray', 'wireway', 'pipe', 'duct']}>{(k) => (
            <button data-rw={`kind-${k}`} style={btn(kind() === k)} aria-pressed={kind() === k}
              onMouseDown={keep} onClick={() => setSettings({ kind: k })}>{t(`raceway.${k}`)}</button>
          )}</For>
        </span>
        <span style={sep} />
        <Switch>
          <Match when={kind() === 'conduit'}>{conduitControls()}</Match>
          <Match when={kind() === 'tray'}>{trayControls()}</Match>
          <Match when={kind() === 'wireway'}>{wirewayControls()}</Match>
          <Match when={kind() === 'pipe'}>{pipeControls()}</Match>
          <Match when={kind() === 'duct'}>{ductControls()}</Match>
        </Switch>
        <span style={sep} />
        <label style={label} title={t('raceway.snapTitle')}>
          <input data-rw="snap" type="checkbox" style={check} checked={s().snapBends}
            onChange={(e) => setSettings({ snapBends: e.currentTarget.checked })} />
          {t('raceway.snap')}</label>
        <span style={{ display: 'flex', gap: '2px' }} role="group" aria-label={t('raceway.angles')}>
          <For each={ALL_BEND_ANGLES.filter((a) => kindAngles(kind()).includes(a)).reverse()}>{(a) => (
            <button data-rw-angle={a} style={{ ...btn(s().angles.includes(a)), padding: '3px 5px' }}
              aria-pressed={s().angles.includes(a)} onMouseDown={keep}
              onClick={() => setSettings({ angles: s().angles.includes(a) ? s().angles.filter((x) => x !== a) : [...s().angles, a] })}>
              {({ 22.5: '22½', 11.25: '11¼' })[a] || a}°</button>
          )}</For>
        </span>
        <span style={sep} />
        <span style={{ display: 'flex', gap: '2px', 'align-items': 'center' }} role="group" aria-label={t('raceway.markTitle')} title={t('raceway.markTitle')}>
          <For each={BAR_MARKS[kind()] || []}>{(m) => (
            <button data-rw-mark={m} style={{ ...btn(markOn(m), !drawing().points), padding: '3px 6px' }}
              aria-pressed={markOn(m)} disabled={!drawing().points} onMouseDown={keep}
              onClick={() => import('../../tools/tools/raceway-tool.js').then((mod) => mod.markLastPoint(m))}>{t(`raceway.${m}`)}</button>
          )}</For>
          <Show when={kind() === 'pipe'}>
            <select data-rw="valve" style={{ ...field, 'max-width': '130px' }} title={t('raceway.valveTitle')} value={s().valve}
              onChange={(e) => setSettings({ valve: e.currentTarget.value })}>
              <For each={VALVES}>{(v) => <option value={v}>{fittingName(v)}</option>}</For>
            </select>
          </Show>
          <Show when={kind() === 'duct'}>
            <select data-rw="damper" style={{ ...field, 'max-width': '130px' }} title={t('raceway.damperTitle')} value={s().damper}
              onChange={(e) => setSettings({ damper: e.currentTarget.value })}>
              <For each={DAMPERS}>{(v) => <option value={v}>{fittingName(v)}</option>}</For>
            </select>
          </Show>
          <select data-rw="vertical" style={field} title={t('raceway.verticalTitle')} value={String(s().vertical)}
            onChange={(e) => setSettings({ vertical: Number(e.currentTarget.value) })}>
            <For each={VERTICAL_ANGLES}>{(a) => <option value={String(a)}>{a}°</option>}</For>
          </select>
        </span>
        <label style={label} title={t('raceway.tagTitle')}>{t('raceway.tag')}
          <input data-rw="tag" type="text" maxLength={40} style={{ ...field, width: '64px' }} value={s().tag}
            onInput={(e) => setSettings({ tag: e.currentTarget.value })} /></label>
        <span style={sep} />
        <button data-rw="undo-point" style={btn(false, !drawing().points)} title={t('raceway.undoPointTitle')} disabled={!drawing().points}
          onMouseDown={keep} onClick={() => tool('undoPoint')}>{t('raceway.undoPoint')}</button>
        <button data-rw="finish" style={btn(false, drawing().points < 2)} title={t('raceway.finishTitle')} disabled={drawing().points < 2}
          onMouseDown={keep} onClick={() => tool('finishRun')}>{t('raceway.finish')}</button>
        <Show when={touch}>
          <button data-rw="cancel" style={btn(false, !drawing().points)} title={t('raceway.cancelTitle')} disabled={!drawing().points}
            onMouseDown={keep} onClick={() => tool('cancelRun')}>{t('raceway.cancel')}</button>
        </Show>
        {/* No scale at the cursor: tray is drawn schematically (not to size) and
            lengths stay in page points; Set Scale fixes both. */}
        <Show when={drawing().noScale}>
          <button data-rw="no-scale" title={t('raceway.noScaleTitle')}
            style={{ ...btn(false), color: 'var(--ox-danger, #c92a2a)', 'border-color': 'var(--ox-danger, #c92a2a)' }}
            onMouseDown={keep}
            onClick={() => import('../../annotations/measurement.js').then((m) => m.showSetScaleDialog(drawing().page || undefined))}>
            ⚠ {t('raceway.noScale')}</button>
        </Show>
        <span data-rw="status" title={status()} style={{ color: 'var(--ox-text-2, #555)', 'max-width': '340px', overflow: 'hidden', 'text-overflow': 'ellipsis' }}>
          {status()}</span>
        <button data-rw="close" style={btn(false)} title={t('raceway.closeTitle')} aria-label={t('raceway.closeTitle')}
          onMouseDown={keep} onClick={() => import('../../tools/manager.js').then((m) => m.setTool('select'))}>✕</button>
      </div>
    </Show>
  );
}

let mounted = false;
/** Mount the bar once into the document body. */
export function mountRacewayBar() {
  if (mounted || typeof document === 'undefined') return;
  mounted = true;
  const host = document.createElement('div');
  host.id = 'raceway-bar-host';
  document.body.appendChild(host);
  render(() => <RacewayBar />, host);
}
