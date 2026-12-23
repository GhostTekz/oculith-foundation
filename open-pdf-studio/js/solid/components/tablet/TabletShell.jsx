// What the tablet layout adds around the editor (js/core/tablet-layout.js),
// mounted once by App.jsx on a tablet only:
//
// - the panel hosts are drawers: closed at start; while a side one is open a
//   scrim lies over the rest, and a tap on it, Esc or a swipe toward the
//   drawer's edge closes it (the tap lands on the scrim only, nothing under
//   it). The Markups List (bottom) has no scrim: the page above it stays
//   live, to go through the markups; Esc or a swipe down closes it. Picking a tool in a side drawer (the Tool Chest) closes
//   it, so the pen can draw straight away;
// - the page is fitted again after a rotation, and after the page area
//   changed size while the page was still at its fitted zoom;
// - the sheet index (TabletSheetIndex.jsx) lies over the drawing here; pinned
//   beside the drawing it is mounted by App.jsx.

import { Show, createEffect, createSignal, on, onCleanup, onMount, untrack } from 'solid-js';
import { HOSTS, workspaceLayout, setHostCollapsed } from '../../stores/workspaceLayout.js';
import { isHostOpen } from '../panels/panelHostLogic.js';
import { state, getActiveDocument } from '../../../core/state.js';
import { orientationOf, shouldRefit, swipeClosesDrawer } from '../../../core/tablet-layout.js';
import { applyTabletPreferences } from '../../stores/tabletStore.js';
import { useTranslation } from '../../../i18n/useTranslation.js';
import { lucide } from '../../data/lucideIcons.js';
import { shouldCommitMeasurementOnLeave } from '../../../tools/measure-axis.js';
import { pinchActief } from '../../../pdf/zoom-rek.js';
import SelectionBar from './SelectionBar.jsx';
import SheetNamingBar from './SheetNamingBar.jsx';
import { TabletPropertiesControl } from './TabletPropertiesPane.jsx';
import TabletSheetIndex from './TabletSheetIndex.jsx';

const openHosts = () => HOSTS.filter((h) => isHostOpen(workspaceLayout(), h));

/** Close every open drawer (not saved: a tablet starts with them closed). */
export function closeDrawers() {
  for (const h of untrack(openHosts)) setHostCollapsed(h, true, { persist: false });
}

function hostOf(target) {
  const el = target?.closest?.('.ws-host[data-host]');
  return el ? el.dataset.host : null;
}

/**
 * The first pen on this install turned Auto finger-draw into pen-only: say
 * so once, without blocking, with the way to the preference.
 */
function PenNotice() {
  const { t } = useTranslation('common');
  const [shown, setShown] = createSignal(false);
  let timer = 0;
  const hide = () => { clearTimeout(timer); setShown(false); };
  const show = () => { setShown(true); clearTimeout(timer); timer = setTimeout(() => setShown(false), 12000); };
  onMount(() => window.addEventListener('ocudraw:pen-detected', show));
  onCleanup(() => { window.removeEventListener('ocudraw:pen-detected', show); clearTimeout(timer); });
  const openPreference = () => {
    hide();
    import('../../../core/preferences.js').then((m) => m.showPreferencesDialog('behavior'));
    // Bring Pen and touch into view once the dialog is up.
    const reveal = (tries = 20) => {
      const el = document.getElementById('pref-pen-touch');
      if (el) el.scrollIntoView({ block: 'center' });
      else if (tries > 0) setTimeout(() => reveal(tries - 1), 100);
    };
    reveal();
  };
  return (
    <Show when={shown()}>
      <div class="tablet-notice" id="tablet-pen-notice" role="status" aria-live="polite">
        <span class="tablet-notice-text">{t('tablet.penDetected')}</span>
        <button type="button" class="tablet-notice-action" onClick={openPreference}>{t('tablet.penAndTouch')}</button>
        <button type="button" class="tablet-notice-close" aria-label={t('tablet.dismiss')} onClick={hide}>&times;</button>
      </div>
    </Show>
  );
}

