import { Show, For, Switch, Match } from 'solid-js';
import { annotProps, updateAnnotProp, cycleSelectNext } from '../../stores/propertiesStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import {
  CONDUIT_TYPES, CONDUIT_TYPE_IDS, conduitSizes, TRAY_STYLES, TRAY_WIDTHS, RAIL_HEIGHTS, WIREWAY_TYPES,
  RACEWAY_KINDS, normalizeRaceway, supportSpacingFt,
} from '../../../annotations/raceway.js';
import { LOAD_DEPTHS, trayLoadDepthIn } from '../../../annotations/runs/electrical-catalog.js';
import { fittingName } from '../../../annotations/runs/fittings.js';
import { PIPE_MATERIALS, PIPE_MATERIAL_IDS, pipeSizes, INSULATION_THICKNESSES } from '../../../annotations/runs/pipe-catalog.js';
import { PIPE_SERVICES, PIPE_SERVICE_IDS, DUCT_SERVICES, DUCT_SERVICE_IDS } from '../../../annotations/runs/services.js';
import { DUCT_SHAPES, ELBOW_STYLES, DUCT_LINER_THICKNESSES } from '../../../annotations/runs/duct-catalog.js';
import ConduitFillFields from './ConduitFillFields.jsx';

// Properties of a run (annotations/raceway.js): change the kind and its type
// and size (conduit type and trade size, tray style, width, rail and loading
// depth, wireway size), the tag, the elbow radius and the support spacing
// after drawing (as-built corrections). Shows the fittings, the marks on the
// run's points (each one can be removed) and the support count.

// A list with the run's own value kept in it (an entered size not in the catalogue).
const withValue = (list, v) => [...new Set([...(list || []), v].filter((x) => x != null))].sort((a, b) => a - b);

