import { Show, For, createMemo } from 'solid-js';
import { panelMode, canShowMeasurementUnits, annotProps, sectionVis, updateAnnotProp, cycleSelectNext, selectionRev, getCurrentAnnotation, storeShowProperties } from '../../stores/propertiesStore.js';
import CollapsibleSection from './CollapsibleSection.jsx';
import MeasureExtrasFields from './MeasureExtrasFields.jsx';
import RacewayFields from './RacewayFields.jsx';
import PrefComboBox from '../preferences/PrefComboBox.jsx';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { measurementScaleOf, measurementScaleSourceOf, chooseMeasurementScale, showsFiledValue } from '../../../annotations/measurement.js';
import { scaleSourceWord } from '../../../annotations/scale-source.js';
import { DISPLAY_UNIT_LABELS } from '../../../annotations/measure-display-setting.js';
import { crossingWarning, scaleOptionLabel } from '../../../annotations/scale-crossing.js';

// Uitloop van de maatlijn en de hulplijnen, in millimeters op papier
// (maatlijn-geometrie.js). Leeg = automatisch.
const PAPIER_MM_VELDEN = [
  ['dimLineOvershootMm', 'measurement.lineOvershoot'],
  ['dimExtGapMm', 'measurement.extGap'],
  ['dimExtOvershootMm', 'measurement.extOvershoot'],
];

const LABEL_SIZES = [6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];

function papierMm(waarde) {
  if (waarde === '' || waarde === null || waarde === undefined) return undefined;
  const n = parseFloat(waarde);
  return Number.isFinite(n) ? Math.max(0, n) : undefined;
}

