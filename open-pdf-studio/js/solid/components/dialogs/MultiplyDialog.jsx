import { createSignal, createMemo, onMount, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import PrefSelect from '../preferences/PrefSelect.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { multiplyScale, multiplySelection, multiplyTargets } from '../../../tools/multiply.js';
import {
  appliedOffsetPoints, offsetField, switchedOffsetField, typedOffsetField, typedOffsetNumber as num,
} from '../../../tools/multiply-entry.js';

const round = (v) => Math.round(v * 1000) / 1000;

/**
 * Multiply (the external editor): copies of the selected markups in a row. Count and the
 * offset between copies, in page points or, on a calibrated page, in the
 * calibrated unit. Right and down are positive, as on screen.
 */
export default function MultiplyDialog() {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');
  const scale = multiplyScale();
  const selectionCount = multiplyTargets().length;
  const units = [{ value: 'pt', label: 'pt' }];
  if (scale.calibrated && scale.unit && scale.unit !== 'pt') units.unshift({ value: scale.unit, label: scale.unit });
  const [unit, setUnit] = createSignal(units[0].value);
  const perUnitOf = (u) => (u === 'pt' ? 1 : scale.pixelsPerUnit);
  const perUnit = () => perUnitOf(unit());
  const [count, setCount] = createSignal('1');
  let countField;
  onMount(() => queueMicrotask(() => {
    if (countField?.isConnected) { countField.focus(); countField.select(); }
  }));
  // Default: side by side, one selection width apart.
  // The fields (multiply-entry.js): a unit switch converts what is typed
  // without rounding it, and switching back gives the typed text again.
  const [dxField, setDxField] = createSignal(offsetField(round((scale.bounds?.width || 20) / perUnit())));
  const [dyField, setDyField] = createSignal(offsetField('0'));
  const dx = () => dxField().text;
  const dy = () => dyField().text;
  const setDx = (text) => setDxField(typedOffsetField(dxField(), text));
  const setDy = (text) => setDyField(typedOffsetField(dyField(), text));

  const changeUnit = (u) => {
    const from = { unit: unit(), perUnit: perUnit() };
    const to = { unit: u, perUnit: perUnitOf(u) };
    setUnit(u);
    setDxField(switchedOffsetField(dxField(), from, to));
    setDyField(switchedOffsetField(dyField(), from, to));
  };

  // The page points Copy applies (multiply-entry.js): text that is no plain
  // number applies nothing.
  const appliedDx = () => appliedOffsetPoints(dxField(), unit(), perUnit());
  const appliedDy = () => appliedOffsetPoints(dyField(), unit(), perUnit());

  const valid = createMemo(() => {
    const n = num(count());
    return selectionCount > 0 && Number.isInteger(n) && n >= 1 && n <= 500
      && Number.isFinite(appliedDx()) && Number.isFinite(appliedDy()) && (appliedDx() !== 0 || appliedDy() !== 0);
  });

  const close = () => closeDialog('multiply');
  const ok = () => {
    if (!valid()) return;
    close();
    multiplySelection({ count: num(count()),
      dx: appliedDx(), dy: appliedDy() });
  };

  return (
    <Dialog
      title={t('multiply.title')}
      dialogClass="multiply-dialog"
      onClose={close}
      footer={
        <div style="display:flex;gap:6px;justify-content:flex-end;width:100%">
          <button class="ai-plan-btn" style="width:auto;padding:5px 16px;background:var(--theme-bg,#e0e0e0);color:var(--theme-text,#333);border-color:var(--theme-border,#ccc)"
            onClick={close}>{tCommon('cancel') || 'Cancel'}</button>
          <button class="ai-plan-btn" id="multiply-ok" type="submit" form="multiply-form" style="width:auto;padding:5px 16px"
            disabled={!valid()}>{tCommon('copy') || 'Copy'}</button>
        </div>
      }
    >
      <form id="multiply-form" style="min-width:300px" onSubmit={(e) => { e.preventDefault(); ok(); }}>
        <div style="padding-bottom:6px;opacity:0.85">{t('multiply.selected', { count: selectionCount })}</div>
        <div class="ai-form-field">
          <label>{t('multiply.count')}</label>
          <input type="number" class="ribbon-input" id="multiply-count" ref={countField} min="1" max="500" step="1"
            value={count()} onInput={(e) => setCount(e.currentTarget.value)} style="width:90px" autofocus />
        </div>
        <div class="ai-form-field">
          <label>{t('multiply.offsetX')}</label>
          <div style="display:flex;gap:6px">
            <input type="number" class="ribbon-input" id="multiply-dx" step="any" value={dx()}
              onInput={(e) => setDx(e.currentTarget.value)} style="flex:1" />
            <PrefSelect value={unit} setValue={changeUnit} options={units} style={{ width: '70px' }} />
          </div>
        </div>
        <div class="ai-form-field">
          <label>{t('multiply.offsetY')}</label>
          <input type="number" class="ribbon-input" id="multiply-dy" step="any" value={dy()}
            onInput={(e) => setDy(e.currentTarget.value)} style="width:100%;box-sizing:border-box" />
        </div>
        <Show when={!scale.calibrated}>
          <div style="opacity:0.75;padding-top:2px">{t('multiply.uncalibrated')}</div>
        </Show>
      </form>
    </Dialog>
  );
}
