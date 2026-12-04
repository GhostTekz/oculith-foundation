import { createSignal, For, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { setTool } from '../../../tools/manager.js';
import { paginaOfDocumentSchaal } from '../../../annotations/schaal-op-punt.js';
import { parseLengthInput, SCALE_UNITS } from '../../../annotations/scale-entry.js';
import { scaleCheck, SCALE_CHECK_GOOD_PCT } from '../../../annotations/scale-check.js';
import { useTranslation } from '../../../i18n/useTranslation.js';

// After a calibration: check the new scale against a second known
// dimension (scale-check.js). Step 'ask' offers to pick its two ends; the
// calibration tool (calibration-pick-tool.js) comes back here with step
// 'result' and the picked distance: the user types the known length and
// sees what the scale measures and the error in per cent.
export default function ScaleCheckDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');
  const data = props.data || {};
  const pageNum = Number(data.pageNum) || getActiveDocument()?.currentPage || 1;
  const scale = () => paginaOfDocumentSchaal(getActiveDocument(), pageNum);
  const [knownText, setKnownText] = createSignal('');
  const [unit, setUnit] = createSignal(scale()?.unit && SCALE_UNITS.includes(scale().unit) ? scale().unit : 'ft');

  const close = () => closeDialog('scaleCheck');
  const pick = () => {
    state._scaleCheck = { pageNum };
    setTool('calibrationPick');
    if (state.currentTool !== 'calibrationPick') { state._scaleCheck = null; return; }
    close();
  };

  const result = () => {
    const known = parseLengthInput(knownText(), unit());
    if (!known) return scaleCheck(Number(data.pickedPoints), scale(), 0, unit());
    return scaleCheck(Number(data.pickedPoints), scale(), known.value, known.unit);
  };
  const measuredUnit = () => parseLengthInput(knownText(), unit())?.unit || unit();
  const fmt = (v) => (Number.isFinite(v) ? Number(v.toPrecision(5)).toString() : '');

  const footer = (
    <div class="set-scale-footer-right">
      <Show when={data.step === 'result'} fallback={
        <>
          <button class="pref-btn pref-btn-secondary" onClick={close}>{t('scaleCheck.skip')}</button>
          <button class="pref-btn pref-btn-primary" id="scale-check-pick" onClick={pick}>{t('scaleCheck.pick')}</button>
        </>
      }>
        <button class="pref-btn pref-btn-secondary" onClick={pick}>{t('scaleCheck.another')}</button>
        <button class="pref-btn pref-btn-primary" onClick={close}>{tCommon('done', { defaultValue: 'Done' })}</button>
      </Show>
    </div>
  );

  return (
    <Dialog title={t('scaleCheck.title')} overlayClass="set-scale-overlay" dialogClass="set-scale-dialog scale-check-dialog"
      onClose={close} footer={footer}>
      <Show when={data.step === 'result'} fallback={<p class="scale-check-text">{t('scaleCheck.ask')}</p>}>
        <div class="set-scale-row">
          <label class="set-scale-label" for="scale-check-known">{t('scaleCheck.known')}</label>
          <input id="scale-check-known" class="set-scale-input" type="text" inputmode="decimal" value={knownText()}
            placeholder={unit() === 'ft' || unit() === 'in' ? `12'-6"` : '3600'}
            onInput={(e) => setKnownText(e.target.value)} />
          <select class="set-scale-input" aria-label={t('scaleCheck.unit')} value={unit()} onChange={(e) => setUnit(e.target.value)}>
            <For each={SCALE_UNITS}>{(u) => <option value={u}>{u}</option>}</For>
          </select>
        </div>
        <div class="set-scale-row">
          <span class="set-scale-label">{t('scaleCheck.measured')}</span>
          <span id="scale-check-measured">{fmt(result()?.measured)} {measuredUnit()}</span>
        </div>
        <Show when={result()?.errorPct != null}>
          <div class="set-scale-row">
            <span class="set-scale-label">{t('scaleCheck.error')}</span>
            <span id="scale-check-error" classList={{ 'scale-check-good': Math.abs(result().errorPct) <= SCALE_CHECK_GOOD_PCT,
              'scale-check-off': Math.abs(result().errorPct) > SCALE_CHECK_GOOD_PCT }}>
              {`${result().errorPct >= 0 ? '+' : ''}${result().errorPct.toFixed(2)} %`}
            </span>
          </div>
          <div class="set-scale-hint">{Math.abs(result().errorPct) <= SCALE_CHECK_GOOD_PCT ? t('scaleCheck.good') : t('scaleCheck.off')}</div>
        </Show>
      </Show>
    </Dialog>
  );
}
