// The selection bar of the tablet layout (decisions: js/core/selection-bar.js).
//
// A tap selects a markup; this bar then floats beside it with the actions an
// operator needs most, each one tap on a 48 dp button: colour, edit text,
// duplicate, add a photo, Properties, More, and Delete apart from the rest.
// Several markups get align, group, colour, duplicate and Properties. More
// lists what did not fit and opens the full menu. The bar goes away while
// the markup is moved, resized or edited, and never lies on the selection.
//
// "Select more" (in More, or from the bar) makes each tap add or remove a
// markup, so a selection of several needs no keyboard and no drag; a bar at
// the top of the page says so, with All on page and Done.

import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from 'solid-js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { TABLET_ICONS } from '../../../core/tablet-layout.js';
import { gloveMode } from '../../stores/tabletStore.js';
import { selectMoreMode, setSelectMoreMode, openTabletProperties } from '../../stores/tabletSelection.js';
import { annotProps, panelMode, selectionRev, updateAnnotProp } from '../../stores/propertiesStore.js';
import { visible as menuVisible, showAnnotationMenu, showMultiAnnotationMenu, hideMenu } from '../../stores/contextMenuStore.js';
import { fieldsForType } from '../properties-toolbar-fields.js';
import { getCommand, runCommand, commandLabel } from '../../commands/index.js';
import { getAnnotationBounds } from '../../../core/stores/selection-helpers.js';
import { paginaRectNaarClient } from '../../../pdf/weergave-ruimte.js';
import { pinchActief } from '../../../pdf/zoom-rek.js';
import { selectionIsOneGroup } from '../../../tools/tool-chest-groups.js';
import { hasCapability } from '../../../core/capabilities.js';
import { showSnackbar } from '../../../ui/chrome/snackbar.js';
import { Swatch, SwatchChip, sameColor } from './TabletSwatch.jsx';
import {
  barActions, actionDisabled, barMetrics, barWidth, fitBar, placeBar, placeMenu, noticeShift, unionRect, sharedColorProp,
  QUICK_COLORS, BAR_PAD_DP, BAR_MARGIN_DP,
} from '../../../core/selection-bar.js';

const ALIGN = ['arrange.alignLeft', 'arrange.alignCenter', 'arrange.alignRight', 'arrange.alignTop', 'arrange.alignMiddle', 'arrange.alignBottom'];
const DISTRIBUTE = ['arrange.distributeSpaceH', 'arrange.distributeSpaceV'];
const colorPropOf = (type) => fieldsForType(type).find((f) => f.id === 'lineColor')?.prop || null;
const selected = () => getActiveDocument()?.selectedAnnotations || [];
/** The notices that move clear of the bar (TabletShell.jsx). */
const NOTICES = ['tablet-pen-notice', 'tablet-undo-notice'];

async function redraw() {
  const m = await import('../../../annotations/rendering.js');
  if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
}

/** The selection's box on screen (all selected markups), or null. */
function selectionRect() {
  const doc = getActiveDocument();
  if (!doc) return null;
  return unionRect(selected().map((a) => {
    const b = getAnnotationBounds(a);
    return b ? paginaRectNaarClient(a.page ?? doc.currentPage ?? 1, b, doc) : null;
  }));
}

function pageArea() {
  const el = document.getElementById('pdf-container');
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (!(r.width > 0 && r.height > 0)) return null;
  // In compact split view Markups overlays the page. Its height follows
  // the handle, so the top edge moves without a viewport resize.
  const list = document.getElementById('tablet-markups');
  const sheetTop = list?.classList.contains('tml-sheet') ? list.getBoundingClientRect().top : null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, sheetTop };
}

