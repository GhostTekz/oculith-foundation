import { createSignal, For, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { setTool } from '../../../tools/manager.js';
import { paginaOfDocumentSchaal } from '../../../annotations/schaal-op-punt.js';
import { hasThousandsGroup, parseLengthInput, SCALE_UNITS } from '../../../annotations/scale-entry.js';
import { scaleCheck, SCALE_CHECK_GOOD_PCT } from '../../../annotations/scale-check.js';
import { checkRecord, shortNumber } from '../../../annotations/calibration-record.js';
import { recordCalibrationCheck } from '../../../annotations/measurement.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lengthInputMode } from '../../../ui/text-entry.js';

// After a calibration: check the new scale against a second known
// dimension (scale-check.js). Step 'ask' offers to pick its two ends; the
// calibration tool (calibration-pick-tool.js) comes back here with step
// 'result' and the picked distance: the user types the known length and
// sees what the scale measures and the disagreement, in per cent and as a
// length. Done (or Check another) keeps the check with the calibration
// (calibration-record.js); the scale itself is never adjusted.
export default function ScaleCheckDialog(props) {
  const { t } = useTranslation('dialogs');
  const { t: tCommon } = useTranslation('common');
  const data = props.data || {};
  const pageNum = Number(data.pageNum) || getActiveDocument()?.currentPage || 1;
  const scale = () => paginaOfDocumentSchaal(getActiveDocument(), pageNum);
  const [knownText, setKnownText] = createSignal('');
  const [unit, setUnit] = createSignal(scale()?.unit && SCALE_UNITS.includes(scale().unit) ? scale().unit : 'ft');

  const close = () => closeDialog('scaleCheck');
  // Keep this check with the page's calibration, once, when it has a known length.
  let kept = false;
  const keep = () => {
    if (kept || data.step !== 'result') return;
    const known = parseLengthInput(knownText(), unit());
    if (!known || !Array.isArray(data.checkPoints)) return;
    const check = checkRecord({ points: data.checkPoints, pickedPt: Number(data.pickedPoints), scale: scale(),
      known: known.value, unit: known.unit, by: state.defaultAuthor || state.preferences?.authorName || '',
      at: new Date().toISOString() });
    const note = { undone: t('scaleCheck.undone', { page: pageNum }), redone: t('scaleCheck.redone', { page: pageNum }) };
    if (check && recordCalibrationCheck(pageNum, check, note)) kept = true;
  };
  const done = () => { keep(); close(); };
  const pick = () => {
    keep();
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
  // The disagreement as a length, in the known length's unit.
  const difference = () => {
    const known = parseLengthInput(knownText(), unit());
    return known && result() ? result().measured - known.value : NaN;
  };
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
        <button class="pref-btn pref-btn-primary" onClick={done}>{tCommon('done', { defaultValue: 'Done' })}</button>
      </Show>
    </div>
  );

  return (
    <Dialog title={t('scaleCheck.title')} overlayClass="set-scale-overlay" dialogClass="set-scale-dialog scale-check-dialog"
      onClose={close} footer={footer}>
      <Show when={data.step === 'result'} fallback={<p class="scale-check-text">{t('scaleCheck.ask')}</p>}>
        <div class="set-scale-row">
          <label class="set-scale-label" for="scale-check-known">{t('scaleCheck.known')}</label>
          <input id="scale-check-known" class="set-scale-input" type="text" inputmode={lengthInputMode(unit())} autocorrect="off" autocomplete="off" autocapitalize="off" value={knownText()}
            placeholder={unit() === 'ft' || unit() === 'in' ? `12'-6"` : '3600'}
            onInput={(e) => setKnownText(e.target.value)} />
          <select class="set-scale-input" aria-label={t('scaleCheck.unit')} value={unit()} onChange={(e) => setUnit(e.target.value)}>
            <For each={SCALE_UNITS}>{(u) => <option value={u}>{u}</option>}</For>
          </select>
        </div>
        <Show when={hasThousandsGroup(knownText())}>
          <div class="set-scale-hint" id="scale-check-ambiguous" role="alert">{t('setScale.ambiguousNumber')}</div>
        </Show>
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
          <div class="set-scale-row">
            <span class="set-scale-label">{t('scaleCheck.difference', { defaultValue: 'Difference' })}</span>
            <span id="scale-check-difference">
              {`${difference() >= 0 ? '+' : ''}${shortNumber(difference())} ${measuredUnit()}`}
            </span>
          </div>
          <div class="set-scale-hint">{Math.abs(result().errorPct) <= SCALE_CHECK_GOOD_PCT ? t('scaleCheck.good') : t('scaleCheck.off')}</div>
        </Show>
      </Show>
    </Dialog>
  );
}
