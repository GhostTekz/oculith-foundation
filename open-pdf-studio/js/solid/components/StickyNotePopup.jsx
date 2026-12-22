import { For, Show, onMount, onCleanup, createSignal, createEffect, untrack } from 'solid-js';
import {
  getOpenPopups, closeStickyPopup, updatePopupText, updatePopupPosition, setTypingNote, clearTypingNote,
  commitPopupText, noteReadOnly,
} from '../stores/stickyNotePopupStore.js';
import { showAnnotationMenu } from '../stores/contextMenuStore.js';
import { storeShowProperties, updateAnnotProp } from '../stores/propertiesStore.js';
import { state, getActiveDocument } from '../../core/state.js';
import { annotationCanvas } from '../../ui/dom-elements.js';
import { redrawAnnotations, redrawContinuous } from '../../annotations/rendering.js';
import { cloneAnnotation } from '../../annotations/factory.js';
import { recordModify } from '../../core/undo-manager.js';
import { paginaNaarClient, clientNaarPagina } from '../../pdf/weergave-ruimte.js';
import { WEERGAVE_GEDRAAID } from '../../pdf/weergave-draaien.js';
import { trackPointerDrag } from '../pointer-drag.js';
import { isTabletLayout } from '../../core/tablet-layout.js';
import { raiseKeyboardFor, releaseKeyboard, lowerKeyboardIfIdle } from '../../mobile/soft-keyboard.js';
import { visibleBand, clampIntoBand } from '../../ui/text-entry.js';
import { useTranslation } from '../../i18n/useTranslation.js';

// On a tablet the note is a touch surface: 48 dp controls, Cancel and Done
// in its footer, kept on screen above the keyboard. No layer lies over the
// drawing while it is open: the note is not modal. A finger still pans and
// zooms the sheet under it (to read the tag the note is about), and the note
// follows its place on the sheet. A tap on the sheet, a pen or mouse press
// there, or a press on anything else outside the note ends the note being
// typed and keeps its text, as a tap away ends a text box; that tap does
// nothing else (no second note). Never smaller than this there:
const TABLET_MIN = { w: 320, h: 240 };

// Icon name to label mapping
const ICON_LABELS = {
  comment: 'Comment', note: 'Note', help: 'Help',
  insert: 'Insert Text', key: 'Key', newparagraph: 'New Paragraph',
  paragraph: 'Paragraph', check: 'Check', circle: 'Circle',
  cross: 'Cross', star: 'Star'
};