/** Delete at once, with the way back (no dialog for an action undo restores). */
async function deleteSelection(t) {
  const doc = getActiveDocument();
  const targets = [...selected()];
  if (!doc || !targets.length) return;
  const { deleteAnnotationsWithUndo } = await import('../../../annotations/mutations.js');
  const gone = deleteAnnotationsWithUndo(doc, targets);
  if (!gone.length) return;
  const { hideProperties } = await import('../../../ui/panels/properties-panel.js');
  hideProperties();
  import('../../../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList()).catch(() => {});
  showSnackbar({
    text: t('tabletSelection.deleted', { count: gone.length }),
    actions: [{ id: 'undo', label: t('undo'), run: () => import('../../../core/undo-manager.js').then((m) => m.undo()) }],
  });
}

async function toggleLock() {
  const targets = [...selected()];
  if (!targets.length) return;
  const lock = !targets.every((a) => a.locked);
  const { cloneAnnotation } = await import('../../../annotations/factory.js');
  const { recordBulkModify } = await import('../../../core/undo-manager.js');
  const before = targets.map(cloneAnnotation);
  const now = new Date().toISOString();
  for (const a of targets) { a.locked = lock; a.modifiedAt = now; }
  recordBulkModify(targets, before);
  const panel = await import('../../../ui/panels/properties-panel.js');
  if (targets.length === 1) panel.showProperties(targets[0]); else panel.showMultiSelectionProperties();
  redraw();
}

async function selectAllOnPage() {
  const doc = getActiveDocument();
  if (!doc) return;
  const page = selected()[0]?.page ?? doc.currentPage ?? 1;
  const { isLayerLocked } = await import('../../../annotations/annotatie-lagen.js');
  const all = doc.annotations.filter((a) => (a.page ?? 1) === page && !a.hidden && !isLayerLocked(doc, a));
  if (!all.length) return;
  doc.selectedAnnotations = all;
  doc.selectedAnnotation = all[0];
  const panel = await import('../../../ui/panels/properties-panel.js');
  if (all.length === 1) panel.showProperties(all[0]); else panel.showMultiSelectionProperties();
  redraw();
}

export default function SelectionBar() {
  const { t } = useTranslation('common');
  const [pos, setPos] = createSignal(null);
  const [area, setArea] = createSignal(null);
  const [menu, setMenu] = createSignal(null); // 'color' | 'align' | 'more' | null
  const [menuPos, setMenuPos] = createSignal(null);
  let barEl;
  let menuEl;

  // The selection is not a signal: the properties store says when it changed.
  const sel = createMemo(() => {
    selectionRev(); void annotProps.id; void annotProps.multiCount; void annotProps.locked;
    const mode = panelMode();
    const list = mode === 'annotation' || mode === 'multi' ? selected() : [];
    const doc = getActiveDocument();
    const types = [...new Set(list.map((a) => a.type))];
    return {
      count: list.length, types,
      locked: list.some((a) => a.locked),
      allLocked: list.length > 0 && list.every((a) => a.locked),
      grouped: list.some((a) => a.groupId),
      oneGroup: list.length > 1 && selectionIsOneGroup(list, doc?.annotations || []),
      colorProp: sharedColorProp(types, colorPropOf),
      canPaste: !!(state.clipboardAnnotation || state.clipboardAnnotations?.length),
    };
  });
  const metrics = () => barMetrics(gloveMode());
  const actions = createMemo(() => barActions(sel()));
  const fitted = createMemo(() => fitBar(actions(), (area() ? area().right - area().left : 800) - 16, metrics()));
  const width = () => barWidth(fitted().visible.length, metrics());
  // Not while the markup moves, a text is typed, a point is placed or a menu is up.
  const [busy, setBusy] = createSignal(false);
  // A finger or pen is on the page (the tools' own flags can outlive a tap).
  let fingerDown = false;
  const touchChange = (e) => { fingerDown = e.touches.length > 0 && !barEl?.contains(e.target) && !menuEl?.contains(e.target); };
  onMount(() => {
    for (const type of ['touchstart', 'touchend', 'touchcancel']) window.addEventListener(type, touchChange, { capture: true, passive: true });
  });
  onCleanup(() => { for (const type of ['touchstart', 'touchend', 'touchcancel']) window.removeEventListener(type, touchChange, true); });
  const busyNow = () => !!(state.isEditingText
    || (fingerDown && (state.isDragging || state.isResizing || state.isDrawing || state.isRubberBanding)));
  const shown = () => sel().count > 0 && !selectMoreMode() && !busy() && !menuVisible() && !!pos();

  const place = () => {
    const b = busyNow();
    if (b !== busy()) setBusy(b);
    if (!sel().count || selectMoreMode()) { if (pos()) setPos(null); return; }
    const a = pageArea();
    const r = a && !pinchActief() ? selectionRect() : null;
    const height = metrics().target + 2 * BAR_PAD_DP;
    let next = r ? placeBar(r, { width: width(), height }, a) : null;
    if (next && a.sheetTop != null) {
      // Keep Properties reachable when the selected mark is behind
      // the list. Never put a button over the list or the tool strip.
      const limit = Math.floor(a.sheetTop - height - BAR_MARGIN_DP);
      if (limit < a.top + BAR_MARGIN_DP) next = null;
      else if (next.y > limit) next = { ...next, y: limit, place: 'above' };
    }
    const cur = pos();
    if (!next) { if (cur) setPos(null); }
    else if (!cur || cur.x !== next.x || cur.y !== next.y) setPos(next);
    const ca = area();
    if (a && (!ca || ca.left !== a.left || ca.right !== a.right || ca.top !== a.top || ca.bottom !== a.bottom)) setArea(a);
  };
  // The notices over the page ("Pen detected", undo by gesture) are above the
  // bar in the stack. While the bar or its menu is up they move down, clear
  // of both (noticeShift), by a margin the stylesheet takes from the root.
  let noticeDy = 0;
  const shiftNotices = (dy) => {
    if (dy === noticeDy) return;
    noticeDy = dy;
    const root = document.documentElement.style;
    if (dy) root.setProperty('--tablet-notice-shift', `${dy}px`); else root.removeProperty('--tablet-notice-shift');
  };
  const clearNotices = () => {
    const notices = NOTICES.map((id) => document.getElementById(id)).filter(Boolean);
    if (!notices.length || !shown() || !barEl?.isConnected) { shiftNotices(0); return; }
    const at = unionRect(notices.map((el) => el.getBoundingClientRect()));
    const bands = [barEl.getBoundingClientRect()];
    if (menu() && menuEl?.isConnected) bands.push(menuEl.getBoundingClientRect());
    const view = window.visualViewport;
    const floor = (view ? view.offsetTop + view.height : window.innerHeight) - BAR_MARGIN_DP;
    shiftNotices(noticeShift({ top: at.top - noticeDy, bottom: at.bottom - noticeDy }, bands, { floor }));
  };
  onCleanup(() => shiftNotices(0));
  // The page scrolls, zooms and the markup moves without telling anyone: follow it.
  // Only while something is selected: with nothing selected the loop stops
  // (no frame is spent on an empty bar, and the tablet can idle).
  let raf = 0;
  const loop = () => { place(); clearNotices(); raf = sel().count > 0 ? requestAnimationFrame(loop) : 0; };
  createEffect(() => { if (sel().count > 0 && !raf) raf = requestAnimationFrame(loop); });
  onCleanup(() => { cancelAnimationFrame(raf); raf = 0; });
  createEffect(on(sel, () => { setMenu(null); place(); }));
  createEffect(() => { if (!shown()) setMenu(null); });
  // Nothing left to add to: the mode ends with the selection's document.
  createEffect(() => { if (selectMoreMode() && !getActiveDocument()?.pdfDoc) setSelectMoreMode(false); });

  const openMenu = (id, e) => {
    if (menu() === id) { setMenu(null); return; }
    const r = e.currentTarget.getBoundingClientRect();
    setMenuPos({ anchor: { left: r.left, top: pos().y, right: r.right, bottom: pos().y + metrics().target + 2 * BAR_PAD_DP }, x: r.left, y: r.bottom + 8 });
    setMenu(id);
    queueMicrotask(() => {
      const a = pageArea();
      if (!menuEl || !a) return;
      const m = menuEl.getBoundingClientRect();
      const p = placeMenu(menuPos().anchor, { width: m.width, height: m.height }, { ...a, top: 8, bottom: Math.min(a.sheetTop ?? Infinity, window.innerHeight - 8) },
        { prefer: pos()?.place === 'above' ? 'above' : 'below' });
      setMenuPos({ ...menuPos(), x: p.x, y: p.y, maxHeight: p.maxHeight });
    });
  };
  // A tap outside the bar's menu closes it.
  const outside = (e) => { if (menu() && !menuEl?.contains(e.target) && !barEl?.contains(e.target)) setMenu(null); };
  // Esc (and Android Back, js/input/android-back.js) closes the bar's menu first.
  const escMenu = (e) => {
    if (e.key !== 'Escape' || !menu()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    setMenu(null);
  };
  onMount(() => { window.addEventListener('pointerdown', outside, true); window.addEventListener('keydown', escMenu, true); });
  onCleanup(() => { window.removeEventListener('pointerdown', outside, true); window.removeEventListener('keydown', escMenu, true); });

  const fullMenu = () => {
    const p = pos();
    const list = selected();
    setMenu(null);
    if (!p || !list.length) return;
    const x = p.x + width() - metrics().target;
    const y = p.y + metrics().target + 2 * BAR_PAD_DP + 4;
    if (list.length > 1) showMultiAnnotationMenu(x, y, list.length, { annotation: list[0] });
    else showAnnotationMenu(x, y, list[0]);
  };

  const run = {
    color: (e) => openMenu('color', e),
    align: (e) => openMenu('align', e),
    more: (e) => openMenu('more', e),
    editText: async () => {
      const a = selected()[0];
      if (!a) return;
      if (a.type === 'comment') (await import('../../stores/stickyNotePopupStore.js')).openStickyPopup(a);
      else (await import('../../../tools/text-editing.js')).startTextEditing(a);
    },
    duplicate: () => runCommand('edit.duplicate'),
    photo: async () => {
      const a = selected()[0];
      if (!a) return;
      // By the route, as Take Photo on the tool strip (annotations/photo-pin.js).
      (await import('../../../annotations/photo-pin.js')).photoForMarkup(a, hasCapability('camera') ? 'camera' : 'files');
    },
    properties: () => openTabletProperties(),
    selectMore: () => { hideMenu(); setSelectMoreMode(true); },
    copy: () => runCommand('edit.copy'),
    paste: () => runCommand('edit.paste'),
    bringToFront: () => runCommand('arrange.bringToFront'),
    sendToBack: () => runCommand('arrange.sendToBack'),
    lock: toggleLock,
    group: () => runCommand('edit.group'),
    ungroup: () => runCommand('edit.ungroup'),
    delete: () => deleteSelection(t),
  };
  const ICON = {
    editText: () => lucide('pencil'), duplicate: () => lucide('copy-plus'), photo: () => lucide('camera'),
    properties: () => lucide('sliders-horizontal'), selectMore: () => lucide('list-checks'), copy: () => lucide('copy'),
    paste: () => lucide('clipboard-paste'), bringToFront: () => lucide('bring-to-front'), sendToBack: () => lucide('send-to-back'),
    lock: () => lucide(sel().allLocked ? 'lock-open' : 'lock'), group: () => lucide('group'), ungroup: () => lucide('ungroup'),
    align: () => lucide('align-start-vertical'), delete: () => lucide('trash-2'), more: () => TABLET_ICONS.more,
  };
  const label = (id) => (id === 'lock' ? t(sel().allLocked ? 'tabletSelection.unlock' : 'tabletSelection.lock')
    : id === 'photo' ? t(hasCapability('camera') ? 'capture.takePhoto' : 'capture.contextAttach')
    : t(`tabletSelection.${id}`));
  const currentColor = () => {
    const c = sel().colorProp ? annotProps[sel().colorProp] : null;
    return !c || c === 'mixed' || c === 'none' || c === 'transparent' ? null : c;
  };
  const tap = (id, e) => {
    if (actionDisabled(id, sel())) return;
    if (!['color', 'align', 'more'].includes(id)) setMenu(null);
    run[id]?.(e);
  };

  const Button = (p) => (
    <button type="button" class="tsb-btn" classList={{ 'tsb-delete': p.id === 'delete', on: menu() === p.id }}
      data-action={p.id} aria-label={label(p.id)} data-tip={label(p.id)}
      aria-haspopup={['color', 'align', 'more'].includes(p.id) ? 'menu' : undefined}
      aria-expanded={['color', 'align', 'more'].includes(p.id) ? String(menu() === p.id) : undefined}
      disabled={actionDisabled(p.id, sel())} onClick={(e) => tap(p.id, e)}>
      <Show when={p.id === 'color'} fallback={<span class="tsb-icon" innerHTML={ICON[p.id]()} />}>
        <SwatchChip color={currentColor()} kind={currentColor() ? undefined : 'mixed'} />
      </Show>
    </button>
  );

  const pickColor = (c) => { updateAnnotProp(sel().colorProp, c); setMenu(null); };
  const arrange = (id) => { runCommand(id); };

  return (
    <>
      <Show when={shown()}>
        <div class="tsb" id="tablet-selection-bar" role="toolbar" ref={barEl} aria-label={t('tabletSelection.title')}
          data-place={pos().place} data-count={sel().count}
          style={{ left: `${pos().x}px`, top: `${pos().y}px`, '--tsb-target': `${metrics().target}px`, '--tsb-gap': `${metrics().gap}px` }}>
          <Show when={sel().count > 1}><span class="tsb-count" id="tsb-count">{sel().count}</span></Show>
          <For each={fitted().visible}>{(id) => <Button id={id} />}</For>
          <Button id="more" />
          <span class="tsb-sep" aria-hidden="true" />
          <Button id="delete" />
        </div>
        <Show when={menu()}>
          <div class="tsb-menu" id="tablet-selection-menu" role="menu" ref={menuEl} data-menu={menu()}
            style={{ left: `${menuPos().x}px`, top: `${menuPos().y}px`, 'max-height': menuPos().maxHeight ? `${menuPos().maxHeight}px` : undefined,
              '--tsb-target': `${metrics().target}px` }}>
            <Show when={menu() === 'color'}>
              <div class="tsb-swatches">
                <For each={QUICK_COLORS}>{(c) => (
                  <Swatch class="tsb-swatch" role="menuitemradio" color={c} selected={sameColor(currentColor(), c)} onPick={pickColor} />
                )}</For>
              </div>
              <button type="button" class="tsb-row" role="menuitem" data-action="moreColors"
                onClick={() => { setMenu(null); openTabletProperties(); }}>
                <span class="tsb-icon" innerHTML={lucide('sliders-horizontal')} /><span>{t('tabletSelection.moreColors')}</span>
              </button>
            </Show>
            <Show when={menu() === 'align'}>
              <div class="tsb-grid">
                <For each={ALIGN}>{(id) => (
                  <button type="button" class="tsb-btn" role="menuitem" data-command={id} aria-label={commandLabel(id, t)} data-tip={commandLabel(id, t)}
                    onClick={() => arrange(id)}><span class="tsb-icon" innerHTML={getCommand(id)?.icon || ''} /></button>
                )}</For>
              </div>
              <For each={DISTRIBUTE}>{(id) => (
                <button type="button" class="tsb-row" role="menuitem" data-command={id} disabled={sel().count < 3} onClick={() => arrange(id)}>
                  <span class="tsb-icon" innerHTML={getCommand(id)?.icon || ''} /><span>{commandLabel(id, t)}</span>
                </button>
              )}</For>
            </Show>
            <Show when={menu() === 'more'}>
              <For each={fitted().overflow}>{(id) => (
                <button type="button" class="tsb-row" role="menuitem" data-action={id} disabled={actionDisabled(id, sel())}
                  onClick={(e) => { if (id === 'color' || id === 'align') openMenu(id, e); else tap(id, e); }}>
                  <Show when={id === 'color'} fallback={<span class="tsb-icon" innerHTML={ICON[id]()} />}>
                    <span class="tsb-icon"><SwatchChip color={currentColor()} kind={currentColor() ? undefined : 'mixed'} /></span>
                  </Show>
                  <span>{label(id)}</span>
                </button>
              )}</For>
              <button type="button" class="tsb-row tsb-row-all" role="menuitem" data-action="allActions" onClick={fullMenu}>
                <span class="tsb-icon" innerHTML={TABLET_ICONS.more} /><span>{t('tabletSelection.allActions')}</span>
              </button>
            </Show>
          </div>
        </Show>
      </Show>
      <Show when={selectMoreMode()}>
        <div class="tablet-done-bar tsb-mode" id="tablet-select-more" role="toolbar" aria-label={t('tabletSelection.selectMore')}>
          <span class="tablet-done-hint" id="tsb-mode-count">{t('tabletSelection.modeHint', { count: sel().count })}</span>
          <button type="button" class="tablet-done-undo" id="tsb-select-all" onClick={selectAllOnPage}>
            <span class="tablet-done-icon" innerHTML={lucide('list-checks')} /><span>{t('tabletSelection.allOnPage')}</span>
          </button>
          <button type="button" class="tablet-done" id="tsb-mode-done" onClick={() => setSelectMoreMode(false)}>
            <span class="tablet-done-icon" innerHTML={lucide('circle-check')} /><span>{t('tablet.done')}</span>
          </button>
        </div>
      </Show>
    </>
  );
}
