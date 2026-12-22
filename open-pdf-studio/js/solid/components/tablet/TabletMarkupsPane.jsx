// The Markups list on a tablet (the desktop keeps its table). Decisions:
// ui/panels/tablet-markups-model.js.
//
// It docks by window width: a side pane that pushes the drawing aside (840 dp
// and wider), a pane under the drawing (600-839 dp), or an overlay sheet.
// A handle (4 x 48 dp visible, 48 dp to touch) resizes it by drag or steps
// the sizes with a tap, as the header's size button does; the size is
// remembered. Rows have four densities (- and + in the header; a pinch on
// the list too, except in glove mode), group by sheet under sticky,
// collapsible headers, filter by chips and a search, and sort; columns fit
// the width by priority, so nothing scrolls sideways. A tap on a row shows
// its markup and pulses it once; the selected row stays highlighted, and a
// markup selected on the drawing highlights and shows its row.
// A sheet heading carries the sheet's name as the sheet index shows it (its
// number and title, else "Page N"); a tap on the name goes to that sheet, a
// tap on the arrow folds the group. Going to a sheet from here (a row or a
// heading) is a jump: Back returns (core/jump-history.js).

import { For, Show, createMemo, createSignal, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import Dialog from '../Dialog.jsx';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { items as listItems } from '../../stores/panels/annotationsStore.js';
import { openPanelMenu } from '../panels/PanelMenu.jsx';
import { measurementScaleOf } from '../../../annotations/measurement.js';
import { windowWidth, windowHeight } from '../../stores/windowClassStore.js';
import { metSchaalBronnen } from '../../../annotations/schaal-bronnen.js';
import { gloveMode, toolStripSide, uiTextScale } from '../../stores/tabletStore.js';
import { TABLET_ICONS } from '../../../core/tablet-layout.js';
import { sheetNamerOf } from '../../stores/sheetIndexStore.js';
import { revealRow, revealSelectionRow, selectionKey } from './markups-reveal.js';
import { getTypeDisplayName } from '../../../utils/helpers.js';
import {
  dockMode, snapSize, bottomSizeWithRows, nextSnap, snapForSize, SNAPS, DENSITIES, DEFAULT_DENSITY, stepDensity, densityOf,
  COLUMN_PRIORITY, fitColumns, markupRows, labelMarkedAmbiguous, filterRows, groupBySheet, chipOptions, middleEllipsis, rowSpeech, SORT_KEYS,
} from '../../../ui/panels/tablet-markups-model.js';

const KEY = 'ocudraw.tabletMarkups';
const read = (k, fallback) => { try { const v = JSON.parse(localStorage.getItem(`${KEY}.${k}`)); return v ?? fallback; } catch { return fallback; } };
const write = (k, v) => { try { localStorage.setItem(`${KEY}.${k}`, JSON.stringify(v)); } catch { /* no storage */ } };

// The app window (not the screen): a tablet in split screen docks for the window it has.
const width = windowWidth;
const height = windowHeight;
const mode = () => dockMode(width());
const [open, setOpen] = createSignal(false);
const [snaps, setSnaps] = createSignal(read('snaps', { side: 0.3, bottom: 0.3, sheet: 0.5 }));
const [dragPx, setDragPx] = createSignal(null);
const [densityIndex, setDensityIndex] = createSignal(read('density', DEFAULT_DENSITY));
const [chosen, setChosen] = createSignal(read('columns', [...COLUMN_PRIORITY]));
const [sort, setSort] = createSignal(read('sort', { key: 'order', descending: false }));
const [collapsed, setCollapsed] = createSignal(new Set());
const [query, setQuery] = createSignal('');
const [chips, setChips] = createSignal({ types: new Set(), sheets: new Set(), statuses: new Set(), hasPhoto: false });

/** Whether the tablet Markups list is open (the navigation bar's button). */
export const tabletMarkupsOpen = open;
export function toggleTabletMarkups(force) {
  const next = typeof force === 'boolean' ? force : !open();
  if (next && !(snaps()[mode()] > 0)) setSnap(SNAPS[1]);
  setOpen(next);
  if (next) import('../../../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList()).catch(() => {});
}

function setSnap(s) {
  const next = { ...snaps(), [mode()]: s };
  setSnaps(next);
  write('snaps', next);
  if (!(s > 0)) setOpen(false);
}

const glove = () => !!gloveMode();
const density = () => densityOf(densityIndex(), glove());
const total = () => (mode() === 'side' ? width() : height());
// Under the drawing: what the header part takes and a row's height, as laid
// out (the text size and density change both), so the smallest snap still
// shows three rows (bottomSizeWithRows).
const [chromePx, setChromePx] = createSignal(0);
const [rowPx, setRowPx] = createSignal(0);
const paneSize = () => {
  if (dragPx() != null) return dragPx();
  const base = snapSize(snaps()[mode()] || SNAPS[1], total(), mode());
  return mode() === 'side' ? base : bottomSizeWithRows(base, total(), chromePx(), rowPx() || density().row);
};

function changeDensity(step) {
  const next = stepDensity(densityIndex(), step, glove());
  setDensityIndex(next);
  write('density', next);
}

function Handle() {
  const { t } = useTranslation('common');
  const vertical = () => mode() === 'side';
  let start = null;
  const down = (e) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    start = { x: e.clientX, y: e.clientY, size: paneSize(), moved: false };
  };
  const move = (e) => {
    if (!start) return;
    const d = vertical() ? e.clientX - start.x : e.clientY - start.y;
    if (Math.abs(d) > 8) start.moved = true;
    if (!start.moved) return;
    // The pane grows toward the page: a side pane on the right grows to the left.
    const sign = vertical() ? (toolStripSide() === 'left' ? 1 : -1) : -1;
    setDragPx(Math.max(0, Math.min(total(), start.size + sign * d)));
  };
  const up = () => {
    if (!start) return;
    const was = start;
    start = null;
    if (!was.moved) { setSnap(nextSnap(snaps()[mode()] || 0)); return; }
    const s = snapForSize(dragPx() ?? was.size, total(), mode());
    setDragPx(null);
    setSnap(s);
  };
  const key = (e) => {
    const i = SNAPS.indexOf(snaps()[mode()]);
    if (['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft'].includes(e.key)) {
      e.preventDefault();
      const grow = e.key === 'ArrowUp' || (vertical() && e.key === (toolStripSide() === 'left' ? 'ArrowRight' : 'ArrowLeft'));
      setSnap(SNAPS[Math.max(0, Math.min(SNAPS.length - 1, i + (grow ? 1 : -1)))]);
    } else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSnap(nextSnap(snaps()[mode()] || 0)); }
  };
  return (
    <div class="tml-handle" classList={{ 'tml-handle-v': vertical(), 'tml-handle-h': !vertical(), dragging: dragPx() !== null }}
      id="tablet-markups-handle" role="separator" tabindex="0" aria-orientation={vertical() ? 'vertical' : 'horizontal'}
      aria-label={t('tabletMarkups.resize')} aria-valuenow={Math.round((snaps()[mode()] || 0) * 100)}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { start = null; setDragPx(null); }} onKeyDown={key}>
      <span class="tml-handle-bar" />
    </div>
  );
}