function lighten(hex, amount = 0.85) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgb(${Math.round(r + (255 - r) * amount)},${Math.round(g + (255 - g) * amount)},${Math.round(b + (255 - b) * amount)})`;
}

function darken(hex, amount = 0.15) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const f = 1 - amount;
  return `rgb(${Math.round(r * f)},${Math.round(g * f)},${Math.round(b * f)})`;
}

// Canvas waartegen popup-posities gerekend worden. In de doorlopende
// weergave is het enkelpagina-#annotation-canvas 0×0 op de vensteroorsprong;
// dan moet het canvas van de PAGINA van de notitie gebruikt worden, anders
// verschijnt de popup linksboven in het venster en schrijft slepen verkeerde
// popupX/popupY terug.
function popupCanvas(a) {
  const doc = getActiveDocument();
  if (doc?.viewMode === 'continuous' && a?.page != null) {
    const c = document.querySelector(`.page-wrapper[data-page="${a.page}"] .canvas-container-cont`);
    if (c) return c;
  }
  return annotationCanvas || document.getElementById('annotation-canvas');
}

function StickyNotePopup(props) {
  let headerRef;
  let textareaRef;
  let popupRef;
  const [dragging, setDragging] = createSignal(false);
  const [dragOffset, setDragOffset] = createSignal({ x: 0, y: 0 });
  const [localPos, setLocalPos] = createSignal({ x: 0, y: 0 });
  const tablet = isTabletLayout();
  const { t } = useTranslation('common');
  const initW = Math.max(props.entry.annotation?.popupWidth || 230, tablet ? TABLET_MIN.w : 0);
  const initH = Math.max(props.entry.annotation?.popupHeight || 150, tablet ? TABLET_MIN.h : 0);
  const [size, setSize] = createSignal({ w: initW, h: initH });
  const [hovered, setHovered] = createSignal(false);
  const [focused, setFocused] = createSignal(true); // starts focused on mount
  const ann = () => props.entry.annotation;
  const locked = () => !!ann()?.locked || noteReadOnly(ann());
  const isActive = () => hovered() || focused() || dragging();

  // Where the note is shown. Its own place on the sheet, moved the
  // least that keeps all of it between the bars at the top and the keyboard
  // (the window gets shorter when the keyboard comes up). The place stored
  // with the note does not change.
  const [windowTick, setWindowTick] = createSignal(0);
  const shownPos = () => {
    const p = localPos();
    if (dragging()) return p;
    windowTick();
    const top = document.getElementById('pdf-container')?.getBoundingClientRect().top || 0;
    return clampIntoBand(p, size(), visibleBand(window, { top, margin: 8 }), window.innerWidth);
  };
  {
    const onWindow = () => setWindowTick((n) => n + 1);
    window.addEventListener('resize', onWindow);
    window.visualViewport?.addEventListener('resize', onWindow);
    onCleanup(() => {
      window.removeEventListener('resize', onWindow);
      window.visualViewport?.removeEventListener('resize', onWindow);
    });
  }

  // Weergave draaien (#200): de notitie staat daarna ergens anders op het
  // scherm. De popup gaat mee zodra het beeld in de nieuwe stand staat, en
  // beweegt daarna nog mee tot het beeld stilstaat: in de doorlopende
  // weergave verschuift de pagina nog even, bv. als de formulierbalk boven de
  // pagina's na het opnieuw opbouwen terugkomt.
  const [weergaveTik, setWeergaveTik] = createSignal(0);
  let volgen = true;
  const naWeergaveGedraaid = () => {
    setWeergaveTik((n) => n + 1);
    let stil = 0;
    let frames = 0;
    let vorige = '';
    const volg = () => {
      if (!volgen || dragging()) return;
      setWeergaveTik((n) => n + 1);
      const p = localPos();
      const nu = `${Math.round(p.x)},${Math.round(p.y)}`;
      stil = nu === vorige ? stil + 1 : 0;
      vorige = nu;
      if (stil < 45 && ++frames < 240) requestAnimationFrame(volg);
    };
    requestAnimationFrame(volg);
  };
  window.addEventListener(WEERGAVE_GEDRAAID, naWeergaveGedraaid);
  onCleanup(() => {
    volgen = false;
    window.removeEventListener(WEERGAVE_GEDRAAID, naWeergaveGedraaid);
  });

  // Set when the note's place on screen was computed anew (the effect below).
  let rebase = false;

  // Calculate initial position
  createEffect(() => {
    weergaveTik();
    const a = ann();
    if (!a) return;
    const canvas = popupCanvas(a);
    if (!canvas) return;
    const canvasRect = canvas.getBoundingClientRect();
    const scale = state.documents?.[state.activeDocumentIndex]?.scale || 1.5;

    const px = a.popupX !== undefined ? a.popupX : a.x + 30;
    const py = a.popupY !== undefined ? a.popupY : a.y;

    // Centrale omrekening: neemt de verschuiving van de viewport en een
    // gedraaide weergave (#200) mee. De stand van het beeld zelf niet volgen
    // (untrack): midden in het draaien klopt die nog niet; weergaveTik komt
    // als het beeld klaar is.
    const pagina = a.page ?? getActiveDocument()?.currentPage ?? 1;
    const opScherm = untrack(() => paginaNaarClient(pagina, px, py));
    rebase = true;
    if (opScherm) {
      setLocalPos(opScherm);
      return;
    }
    // De pagina staat (nog) niet in de doorlopende weergave, bv. tijdens het
    // opnieuw opbouwen: de popup laten staan in plaats van naar de
    // vensteroorsprong te springen.
    if (untrack(() => getActiveDocument()?.viewMode) === 'continuous') return;
    setLocalPos({
      x: canvasRect.left + px * scale,
      y: canvasRect.top + py * scale
    });
  });

  // Tablet: the drawing pans and zooms under the open note, so the note
  // follows its place on the sheet (and stays on screen: shownPos). It moves
  // by as much as its place moved, which keeps where a resize from its left
  // or top edge put it; the place stored with the note does not change.
  if (tablet) {
    let last = null;
    let frame = requestAnimationFrame(function follow() {
      frame = requestAnimationFrame(follow);
      const a = ann();
      const at = a ? paginaNaarClient(a.page ?? getActiveDocument()?.currentPage ?? 1,
        a.popupX !== undefined ? a.popupX : a.x + 30, a.popupY !== undefined ? a.popupY : a.y) : null;
      // While the note itself is dragged its place moves with it; a view that
      // was turned sets the place anew (the effect above).
      if (!at || dragging() || rebase) { last = at; rebase = false; return; }
      if (last && (Math.abs(at.x - last.x) >= 0.5 || Math.abs(at.y - last.y) >= 0.5)) {
        const dx = at.x - last.x;
        const dy = at.y - last.y;
        setLocalPos((p) => ({ x: p.x + dx, y: p.y + dy }));
      }
      last = at;
    });
    onCleanup(() => cancelAnimationFrame(frame));
  }

  // Sync active state to annotation for canvas leader rendering
  createEffect(() => {
    const active = isActive();
    const a = ann();
    if (a) {
      a._popupFocused = active;
      if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
      else redrawAnnotations(true);
    }
  });

  const handleOutsideClick = (e) => {
    if (popupRef && !popupRef.contains(e.target)) {
      setFocused(false);
      if (textareaRef) textareaRef.blur();
    }
  };

  onMount(() => {
    if (textareaRef) {
      textareaRef.focus();
      // A tablet: the focus brings the keyboard, as in any Android text
      // field (a note opened again had the caret but no keyboard).
      if (tablet) void raiseKeyboardFor(textareaRef);
    }
    // A press outside the note takes the focus from it. Not the press that
    // opened it: a finger tap is followed by mouse events of its own, and
    // their mousedown lands outside the note that the tap just opened, which
    // took the focus (and on a tablet the keyboard's field) away again at
    // once. So presses count from the first new one after the note opened.
    document.addEventListener('pointerdown', armOutsideClick, true);
  });

  let outsideArmed = false;
  const armOutsideClick = () => {
    if (outsideArmed) return;
    outsideArmed = true;
    document.removeEventListener('pointerdown', armOutsideClick, true);
    document.addEventListener('mousedown', handleOutsideClick);
  };

  onCleanup(() => {
    document.removeEventListener('pointerdown', armOutsideClick, true);
    document.removeEventListener('mousedown', handleOutsideClick);
    const a = ann();
    if (a) a._popupFocused = false;
  });

  const handlePointerDown = (e) => {
    if (e.button !== 0 || locked()) return;
    const before = cloneAnnotation(ann());
    // Drag from where the note is shown (a tablet may have moved it on screen).
    setLocalPos(shownPos());
    setDragging(true);
    const pos = localPos();
    setDragOffset({ x: e.clientX - pos.x, y: e.clientY - pos.y });

    const handleMouseMove = (e) => {
      if (!dragging()) return;
      const newPos = {
        x: e.clientX - dragOffset().x,
        y: e.clientY - dragOffset().y
      };
      setLocalPos(newPos);

      // Update annotation position live so leader line follows during drag
      const canvas = popupCanvas(ann());
      if (canvas) {
        const canvasRect = canvas.getBoundingClientRect();
        const scale = state.documents?.[state.activeDocumentIndex]?.scale || 1.5;
        // Terug naar de paginaruimte, ook bij een gedraaide weergave (#200).
        const opPagina = clientNaarPagina(ann().page ?? getActiveDocument()?.currentPage ?? 1, newPos.x, newPos.y)
          || { x: (newPos.x - canvasRect.left) / scale, y: (newPos.y - canvasRect.top) / scale };
        updatePopupPosition(ann().id, opPagina.x, opPagina.y);
        if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
        else redrawAnnotations(true);
      }
    };

    const handleMouseUp = () => {
      setDragging(false);
      const a = ann();
      if (a && (a.popupX !== before.popupX || a.popupY !== before.popupY)) {
        a.modifiedAt = new Date().toISOString();
        recordModify(a.id, before, a);
      }

      // Final redraw (non-lightweight)
      if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
      else redrawAnnotations();
    };

    trackPointerDrag(e, { onMove: handleMouseMove, onEnd: handleMouseUp, preventMouseDown: true });
  };

  // Resize from any edge or corner. On a tablet (where a finger reaches the
  // edges, styles/text-entry.css) never smaller than the note opens there:
  // its footer's buttons need the width.
  const minW = tablet ? TABLET_MIN.w : 160;
  const minH = tablet ? TABLET_MIN.h : 100;
  const handleEdgeResize = (edge, e) => {
    if (e.button !== 0 || locked()) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const startSize = size();
    const startPos = shownPos();
    const before = cloneAnnotation(ann());
    let resized = false;

    const handleMouseMove = (e) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      let newW = startSize.w, newH = startSize.h;
      let newX = startPos.x, newY = startPos.y;

      if (edge.includes('r')) newW = Math.max(minW, startSize.w + dx);
      if (edge.includes('b')) newH = Math.max(minH, startSize.h + dy);
      if (edge.includes('l')) {
        newW = Math.max(minW, startSize.w - dx);
        if (newW > minW) newX = startPos.x + dx;
      }
      if (edge.includes('t')) {
        newH = Math.max(minH, startSize.h - dy);
        if (newH > minH) newY = startPos.y + dy;
      }

      setSize({ w: newW, h: newH });
      setLocalPos({ x: newX, y: newY });
      resized = newW !== startSize.w || newH !== startSize.h ||
        newX !== startPos.x || newY !== startPos.y;
    };

    const handleMouseUp = () => {
      // Save dimensions to annotation for next open
      const s = size();
      const a = ann();
      if (a && resized) {
        a.popupWidth = s.w;
        a.popupHeight = s.h;
        a.modifiedAt = new Date().toISOString();
        recordModify(a.id, before, a);
      }
    };

    trackPointerDrag(e, { onMove: handleMouseMove, onEnd: handleMouseUp, preventMouseDown: true });
  };
  // The mousedown after an edge's pointerdown stays with the edge, as before.
  const keepEdgeMouseDown = (e) => { if (e.button === 0) e.stopPropagation(); };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      handleClose();
    }
    // Prevent keyboard shortcuts while typing
    e.stopPropagation();
  };

  const handleInput = (e) => {
    updatePopupText(ann().id, e.target.value);
  };

  // `next`: what was pressed to end the note, when that is known. On a
  // tablet the note's field gives up the keyboard as it closes, unless
  // `next` takes typing (mobile/soft-keyboard.js).
  const handleClose = (next = null) => {
    if (tablet) releaseKeyboard(textareaRef, next?.nodeType === 1 ? next : null);
    closeStickyPopup(ann().id);
    // The field may have lost the focus before (the note's menu, a button):
    // once the focus settles, the keyboard goes down if nothing takes typing.
    if (tablet) void lowerKeyboardIfIdle();
    if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
    else redrawAnnotations();
  };

  const handleReply = async () => {
    const doc = getActiveDocument();
    const id = ann()?.id;
    if (!doc || !id || locked()) return;
    handleClose();
    const { switchLeftPanelTab } = await import('../../ui/panels/left-panel.js');
    const { startMarkupReply } = await import('../../ui/panels/annotations-list.js');
    if (getActiveDocument() !== doc) return;
    switchLeftPanelTab('annotations');
    startMarkupReply(id);
  };

  // Cancel: the note gets back the text it had when it was opened.
  const handleCancel = () => {
    updatePopupText(ann().id, props.entry.textSnapshot ?? '');
    handleClose();
  };

  // Tablet: the note being typed (it has the focus) is known to the input
  // layer, which keeps the drawing live under it and ends the note on a tap
  // or a pen or mouse press on the drawing (js/input/pen-touch-input.js). A
  // press on anything else outside the note (a bar, a pane) ends it here,
  // and still reaches what was pressed. The note's own Options menu is not
  // outside it.
  if (tablet) {
    const noteId = props.entry.annotationId;
    createEffect(() => {
      if (focused()) setTypingNote(noteId, handleClose);
      else clearTypingNote(noteId);
    });
    const onOutsidePress = (e) => {
      if (!focused() || !popupRef || popupRef.contains(e.target)) return;
      if (e.target?.closest?.('.context-menu')) return;
      handleClose(e.target);
    };
    document.addEventListener('pointerdown', onOutsidePress, true);
    onCleanup(() => {
      document.removeEventListener('pointerdown', onOutsidePress, true);
      clearTypingNote(noteId);
    });
  }

  const accentColor = () => ann()?.color || ann()?.fillColor || '#FFFF00';
  const bgColor = () => lighten(accentColor(), 0.85);
  const headerBg = () => accentColor();
  const borderColor = () => darken(accentColor(), 0.3);

  const iconLabel = () => ICON_LABELS[(ann()?.icon || 'comment').toLowerCase()] || 'Note';

  const formatDate = (isoStr) => {
    if (!isoStr) return '';
    try {
      const d = new Date(isoStr);
      const day = String(d.getDate()).padStart(2, '0');
      const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      const mon = months[d.getMonth()];
      const yr = String(d.getFullYear()).slice(-2);
      const h = String(d.getHours()).padStart(2, '0');
      const m = String(d.getMinutes()).padStart(2, '0');
      const s = String(d.getSeconds()).padStart(2, '0');
      return `${day}-${mon}-${yr}, ${h}:${m}:${s}`;
    } catch {
      return '';
    }
  };

  // The note is being typed while the focus is inside it (onFocusOut): a
  // button tapped in it keeps the focus (data-keep-tap-focus,
  // input/touch-focus.js), so the lock button does not end the typing.
  return (
    <>
    <div
      ref={popupRef}
      class="sticky-popup"
      data-keep-tap-focus=""
      style={{
        left: `${shownPos().x}px`,
        top: `${shownPos().y}px`,
        width: `${size().w}px`,
        height: `${size().h}px`,
        'border-color': borderColor(),
        background: headerBg(),
        opacity: isActive() ? 1 : 0.75
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        const a = ann();
        if (a) {
          const _d = getActiveDocument();
          if (_d) { _d.selectedAnnotations = [a]; _d.selectedAnnotation = a; }
          storeShowProperties(a);
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocusIn={() => setFocused(true)}
      onFocusOut={() => setFocused(false)}
    >
      <div
        class="sticky-popup-header"
        ref={headerRef}
        style={{ background: headerBg(), 'border-color': borderColor() }}
        onPointerDown={handlePointerDown}
      >
        <div class="sticky-popup-title-row">
          <span class="sticky-popup-label">
            <b>{iconLabel()}</b> - [{ann()?.author || 'User'}]
          </span>
          <span class="sticky-popup-date">
            {formatDate(ann()?.modifiedAt || ann()?.createdAt)}
          </span>
        </div>
        <button class="sticky-popup-close" aria-label={t('close')} onClick={() => handleClose()}>&times;</button>
      </div>
      <textarea
        ref={textareaRef}
        class="sticky-popup-textarea"
        readOnly={locked()}
        dir="auto"
        style={{ background: bgColor() }}
        value={ann()?.text || ''}
        onInput={handleInput}
        // Desktop notes may stay open while the user moves to Save or Undo.
        // A tablet explicitly commits or cancels when the popup closes.
        onBlur={() => { if (!tablet) commitPopupText(props.entry); }}
        onKeyDown={handleKeyDown}
      />
      <div class="sticky-popup-footer" style={{ background: headerBg(), 'border-color': borderColor() }}>
        <div class="sticky-popup-footer-left">
          <button
            class="sticky-popup-menu-btn"
            title="Options"
            onClick={(e) => {
              e.stopPropagation();
              const rect = e.currentTarget.getBoundingClientRect();
              const _d2 = getActiveDocument();
              if (_d2) { _d2.selectedAnnotations = [ann()]; _d2.selectedAnnotation = ann(); }
              showAnnotationMenu(rect.left, rect.top - 4, ann());
            }}
          >&#8230;</button>
          <button
            class="sticky-popup-lock-btn"
            disabled={noteReadOnly(ann())}
            title={locked() ? 'Locked' : 'Unlocked'}
            onClick={(e) => {
              e.stopPropagation();
              const a = ann();
              if (!a) return;
              commitPopupText(props.entry);
              const newVal = !a.locked;
              // Update via properties store for undo support + panel sync
              const _d3 = getActiveDocument();
              if (_d3) { _d3.selectedAnnotations = [a]; _d3.selectedAnnotation = a; }
              storeShowProperties(a);
              updateAnnotProp('locked', newVal);
            }}
          >{locked() ? '\u{1F512}' : '\u{1F513}'}</button>
        </div>
        <Show when={tablet} fallback={<button type="button" class="sticky-popup-reply-btn" style={{ 'border-color': borderColor() }}
            disabled={locked()} onClick={handleReply}>{t('properties:markupsList.reply')}</button>}>
          <div class="sticky-popup-actions">
            <button type="button" class="sticky-popup-cancel" data-note="cancel" onClick={handleCancel}>{t('cancel')}</button>
            <button type="button" class="sticky-popup-done" data-note="done" onClick={() => handleClose()}>{t('textEntry.done')}</button>
          </div>
        </Show>
      </div>
      {/* Edge resize handles */}
      <div class="sticky-popup-edge edge-t" onPointerDown={(e) => handleEdgeResize('t', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-b" onPointerDown={(e) => handleEdgeResize('b', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-l" onPointerDown={(e) => handleEdgeResize('l', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-r" onPointerDown={(e) => handleEdgeResize('r', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-tl" onPointerDown={(e) => handleEdgeResize('tl', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-tr" onPointerDown={(e) => handleEdgeResize('tr', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-bl" onPointerDown={(e) => handleEdgeResize('bl', e)} onMouseDown={keepEdgeMouseDown} />
      <div class="sticky-popup-edge edge-br" onPointerDown={(e) => handleEdgeResize('br', e)} onMouseDown={keepEdgeMouseDown} />
    </div>
    </>
  );
}

export default function StickyNotePopupHost() {
  return (
    <For each={getOpenPopups()}>
      {(entry) => <StickyNotePopup entry={entry} />}
    </For>
  );
}
