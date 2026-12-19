import { Show, createSignal, createEffect, onCleanup } from 'solid-js';
import { annotProps, updateAnnotProp } from '../stores/propertiesStore.js';
import { state, getActiveDocument } from '../../core/state.js';
import { getMeasureScale } from '../../annotations/measurement.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { savePreferences } from '../../core/preferences.js';
import { enteredSize } from '../../core/box-size-entry.js';
import { paginaRectNaarClient } from '../../pdf/weergave-ruimte.js';

// Temporary width/height "dimensions" for a selected rectangle — two small
// editable fields floating next to the selection. Values are in measured
// units (scale-region aware); typing a new value and pressing Enter resizes
// the rectangle (top-left anchored) through the normal property pipeline
// (undo + redraw included).
export default function BoxSizeOverlay() {
  const { t } = useTranslation('statusbar');
  const [pos, setPos] = createSignal(null); // { x, y } screen px
  const [wVal, setWVal] = createSignal('');
  const [hVal, setHVal] = createSignal('');
  const [unit, setUnit] = createSignal('mm');

  const selectedBox = () => {
    if (state.preferences.showBoxSizeOverlay !== true) return null;
    if (annotProps.multiCount > 0) return null;
    if (annotProps.type !== 'box') return null;
    if (annotProps.id === '__tool-defaults__') return null;
    const doc = getActiveDocument();
    const sel = doc?.selectedAnnotations || [];
    return sel.length === 1 && sel[0].type === 'box' ? sel[0] : null;
  };

  const ppu = (ann) => {
    const ms = getMeasureScale(ann.page, ann.x + ann.width / 2, ann.y + ann.height / 2);
    return { ppu: ms.pixelsPerUnit || 1, unit: ms.unit || 'mm' };
  };

  function refreshValues() {
    const ann = selectedBox();
    if (!ann) return;
    const { ppu: k, unit: u } = ppu(ann);
    setUnit(u);
    // Zes significante cijfers in plaats van twee decimalen: bij eenheid "m"
    // was twee decimalen (10 mm) te grof om een kleine maat te tonen.
    const toon = (n) => (Number.isFinite(n) ? String(Number(n.toPrecision(6))) : '');
    setWVal(toon(ann.width / k));
    setHVal(toon(ann.height / k));
  }

  function reposition() {
    const ann = selectedBox();
    if (!ann) { setPos(null); return; }
    const doc = getActiveDocument();
    if (doc?.viewMode === 'continuous') { setPos(null); return; } // v1: single-page only
    // Rechts naast het vak zoals het op het scherm staat: via de centrale
    // omrekening, zodat ook een gedraaide weergave (#200) klopt.
    const opScherm = paginaRectNaarClient(ann.page ?? doc?.currentPage ?? 1,
      { x: ann.x, y: ann.y, width: ann.width, height: ann.height }, doc);
    if (!opScherm) { setPos(null); return; }
    const sx = opScherm.left + opScherm.width;
    const sy = opScherm.top;
    setPos({ x: sx + 10, y: Math.max(8, sy) });
  }

  // Track selection + viewport: light polling keeps the badge glued to the
  // box across zoom/pan/move without threading through every render path.
  createEffect(() => {
    void annotProps.id; void annotProps.type; void annotProps.multiCount;
    refreshValues();
    reposition();
  });
  const timer = setInterval(() => { if (selectedBox()) { reposition(); } }, 250);
  onCleanup(() => clearInterval(timer));

  // The rules of the tablet pane's Box Size (core/box-size-entry.js): Enter
  // on the text as shown stores nothing (six digits are shown, more are
  // stored), a length is read whole by the shared reader (12' 6" is 12.5 ft,
  // never 12), and text that is no length is marked and changes nothing.
  const [problem, setProblem] = createSignal(null);
  function commit(which, raw) {
    const ann = selectedBox();
    if (!ann || ann.locked) return;
    const { ppu: k, unit: u } = ppu(ann);
    const entry = enteredSize(raw, { stored: ann[which], k, unit: u });
    if (entry.kind === 'invalid') { setProblem(which); return; }
    setProblem(null);
    if (entry.kind === 'store') updateAnnotProp(which, entry.value); // undo + redraw via the standard pipeline
    refreshValues();
    reposition();
  }
  const fieldStyle = (which) => (problem() === which
    ? { ...inputStyle, 'border-color': 'var(--ox-danger)', background: 'var(--ox-danger-soft)' } : inputStyle);

  // Select the field's text on the focusing click so a new value can be typed
  // immediately. WebView2/Chromium otherwise collapses the selection on mouseup;
  // guard the first click, while later clicks still place the caret normally.
  let _selectOnClick = false;
  const onDimFocus = (e) => { _selectOnClick = true; e.currentTarget.select(); };
  const onDimMouseUp = (e) => { if (_selectOnClick) { e.preventDefault(); _selectOnClick = false; } };

  const inputStyle = {
    width: 'calc(64px * var(--ui-text-scale, 1))',
    'font-size': 'calc(12px * var(--ui-text-scale, 1))',
    padding: '2px 4px',
    border: '1px solid #888',
    background: 'var(--theme-bg, #fff)',
    color: 'var(--theme-text, #000)',
  };

  return (
    <Show when={selectedBox() && pos()}>
      <div data-box-size-overlay role="group" aria-label={t('boxSizeLabel')} style={{
        position: 'fixed',
        left: `${pos().x}px`,
        top: `${pos().y}px`,
        'z-index': 1500,
        background: 'var(--theme-panel-bg, #f5f5f5)',
        border: '1px solid #7a7a7a',
        'box-shadow': '2px 2px 6px rgba(0,0,0,0.25)',
        padding: '6px 8px',
        display: 'flex',
        'flex-direction': 'column',
        gap: '4px',
        'font-size': 'calc(12px * var(--ui-text-scale, 1))',
      }}>
        <button type="button" data-hide-box-size title={t('hideBoxSize')} aria-label={t('hideBoxSize')}
          style={{ 'align-self': 'flex-end', width: '24px', height: '24px', padding: 0,
            background: 'transparent', color: 'var(--theme-text)', border: 'none' }}
          onClick={() => { state.preferences.showBoxSizeOverlay = false; savePreferences(); setPos(null); }}>×</button>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>
          <span style={{ width: '14px', 'font-weight': 600 }}>{t('boxWidthAbbr')}</span>
          <input style={fieldStyle('width')} value={wVal()} aria-invalid={problem() === 'width' ? 'true' : undefined}
            onFocus={onDimFocus} onMouseUp={onDimMouseUp}
            onInput={(e) => { setProblem(null); setWVal(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') commit('width', wVal()); e.stopPropagation(); }}
            onBlur={() => { setProblem(null); refreshValues(); }} />
          <span>{unit()}</span>
        </div>
        <div style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>
          <span style={{ width: '14px', 'font-weight': 600 }}>{t('boxHeightAbbr')}</span>
          <input style={fieldStyle('height')} value={hVal()} aria-invalid={problem() === 'height' ? 'true' : undefined}
            onFocus={onDimFocus} onMouseUp={onDimMouseUp}
            onInput={(e) => { setProblem(null); setHVal(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter') commit('height', hVal()); e.stopPropagation(); }}
            onBlur={() => { setProblem(null); refreshValues(); }} />
          <span>{unit()}</span>
        </div>
      </div>
    </Show>
  );
}
