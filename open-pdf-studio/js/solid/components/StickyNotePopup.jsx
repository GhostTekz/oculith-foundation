import { For, Show, onMount, onCleanup, createSignal, createEffect, untrack } from 'solid-js';
import { getOpenPopups, closeStickyPopup, updatePopupText, updatePopupPosition } from '../stores/stickyNotePopupStore.js';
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
import { raiseKeyboardFor } from '../../mobile/soft-keyboard.js';
import { visibleBand, clampIntoBand } from '../../ui/text-entry.js';
import { useTranslation } from '../../i18n/useTranslation.js';

// On a tablet the note is a touch surface: 48 dp controls, Cancel and Done
// in its footer, kept on screen above the keyboard, and closed by a tap
// outside it (the text is kept). Never smaller than this there:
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
  const [locked, setLocked] = createSignal(props.entry.annotation?.locked || false);

  const ann = () => props.entry.annotation;
  const isActive = () => hovered() || focused() || dragging();

  // Tablet: where the note is shown. Its own place on the sheet, moved the
  // least that keeps all of it between the bars at the top and the keyboard
  // (the window gets shorter when the keyboard comes up). The place stored
  // with the note does not change.
  const [windowTick, setWindowTick] = createSignal(0);
  const shownPos = () => {
    const p = localPos();
    if (!tablet || dragging()) return p;
    windowTick();
    const top = document.getElementById('pdf-container')?.getBoundingClientRect().top || 0;
    return clampIntoBand(p, size(), visibleBand(window, { top, margin: 8 }), window.innerWidth);
  };
  if (tablet) {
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
    if (e.button !== 0) return;
    const before = cloneAnnotation(ann());
    // Drag from where the note is shown (a tablet may have moved it on screen).
    if (tablet) setLocalPos(shownPos());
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

  // Resize from any edge or corner
  const handleEdgeResize = (edge, e) => {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    const startSize = size();
    const startPos = localPos();
    const before = cloneAnnotation(ann());
    let resized = false;

    const handleMouseMove = (e) => {
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      let newW = startSize.w, newH = startSize.h;
      let newX = startPos.x, newY = startPos.y;

      if (edge.includes('r')) newW = Math.max(160, startSize.w + dx);
      if (edge.includes('b')) newH = Math.max(100, startSize.h + dy);
      if (edge.includes('l')) {
        newW = Math.max(160, startSize.w - dx);
        if (newW > 160) newX = startPos.x + dx;
      }
      if (edge.includes('t')) {
        newH = Math.max(100, startSize.h - dy);
        if (newH > 100) newY = startPos.y + dy;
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
      closeStickyPopup(ann().id);
    }
    // Prevent keyboard shortcuts while typing
    e.stopPropagation();
  };

  const handleInput = (e) => {
    updatePopupText(ann().id, e.target.value);
  };

  const handleClose = () => {
    closeStickyPopup(ann().id);
    if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
    else redrawAnnotations();
  };

  // Cancel: the note gets back the text it had when it was opened.
  const handleCancel = () => {
    updatePopupText(ann().id, props.entry.textSnapshot ?? '');
    handleClose();
  };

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

  return (
    <>
    {/* Tablet: a tap outside the note being typed closes it (the text is
        kept) and does not also land on the sheet. */}
    <Show when={tablet && focused()}>
      <div class="sticky-popup-scrim" onPointerDown={(e) => { e.preventDefault(); handleClose(); }} />
    </Show>
    <div
      ref={popupRef}
      class="sticky-popup"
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
        <button class="sticky-popup-close" aria-label={t('close')} onClick={handleClose}>&times;</button>
      </div>
      <textarea
        ref={textareaRef}
        class="sticky-popup-textarea"
        dir="auto"
        style={{ background: bgColor() }}
        value={ann()?.text || ''}
        onInput={handleInput}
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
            title={locked() ? 'Locked' : 'Unlocked'}
            onClick={(e) => {
              e.stopPropagation();
              const a = ann();
              if (!a) return;
              const newVal = !a.locked;
              // Update via properties store for undo support + panel sync
              const _d3 = getActiveDocument();
              if (_d3) { _d3.selectedAnnotations = [a]; _d3.selectedAnnotation = a; }
              storeShowProperties(a);
              updateAnnotProp('locked', newVal);
              setLocked(newVal);
            }}
          >{locked() ? '\u{1F512}' : '\u{1F513}'}</button>
        </div>
        <Show when={tablet} fallback={<button class="sticky-popup-reply-btn" style={{ 'border-color': borderColor() }}>Reply</button>}>
          <div class="sticky-popup-actions">
            <button type="button" class="sticky-popup-cancel" data-note="cancel" onClick={handleCancel}>{t('cancel')}</button>
            <button type="button" class="sticky-popup-done" data-note="done" onClick={handleClose}>{t('textEntry.done')}</button>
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
