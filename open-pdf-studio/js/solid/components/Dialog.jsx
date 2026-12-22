import { onMount, onCleanup } from 'solid-js';
import { nudgeOntoDevicePixels, snapDevice } from '../snap-device.js';
import { fitTabletDialog } from './tablet-dialog-viewport.js';
import { isTopmostDialog } from './dialog-stack.js';
import { trackPointerDrag } from '../pointer-drag.js';
import { orderFooter, primaryLast } from './dialog-footer.js';
import { isMobile } from '../../core/platform.js';
import { takesKeyboard, lowerKeyboardIfIdle } from '../../mobile/soft-keyboard.js';
import { numberInputMode } from '../../ui/text-entry.js';
import i18next from '../../i18n/config.js';
import { useTranslation } from '../../i18n/useTranslation.js';

// The safe button's label in the current language (and in English, for
// dialogs that do not translate theirs).
const dismissLabels = () => [i18next.t('common:cancel'), i18next.t('common:close'), 'Cancel', 'Close'];

/** How long a modal shows its bump after a press outside it (ms). */
export const BUMP_MS = 500;

// Track when the window last gained focus (shared across all Dialog instances)
let lastFocusTime = 0;
function onWindowFocus() { lastFocusTime = Date.now(); }
window.addEventListener('focus', onWindowFocus);

