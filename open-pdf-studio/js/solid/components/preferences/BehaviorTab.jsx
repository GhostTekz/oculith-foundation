import ManagedNote from './ManagedNote.jsx';
import { isManaged } from '../../../core/managed-config.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { For, Show } from 'solid-js';
import PrefSelect from './PrefSelect.jsx';
import { tabletLayout } from '../../stores/tabletStore.js';
import { TEXT_SCALES, systemFontScale, textScaleFromFontScale } from '../../../ui/text-scale.js';

export default function BehaviorTab(props) {
  const { t } = useTranslation('preferences');
  const p = props.prefs;
  return (
    <>
      <fieldset class="pref-fieldset">
        <legend>{t('behavior.snapping')}</legend>
        <div class="pref-row">
          <label>{t('behavior.angleSnap')}</label>
          <input type="number" min="1" max="90" value={p.angleSnapDegrees[0]()} onInput={e => p.angleSnapDegrees[1](parseInt(e.target.value) || 30)} />
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.enableAngleSnap[0]()} onChange={e => p.enableAngleSnap[1](e.target.checked)} />
            <span>{t('behavior.enableAngleSnapping')}</span>
          </label>
        </div>
        <div class="pref-row">
          <label>{t('behavior.gridSize')}</label>
          <input type="number" min="5" max="100" value={p.gridSize[0]()} onInput={e => p.gridSize[1](parseInt(e.target.value) || 10)} />
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.enableGridSnap[0]()} onChange={e => p.enableGridSnap[1](e.target.checked)} />
            <span>{t('behavior.enableGridSnapping')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.showGrid[0]()} onChange={e => p.showGrid[1](e.target.checked)} />
            <span>{t('behavior.showGridOverlay')}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.polarTracking') || 'Polar tracking'}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.polarTrackingEnabled[0]()} onChange={e => p.polarTrackingEnabled[1](e.target.checked)} />
            <span>{t('behavior.enablePolarTracking') || 'Enable polar tracking (F10)'}</span>
          </label>
        </div>
        <div class="pref-row">
          <label>{t('behavior.polarIncrement') || 'Polar increment (°)'}</label>
          <input type="number" min="1" max="180" step="1" value={p.polarIncrement[0]()} onInput={e => p.polarIncrement[1](parseFloat(e.target.value) || 45)} disabled={!p.polarTrackingEnabled[0]()} />
        </div>
        <div class="pref-row">
          <label>{t('behavior.polarTolerance') || 'Polar tolerance (°)'}</label>
          <input type="number" min="0.5" max="15" step="0.5" value={p.polarTolerance[0]()} onInput={e => p.polarTolerance[1](parseFloat(e.target.value) || 3)} disabled={!p.polarTrackingEnabled[0]()} />
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.objectSnapping')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.enableObjectSnap[0]()} onChange={e => p.enableObjectSnap[1](e.target.checked)} />
            <span>{t('behavior.enableObjectSnap')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToEndpoints[0]()} onChange={e => p.snapToEndpoints[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToEndpoints')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToMidpoints[0]()} onChange={e => p.snapToMidpoints[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToMidpoints')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToCenters[0]()} onChange={e => p.snapToCenters[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToCenters')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToEdges[0]()} onChange={e => p.snapToEdges[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToEdges')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToIntersections[0]()} onChange={e => p.snapToIntersections[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToIntersections')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToPerpendicular[0]()} onChange={e => p.snapToPerpendicular[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToPerpendicular')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToQuadrant[0]()} onChange={e => p.snapToQuadrant[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToQuadrant')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToTangent[0]()} onChange={e => p.snapToTangent[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToTangent')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToNearest[0]()} onChange={e => p.snapToNearest[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToNearest')}</span>
          </label>
        </div>
        <div class="pref-row">
          <label>{t('behavior.objectSnapRadius')}</label>
          <input type="number" min="5" max="30" value={p.objectSnapRadius[0]()} onInput={e => p.objectSnapRadius[1](parseInt(e.target.value) || 12)} disabled={!p.enableObjectSnap[0]()} />
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToPdfContent[0]()} onChange={e => p.snapToPdfContent[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToPdfContent')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.snapToMarkup[0]()} onChange={e => p.snapToMarkup[1](e.target.checked)} disabled={!p.enableObjectSnap[0]()} />
            <span>{t('behavior.snapToMarkup')}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.creation')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.autoSelectAfterCreate[0]()} onChange={e => p.autoSelectAfterCreate[1](e.target.checked)} />
            <span>{t('behavior.autoSelectAfterCreation')}</span>
          </label>
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox"
              checked={typeof p.dynamicScaling?.[0] === 'function' ? p.dynamicScaling[0]() : false}
              onChange={e => p.dynamicScaling?.[1] && p.dynamicScaling[1](e.target.checked)} />
            <span>{t('behavior.dynamicScaling') || t('measure.dynamicScaling') || 'Auto-scale markups'}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.deletion')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.confirmBeforeDelete[0]()} onChange={e => p.confirmBeforeDelete[1](e.target.checked)} />
            <span>{t('behavior.confirmBeforeDeleting')}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.navigation') || 'Navigatie'}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.wheelZoomWithoutCtrl[0]()} onChange={e => p.wheelZoomWithoutCtrl[1](e.target.checked)} />
            <span>{t('behavior.wheelZoomWithoutCtrl') || 'Zoomen met muiswiel (zonder Ctrl)'}</span>
          </label>
        </div>
        {/* Single-page view: the wheel stays on the page ('never') or turns
            it at the page edge (js/pdf/wheel-page-turn.js). */}
        <div class="pref-row" id="pref-wheel-changes-page" title={t('behavior.wheelChangesPageHint')}>
          <label>{t('behavior.wheelChangesPage')}</label>
          <PrefSelect value={p.wheelChangesPage[0]} setValue={p.wheelChangesPage[1]} style={{ width: '140px' }}
            options={[
              { value: 'never', label: t('behavior.wheelChangesPageNever') },
              { value: 'edge', label: t('behavior.wheelChangesPageAtEdge') },
            ]} />
        </div>
      </fieldset>

      <fieldset class="pref-fieldset" id="pref-pen-touch">
        <legend>{t('behavior.penAndTouch')}</legend>
        {/* A finger draws with a drawing tool: Auto (until a pen is seen on
            a tablet), Always or Never (pen only). Select and Hand always pan. */}
        <div class="pref-row pref-radio-row" id="pref-finger-draw" role="radiogroup" aria-label={t('behavior.fingerDraw')} title={t('behavior.fingerDrawHint')}>
          <label>{t('behavior.fingerDraw')}</label>
          <For each={['auto', 'always', 'never']}>{(mode) => (
            <label class="pref-checkbox-label">
              <input type="radio" name="pref-finger-draw" id={`pref-finger-draw-${mode}`} value={mode}
                checked={p.fingerDraw[0]() === mode} disabled={isManaged('fingerDraw')} onChange={() => p.fingerDraw[1](mode)} />
              <span>{t(`behavior.fingerDraw_${mode}`)}</span>
            </label>
          )}</For>
          <ManagedNote pref="fingerDraw" />
        </div>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.touchUndoGestures[0]()} onChange={e => p.touchUndoGestures[1](e.target.checked)} />
            <span>{t('behavior.touchUndoGestures')}</span>
          </label>
        </div>
        {/* Tablet layout only: the side of the tool strip and glove mode. */}
        <Show when={tabletLayout}>
          <div class="pref-row pref-radio-row" id="pref-tool-strip-side" role="radiogroup" aria-label={t('behavior.toolStripSide')}>
            <label>{t('behavior.toolStripSide')}</label>
            <label class="pref-checkbox-label">
              <input type="radio" name="pref-tablet-hand" id="pref-hand-right" value="right"
                checked={p.tabletHand[0]() !== 'left'} disabled={isManaged('tabletHand')} onChange={() => p.tabletHand[1]('right')} />
              <span>{t('behavior.toolStripRight')}</span>
            </label>
            <label class="pref-checkbox-label">
              <input type="radio" name="pref-tablet-hand" id="pref-hand-left" value="left"
                checked={p.tabletHand[0]() === 'left'} disabled={isManaged('tabletHand')} onChange={() => p.tabletHand[1]('left')} />
              <span>{t('behavior.toolStripLeft')}</span>
            </label>
            <ManagedNote pref="tabletHand" />
          </div>
          <div class="pref-row pref-checkbox-row" title={t('behavior.gloveModeHint')}>
            <label class="pref-checkbox-label">
              <input type="checkbox" id="pref-glove-mode" checked={p.gloveMode[0]()} disabled={isManaged('gloveMode')} onChange={e => p.gloveMode[1](e.target.checked)} />
              <span>{t('behavior.gloveMode')}</span>
            </label>
            <ManagedNote pref="gloveMode" />
          </div>
          <div class="pref-row" id="pref-text-size" title={t('behavior.textSizeHint')}>
            <label>{t('behavior.textSize')}</label>
            <PrefSelect value={() => String(p.tabletTextScale[0]() || 0)} setValue={(v) => p.tabletTextScale[1](Number(v))} style={{ width: '200px' }}
              options={[
                { value: '0', label: t('behavior.textSizeSystem', { percent: textScaleFromFontScale(systemFontScale()) }) },
                ...TEXT_SCALES.map((s) => ({ value: String(s), label: `${s} %` })),
              ]} />
          </div>
          <div class="pref-row pref-checkbox-row" title={t('behavior.keepScreenAwakeHint')}>
            <label class="pref-checkbox-label">
              <input type="checkbox" id="pref-keep-awake" checked={p.keepScreenAwake[0]()} disabled={isManaged('keepScreenAwake')} onChange={e => p.keepScreenAwake[1](e.target.checked)} />
              <span>{t('behavior.keepScreenAwake')}</span>
            </label>
            <ManagedNote pref="keepScreenAwake" />
          </div>
          <div class="pref-row" id="pref-keep-awake-minutes" title={t('behavior.keepScreenAwakeHint')}>
            <label>{t('behavior.keepScreenAwakeAfter')}</label>
            <PrefSelect value={() => String(p.keepScreenAwakeMinutes[0]())} setValue={(v) => p.keepScreenAwakeMinutes[1](Number(v))} style={{ width: '140px' }}
              options={[5, 10, 30, 60, 0].map((m) => ({ value: String(m), label: m ? t('behavior.keepScreenAwakeMinutes', { count: m }) : t('behavior.keepScreenAwakeAlways') }))} />
          </div>
        </Show>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.saving')}</legend>
        <div class="pref-row pref-checkbox-row">
          <label class="pref-checkbox-label">
            <input type="checkbox" checked={p.incrementalSave[0]()} onChange={e => p.incrementalSave[1](e.target.checked)} />
            <span>{t('behavior.incrementalSave')}</span>
          </label>
        </div>
      </fieldset>

      <fieldset class="pref-fieldset">
        <legend>{t('behavior.photos')}</legend>
        <div class="pref-row pref-checkbox-row" title={t('behavior.captureKeepLocationHint')}>
          <label class="pref-checkbox-label">
            <input type="checkbox" id="pref-keep-location" checked={p.captureKeepLocation[0]()} onChange={e => p.captureKeepLocation[1](e.target.checked)} />
            <span>{t('behavior.captureKeepLocation')}</span>
          </label>
        </div>
      </fieldset>
    </>
  );
}