const TYPE_ICONS = {
  rectangle: 'square', box: 'square', circle: 'circle', ellipse: 'circle', line: 'minus', arrow: 'arrow-up-right',
  polyline: 'spline', polygon: 'pentagon', cloud: 'square-dashed', cloudPolyline: 'square-dashed', draw: 'pencil',
  textbox: 'type', typewriter: 'type', callout: 'type', text: 'type', comment: 'message-square', photoPin: 'camera', photoCallout: 'image',
  image: 'image', highlight: 'highlighter', measureDistance: 'ruler', measureArea: 'square-dashed', measurePerimeter: 'scan',
  measurePolylength: 'ruler', count: 'list-tree', stamp: 'stamp',
};
const typeIcon = (type) => lucide(TYPE_ICONS[type] || 'shapes');

/** A short date for the row's second line ("Dec 3"; with the year when not this year). */
function shortDate(iso) {
  const v = Date.parse(iso);
  if (!Number.isFinite(v)) return '';
  const d = new Date(v);
  const opts = d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' };
  try { return d.toLocaleDateString(undefined, opts); } catch { return d.toDateString(); }
}

// A header button that stays the same element while its icon, label or
// disabled state change (a new element under a finger takes the tap's click).
function Btn(props) {
  return (
    <button type="button" class="tml-btn" id={props.id} aria-label={props.label} data-tip={props.label}
      disabled={!!props.disabled} onClick={(e) => props.onClick(e)} innerHTML={lucide(props.icon)} />
  );
}