/**
 * Undo or redo by a two- or three-finger tap: said, with the way back, so a
 * hand that brushed the screen never removes work silently.
 */
function GestureUndoNotice() {
  const { t } = useTranslation('common');
  const [kind, setKind] = createSignal(null);
  let timer = 0;
  const hide = () => { clearTimeout(timer); setKind(null); };
  const show = (e) => { setKind(e.detail?.kind || 'undo'); clearTimeout(timer); timer = setTimeout(hide, 6000); };
  onMount(() => window.addEventListener('ocudraw:gesture-undo', show));
  onCleanup(() => { window.removeEventListener('ocudraw:gesture-undo', show); clearTimeout(timer); });
  const back = () => {
    const k = kind();
    hide();
    import('../../../core/undo-manager.js').then((m) => (k === 'undo' ? m.redo() : m.undo()));
  };
  return (
    <Show when={kind()}>
      <div class="tablet-notice tablet-notice-upper" id="tablet-undo-notice" role="status" aria-live="polite">
        <span class="tablet-notice-text">{t(kind() === 'undo' ? 'tablet.gestureUndone' : 'tablet.gestureRedone')}</span>
        <button type="button" class="tablet-notice-action" onClick={back}>{t(kind() === 'undo' ? 'redo' : 'undo')}</button>
        <button type="button" class="tablet-notice-close" aria-label={t('tablet.dismiss')} onClick={hide}>&times;</button>
      </div>
    </Show>
  );
}

/**
 * Placing points (polyline, polygon cloud, area, perimeter, polylength, a
 * length or angle under way): a pen or finger has no double-click or
 * right-click, so a bar over the page says how to go on and has Undo point
 * and Done. Done finishes the shape, as Escape or a right-click does, and the
 * tool stays; an area also closes on a tap on its first point.
 */
function DrawingDoneBar() {
  const { t } = useTranslation('common');
  // A raceway run (conduit, tray, pipe, duct) has its own bar with Undo
  // point, Finish and Cancel sized for a finger (RacewayBar), so not here.
  const shape = () => !!((state.measurePoints && state.measurePoints.length)
    || (state.isDrawingPolyline && state.polylinePoints?.length)
    || state.isDrawingCloudPolyline || state.measurePhase === 'holes'
    || (state.isDrawingSpline && state.splinePoints?.length)
    || (state.isDrawingSplineArrow && state.splineArrowPoints?.length));
  const placing = () => shape() || !!(state.isDrawingDimension && state.dimPoints?.length);
  // Finishing an incomplete measurement cancels it. Leave Undo available
  // and wait for the missing corners, including taps still waiting to snap.
  const area = () => state.currentTool === 'measureArea' || state.currentTool === 'measureVolume';
  const needsPoint = () => {
    const n = state.measurePoints?.length || 0;
    if (area()) return state.measurePhase !== 'holes' && !shouldCommitMeasurementOnLeave('measureArea', n);
    if (state.currentTool === 'measurePerimeter' || state.currentTool === 'measurePolylength') {
      return !shouldCommitMeasurementOnLeave('measurePerimeter', n);
    }
    return false;
  };
  const hint = () => (needsPoint() ? t('tablet.hintNextPoint') : area() ? t('tablet.hintArea')
    : shape() ? t('tablet.hintPoints') : t('tablet.hintNextPoint'));
  const keys = () => import('../../../tools/keyboard-handlers.js');
  return (
    <Show when={placing()}>
      <div class="tablet-done-bar" id="tablet-drawing-bar" role="toolbar" aria-label={t('tablet.doneDrawing')}>
        <span class="tablet-done-hint">{hint()}</span>
        <button type="button" class="tablet-done-undo" id="tablet-undo-point"
          aria-label={t('tablet.undoPoint')} onClick={() => keys().then((m) => m.undoLastPoint())}>
          <span class="tablet-done-icon" innerHTML={lucide('rotate-ccw')} />
          <span>{t('tablet.undoPoint')}</span>
        </button>
        <Show when={shape()}>
          <button type="button" class="tablet-done" id="tablet-drawing-done"
            disabled={needsPoint()} aria-label={needsPoint() ? hint() : t('tablet.doneDrawing')}
            onClick={() => keys().then((m) => { if (!needsPoint()) m.finishDrawingInProgress(); })}>
            <span class="tablet-done-icon" innerHTML={lucide('circle-check')} />
            <span>{t('tablet.done')}</span>
          </button>
        </Show>
      </div>
    </Show>
  );
}