export default function Dialog(props) {
  const { t: tCommon } = useTranslation('common');
  let overlayRef;
  let dialogRef;
  let bodyRef;
  let footerRef;
  let footerObserver;
  let sizeObserver;
  let returnFocus;
  let pinned = false;
  let dragOffsetX = 0;
  let dragOffsetY = 0;

  let stopDrag = null;

  function onHeaderPointerDown(e) {
    if (e.target.closest('.modal-close-btn')) return;
    const rect = dialogRef.getBoundingClientRect();
    dragOffsetX = e.clientX - rect.left;
    dragOffsetY = e.clientY - rect.top;
    stopDrag?.();
    stopDrag = trackPointerDrag(e, { onMove: onPointerMove, onEnd: () => { stopDrag = null; }, preventMouseDown: true });
  }

  function onPointerMove(e) {
    const overlayRect = overlayRef.getBoundingClientRect();
    let newX = e.clientX - overlayRect.left - dragOffsetX;
    let newY = e.clientY - overlayRect.top - dragOffsetY;
    const dialogRect = dialogRef.getBoundingClientRect();
    newX = Math.max(0, Math.min(newX, overlayRect.width - dialogRect.width));
    newY = Math.max(0, Math.min(newY, overlayRect.height - dialogRect.height));
    pinned = true;
    dialogRef.style.left = snapDevice(newX) + 'px';
    dialogRef.style.top = snapDevice(newY) + 'px';
    dialogRef.style.right = 'auto';
    dialogRef.style.bottom = 'auto';
    dialogRef.style.transform = 'none';
    dialogRef.style.position = 'absolute';
  }

  // Keep the dialog inside the window. Runs after mount (dialog may be larger
  // than a small window — CSS centering would push the title bar off-screen)
  // and on window resize (a dragged dialog keeps absolute coords). Top-left
  // wins the clamp so the draggable title bar always stays reachable.
  // Keep the title bar on screen, and land the window on a device pixel.
  // A flex-centered window stays centered across resizes. One that was
  // dragged, or that does not fit, stays pinned.
  function placeOnDevicePixels() {
    if (!dialogRef || !overlayRef) return;
    if (isMobile()) fitTabletDialog(overlayRef);
    if (!pinned) {
      dialogRef.style.position = '';
      dialogRef.style.left = '';
      dialogRef.style.top = '';
      dialogRef.style.transform = 'none';
    }
    const overlayRect = overlayRef.getBoundingClientRect();
    const dialogRect = dialogRef.getBoundingClientRect();
    const curX = dialogRect.left - overlayRect.left;
    const curY = dialogRect.top - overlayRect.top;
    const maxX = Math.max(0, overlayRect.width - dialogRect.width);
    const maxY = Math.max(0, overlayRect.height - dialogRect.height);
    const clampedX = Math.min(Math.max(0, curX), maxX);
    const clampedY = Math.min(Math.max(0, curY), maxY);
    const offscreen = Math.abs(clampedX - curX) >= 0.5 || Math.abs(clampedY - curY) >= 0.5;
    if (pinned || offscreen) {
      pinned = true;
      dialogRef.style.position = 'absolute';
      dialogRef.style.left = snapDevice(clampedX) + 'px';
      dialogRef.style.top = snapDevice(clampedY) + 'px';
      dialogRef.style.right = 'auto';
      dialogRef.style.bottom = 'auto';
      dialogRef.style.transform = 'none';
      return;
    }
    nudgeOntoDevicePixels(dialogRef);
  }

  function onKeyDown(e) {
    // Only the topmost of stacked dialogs closes; the others and the
    // document-wide handlers after it do not see this Escape.
    if (e.key === 'Escape' && isTopmostDialog(dialogRef, document)) {
      e.stopImmediatePropagation();
      props.onClose?.();
    }
  }

  function keepTabInside(e) {
    if (e.key !== 'Tab') return;
    const controls = [...dialogRef.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])')]
      .filter(element => element.getClientRects().length > 0);
    if (!controls.length) {
      e.preventDefault();
      dialogRef.focus();
      return;
    }
    const first = controls[0];
    const last = controls.at(-1);
    if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (document.activeElement === last || document.activeElement === dialogRef)) {
      e.preventDefault();
      first.focus();
    }
  }

  // The footer's order for this platform (dialog-footer.js).
  const order = () => orderFooter(footerRef, dismissLabels(), { mac: primaryLast({ mobile: isMobile() }) }, { pair: isMobile() });

  // Touch devices. A number field asks for the number pad that fits it.
  function onFocusIn(e) {
    const field = e.target;
    if (field?.matches?.('input[type="number"]:not([inputmode])')) {
      field.setAttribute('inputmode', numberInputMode({ step: field.getAttribute('step'), min: field.getAttribute('min') }));
    }
  }
  // The on-screen keyboard makes the window shorter: the field being typed
  // in stays in view inside the dialog (its body scrolls).
  let revealFrame = 0;
  function revealFocusedField() {
    cancelAnimationFrame(revealFrame);
    revealFrame = requestAnimationFrame(() => {
      const field = document.activeElement;
      if (!field || !bodyRef?.contains(field) || !field.matches('input, textarea, select, [contenteditable="true"]')) return;
      const box = field.getBoundingClientRect();
      const body = bodyRef.getBoundingClientRect();
      if (box.top < body.top || box.bottom > body.bottom) field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }

  // The bump's ring and header tint (dialogs.css .bump) stay this long, on
  // a timer: no animation, so it shows the same with reduced motion (where
  // the duration tokens are 0 ms).
  let bumpTimer = 0;
  function triggerBump() {
    if (!dialogRef) return;
    dialogRef.classList.add('bump');
    clearTimeout(bumpTimer);
    bumpTimer = setTimeout(() => dialogRef?.classList.remove('bump'), BUMP_MS);
    // A tablet ticks (it has no alert sound); the desktop plays the system
    // alert sound through the Rust backend.
    if (isMobile()) {
      import('../../mobile/field-bridge.js').then((m) => m.haptic()).catch(() => {});
    } else if (window.__TAURI__?.core?.invoke) {
      window.__TAURI__.core.invoke('play_alert_sound').catch(() => {});
    }
  }

  function onOverlayMouseDown(e) {
    // If the window just gained focus from this click, only activate — don't interact
    if (Date.now() - lastFocusTime < 300) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Only trigger bump if click is directly on the overlay (not the dialog)
    if (e.target === overlayRef) {
      e.preventDefault();
      e.stopPropagation();
      triggerBump();
    }
  }

  function onOverlayDblClick(e) {
    // Block double-click on overlay from reaching the window behind
    if (e.target === overlayRef) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  onMount(() => {
    // Keep focus inside newly opened modals even when the action that opened
    // them came from a menu that has just been removed from view.
    const opener = document.activeElement;
    if (opener?.focus && opener !== document.body && !dialogRef.contains(opener)) {
      returnFocus = opener;
    }
    // A text field outside the dialog gives up the focus first, so its
    // keyboard goes down with it (a field that is removed or passed over with
    // the focus leaves the Android keyboard up over the dialog, and the next
    // Back only lowers it). A field inside the dialog keeps it.
    const outsideField = isMobile() && takesKeyboard(opener) && !dialogRef.contains(opener);
    if (outsideField) opener.blur();
    if (!dialogRef.contains(document.activeElement)) dialogRef.focus();
    // That field's keyboard goes down unless the dialog's own field takes it.
    if (outsideField) void lowerKeyboardIfIdle();
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', placeOnDevicePixels);
    if (isMobile()) {
      dialogRef.addEventListener('focusin', onFocusIn);
      dialogRef.addEventListener('focusin', revealFocusedField);
      window.addEventListener('resize', revealFocusedField);
      window.visualViewport?.addEventListener('resize', placeOnDevicePixels);
      window.visualViewport?.addEventListener('scroll', placeOnDevicePixels);
      window.visualViewport?.addEventListener('resize', revealFocusedField);
    }
    // Place after first layout (content height is only known then), before paint.
    requestAnimationFrame(placeOnDevicePixels);
    // Taller than the cap (85 % of the window): the body scrolls inside.
    const capIfTall = () => {
      if (bodyRef && bodyRef.scrollHeight > bodyRef.clientHeight + 1) dialogRef.classList.add('modal-capped');
    };
    sizeObserver = new ResizeObserver(capIfTall);
    sizeObserver.observe(dialogRef);
    if (bodyRef) sizeObserver.observe(bodyRef);
    // One button order in every footer; again when the footer's buttons change.
    if (footerRef) {
      order();
      footerObserver = new MutationObserver(order);
      footerObserver.observe(footerRef, { childList: true, subtree: true, characterData: true });
    }
  });

  onCleanup(() => {
    const hadFocus = dialogRef?.contains(document.activeElement);
    stopDrag?.();
    clearTimeout(bumpTimer);
    footerObserver?.disconnect();
    sizeObserver?.disconnect();
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', placeOnDevicePixels);
    cancelAnimationFrame(revealFrame);
    window.removeEventListener('resize', revealFocusedField);
    window.visualViewport?.removeEventListener('resize', placeOnDevicePixels);
    window.visualViewport?.removeEventListener('scroll', placeOnDevicePixels);
    window.visualViewport?.removeEventListener('resize', revealFocusedField);
    // Solid removes the dialog after cleanup. Restore the opener only if focus
    // fell back to the document; a newly opened modal or an explicit focus
    // change takes precedence. Menus that were removed cannot receive focus.
    if (hadFocus && returnFocus) queueMicrotask(() => {
      const current = document.activeElement;
      const otherModal = [...document.querySelectorAll('.modal-overlay [role="dialog"]')]
        .some(modal => modal !== dialogRef && modal.getClientRects().length > 0 && !modal.contains(returnFocus));
      if (returnFocus.isConnected && returnFocus.getClientRects().length > 0 &&
          !otherModal &&
          (!current?.isConnected || current === document.body || current === document.documentElement)) {
        returnFocus.focus();
      }
    });
  });

  return (
    <div
      ref={overlayRef}
      class={`modal-overlay ${props.overlayClass || ''}`}
      style="display:flex"
      onMouseDown={onOverlayMouseDown}
      onDblClick={onOverlayDblClick}
    >
      <div
        ref={dialogRef}
        class={`modal-dialog ${props.dialogClass || ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={props.title}
        tabIndex={-1}
        onKeyDown={keepTabInside}
      >
        <div
          class={`modal-header ${props.headerClass || ''}`}
          onPointerDown={onHeaderPointerDown}
        >
          <h2>{props.title}</h2>
          <button type="button" class="modal-close-btn" aria-label={tCommon('close')} onClick={() => props.onClose?.()}>
            <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10"><line x1="0" y1="0" x2="10" y2="10" stroke="currentColor" stroke-width="1.2"/><line x1="10" y1="0" x2="0" y2="10" stroke="currentColor" stroke-width="1.2"/></svg>
          </button>
        </div>
        <div ref={bodyRef} class={`modal-body ${props.bodyClass || ''}`}>
          {props.children}
        </div>
        {props.footer && (
          <div ref={footerRef} class={`modal-footer ${props.footerClass || ''}`}>
            {props.footer}
          </div>
        )}
      </div>
    </div>
  );
}