function Row(props) {
  const { t } = useTranslation('common');
  const r = () => props.row;
  const d = () => props.density;
  const shown = () => props.columns.shown;
  const [detail, setDetail] = createSignal(false);
  const date = () => shortDate(r().date);
  const cell = (c) => (c === 'value' ? r().value : c === 'author' ? r().author : c === 'date' ? date() : c === 'status' ? r().status : r().sheet);
  let press = null;
  const down = (e) => { press = e.target.closest?.('.tml-more') ? null : { x: e.clientX, y: e.clientY }; };
  const up = (e) => {
    if (!press) return;
    const moved = Math.hypot(e.clientX - press.x, e.clientY - press.y);
    press = null;
    if (moved < 10) props.onPick(r());
  };
  // The second line: the date first (short), then the author; the icon already says the type.
  const sub = () => [shown().includes('date') ? '' : date(), shown().includes('author') ? '' : r().author].filter(Boolean).join(' · ');
  const field = (label, value) => (value ? <div class="tml-detail-field"><span>{label}</span><span>{value}</span></div> : null);
  return (
    <>
      <div class="tml-row" role="row" data-annotation-id={r().id} classList={{ selected: props.selected, wrap: d().lines === 2 }}
        aria-selected={props.selected ? 'true' : 'false'} aria-label={rowSpeech(r(), (n) => t('tabletMarkups.photos', { count: n }), t('tabletMarkups.sheet'), t('tabletMarkups.scaleUnclear', { defaultValue: 'scale unclear' }))}
        style={{ [d().lines === 2 ? 'min-height' : 'height']: `${d().row}px`, 'font-size': `calc(${d().font}px * var(--ui-text-scale, 1))` }}
        onPointerDown={down} onPointerUp={up} onContextMenu={(e) => { e.preventDefault(); props.onMenu(r(), e); }}>
        <span class="tml-icon" aria-hidden="true">
          <span class="tml-glyph" innerHTML={typeIcon(r().type)} />
          <span class="tml-swatch" style={{ background: r().color }} />
        </span>
        <span class="tml-main">
          <span class="tml-label" title={r().label}>{d().lines === 2 ? r().label : middleEllipsis(r().label, 28)}</span>
          <Show when={d().lines === 2 && sub()}>
            <span class="tml-sub">{sub()}</span>
          </Show>
        </span>
        <For each={shown()}>{(c) => <span class={`tml-col tml-col-${c}`}>{cell(c)}</span>}</For>
        <span class="tml-badge" aria-hidden={r().photos ? undefined : 'true'}>
          <Show when={r().photos > 0}>
            <span class="tml-photo" title={t('tabletMarkups.photos', { count: r().photos })}>
              <span innerHTML={lucide('camera')} />{r().photos}</span>
          </Show>
        </span>
        <button type="button" class="tml-more" aria-expanded={String(detail())} aria-label={t('tabletMarkups.details')}
          onClick={(e) => { e.stopPropagation(); setDetail(!detail()); }} innerHTML={lucide(detail() ? 'chevron-down' : 'chevron-right')} />
      </div>
      <Show when={detail()}>
        <div class="tml-detail" role="region" aria-label={t('tabletMarkups.details')} data-detail-for={r().id}>
          {field(t('tabletMarkups.detail.type'), r().typeLabel)}
          {field(t('tabletMarkups.detail.sheet'), r().sheet)}
          {field(t('tabletMarkups.col.value'), r().value)}
          {field(t('tabletMarkups.col.author'), r().author)}
          {field(t('tabletMarkups.col.date'), (() => { const v = Date.parse(r().date); return Number.isFinite(v) ? new Date(v).toLocaleString() : ''; })())}
          {field(t('tabletMarkups.col.status'), r().status)}
          {field(t('tabletMarkups.detail.text'), r().text)}
          <div class="tml-detail-actions">
            <button type="button" class="tml-detail-btn" onClick={() => props.onPick(r())}>{t('tabletMarkups.detail.show')}</button>
            <Show when={r().photos > 0}>
              <button type="button" class="tml-detail-btn" onClick={() => props.onPhotos(r())}>{t('tabletMarkups.detail.photos', { count: r().photos })}</button>
            </Show>
            <button type="button" class="tml-detail-btn" onClick={(e) => props.onMenu(r(), e)}>{t('tabletMarkups.more')}</button>
          </div>
        </div>
      </Show>
    </>
  );
}

