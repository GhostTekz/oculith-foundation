import { For, Show, createMemo, createSignal } from 'solid-js';
import { activeTab } from '../../../stores/leftPanelStore.js';
import { panelOnScreen } from '../../panels/panelOnScreen.js';
import { state, getActiveDocument } from '../../../../core/state.js';
import { getScaleForPoint } from '../../../../annotations/scale-bar.js';
import { paginaOfDocumentSchaal } from '../../../../annotations/schaal-op-punt.js';
import { redrawAnnotations, redrawContinuous } from '../../../../annotations/rendering.js';
import { showProperties } from '../../../../ui/panels/properties-panel.js';
import { goToPage } from '../../../../pdf/renderer.js';
import { recordDelete } from '../../../../core/undo-manager.js';
import { setTool } from '../../../../tools/manager.js';
import { openDialog } from '../../../stores/dialogStore.js';
import { pixelsPerUnitFor } from '../../../../annotations/scale-region.js';
import { shownScaleString } from '../../../../annotations/scale-string.js';
import { viewportsOpPagina, alleViewports, hernoemViewport, verwijderViewports, wisViewports } from '../../../../annotations/named-viewports.js';
import { useTranslation } from '../../../../i18n/useTranslation.js';
import { sumMeasurements, totalWithScaleNote } from '../../../../quantities/measurement-summary.js';
import { ambiguousCount } from '../../../../annotations/ambiguous-mark.js';
import { measureKindType, summaryValue, MEASURE_KIND_NAMES } from '../../../../annotations/measure-extras.js';
import { formatMeasurement, showSetScaleDialog } from '../../../../annotations/measurement.js';
import { measurementLegend, legendTotalText, legendTable } from '../../../../quantities/measurement-legend.js';
import {
  runTakeoff, runTakeoffTable, runTakeoffCsv, runLengthText, runAreaText, runSchedulesPresent, RUN_SCHEDULE_TITLES, runScheduleTitleKey, RUN_GROUPINGS,
} from '../../../../quantities/run-schedule.js';
import { fittingsText } from '../../../../annotations/raceway.js';
import { fittingTitle } from '../../../../annotations/runs/fittings.js';
import { createAnnotation } from '../../../../annotations/factory.js';
import { recordAdd } from '../../../../core/undo-manager.js';
import { exportFileName } from '../../../../core/document-name.js';
import { activeProfile } from '../../../stores/workspaceLayout.js';
import { markupNote, markupNotes, tablePlacementRefusal } from '../../../../editions/markup-notes.js';