export default function RacewayFields() {
  const { t } = useTranslation('common');
  const rw = () => annotProps.raceway || {};
  const locked = () => annotProps.locked === true || annotProps.locked === 'mixed';
  const set = (patch) => updateAnnotProp('raceway', patch);
  const numSelect = (id, title, key, list) => (
    <div class="property-group">
      <label>{title}</label>
      <select data-rw-prop={id} value={String(rw()[key])} disabled={locked()} onDblClick={cycleSelectNext}
        onChange={(e) => set({ [key]: Number(e.target.value) })}>
        <For each={withValue(list(), rw()[key])}>{(v) => <option value={String(v)}>{v}"</option>}</For>
      </select>
    </div>
  );
  const marks = () => Object.entries(rw().marks || {}).map(([i, m]) => ({ i: Number(i), m })).sort((a, b) => a.i - b.i);
  const dropMark = (i) => {
    const next = { ...(rw().marks || {}) };
    delete next[i];
    set({ marks: next });
  };
  return (
    <Show when={annotProps.raceway && annotProps.multiCount === 0}>
      <div class="property-group">
        <label>{t('raceway.title')}</label>
        <select data-rw-prop="kind" value={rw().kind} disabled={locked()} onDblClick={cycleSelectNext}
          onChange={(e) => set({ kind: e.target.value })}>
          <For each={RACEWAY_KINDS}>{(k) => <option value={k}>{t(`raceway.${k}`)}</option>}</For>
        </select>
      </div>
      <Switch>
        <Match when={rw().kind === 'conduit'}>
          <div class="property-group">
            <label>{t('raceway.type')}</label>
            <select data-rw-prop="type" value={rw().conduitType} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ conduitType: e.target.value })}>
              <For each={CONDUIT_TYPE_IDS}>{(id) => <option value={id}>{CONDUIT_TYPES[id].label}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.size')}</label>
            <select data-rw-prop="size" value={rw().tradeSize} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ tradeSize: e.target.value })}>
              <For each={conduitSizes(rw().conduitType)}>{(s) => <option value={s}>{s}"</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label title={t('raceway.trueSizeTitle')}>
              <input data-rw-prop="trueSize" type="checkbox" checked={rw().trueSize === true} disabled={locked()}
                onChange={(e) => set({ trueSize: e.target.checked })} /> {t('raceway.trueSize')}
            </label>
          </div>
        </Match>
        <Match when={rw().kind === 'tray'}>
          <div class="property-group">
            <label>{t('raceway.style')}</label>
            <select data-rw-prop="style" value={rw().trayStyle} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ trayStyle: e.target.value })}>
              <For each={TRAY_STYLES}>{(s) => <option value={s}>{t(`raceway.${s}`)}</option>}</For>
            </select>
          </div>
          {numSelect('width', t('raceway.width'), 'widthIn', () => TRAY_WIDTHS[rw().trayStyle])}
          {numSelect('rail', t('raceway.rail'), 'railIn', () => RAIL_HEIGHTS[rw().trayStyle])}
          <div class="property-group">
            <label title={t('raceway.loadDepthTitle')}>{t('raceway.loadDepth')}</label>
            <select data-rw-prop="loadDepth" value={rw().loadDepthIn == null ? '' : String(rw().loadDepthIn)} disabled={locked()}
              onChange={(e) => set({ loadDepthIn: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{`${trayLoadDepthIn(rw())}" (${t('raceway.std')})`}</option>
              <For each={withValue(LOAD_DEPTHS, rw().loadDepthIn)}>{(v) => <option value={String(v)}>{v}"</option>}</For>
            </select>
          </div>
          <Show when={rw().trayStyle === 'ladder' || rw().trayStyle === 'singleRail'}>
            <div class="property-group">
              <label>{t('raceway.rung')}</label>
              <input data-rw-prop="rung" type="number" min="1" step="1" value={rw().rungIn} disabled={locked()}
                onChange={(e) => set({ rungIn: Number(e.target.value) })} />
            </div>
          </Show>
        </Match>
        <Match when={rw().kind === 'wireway'}>
          <div class="property-group">
            <label>{t('raceway.type')}</label>
            <select data-rw-prop="wirewayType" value={rw().wirewayType} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ wirewayType: e.target.value })}>
              <For each={WIREWAY_TYPES}>{(v) => <option value={v}>{t(`raceway.wireway_${v}`)}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.width')}</label>
            <input data-rw-prop="wirewayWidth" type="number" min="1" step="0.5" value={rw().widthIn} disabled={locked()}
              onChange={(e) => set({ widthIn: Number(e.target.value) })} />
          </div>
          <div class="property-group">
            <label>{t('raceway.height')}</label>
            <input data-rw-prop="wirewayHeight" type="number" min="1" step="0.5" value={rw().heightIn} disabled={locked()}
              onChange={(e) => set({ heightIn: Number(e.target.value) })} />
          </div>
        </Match>
        <Match when={rw().kind === 'pipe'}>
          <div class="property-group">
            <label>{t('raceway.service')}</label>
            <select data-rw-prop="service" value={rw().service} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ service: e.target.value })}>
              <For each={PIPE_SERVICE_IDS}>{(id) => <option value={id}>{`${PIPE_SERVICES[id].abbr} · ${PIPE_SERVICES[id].name}`}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.material')}</label>
            <select data-rw-prop="material" value={rw().material} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ material: e.target.value })}>
              <For each={PIPE_MATERIAL_IDS}>{(id) => <option value={id}>{PIPE_MATERIALS[id].label}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.size')}</label>
            <select data-rw-prop="pipeSize" value={rw().size} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ size: e.target.value })}>
              <For each={pipeSizes(rw().material)}>{(v) => <option value={v}>{v}"</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label title={t('raceway.trueSizeTitle')}>
              <input data-rw-prop="trueSize" type="checkbox" checked={rw().trueSize === true} disabled={locked()}
                onChange={(e) => set({ trueSize: e.target.checked })} /> {t('raceway.trueSize')}
            </label>
          </div>
          <div class="property-group">
            <label title={t('raceway.insulationTitle')}>{t('raceway.insulation')}</label>
            <select data-rw-prop="insulation" value={rw().insulationIn == null ? '' : String(rw().insulationIn)} disabled={locked()}
              onChange={(e) => set({ insulationIn: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{t('raceway.none')}</option>
              <For each={withValue(INSULATION_THICKNESSES, rw().insulationIn)}>{(v) => <option value={String(v)}>{v}"</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label title={t('raceway.slopeTitle')}>{t('raceway.slope')}</label>
            <input data-rw-prop="slope" type="number" min="0" step="0.125" style={{ flex: '1 1 0', 'min-width': '0' }}
              value={rw().slope?.value ?? ''} placeholder={t('raceway.none')} disabled={locked()}
              onChange={(e) => set({ slope: e.target.value === '' || Number(e.target.value) <= 0 ? null
                : { value: Number(e.target.value), unit: rw().slope?.unit || 'inft' } })} />
            <select data-rw-prop="slopeUnit" value={rw().slope?.unit || 'inft'} disabled={locked() || !rw().slope}
              style={{ flex: '0 0 64px' }} onChange={(e) => set({ slope: { ...rw().slope, unit: e.target.value } })}>
              <option value="inft">in/ft</option>
              <option value="pct">%</option>
            </select>
          </div>
        </Match>
        <Match when={rw().kind === 'duct'}>
          <div class="property-group">
            <label>{t('raceway.service')}</label>
            <select data-rw-prop="ductService" value={rw().service} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ service: e.target.value })}>
              <For each={DUCT_SERVICE_IDS}>{(id) => <option value={id}>{`${DUCT_SERVICES[id].abbr} · ${DUCT_SERVICES[id].name}`}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.shape')}</label>
            <select data-rw-prop="shape" value={rw().shape} disabled={locked()} onDblClick={cycleSelectNext}
              onChange={(e) => set({ shape: e.target.value })}>
              <For each={DUCT_SHAPES}>{(v) => <option value={v}>{t(`raceway.shape_${v}`)}</option>}</For>
            </select>
          </div>
          <Show when={rw().shape === 'round'} fallback={
            <>
              <div class="property-group">
                <label>{t('raceway.width')}</label>
                <input data-rw-prop="ductWidth" type="number" min="1" step="1" value={rw().widthIn} disabled={locked()}
                  onChange={(e) => set({ widthIn: Number(e.target.value) })} />
              </div>
              <div class="property-group">
                <label>{t('raceway.height')}</label>
                <input data-rw-prop="ductHeight" type="number" min="1" step="1" value={rw().heightIn} disabled={locked()}
                  onChange={(e) => set({ heightIn: Number(e.target.value) })} />
              </div>
            </>
          }>
            <div class="property-group">
              <label>{t('raceway.diameter')}</label>
              <input data-rw-prop="ductDia" type="number" min="1" step="1" value={rw().diaIn} disabled={locked()}
                onChange={(e) => set({ diaIn: Number(e.target.value) })} />
            </div>
          </Show>
          <div class="property-group">
            <label>{t('raceway.elbowStyle')}</label>
            <select data-rw-prop="elbowStyle" value={rw().elbowStyle} disabled={locked()}
              onChange={(e) => set({ elbowStyle: e.target.value })}>
              <For each={ELBOW_STYLES}>{(v) => <option value={v}>{t(`raceway.elbow_${v}`)}</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label title={t('raceway.materialTitle')}>{t('raceway.material')}</label>
            <input data-rw-prop="ductMaterial" type="text" maxLength={40} value={rw().material || ''} placeholder={t('raceway.materialHint')}
              disabled={locked()} onChange={(e) => set({ material: e.target.value })} />
          </div>
          <div class="property-group">
            <label>{t('raceway.gauge')}</label>
            <input data-rw-prop="gauge" type="text" autocorrect="off" autocomplete="off" autocapitalize="off" maxLength={12} value={rw().gauge || ''} placeholder="26"
              disabled={locked()} onChange={(e) => set({ gauge: e.target.value })} />
          </div>
          <div class="property-group">
            <label>{t('raceway.liner')}</label>
            <select data-rw-prop="liner" value={rw().linerIn == null ? '' : String(rw().linerIn)} disabled={locked()}
              onChange={(e) => set({ linerIn: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{t('raceway.none')}</option>
              <For each={withValue(DUCT_LINER_THICKNESSES, rw().linerIn)}>{(v) => <option value={String(v)}>{v}"</option>}</For>
            </select>
          </div>
          <div class="property-group">
            <label>{t('raceway.insulation')}</label>
            <select data-rw-prop="ductInsulation" value={rw().insulationIn == null ? '' : String(rw().insulationIn)} disabled={locked()}
              onChange={(e) => set({ insulationIn: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">{t('raceway.none')}</option>
              <For each={withValue(DUCT_LINER_THICKNESSES, rw().insulationIn)}>{(v) => <option value={String(v)}>{v}"</option>}</For>
            </select>
          </div>
        </Match>
      </Switch>
      <div class="property-group">
        <label title={t('raceway.tagTitle')}>{t('raceway.tag')}</label>
        {/* A tag is a value: the keyboard may not change it (see TextEditOverlay.jsx). */}
        <input data-rw-prop="tag" type="text" autocorrect="off" autocomplete="off" autocapitalize="off" maxLength={40} value={rw().tag || ''} disabled={locked()}
          onChange={(e) => set({ tag: e.target.value })} />
      </div>
      <div class="property-group">
        <label title={t('raceway.radiusTitle')}>{t('raceway.radius')}</label>
        <input data-rw-prop="radius" type="number" min="0" step="0.5" value={rw().radiusIn ?? ''} placeholder="std"
          disabled={locked()} onChange={(e) => set({ radiusIn: e.target.value === '' ? null : Number(e.target.value) })} />
      </div>
      <div class="property-group">
        <label title={t('raceway.supportTitle')}>{t('raceway.support')}</label>
        <input data-rw-prop="hangerFt" type="number" min="0.5" step="0.5" value={rw().hangerFt ?? ''}
          placeholder={`${supportSpacingFt(normalizeRaceway(rw()))} ft`} disabled={locked()}
          onChange={(e) => set({ hangerFt: e.target.value === '' ? null : Number(e.target.value) })} />
      </div>
      <Show when={rw().kind === 'pipe' || rw().kind === 'duct'}>
        <div class="property-group">
          <label title={t('raceway.verticalTitle')}>{t('raceway.vertical')}</label>
          <input data-rw-prop="vertFt" type="number" min="0" step="0.5" value={rw().vertFt ?? ''} placeholder={t('raceway.none')} disabled={locked()}
            onChange={(e) => set({ vertFt: e.target.value === '' ? null : Number(e.target.value) })} />
        </div>
      </Show>
      <Show when={marks().length}>
        <div class="property-group">
          <label>{t('raceway.marks')}</label>
          <button data-rw-prop="clearMarks" disabled={locked()} onClick={() => set({ marks: {} })}>{t('raceway.clearMarks')}</button>
        </div>
        <For each={marks()}>{(mk) => (
          <div class="property-group" data-rw-mark-row={mk.i}>
            <label />
            <span style={{ flex: '1', 'font-size': 'var(--ox-fs-xs)' }}>{t('raceway.markAt', { n: mk.i + 1 })}: {fittingName(mk.m)}</span>
            <button data-rw-prop="removeMark" disabled={locked()} title={t('raceway.removeMark')} onClick={() => dropMark(mk.i)}>×</button>
          </div>
        )}</For>
      </Show>
      <Show when={annotProps.measureFittingsText || annotProps.measureBendText}>
        <div class="property-group">
          <label>{t('raceway.fittings')}</label>
          <span data-rw-prop="fittings">{annotProps.measureFittingsText}{annotProps.measureBendText ? ` · ${annotProps.measureBendText}` : ''}</span>
        </div>
      </Show>
      <Show when={annotProps.measureRunText}>
        <div class="property-group">
          <label>{t('raceway.quantities')}</label>
          <span data-rw-prop="quantities">{annotProps.measureRunText}</span>
        </div>
      </Show>
      <ConduitFillFields />
    </Show>
  );
}