export default function MeasurementSection() {
  const { t } = useTranslation('properties');
  const { t: tRibbon } = useTranslation('ribbon');
  const { t: tCommon } = useTranslation('common');
  const multi = () => panelMode() === 'multi' && annotProps.allMeasurements;
  const isLocked = () => annotProps.locked === true || annotProps.locked === 'mixed';
  const hasPhysicalScale = createMemo(canShowMeasurementUnits);
  const reading = createMemo(() => {
    selectionRev();
    if (multi() || annotProps.id === '__tool-defaults__') return '';
    void [annotProps.measureDisplayUnit, annotProps.measureScale, annotProps.measurePrecision];
    return getCurrentAnnotation()?.measureText || '';
  });
  // A distance, area or perimeter whose points lie under different scales
  // (scale-crossing.js): the warning names them, and the user picks the one
  // that applies. A per-markup scale override has no crossing.
  const crossing = createMemo(() => {
    selectionRev();
    if (multi()) return null;
    void [annotProps.startX, annotProps.endX, annotProps.startY, annotProps.endY, annotProps.page];
    if (annotProps.extScaleLabel || Number(annotProps.measureScale) > 0) return null;
    const ann = getCurrentAnnotation();
    const resolved = ann ? measurementScaleOf(ann) : null;
    // A value kept from the file (not today's rule): the sentence says so.
    return resolved?.crossing ? { ...resolved, filed: showsFiledValue(ann) } : null;
  });
  // Which scale this measurement was taken at, in a word: region,
  // viewport, bar, page, legacy, uncalibrated (scale-source.js).
  const scaleSource = createMemo(() => {
    selectionRev();
    if (multi() || annotProps.id === '__tool-defaults__') return '';
    void [annotProps.startX, annotProps.endX, annotProps.startY, annotProps.endY, annotProps.page,
      annotProps.measureScale, annotProps.extScaleLabel];
    const ann = getCurrentAnnotation();
    return ann ? scaleSourceWord(measurementScaleSourceOf(ann), tCommon) : '';
  });
  const tr = (key, fallback, vars = {}) => t(key, { defaultValue: fallback, ...vars });
  const choose = (id) => {
    const ann = getCurrentAnnotation();
    if (ann && chooseMeasurementScale(ann, id)) storeShowProperties(ann);
  };

  return (
    <Show when={sectionVis.measurement || multi()}>
      <CollapsibleSection title={t('measurement.title')} name="measurement" id="prop-measurement-section">
        <Show when={reading()}>
          <div class="property-group">
            <label for="prop-measure-value">{tr('measurement.value', 'Value')}</label>
            <output id="prop-measure-value" style={{ 'white-space': 'pre-line', 'overflow-wrap': 'anywhere' }}>{reading()}</output>
          </div>
        </Show>
        <div class="property-group">
          <label for="prop-measure-display">{t('measurement.displayUnit', { defaultValue: 'Show in' })}</label>
          <select id="prop-measure-display" value={annotProps.measureDisplayUnit} disabled={isLocked() || !hasPhysicalScale()}
            onChange={(e) => updateAnnotProp('measureDisplayUnit', e.currentTarget.value)}>
            <Show when={annotProps.measureDisplayUnit === 'mixed'}>
              <option value="mixed" disabled>{t('measurement.mixedUnits', { defaultValue: 'Mixed' })}</option>
            </Show>
            <option value="auto">{t('measurement.followDisplay', { defaultValue: 'Follow status bar' })}</option>
            <For each={Object.entries(DISPLAY_UNIT_LABELS).filter(([unit]) => unit !== 'auto')}>
              {([unit, key]) => <option value={unit}>{tRibbon('measure.' + key)}</option>}
            </For>
          </select>
        </div>
        <Show when={!hasPhysicalScale()}>
          <div class="property-group" role="status" id="prop-measure-needs-scale">
            {tr('measurement.displayNeedsScale', 'Set the scale for each measurement to show it in another unit.')}
          </div>
        </Show>
        <Show when={!multi()}>
          {/* A measurement from an external editor markup keeps the file's own /Measure scale. */}
          <Show when={annotProps.extScaleLabel}>
            <div class="property-group" role="status" id="prop-ext-scale">
              {t('measurement.extScale', { defaultValue: 'Scale: {{label}}', label: annotProps.extScaleLabel })}
            </div>
          </Show>
          <Show when={scaleSource()}>
            <div class="property-group" role="status" id="prop-scale-source" data-scale-source={scaleSource()}>
              {t('measurement.scaleSource', { defaultValue: 'Scale from: {{source}}', source: scaleSource() })}
            </div>
          </Show>
          <Show when={crossing()}>
            {(c) => (
              <div class="property-group scale-crossing" classList={{ 'scale-crossing-open': c().ambiguous }}
                role={c().ambiguous ? 'alert' : 'status'} id="prop-scale-crossing">
                <div class="scale-crossing-text">
                  <Show when={c().ambiguous}><span class="scale-crossing-mark" aria-hidden="true">(?)</span> </Show>
                  {crossingWarning(c(), tr, { filed: c().filed })}
                </div>
                <div class="scale-crossing-choices" role="group" aria-label={tr('scaleCrossing.pick', 'Scale that applies')}>
                  <For each={c().options}>{(o) => (
                    <button type="button" class="pref-btn scale-crossing-choice" disabled={isLocked()}
                      aria-pressed={c().chosen?.id === o.id ? 'true' : 'false'}
                      data-scale-option={o.id}
                      onClick={() => choose(o.id)}>
                      {tr('scaleCrossing.use', 'Use {{name}}', { name: scaleOptionLabel(o.scale, tr) })}
                    </button>
                  )}</For>
                </div>
              </div>
            )}
          </Show>
          <Show when={annotProps.type === 'measureArea'}>
            <div class="property-group">
              <label>{t('measurement.name')}</label>
              <input type="text" value={annotProps.measureName}
                placeholder={t('measurement.namePlaceholder')}
                disabled={isLocked()}
                onInput={(e) => updateAnnotProp('measureName', e.target.value)}
              />
            </div>
            {/* Ruimte uit de plattegrond: naam (hierboven), nummer en netto
                oppervlakte horen bij de ruimte; haar ruimtetag toont ze. */}
            <Show when={annotProps.isRuimte}>
              <div class="property-group">
                <label>{t('measurement.roomNumber')}</label>
                <input type="text" autocorrect="off" autocomplete="off" autocapitalize="off" value={annotProps.opsRuimteNummer || ''}
                  disabled={isLocked()}
                  onInput={(e) => updateAnnotProp('opsRuimteNummer', e.target.value)}
                />
              </div>
              <div class="property-group">
                <label>{t('measurement.netArea')}</label>
                <input type="text" readonly value={annotProps.ruimteOppervlakte || ''} />
              </div>
            </Show>
          </Show>
          {/* The value on the drawing; an external editor polylength or area without a
              caption opens with it off, as the external editor shows it. */}
          <Show when={['measureArea', 'measurePerimeter', 'measureDistance'].includes(annotProps.type)}>
            <div class="property-group">
              <label>{t('measurement.showLabel')}</label>
              <input type="checkbox"
                checked={annotProps.measureShowLabel !== false}
                disabled={isLocked()}
                onChange={(e) => updateAnnotProp('measureShowLabel', e.target.checked)}
              />
            </div>
            <div class="property-group">
              <label>{t('measurement.labelSize')}</label>
              <PrefComboBox
                value={() => annotProps.fontSize}
                setValue={(val) => updateAnnotProp('fontSize', val)}
                options={LABEL_SIZES}
                min={6} max={72} fallback={11} suffix="pt"
                disabled={isLocked}
              />
            </div>
          </Show>

          <Show when={annotProps.type === 'measureDistance'}>
            <div class="property-group">
              <label>{t('measurement.extension') || 'Extensie'}</label>
              <input type="checkbox"
                checked={!!annotProps.dimExtension}
                disabled={isLocked()}
                onChange={(e) => updateAnnotProp('dimExtension', e.target.checked)}
              />
            </div>
            <div class="property-group">
              <label>{t('measurement.showUnit')}</label>
              <input type="checkbox"
                checked={annotProps.dimShowUnit !== false}
                disabled={isLocked()}
                onChange={(e) => updateAnnotProp('dimShowUnit', e.target.checked)}
              />
            </div>
            <For each={PAPIER_MM_VELDEN}>{([veld, sleutel]) => (
              <div class="property-group">
                <label>{t(sleutel)}</label>
                <input type="number" step="0.5" min="0"
                  value={annotProps[veld] ?? ''}
                  placeholder={t('measurement.auto')}
                  disabled={isLocked()}
                  onChange={(e) => updateAnnotProp(veld, papierMm(e.target.value))}
                />
              </div>
            )}</For>
          </Show>

          <Show when={annotProps.raceway} fallback={<MeasureExtrasFields />}>
            <RacewayFields />
          </Show>

          <div class="property-group measure-pair">
            <label for="prop-measure-scale">{t('measurement.scale')}</label>
            <input id="prop-measure-scale" type="number" step="0.001" min="0"
              value={annotProps.measureScale || ''}
              placeholder={t('measurement.scaleAuto')}
              title={t('measurement.scaleTooltip')}
              disabled={isLocked()}
              onChange={(e) => updateAnnotProp('measureScale', e.target.value)}
            />
            <Show when={Number(annotProps.measureScale) > 0 && !annotProps.extScaleLabel}>
              <span id="prop-measure-scale-unit" title={t('measurement.scaleTooltip')}>{annotProps.measureUnit || 'mm'}/pt</span>
            </Show>
          </div>

          <div class="property-group">
            <label>{t('measurement.precision')}</label>
            <select value={annotProps.measurePrecision} disabled={isLocked()}
              onDblClick={cycleSelectNext}
              onChange={(e) => updateAnnotProp('measurePrecision', e.target.value)}>
              <option value="0">1</option>
              <option value="1">0.1</option>
              <option value="2">0.01</option>
              <option value="3">0.001</option>
              <option value="4">0.0001</option>
              <option value="5">0.00001</option>
              <option value="6">0.000001</option>
              <option value="7">0.0000001</option>
              <option value="8">0.00000001</option>
              <option value="9">0.000000001</option>
            </select>
          </div>
        </Show>
      </CollapsibleSection>
    </Show>
  );
}