function redraw() {
  const doc = getActiveDocument();
  if (doc?.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

const measureTypes = new Set(['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle']);

const typeLabels = {
  measureDistance: 'Distance',
  measureArea: 'Area',
  measurePerimeter: 'Perimeter',
  measureAngle: 'Angle',
  count: 'Count',
  ...MEASURE_KIND_NAMES,
};

const typeIcons = {
  measureDistance: '\u2194',
  measureArea: '\u25A1',
  measurePerimeter: '\u25B3',
  measureAngle: '\u2220',
  measurePolylength: '\u2933',
  measureArc: '\u25E0',
  measureVolume: '\u25A3',
  measureRadius: 'R',
};

export default function MeasurementsPanel() {
  const { t } = useTranslation('properties');
  const { t: tCommon } = useTranslation('common');

  // ── Current scale ──
  const currentScale = createMemo(() => {
    const doc = getActiveDocument();
    const ms = paginaOfDocumentSchaal(doc, doc?.currentPage || 1);
    if (ms && ms.pixelsPerUnit > 0) {
      if (ms.scaleRatio) return ms.scaleRatio;
      return `1px = ${(1 / ms.pixelsPerUnit).toFixed(4)} ${ms.unit}`;
    }
    return null;
  });

  // ── Viewports ──
  // Named viewports (scaleRegion) of the current page, then the older
  // viewport annotations (MCP) of that page.
  const currentPage = () => getActiveDocument()?.currentPage || 1;
  // The lists below read every markup: only while the panel is on screen
  // (panelOnScreen.js), so markups loading page by page do not rerun them.
  const listDoc = () => (panelOnScreen('measurements') ? getActiveDocument() : null);
  const namedViewports = createMemo(() => viewportsOpPagina(listDoc(), currentPage()));
  const viewports = createMemo(() => {
    const doc = listDoc();
    if (!doc) return [];
    return (doc.annotations || []).filter(a => a.type === 'viewport' && a.page === currentPage());
  });
  const [renamingId, setRenamingId] = createSignal(null);
  // Inline "Clear All" confirmation: null, or the scope being confirmed.
  const [clearScope, setClearScope] = createSignal(null);
  const clearCount = () => {
    const doc = getActiveDocument();
    if (clearScope() === 'document') return alleViewports(doc).length;
    return viewportsOpPagina(doc, currentPage()).length;
  };

  function viewportScaleText(vp) {
    return pixelsPerUnitFor(vp.scaleString, vp.units)
      ? `${shownScaleString(vp.scaleString)} [${vp.units}]`
      : (t('viewports.noScale') || 'Scale not set');
  }

  function addViewport() {
    setClearScope(null);
    setTool('scaleRegion');
  }

  function editViewportScale(vp) {
    openDialog('scale-region', { annotationId: vp.id, pageNum: vp.page, isNew: false });
  }

  function commitRename(vp, value) {
    if (renamingId() !== vp.id) return;
    setRenamingId(null);
    if (hernoemViewport(vp.id, value).ok) redraw();
  }

  function deleteNamedViewport(vp) {
    if (verwijderViewports([vp.id])) redraw();
  }

  function confirmClear() {
    const scope = clearScope();
    setClearScope(null);
    if (scope && wisViewports(scope, currentPage())) redraw();
  }

  // ── Measurements ──
  const measurements = createMemo(() => {
    const doc = listDoc();
    if (!doc) return [];
    return (doc.annotations || []).filter(a => measureTypes.has(a.type));
  });

  // ── Grouped by type ──
  const groupedMeasurements = createMemo(() => {
    const groups = {};
    for (const m of measurements()) {
      // Polylength, Volume, Arc and Radius group apart from their base type.
      const type = measureKindType(m);
      if (!groups[type]) groups[type] = [];
      groups[type].push(m);
    }
    return groups;
  });

  // ── Totals per type ──
  const totals = createMemo(() => {
    const result = {};
    for (const [type, items] of Object.entries(groupedMeasurements())) {
      if (type === 'measureAngle') {
        result[type] = items.length + ' angles';
      } else {
        // A Volume adds its volume (unit³), never its area.
        const total = sumMeasurements(items.map(summaryValue));
        // Same formatting as the labels: feet-inches for imperial lengths,
        // "Scale not set" for page points.
        // A total that includes values with an unclear scale says so beside it.
        result[type] = total
          ? totalWithScaleNote(formatMeasurement({ value: total.value, unit: total.unit, calibrated: !/^pt[²³]?$/u.test(total.unit) }),
            { unclearScale: ambiguousCount(items) })
          : items.some(m => Number.isFinite(m.measureValue))
            ? t('measurements.mixedUnits', { defaultValue: 'Mixed or unknown units' })
            : t('measurements.noValues', { defaultValue: 'No measured values' });
      }
    }
    return result;
  });

  // ── Legend (the external editor: Measurement legend) ──
  // Per Subject and type: colour, count, total; this page or the document.
  const [legendScope, setLegendScope] = createSignal('page');
  const typeName = (type) => t(`types.${type}`, { defaultValue: typeLabels[type] || type });
  const legendLabels = () => ({
    mixed: t('measurements.mixedUnits', { defaultValue: 'Mixed or unknown units' }),
    none: t('measurements.noValues', { defaultValue: 'No measured values' }),
  });
  const legendRows = createMemo(() => {
    const doc = listDoc();
    if (!doc) return [];
    // Read the list so the memo follows added and removed measurements.
    measurements();
    return measurementLegend(doc.annotations, { page: legendScope() === 'page' ? currentPage() : null });
  });

  // Place the legend on the current page as a table (scheduleTable), at the
  // top left; it can be moved like any markup. One undo step.
  function placeLegend() {
    const doc = getActiveDocument();
    const rows = legendRows();
    if (!doc || !rows.length) return;
    const table = legendTable(rows, {
      title: t('measurements.legend', { defaultValue: 'Legend' }),
      color: t('measurements.legendColor', { defaultValue: 'Color' }),
      subject: t('measurements.legendSubject', { defaultValue: 'Subject' }),
      count: t('measurements.legendCount', { defaultValue: 'Count' }),
      total: t('measurements.legendTotal', { defaultValue: 'Total' }),
      typeName, ...legendLabels(),
    }, formatMeasurement);
    const ann = createAnnotation({
      type: 'scheduleTable', page: currentPage(), x: 36, y: 36,
      width: table.width, height: table.height, title: table.title,
      columns: table.columns, rows: table.rows,
      subject: t('measurements.legend', { defaultValue: 'Legend' }),
      color: '#000000', lineWidth: 0.5, opacity: 1,
    });
    doc.annotations.push(ann);
    recordAdd(ann);
    redraw();
  }

  // ── Run takeoff: one discipline-aware schedule of every run (conduit,
  // cable tray, wireway, pipe, duct), by system, material and size, as the
  // Raceway, Piping or Duct schedule or all of them (quantities/run-schedule.js).
  const [racewayScope, setRacewayScope] = createSignal('page');
  const [runSchedule, setRunSchedule] = createSignal('all');
  const [runGroup, setRunGroup] = createSignal('size');
  const hasRaceways = createMemo(() => runTakeoff(measurements()).length > 0);
  const scopePage = () => (racewayScope() === 'page' ? currentPage() : null);
  const runTabs = createMemo(() => {
    measurements();
    const doc = listDoc();
    return doc ? runSchedulesPresent(doc.annotations, { page: scopePage() }) : [];
  });
  // A tab that has no runs (any more) falls back to All.
  const scheduleNow = () => (runTabs().includes(runSchedule()) ? runSchedule() : 'all');
  const racewayRows = createMemo(() => {
    measurements();
    const doc = listDoc();
    if (!doc) return [];
    return runTakeoff(doc.annotations, { page: scopePage(), schedule: scheduleNow(), groupBy: runGroup() });
  });
  const rt = (key, def, opts = {}) => t(`racewaySchedule.${key}`, { defaultValue: def, ...opts });
  // The all-runs view is the Run schedule; with one family on the drawing it takes that family's title.
  const scheduleTitle = (k = scheduleNow()) => {
    const key = runScheduleTitleKey(k, runTabs());
    return rt({ all: 'titleAll', raceway: 'title', piping: 'titlePipe', duct: 'titleDuct' }[key], RUN_SCHEDULE_TITLES[key]);
  };
  const takeoffLabels = () => ({
    title: scheduleTitle(), tag: rt('tag', 'Tag'), system: rt('system', 'System'), material: rt('material', 'Material'),
    size: rt('sizeOnly', 'Size'), runs: rt('runs', 'Runs'), length: rt('length', 'Length'), bends: rt('bends', 'Max bends'),
    supports: rt('supports', 'Supports'), area: rt('area', 'Area'), discipline: rt('discipline', 'Discipline'),
    unit: rt('unit', 'Unit'), pageLength: rt('pageLength', 'Page length (pt)'), areaUnit: rt('areaUnit', 'Area unit'),
    scaleNotSet: rt('scaleNotSet', 'Scale not set'),
    disciplineName: (d) => rt(`discipline_${d}`, { electrical: 'Electrical', plumbing: 'Plumbing', mechanical: 'Mechanical', fire: 'Fire protection' }[d]),
    fitting: (k) => fittingTitle(k),
    ...legendLabels(),
  });
  // What the edition says of the editor's runs in this workspace profile
  // (editions/markup-notes.js): a status under the section title, and a
  // sentence instead of the table when it declines to place it.
  const noteContext = () => ({ profile: activeProfile(), doc: getActiveDocument() });
  const scheduleNotes = createMemo(() => {
    measurements();
    const doc = listDoc();
    if (!doc) return [];
    const page = scopePage();
    return markupNotes((doc.annotations || []).filter((a) => a?.measureKind === 'raceway' && (page == null || a.page === page)), noteContext());
  });
  // Shown once Place on page was asked for, for as long as the profile declines it.
  const [placeAsked, setPlaceAsked] = createSignal(false);
  const placeRefused = () => (placeAsked() ? tablePlacementRefusal('runSchedule', noteContext()) : '');
  const rowName = (row) => [row.tag, row.system, row.material, row.size].filter(Boolean).join(' \u2022 ');

  // Place the schedule on the current page as a table, like the legend.
  // Its columns narrow to fit the page width (36 pt margins).
  async function placeRacewaySchedule() {
    const doc = getActiveDocument();
    const rows = racewayRows();
    if (!doc || !rows.length) return;
    setPlaceAsked(true);
    if (tablePlacementRefusal('runSchedule', noteContext())) return;
    const pageNum = currentPage();
    let maxWidth = 0;
    try {
      const pdfPage = await doc.pdfDoc?.getPage?.(pageNum);
      // Annotation space is the page's viewport at scale 1, as the loader uses.
      const vp = pdfPage?.getViewport?.({ scale: 1 });
      if (vp?.width > 0) maxWidth = vp.width - 72;
    } catch { /* no page size: natural width */ }
    if (getActiveDocument() !== doc) return;
    const table = runTakeoffTable(rows, takeoffLabels(), formatMeasurement, { maxWidth });
    const ann = createAnnotation({
      type: 'scheduleTable', page: pageNum, x: 36, y: 36,
      width: table.width, height: table.height, title: table.title,
      columns: table.columns, rows: table.rows,
      subject: table.title,
      color: '#000000', lineWidth: 0.5, opacity: 1,
    });
    doc.annotations.push(ann);
    recordAdd(ann);
    redraw();
  }

  // The takeoff as CSV (UTF-8 with a BOM so spreadsheets read it as such).
  async function exportRunCsv() {
    const rows = racewayRows();
    if (!rows.length) return;
    const bytes = new TextEncoder().encode('\ufeff' + runTakeoffCsv(rows, takeoffLabels()));
    // Named after the drawing and the view, like the markups CSV: "<drawing>-run-schedule.csv" ("-raceway-schedule.csv" with raceways alone).
    const fileName = exportFileName(getActiveDocument(), scheduleTitle() || RUN_SCHEDULE_TITLES.all, 'csv');
    const { isTauri, saveFileDialog, writeBinaryFile } = await import('../../../../core/platform.js');
    if (!isTauri()) {
      const url = URL.createObjectURL(new Blob([bytes], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url; a.download = fileName; a.click();
      URL.revokeObjectURL(url);
      return;
    }
    const path = await saveFileDialog(fileName, [{ name: 'CSV', extensions: ['csv'] }]);
    if (path) await writeBinaryFile(path, bytes);
  }

  // ── Click to navigate ──
  function navigateTo(ann) {
    const doc = getActiveDocument();
    if (!doc) return;

    // Go to the page
    if (doc.currentPage !== ann.page) {
      goToPage(ann.page);
    }

    // Select the annotation
    doc.selectedAnnotations = [ann];
    doc.selectedAnnotation = ann;
    showProperties(ann);
    redraw();
  }

  function deleteViewport(ann, control) {
    const doc = getActiveDocument();
    if (!doc) return;
    const idx = doc.annotations.indexOf(ann);
    if (idx !== -1) {
      const row = control?.closest('.measurements-item');
      const focusTarget = row?.nextElementSibling?.querySelector('.measurements-item-select')
        || row?.previousElementSibling?.querySelector('.measurements-item-select')
        || document.querySelector('#panel-measurements .measurements-group .measurements-item-select');
      recordDelete(ann, idx);
      doc.annotations.splice(idx, 1);
      if (doc.selectedAnnotation === ann) doc.selectedAnnotation = null;
      doc.selectedAnnotations = (doc.selectedAnnotations || []).filter(item => item !== ann);
      redraw();
      queueMicrotask(() => { if (focusTarget?.isConnected) focusTarget.focus(); });
    }
  }

  return (
    <div class={`left-panel-content${activeTab() === 'measurements' ? ' active' : ''}`} id="panel-measurements">
      <div class="left-panel-header">
        <span>{t('leftPanel.measurements') || 'Measurements'}</span>
      </div>

      {/* ── Scale Section ── */}
      <div class="measurements-section">
        <div class="measurements-section-header">
          <span>{t('measurements.scale') || 'Scale'}</span>
        </div>
        <div class="measurements-scale-display">
          <Show when={currentScale()} fallback={
            <span class="measurements-empty">{t('measurements.noScale') || 'No scale set'}</span>
          }>
            <span class="measurements-scale-value">{currentScale()}</span>
          </Show>
        </div>
        {/* The one Set Scale dialog every scale surface opens. */}
        <div class="measurements-viewport-actions">
          <button type="button" class="measurements-viewport-btn" id="measurements-set-scale"
            disabled={!getActiveDocument()}
            onClick={() => showSetScaleDialog(getActiveDocument()?.currentPage || undefined)}>{tCommon('commands.tools.setScale')}</button>
        </div>
      </div>

      {/* ── Viewports Section ── */}
      <div class="measurements-section" id="measurements-viewports">
        <div class="measurements-section-header">
          <span>{t('measurements.viewports') || 'Viewports'}</span>
          <span class="measurements-count">{namedViewports().length + viewports().length}</span>
        </div>
        <div class="measurements-viewport-actions">
          <button type="button" class="measurements-viewport-btn" id="measurements-add-viewport"
            title={t('viewports.addTitle') || 'Drag a rectangle with its own scale (Shift: square)'}
            disabled={!getActiveDocument()} onClick={addViewport}>
            {t('viewports.add') || 'Add Viewport'}
          </button>
          <button type="button" class="measurements-viewport-btn" id="measurements-clear-viewports"
            disabled={alleViewports(listDoc()).length === 0}
            onClick={() => setClearScope(clearScope() ? null : (namedViewports().length ? 'page' : 'document'))}>
            {t('viewports.clearAll') || 'Clear All'}
          </button>
        </div>
        <Show when={clearScope()}>
          <div class="measurements-viewport-confirm" role="group" aria-label={t('viewports.clearAll') || 'Clear All'}>
            <label>
              <input type="radio" name="vp-clear-scope" checked={clearScope() === 'page'}
                onChange={() => setClearScope('page')} />
              {t('viewports.clearPage') || 'This page'}
            </label>
            <label>
              <input type="radio" name="vp-clear-scope" checked={clearScope() === 'document'}
                onChange={() => setClearScope('document')} />
              {t('viewports.clearDocument') || 'Whole document'}
            </label>
            <div class="measurements-viewport-confirm-buttons">
              <button type="button" class="measurements-viewport-btn" disabled={clearCount() === 0}
                onClick={confirmClear}>
                {t('viewports.confirmClear', { count: clearCount() }) || `Delete ${clearCount()}`}
              </button>
              <button type="button" class="measurements-viewport-btn" onClick={() => setClearScope(null)}>
                {t('viewports.cancel') || 'Cancel'}
              </button>
            </div>
          </div>
        </Show>
        <Show when={namedViewports().length === 0 && viewports().length === 0}>
          <div class="measurements-empty">{t('viewports.none') || 'No viewports on this page'}</div>
        </Show>
        <For each={namedViewports()}>
          {(vp) => (
            <div class="measurements-item measurements-named-viewport" data-viewport-id={vp.id}>
              <Show when={renamingId() === vp.id} fallback={
                <button type="button" class="measurements-item-select measurements-viewport-select"
                  title={t('viewports.changeScale') || 'Change scale'}
                  onClick={() => editViewportScale(vp)}>
                  <span class="measurements-item-icon measurements-viewport-icon">&#9634;</span>
                  <span class="measurements-item-info">
                    <span class="measurements-item-name">{vp.label || (t('viewports.unnamed') || '(unnamed)')}</span>
                    <span class="measurements-item-detail">{viewportScaleText(vp)}</span>
                  </span>
                </button>
              }>
                <input type="text" class="ribbon-input measurements-viewport-rename"
                  value={vp.label || ''}
                  aria-label={t('viewports.rename') || 'Rename'}
                  ref={(el) => queueMicrotask(() => { el.focus(); el.select(); })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitRename(vp, e.currentTarget.value);
                    else if (e.key === 'Escape') setRenamingId(null);
                  }}
                  onBlur={(e) => commitRename(vp, e.currentTarget.value)} />
              </Show>
              <button type="button" class="measurements-item-delete measurements-viewport-rename-btn"
                title={t('viewports.rename') || 'Rename'}
                aria-label={`${t('viewports.rename') || 'Rename'} ${vp.label || ''}`}
                onClick={() => setRenamingId(vp.id)}>
                &#9998;
              </button>
              <button type="button" class="measurements-item-delete"
                title={t('viewports.delete') || 'Delete'}
                aria-label={`${t('viewports.delete') || 'Delete'} ${vp.label || ''}`}
                onClick={() => deleteNamedViewport(vp)}>
                &times;
              </button>
            </div>
          )}
        </For>
        <For each={viewports()}>
          {(vp) => (
            <div class="measurements-item" classList={{ selected: getActiveDocument()?.selectedAnnotation?.id === vp.id }}>
              <button type="button" class="measurements-item-select measurements-viewport-select"
                aria-pressed={getActiveDocument()?.selectedAnnotation?.id === vp.id}
                onClick={() => navigateTo(vp)}>
                <span class="measurements-item-icon measurements-viewport-icon">&#9634;</span>
                <span class="measurements-item-info">
                  <span class="measurements-item-name">{vp.name || vp.scaleRatio || 'Viewport'}</span>
                  <span class="measurements-item-detail">
                    {vp.scaleRatio || `1px = ${(1/vp.pixelsPerUnit).toFixed(4)} ${vp.unit}`}
                    {' \u2022 Page ' + vp.page}
                  </span>
                </span>
              </button>
              <button type="button" class="measurements-item-delete"
                aria-label={`Delete viewport ${vp.name || vp.scaleRatio || 'Viewport'}`}
                onClick={(event) => deleteViewport(vp, event.currentTarget)}>
                &times;
              </button>
            </div>
          )}
        </For>
        <div class="measurements-viewport-hint">
          {t('viewports.hint') || 'Viewports are highlighted while a measure tool is active.'}
        </div>
      </div>

      {/* ── Legend Section ── */}
      <div class="measurements-section" id="measurements-legend">
        <div class="measurements-section-header">
          <span>{t('measurements.legend', { defaultValue: 'Legend' })}</span>
          <span class="measurements-count">{legendRows().length}</span>
        </div>
        <div class="measurements-legend-scope" role="radiogroup"
          aria-label={t('measurements.legend', { defaultValue: 'Legend' })}>
          <label>
            <input type="radio" name="legend-scope" checked={legendScope() === 'page'}
              onChange={() => setLegendScope('page')} />
            {t('measurements.legendPage', { defaultValue: 'This page' })}
          </label>
          <label>
            <input type="radio" name="legend-scope" checked={legendScope() === 'document'}
              onChange={() => setLegendScope('document')} />
            {t('measurements.legendDocument', { defaultValue: 'Whole document' })}
          </label>
        </div>
        <div class="measurements-viewport-actions">
          <button type="button" class="measurements-viewport-btn" id="measurements-place-legend"
            title={t('measurements.legendPlaceTitle', { defaultValue: 'Place the legend as a table on this page' })}
            disabled={legendRows().length === 0} onClick={placeLegend}>
            {t('measurements.legendPlace', { defaultValue: 'Place on page' })}
          </button>
        </div>
        <Show when={legendRows().length === 0}>
          <div class="measurements-empty">{t('measurements.noMeasurements') || 'No measurements yet'}</div>
        </Show>
        <For each={legendRows()}>
          {(row) => (
            <div class="measurements-item measurements-legend-row" data-legend-type={row.type}>
              <span class="measurements-legend-swatch" style={{ background: row.color }} aria-hidden="true" />
              <span class="measurements-item-info">
                <span class="measurements-item-name">{row.subject || typeName(row.type)}</span>
                <span class="measurements-item-detail">
                  {row.subject ? `${typeName(row.type)} \u2022 ` : ''}
                  {t('measurements.legendCountValue', { count: row.count, defaultValue: `${row.count}\u00D7` })}
                </span>
              </span>
              <span class="measurements-group-total measurements-legend-total">
                {legendTotalText(row, formatMeasurement, legendLabels())}
              </span>
            </div>
          )}
        </For>
      </div>

      {/* ── Run takeoff Section (Raceway / Piping / Duct schedule, or all) ── */}
      <Show when={hasRaceways()}>
        <div class="measurements-section" id="measurements-raceway-schedule">
          <div class="measurements-section-header">
            <span>{scheduleTitle()}</span>
            <span class="measurements-count">{racewayRows().length}</span>
          </div>
          <For each={scheduleNotes()}>{(note) => (
            <div class="measurements-markup-note" data-run-schedule-note role="note">{note}</div>
          )}</For>
          <Show when={runTabs().length > 2}>
            <div class="measurements-legend-scope" role="tablist" aria-label={scheduleTitle('all')}>
              <For each={runTabs()}>{(k) => (
                <button type="button" role="tab" class="measurements-viewport-btn" data-run-schedule={k}
                  aria-selected={scheduleNow() === k} classList={{ active: scheduleNow() === k }}
                  style={scheduleNow() === k ? { 'border-color': 'var(--ox-accent)', color: 'var(--ox-accent)' } : {}}
                  onClick={() => setRunSchedule(k)}>{scheduleTitle(k)}</button>
              )}</For>
            </div>
          </Show>
          <div class="measurements-legend-scope" role="radiogroup" aria-label={scheduleTitle()}>
            <label>
              <input type="radio" name="raceway-schedule-scope" checked={racewayScope() === 'page'}
                onChange={() => setRacewayScope('page')} />
              {t('measurements.legendPage', { defaultValue: 'This page' })}
            </label>
            <label>
              <input type="radio" name="raceway-schedule-scope" checked={racewayScope() === 'document'}
                onChange={() => setRacewayScope('document')} />
              {t('measurements.legendDocument', { defaultValue: 'Whole document' })}
            </label>
          </div>
          <div class="measurements-viewport-actions">
            <label style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>{rt('groupBy', 'Totals by')}
              <select id="measurements-run-group" value={runGroup()} onChange={(e) => setRunGroup(e.currentTarget.value)}>
                <For each={RUN_GROUPINGS}>{(g) => <option value={g}>{rt(`group_${g}`, { size: 'System, material, size', tag: 'Tag and size', material: 'System and material', system: 'System' }[g])}</option>}</For>
              </select>
            </label>
          </div>
          <div class="measurements-viewport-actions">
            <button type="button" class="measurements-viewport-btn" id="measurements-place-raceway-schedule"
              title={rt('placeTitle', 'Place the schedule as a table on this page')}
              disabled={racewayRows().length === 0} onClick={placeRacewaySchedule}>
              {rt('place', 'Place on page')}
            </button>
            <button type="button" class="measurements-viewport-btn" id="measurements-run-csv"
              title={rt('csvTitle', 'Save the schedule as a CSV file')}
              disabled={racewayRows().length === 0} onClick={exportRunCsv}>
              {rt('csv', 'Export CSV')}
            </button>
          </div>
          <Show when={placeRefused()}>
            <div class="measurements-markup-note" data-run-schedule-refused role="status">{placeRefused()}</div>
          </Show>
          <Show when={racewayRows().length === 0}>
            <div class="measurements-empty">{rt('none', 'No runs on this page')}</div>
          </Show>
          <For each={racewayRows()}>
            {(row) => (
              <div class="measurements-item measurements-legend-row measurements-raceway-row"
                data-raceway-kind={row.kind} data-raceway-tag={row.tag} data-discipline={row.discipline}>
                <span class="measurements-legend-swatch" style={{ background: row.color }} aria-hidden="true" />
                <span class="measurements-item-info">
                  <span class="measurements-item-name" title={row.systemName}>{rowName(row)}</span>
                  <span class="measurements-item-detail">
                    {rt('runsValue', `${row.count}\u00D7`, { count: row.count })}
                    {row.fittings.length ? ` \u2022 ${fittingsText(row.fittings)}` : ''}
                    {row.bendMax > 0 ? ` \u2022 ${rt('bendsValue', `Bends ${Math.round(row.bendMax)}°`, { value: `${Math.round(row.bendMax)}°${row.over360 ? ' ⚠' : ''}` })}` : ''}
                    {row.hangers != null ? ` \u2022 ${rt('supportsValue', `${row.hangers} supports`, { count: row.hangers })}` : ''}
                    {row.area ? ` \u2022 ${rt('areaValue', runAreaText(row, formatMeasurement), { value: runAreaText(row, formatMeasurement) })}` : ''}
                  </span>
                </span>
                <span class="measurements-group-total measurements-legend-total"
                  classList={{ 'measurements-raceway-over': row.over360 }}
                  title={row.over360 ? rt('over360', 'Over 360° between pull points') : undefined}>
                  {runLengthText(row, formatMeasurement, legendLabels())}
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* ── Measurements Section ── */}
      <div class="measurements-section">
        <div class="measurements-section-header">
          <span>{t('measurements.measurements') || 'Measurements'}</span>
          <span class="measurements-count">{measurements().length}</span>
        </div>
        <div class="measurements-viewport-actions">
          {/* the external editor: Dynamic Fill also starts from the Measurements panel. */}
          <button type="button" class="measurements-viewport-btn" id="measurements-dynamic-fill"
            title={t('measurements.dynamicFillTitle') || 'Fill a closed region of the drawing and measure it (J)'}
            disabled={!getActiveDocument()}
            onClick={() => import('../../../commands/index.js')
              .then(() => import('../../../commands/registry.js'))
              .then((m) => m.runCommand('tools.measure.dynamicFill'))}>
            {t('measurements.dynamicFill') || 'Dynamic Fill'}
          </button>
        </div>
        <Show when={measurements().length === 0}>
          <div class="measurements-empty">{t('measurements.noMeasurements') || 'No measurements yet'}</div>
        </Show>
        <For each={Object.entries(groupedMeasurements())}>
          {([type, items]) => (
            <div class="measurements-group">
              <div class="measurements-group-header">
                <span>{t(`types.${type}`, { defaultValue: typeLabels[type] || type })}</span>
                <span class="measurements-group-total">{totals()[type]}</span>
              </div>
              <For each={items}>
                {(m) => (
                  <div class="measurements-item" classList={{ selected: getActiveDocument()?.selectedAnnotation?.id === m.id }}>
                    <button type="button" class="measurements-item-select"
                      aria-pressed={getActiveDocument()?.selectedAnnotation?.id === m.id}
                      onClick={() => navigateTo(m)}>
                      <span class="measurements-item-icon">{typeIcons[measureKindType(m)] || '\u2022'}</span>
                      <span class="measurements-item-info">
                        <span class="measurements-item-name">{m.label || m.measureText || 'Measurement'}</span>
                        <span class="measurements-item-detail">
                          Page {m.page}
                          {m.measureText ? ' \u2022 ' + m.measureText : ''}
                        </span>
                        <Show when={markupNote(m, noteContext())}>
                          <span class="measurements-item-detail measurements-markup-note" data-markup-note>{markupNote(m, noteContext())}</span>
                        </Show>
                      </span>
                    </button>
                  </div>
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </div>
  );
}