export default function TabletShell() {
  const { t } = useTranslation('common');
  const anyOpen = () => openHosts().length > 0;
  // The Markups List (bottom) leaves the page above it live: a tap on a
  // markup there selects it and shows its row. The side drawers lie over the
  // page, with a scrim.
  const sideOpen = () => openHosts().some((h) => h !== 'bottom');

  onMount(() => {
    applyTabletPreferences();
    // View > Show Links, as it was left (pdf/link-tap.js).
    import('../../../pdf/link-tap.js').then((m) => m.applyShowLinks(!!state.preferences?.showLinks)).catch(() => {});
    closeDrawers();
    // Start-up can still open a host (a restored panel): closed once ready.
    const ready = () => closeDrawers();
    window.addEventListener('ocudraw:ready', ready, { once: true });

    // Swipe a drawer toward its edge to close it. Touch events keep coming
    // while a list inside the drawer scrolls, so a swipe on a list works too.
    let swipe = null;
    const start = (e) => {
      if (e.touches.length !== 1) { swipe = null; return; }
      const host = hostOf(e.target);
      if (!host || !untrack(() => isHostOpen(workspaceLayout(), host))) { swipe = null; return; }
      const p = e.touches[0];
      swipe = { host, x: p.clientX, y: p.clientY, done: false };
    };
    const move = (e) => {
      if (!swipe || swipe.done || e.touches.length !== 1) return;
      const p = e.touches[0];
      if (swipeClosesDrawer(swipe.host, p.clientX - swipe.x, p.clientY - swipe.y)) {
        swipe.done = true;
        setHostCollapsed(swipe.host, true, { persist: false });
      }
    };
    const end = () => { swipe = null; };
    // Esc closes an open drawer before it reaches the tools.
    const key = (e) => {
      if (e.key !== 'Escape' || !untrack(anyOpen)) return;
      if (document.querySelector('.modal-overlay, .context-menu.visible, .ws-menu-layer')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeDrawers();
    };
    document.addEventListener('touchstart', start, { capture: true, passive: true });
    document.addEventListener('touchmove', move, { capture: true, passive: true });
    document.addEventListener('touchend', end, { capture: true, passive: true });
    document.addEventListener('touchcancel', end, { capture: true, passive: true });
    window.addEventListener('keydown', key, true);

    // Fit the page again when the page area changes size (rotation, the
    // strip moving sides, glove mode, a row appearing).
    let lastOrientation = orientationOf(window.innerWidth, window.innerHeight);
    let timer = 0;
    const refit = () => {
      timer = 0;
      const now = orientationOf(window.innerWidth, window.innerHeight);
      const rotated = now !== lastOrientation;
      lastOrientation = now;
      const doc = getActiveDocument();
      if (!doc?.pdfDoc) return;
      // A pinch under way is not at the fitted zoom yet (doc.scale changes
      // when the fingers lift): fitting now threw the page back mid-gesture.
      if (!rotated && pinchActief()) return;
      if (!shouldRefit({ rotated, scale: doc.scale, fittedScale: doc.fittedScale })) return;
      // The first resize also fires as the drawing replaces the start
      // screen. Its fitted sheet can still be painting. Do not supersede it
      // with an identical render or refit a tab that has since taken over.
      import('../../../pdf/renderer.js').then(async (m) => {
        if (getActiveDocument() !== doc) return;
        if (!rotated) {
          if (!(await m.fitIsOff()) || pinchActief() || getActiveDocument() !== doc) return;
          if (!shouldRefit({ rotated, scale: doc.scale, fittedScale: doc.fittedScale })) return;
        }
        await m.refitView();
      }).catch(() => {});
    };
    // The keyboard went away with nothing being typed: a sheet that opened
    // fitted while it was up (picked through the sheet index's search) was
    // fitted to the shortened area; it fits the whole area again. A fit made
    // before the keyboard came is still right and is left alone.
    const refitAfterKeyboard = () => {
      timer = 0;
      const doc = getActiveDocument();
      if (!doc?.pdfDoc || typingNow() || pinchActief()) return;
      if (!shouldRefit({ rotated: false, scale: doc.scale, fittedScale: doc.fittedScale })) return;
      import('../../../pdf/renderer.js')
        .then(async (m) => { if (await m.fitIsOff()) await m.refitView(); })
        .catch(() => {});
    };
    let size = '';
    let last = null;
    let keyboardShown = false;
    const typingNow = () => {
      const a = document.activeElement;
      return !!a && (a.isContentEditable || /^(INPUT|TEXTAREA)$/.test(a.tagName));
    };
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      const next = r ? `${Math.round(r.width)}x${Math.round(r.height)}` : '';
      if (!next || next === size) return;
      const first = !size;
      size = next;
      const prev = last;
      last = r;
      if (first) return;
      // Scroll bars coming or going (the page zoomed past the view) are not a
      // new page area: a side changes by a few pixels.
      const dw = Math.abs(r.width - prev.width), dh = Math.abs(r.height - prev.height);
      if (dw <= 20 && dh <= 20) return;
      // The on-screen keyboard coming (a text field or a text box being
      // edited) or going is not a new page area either: fitting the page
      // then zoomed it out under the text being typed, and the text box's
      // editor no longer sat on its box.
      // (The scroll bars may come or go with it: the width moves a little.)
      if (dw <= 20 && (typingNow() || keyboardShown)) {
        const gone = r.height > prev.height;
        keyboardShown = r.height < prev.height;
        if (gone && !typingNow()) { clearTimeout(timer); timer = setTimeout(refitAfterKeyboard, 250); }
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(refit, 250);
    });
    const container = document.getElementById('pdf-container');
    if (container) observer.observe(container);

    onCleanup(() => {
      window.removeEventListener('ocudraw:ready', ready);
      document.removeEventListener('touchstart', start, true);
      document.removeEventListener('touchmove', move, true);
      document.removeEventListener('touchend', end, true);
      document.removeEventListener('touchcancel', end, true);
      window.removeEventListener('keydown', key, true);
      observer.disconnect();
      clearTimeout(timer);
    });
  });

  // A tool picked in a side drawer (the Tool Chest): close the drawer.
  createEffect(on(() => state.currentTool, () => {
    for (const h of ['left', 'right']) {
      if (untrack(() => isHostOpen(workspaceLayout(), h))) setHostCollapsed(h, true, { persist: false });
    }
  }, { defer: true }));

  return (
    <>
      <Show when={sideOpen()}>
        <div class="tablet-scrim" role="presentation" aria-label={t('tablet.closePanels')}
          onClick={() => closeDrawers()} />
      </Show>
      <PenNotice />
      <GestureUndoNotice />
      <DrawingDoneBar />
      <SheetNamingBar />
      <SelectionBar />
      <TabletPropertiesControl />
      {/* The sheet index over the drawing (the bottom bar's sheet chip opens it). */}
      <TabletSheetIndex slot="over" />
    </>
  );
}