export default function TabletMarkupsPane(props) {
  const { t } = useTranslation('common');
  const here = () => (props.slot === 'side' ? mode() === 'side' : mode() !== 'side');
  const shown = () => here() && open() && paneSize() > 0;
  let listEl;
  const [paneWidth, setPaneWidth] = createSignal(400);
  let ro = null;
  // The pane mounts and unmounts with Show: watch its width from its ref.
  const bindPane = (el) => {
    ro?.disconnect();
    if (!el || typeof ResizeObserver !== 'function') return;
    const measure = () => {
      setPaneWidth(el.clientWidth);
      if (mode() === 'side' || !listEl) return;
      // The list's own first group heading (sticky, above the rows) counts
      // as header too: three rows show below it.
      const groupHead = listEl.querySelector('.tml-group-header')?.getBoundingClientRect().height || 0;
      // The pane's outer height (its border too, as its set size), less the
      // room the rows get: a pixel short shows one row less.
      // In a short pane the list grows to its content and its parent
      // scrolls. Include the part of the parent below the fold.
      const body = listEl.parentElement;
      const chrome = el.getBoundingClientRect().height - listEl.clientHeight + groupHead
        + Math.max(0, body.scrollHeight - body.clientHeight);
      if (chrome > 0 && Math.abs(chrome - chromePx()) > 0.5) setChromePx(chrome);
      const r = listEl.querySelector('.tml-row')?.getBoundingClientRect().height || 0;
      if (r > 0 && Math.abs(r - rowPx()) > 0.5) setRowPx(r);
    };
    ro = new ResizeObserver(measure);
    ro.observe(el);
    setPaneWidth(el.clientWidth || 400);
    // The list is created after the pane: watch it once it is there.
    queueMicrotask(() => { if (listEl) ro?.observe(listEl); measure(); });
  };
  onCleanup(() => ro?.disconnect());

  const doc = () => { listItems(); state.activeDocumentIndex; return getActiveDocument(); };
  const rows = createMemo(() => {
    const d = doc();
    if (!d || !shown()) return [];
    // A measurement crossing scales (scale-crossing.js) is read from its
    // points, so a label saved before the marker existed shows it too.
    return metSchaalBronnen(() => markupRows(d.annotations, {
      ambiguousOf: (a) => labelMarkedAmbiguous(a) || !!measurementScaleOf(a)?.ambiguous,
      labelOf: (a) => (a.issue?.look === 'photo' ? t('tabletMarkups.photoPin') : getTypeDisplayName(a.type)),
      sheetOf: (p) => (d.pageLabels?.[p - 1] || String(p)),
      statusOf: (a) => (a.issue ? a.issue.status : (a.status && a.status !== 'none' ? String(a.status).toLowerCase() : '')),
    }));
  });
  const filtered = createMemo(() => filterRows(rows(), { ...chips(), query: query() }));
  const groups = createMemo(() => groupBySheet(filtered(), { sort: sort().key, descending: sort().descending }));
  const options = createMemo(() => chipOptions(rows()));
  const columns = createMemo(() => fitColumns(paneWidth() - (mode() === 'side' ? 48 : 0), { chosen: chosen(), groupedBySheet: true, dense: density().row <= 44, textScale: uiTextScale() }));
  const selectedIds = createMemo(() => { listItems(); return new Set((doc()?.selectedAnnotations || []).map((a) => String(a.id))); });
  const activeChips = () => chips().types.size + chips().sheets.size + chips().statuses.size + (chips().hasPhoto ? 1 : 0);

  // A markup selected on the drawing shows its row (markups-reveal.js): the
  // picked one of several, in a folded sheet group too, and when the list
  // opens with a selection.
  const pickedId = () => doc()?.selectedAnnotation?.id ?? null;
  const selection = createMemo(() => selectionKey(selectedIds(), pickedId()));
  revealSelectionRow({
    key: selection,
    shown,
    target: () => revealRow(groups(), selectedIds(), pickedId()),
    folded: collapsed,
    unfold: (page) => setCollapsed((prev) => { const n = new Set(prev); n.delete(page); return n; }),
    // After the list has drawn the row (an unfolded group, a list just opened).
    scrollTo: (id) => requestAnimationFrame(() => {
      const row = listEl?.isConnected && listEl.querySelector(`.tml-row[data-annotation-id="${CSS.escape(id)}"]`);
      if (!row) return;
      const r = row.getBoundingClientRect();
      const body = listEl.parentElement;
      const together = body.scrollHeight > body.clientHeight + 1;
      const l = (together ? body : listEl).getBoundingClientRect();
      const head = body.querySelector(together ? '.tml-header' : '.tml-group-header');
      if (r.top < l.top + (head?.offsetHeight || 0) || r.bottom > l.bottom) row.scrollIntoView({ block: 'center' });
    }),
  });

  const [filterSheet, setFilterSheet] = createSignal(false);
  const pick = async (row) => {
    const list = await import('../../../ui/panels/annotations-list.js');
    await list.selectAnnotationItem(row.id, row.page, false);
    (await import('../../../annotations/markup-flash.js')).flashMarkup(row.id);
  };
  const photos = (row) => {
    const ann = getActiveDocument()?.annotations?.find((a) => a.id === row.id);
    if (ann) import('../../../annotations/capture-actions.js').then((m) => m.openPhotoViewer(ann)).catch(() => {});
  };
  const menu = (row, e) => {
    const ann = getActiveDocument()?.annotations?.find((a) => a.id === row.id);
    if (ann) import('../../stores/contextMenuStore.js').then((m) => m.showAnnotationMenu(e.clientX, e.clientY, ann)).catch(() => {});
  };
  // Previous / Next: the markup before or after the selected one, in list order, across sheets.
  const step = (delta) => {
    const flat = groups().flatMap((g) => g.rows);
    if (!flat.length) return;
    const sel = doc()?.selectedAnnotation?.id;
    const at = flat.findIndex((r) => String(r.id) === String(sel));
    const next = at < 0 ? (delta > 0 ? 0 : flat.length - 1) : at + delta;
    if (next < 0 || next >= flat.length) return;
    const row = flat[next];
    if (collapsed().has(row.page)) toggleGroup(row.page);
    pick(row);
  };
  // A sheet heading: the sheet's name from the lookup the sheet index uses.
  const sheetName = (page) => {
    const parts = sheetNamerOf(doc())?.parts(page);
    return [parts?.number, parts?.title].filter(Boolean).join(' ') || t('sheetIndex.pageN', { page });
  };
  const goToSheet = async (page) => {
    const d = getActiveDocument();
    if (!d?.pdfDoc || page === d.currentPage) return;
    const { goToPage } = await import('../../../pdf/renderer.js');
    await goToPage(page);
  };
  const toggleGroup = (page) => setCollapsed((prev) => { const n = new Set(prev); if (n.has(page)) n.delete(page); else n.add(page); return n; });
  const allCollapsed = () => groups().length > 0 && groups().every((g) => collapsed().has(g.page));
  const toggleAll = () => setCollapsed(allCollapsed() ? new Set() : new Set(groups().map((g) => g.page)));
  const toggleChip = (kind, id) => setChips((c) => {
    if (kind === 'hasPhoto') return { ...c, hasPhoto: !c.hasPhoto };
    const n = new Set(c[kind]);
    if (n.has(id)) n.delete(id); else n.add(id);
    return { ...c, [kind]: n };
  });
  const clearChips = () => setChips({ types: new Set(), sheets: new Set(), statuses: new Set(), hasPhoto: false });

  const columnItems = () => COLUMN_PRIORITY.filter((c) => c !== 'sheet').map((c) => ({
    label: t(`tabletMarkups.col.${c}`), checked: chosen().includes(c),
    run: () => { const next = chosen().includes(c) ? chosen().filter((x) => x !== c) : [...chosen(), c]; setChosen(next); write('columns', next); },
  }));
  const sortItems = () => SORT_KEYS.map((k) => ({
    label: t(`tabletMarkups.sort.${k}`) + (sort().key === k && k !== 'order' ? (sort().descending ? ' ↓' : ' ↑') : ''),
    checked: sort().key === k,
    run: () => { const next = { key: k, descending: sort().key === k ? !sort().descending : false }; setSort(next); write('sort', next); },
  }));
  // Sort, the columns, and the full table (the desktop list: export, summary, replies, status sets).
  const moreMenu = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    openPanelMenu(Math.max(4, r.right - 260), r.bottom + 2, [
      { label: t('tabletMarkups.sortBy'), icon: lucide('arrow-up-down'), items: sortItems() },
      { label: t('tabletMarkups.columns'), icon: lucide('columns-3'), items: columnItems() },
      { separator: true },
      { label: t('tabletMarkups.fullTable'), icon: lucide('list-tree'), run: () => {
        setOpen(false);
        import('../panels/panelActions.js').then((m) => m.activatePanel('markupsList')).catch(() => {});
      } },
    ]);
  };

  // Pinch on the list: a shortcut for - and + (off in glove mode).
  const pointers = new Map();
  let pinchStart = 0;
  const pDown = (e) => {
    if (e.pointerType !== 'touch') return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) { const [a, b] = [...pointers.values()]; pinchStart = Math.hypot(a.x - b.x, a.y - b.y); }
  };
  const pMove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size !== 2 || !pinchStart || glove()) return;
    const [a, b] = [...pointers.values()];
    const ratio = Math.hypot(a.x - b.x, a.y - b.y) / pinchStart;
    if (ratio > 1.3) { changeDensity(-1); pinchStart *= 1.3; }
    else if (ratio < 0.77) { changeDensity(1); pinchStart *= 0.77; }
  };
  const pUp = (e) => { pointers.delete(e.pointerId); if (pointers.size < 2) pinchStart = 0; };

  const sizeStyle = () => (mode() === 'side' ? { width: `${paneSize()}px` } : { height: `${paneSize()}px` });


  return (
    <Show when={shown()}>
      <Show when={mode() === 'sheet' && (snaps().sheet || 0) > 0.3}>
        <div class="tml-scrim" onClick={() => setOpen(false)} />
      </Show>
      <section class={`tml-pane tml-${mode()}`} id="tablet-markups" ref={bindPane} aria-label={t('tabletMarkups.title')}
        data-mode={mode()} data-snap={snaps()[mode()]} data-density={density().id} data-side={toolStripSide()}
        data-narrow={String(paneWidth() < 760)} style={sizeStyle()}>
        <Handle />
        <div class="tml-body">
          <header class="tml-header">
            <span class="tml-title">{t('tabletMarkups.title')}<span class="tml-count">{filtered().length}</span></span>
            <span class="tml-density" role="group" aria-label={t('tabletMarkups.rows')}>
              <Btn id="tml-denser" icon="minus" label={t('tabletMarkups.smaller')} onClick={() => changeDensity(1)} disabled={glove() || densityIndex() >= DENSITIES.length - 1} />
              <span class="tml-density-name" id="tml-density-name">{t(`tabletMarkups.density.${density().id}`)}</span>
              <Btn id="tml-larger" icon="plus" label={t('tabletMarkups.larger')} onClick={() => changeDensity(-1)} disabled={glove() || densityIndex() <= 0} />
            </span>
            <Btn id="tml-prev" icon="chevron-up" label={t('tabletMarkups.previous')} onClick={() => step(-1)} />
            <Btn id="tml-next" icon="chevron-down" label={t('tabletMarkups.next')} onClick={() => step(1)} />
            <span class="tml-spacer" />
            <Btn id="tml-fold" icon={allCollapsed() ? 'chevron-down' : 'chevron-right'} label={t(allCollapsed() ? 'tabletMarkups.expandAll' : 'tabletMarkups.collapseAll')} onClick={toggleAll} />
            <Btn id="tml-size" icon={mode() === 'side' ? 'panel-right' : 'panel-bottom'} label={t('tabletMarkups.size')} onClick={() => setSnap(nextSnap(snaps()[mode()] || 0))} />
            <button type="button" class="tml-btn" id="tml-more-menu" aria-label={t('tabletMarkups.more')} data-tip={t('tabletMarkups.more')}
              aria-haspopup="menu" onClick={moreMenu} innerHTML={TABLET_ICONS.more} />
            <Btn id="tml-close" icon="x" label={t('close')} onClick={() => setOpen(false)} />
          </header>
          <div class="tml-search">
            <span innerHTML={lucide('search')} aria-hidden="true" />
            <input type="search" id="tml-search" placeholder={t('tabletMarkups.search')} value={query()}
              onInput={(e) => setQuery(e.currentTarget.value)} aria-label={t('tabletMarkups.search')} />
            <Show when={query()}><Btn id="tml-search-clear" icon="x" label={t('tabletMarkups.clearSearch')} onClick={() => setQuery('')} /></Show>
          </div>
          <div class="tml-chips" role="toolbar" aria-label={t('tabletMarkups.filters')}>
            <button type="button" class="tml-chip tml-chip-filters" id="tml-filters" aria-haspopup="dialog" onClick={() => setFilterSheet(true)}>
              <span class="tml-pill"><span innerHTML={lucide('funnel')} />{t('tabletMarkups.filters')}<Show when={activeChips()}>{` (${activeChips()})`}</Show></span></button>
            <Show when={activeChips()}>
              <button type="button" class="tml-chip tml-chip-clear" onClick={clearChips}><span class="tml-pill">{t('tabletMarkups.clear', { count: activeChips() })}</span></button>
            </Show>
            <Show when={options().photos > 0}>
              <button type="button" class="tml-chip" classList={{ on: chips().hasPhoto }} data-chip="photo" aria-pressed={String(chips().hasPhoto)}
                onClick={() => toggleChip('hasPhoto')}><span class="tml-pill"><span innerHTML={lucide('camera')} />{t('tabletMarkups.hasPhoto')}</span></button>
            </Show>
            <For each={options().types}>{(o) => (
              <button type="button" class="tml-chip" classList={{ on: chips().types.has(o.id) }} data-chip={`type:${o.id}`}
                aria-pressed={String(chips().types.has(o.id))} onClick={() => toggleChip('types', o.id)}><span class="tml-pill">{o.label}</span></button>
            )}</For>
            <For each={options().statuses}>{(s) => (
              <button type="button" class="tml-chip" classList={{ on: chips().statuses.has(s) }} data-chip={`status:${s}`}
                aria-pressed={String(chips().statuses.has(s))} onClick={() => toggleChip('statuses', s)}><span class="tml-pill">{s}</span></button>
            )}</For>
            <Show when={options().sheets.length > 1}>
              <For each={options().sheets}>{(o) => (
                <button type="button" class="tml-chip" classList={{ on: chips().sheets.has(o.id) }} data-chip={`sheet:${o.id}`}
                  aria-pressed={String(chips().sheets.has(o.id))} onClick={() => toggleChip('sheets', o.id)}><span class="tml-pill">{t('tabletMarkups.sheetChip', { sheet: o.label })}</span></button>
              )}</For>
            </Show>
          </div>
          <div class="tml-list" role="grid" ref={listEl} onPointerDown={pDown} onPointerMove={pMove} onPointerUp={pUp} onPointerCancel={pUp}>
            <Show when={groups().length} fallback={<div class="tml-empty">{t(rows().length ? 'tabletMarkups.noMatch' : 'tabletMarkups.empty')}</div>}>
              <For each={groups()}>{(g) => (
                <div class="tml-group" role="rowgroup">
                  <div class="tml-group-header" data-page={g.page}>
                    <button type="button" class="tml-group-fold" aria-expanded={String(!collapsed().has(g.page))}
                      aria-label={t(collapsed().has(g.page) ? 'tabletMarkups.expandSheet' : 'tabletMarkups.collapseSheet', { sheet: sheetName(g.page) })}
                      onClick={() => toggleGroup(g.page)} innerHTML={lucide(collapsed().has(g.page) ? 'chevron-right' : 'chevron-down')} />
                    <button type="button" class="tml-group-go"
                      aria-label={t('tabletMarkups.goToSheet', { sheet: sheetName(g.page) })} onClick={() => goToSheet(g.page)}>
                      <span class="tml-group-sheet">{sheetName(g.page)}</span>
                      <span class="tml-group-count">{g.count}</span>
                    </button>
                  </div>
                  <Show when={!collapsed().has(g.page)}>
                    <For each={g.rows}>{(r) => (
                      <Row row={r} density={density()} columns={columns()} selected={selectedIds().has(String(r.id))}
                        onPick={pick} onMenu={menu} onPhotos={photos} />
                    )}</For>
                  </Show>
                </div>
              )}</For>
            </Show>
          </div>
        </div>
      </section>
      <Show when={filterSheet()}>
        <Portal>
          <Dialog
            title={t('tabletMarkups.filters')}
            dialogClass="tml-filter-sheet"
            bodyClass="tml-filter-body"
            onClose={() => setFilterSheet(false)}
            footer={<>
              <button type="button" class="pref-btn" onClick={clearChips}>{t('tabletMarkups.clearAll')}</button>
              <button type="button" class="pref-btn pref-btn-primary" id="tml-filter-done" onClick={() => setFilterSheet(false)}>{t('tabletMarkups.done')}</button>
            </>}
          >
            <div id="tml-filter-sheet">
              <Show when={options().photos > 0}>
                <div class="tml-filter-title">{t('tabletMarkups.photosTitle')}</div>
                <label class="tml-filter-option"><input type="checkbox" checked={chips().hasPhoto} onChange={() => toggleChip('hasPhoto')} />{t('tabletMarkups.hasPhoto')}</label>
              </Show>
              <div class="tml-filter-title">{t('tabletMarkups.detail.type')}</div>
              <For each={options().types}>{(o) => (
                <label class="tml-filter-option"><input type="checkbox" checked={chips().types.has(o.id)} onChange={() => toggleChip('types', o.id)} />{o.label}</label>
              )}</For>
              <Show when={options().statuses.length}>
                <div class="tml-filter-title">{t('tabletMarkups.col.status')}</div>
                <For each={options().statuses}>{(s) => (
                  <label class="tml-filter-option"><input type="checkbox" checked={chips().statuses.has(s)} onChange={() => toggleChip('statuses', s)} />{s}</label>
                )}</For>
              </Show>
              <div class="tml-filter-title">{t('tabletMarkups.detail.sheet')}</div>
              <For each={options().sheets}>{(o) => (
                <label class="tml-filter-option"><input type="checkbox" checked={chips().sheets.has(o.id)} onChange={() => toggleChip('sheets', o.id)} />{t('tabletMarkups.sheetChip', { sheet: o.label })}</label>
              )}</For>
            </div>
          </Dialog>
        </Portal>
      </Show>
    </Show>
  );
}
