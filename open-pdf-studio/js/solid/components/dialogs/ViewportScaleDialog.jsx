import { createSignal, Show } from 'solid-js';
import Dialog from '../Dialog.jsx';
import PrefSelect from '../preferences/PrefSelect.jsx';
import { closeDialog } from '../../stores/dialogStore.js';
import { getActiveDocument } from '../../../core/state.js';
import {
  recordAdd,
  recordBulkModify,
  beginUndoTransaction,
  endUndoTransaction,
} from '../../../core/undo-manager.js';
import { cloneAnnotation } from '../../../annotations/factory.js';
import { redrawAnnotations, redrawContinuous } from '../../../annotations/rendering.js';
import { followsScale, recalculateAllMeasurements } from '../../../annotations/measurement.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import {
  VIEWPORT_PRESET_RATIOS, openedViewportScale, viewportScaleApply,
} from '../../../annotations/legacy-viewport-scale.js';

const PRESET_SCALES = VIEWPORT_PRESET_RATIOS.map((ratio) => ({ label: `1:${ratio}`, ratio }));

function redraw() {
  const doc = getActiveDocument();
  if (doc?.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

function findAnnotation(id) {
  const doc = getActiveDocument();
  if (!doc) return null;
  return doc.annotations.find(a => a.id === id) || null;
}

export default function ViewportScaleDialog(props) {
  const { t } = useTranslation('ribbon');
  const { t: tDialogs } = useTranslation('dialogs');
  const data = props.data || {};
  const initialAnnotation = findAnnotation(data.annotationId);
  const initialSnapshot = initialAnnotation ? cloneAnnotation(initialAnnotation) : null;
  // What the dialog shows and what Apply stores: legacy-viewport-scale.js.
  const opened = openedViewportScale(initialAnnotation, !!data.isNew);
  const [mode, setMode] = createSignal(opened.mode);
  const [presetRatio, setPresetRatio] = createSignal(opened.presetRatio);
  const [customValue, setCustomValue] = createSignal(opened.customValue);
  const [customUnit, setCustomUnit] = createSignal(opened.customUnit);
  const [refPixels, setRefPixels] = createSignal(opened.refPixels);
  const [viewportName, setViewportName] = createSignal(opened.name);
  const [invalid, setInvalid] = createSignal(false);

  function handleApply() {
    const doc = getActiveDocument();
    const ann = findAnnotation(data.annotationId);
    if (!doc || !ann) return;
    const result = viewportScaleApply({
      mode: mode(), presetRatio: presetRatio(), customValue: customValue(), customUnit: customUnit(),
      refPixels: refPixels(), name: viewportName(),
    }, opened, ann, !!data.isNew);
    if (result.kind === 'invalid') { setInvalid(true); return; }
    // Nothing edited: the viewport stays as it is, with no undo step.
    if (result.kind === 'same') { closeDialog('viewport-scale'); return; }
    const existingAnnotations = doc.annotations.filter(annotation =>
      annotation !== ann && followsScale(annotation)
    );
    const existingOriginals = existingAnnotations.map(annotation => cloneAnnotation(annotation));

    // Update the viewport annotation
    ann.pixelsPerUnit = result.pixelsPerUnit;
    ann.unit = result.unit;
    ann.scaleRatio = result.scaleRatio;
    ann.name = result.name;
    ann.modifiedAt = new Date().toISOString();

    recalculateAllMeasurements();
    beginUndoTransaction();
    if (data.isNew) recordAdd(ann);
    else if (initialSnapshot) recordBulkModify([ann], [initialSnapshot]);
    recordBulkModify(existingAnnotations, existingOriginals);
    endUndoTransaction();
    closeDialog('viewport-scale');
  }

  function handleCancel() {
    // Remove the placeholder annotation
    const doc = getActiveDocument();
    const ann = findAnnotation(data.annotationId);
    if (data.isNew && doc && ann) {
      const idx = doc.annotations.indexOf(ann);
      if (idx !== -1) doc.annotations.splice(idx, 1);
      redraw();
    }
    closeDialog('viewport-scale');
  }

  return (
    <Dialog
      title={t('measure.viewportTitle') || 'Set Viewport Scale'}
      dialogClass="viewport-scale-dialog"
      onClose={handleCancel}
      footer={
        <div style="display:flex;gap:6px;justify-content:flex-end;width:100%">
          <button class="ai-plan-btn" style="width:auto;padding:5px 16px;background:var(--theme-bg,#e0e0e0);color:var(--theme-text,#333);border-color:var(--theme-border,#ccc)"
            onClick={handleCancel}>
            Cancel
          </button>
          <button class="ai-plan-btn" style="width:auto;padding:5px 16px"
            onClick={handleApply}>
            Apply
          </button>
        </div>
      }
    >
      <div style="min-width:300px">
        <div class="ai-form-field">
          <label>Viewport name (optional)</label>
          <input type="text" class="ribbon-input" value={viewportName()} onInput={e => setViewportName(e.target.value)}
            placeholder="e.g. Detail A, Section B"
            style="width:100%;box-sizing:border-box" />
        </div>

        <div class="ai-form-field">
          <label>Scale method</label>
          <div style="display:flex;gap:12px;margin-top:4px">
            <label style="display:flex;align-items:center;gap:4px;font-size:calc(12px * var(--ui-text-scale, 1));cursor:default">
              <input type="radio" name="vp-mode" checked={mode() === 'preset'} onChange={() => setMode('preset')} />
              Preset scale
            </label>
            <label style="display:flex;align-items:center;gap:4px;font-size:calc(12px * var(--ui-text-scale, 1));cursor:default">
              <input type="radio" name="vp-mode" checked={mode() === 'custom'} onChange={() => setMode('custom')} />
              Custom
            </label>
          </div>
        </div>

        <Show when={mode() === 'preset'}>
          <div class="ai-form-field">
            <label>Scale</label>
            <PrefSelect
              value={presetRatio}
              setValue={setPresetRatio}
              options={PRESET_SCALES.map(s => ({ value: String(s.ratio), label: s.label }))}
              style={{ width: '100%' }}
            />
          </div>
        </Show>

        <Show when={mode() === 'custom'}>
          <div class="ai-form-field">
            <label>Reference pixels</label>
            <input type="number" class="ribbon-input" value={refPixels()} step="any"
              aria-invalid={invalid() ? 'true' : undefined}
              onInput={e => { setRefPixels(e.target.value); setInvalid(false); }}
              placeholder="Pixel distance on screen"
              style="width:100%;box-sizing:border-box" />
          </div>
          <div class="ai-form-field">
            <label>Real-world distance</label>
            <div style="display:flex;gap:4px;align-items:center">
              <input type="number" class="ribbon-input" value={customValue()} step="any"
                aria-invalid={invalid() ? 'true' : undefined}
                onInput={e => { setCustomValue(e.target.value); setInvalid(false); }}
                placeholder="Distance"
                style="flex:1" />
              <PrefSelect
                value={customUnit}
                setValue={setCustomUnit}
                options={[
                  { value: 'mm', label: 'mm' },
                  { value: 'cm', label: 'cm' },
                  { value: 'm', label: 'm' },
                  { value: 'in', label: 'in' },
                  { value: 'ft', label: 'ft' },
                ]}
                style={{ width: '60px' }}
              />
            </div>
          </div>
        </Show>

        <Show when={invalid()}>
          <div class="scale-entry-problem" role="alert">{tDialogs('viewportScale.invalid', {
            defaultValue: 'Enter a length on paper and a real distance, both above zero. Nothing was changed.',
          })}</div>
        </Show>

        <div style="font-size:var(--ox-fs-xs);color:var(--theme-text-secondary,#888);margin-top:8px;padding:6px 8px;background:var(--theme-bg,#f5f5f5);border:1px solid var(--theme-border,#e0e0e0)">
          Viewport: {Math.round(findAnnotation(data.annotationId)?.width || 0)} x {Math.round(findAnnotation(data.annotationId)?.height || 0)} px
          <br/>
          Measurements inside this area will use the viewport's scale.
        </div>
      </div>
    </Dialog>
  );
}
