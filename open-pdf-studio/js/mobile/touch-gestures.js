import { setZoom, fitWidth, fitPage, goToPage } from '../pdf/renderer.js';
import { state, getActiveDocument } from '../core/state.js';
import { NAVIGATION_TOOLS } from '../input/pointer-policy.js';

// With a markup tool in use a finger draws, selects or places (pointer-
// policy.js): a quick horizontal stroke is not a page swipe and two taps
// are not a zoom.
const navigating = () => !state.currentTool || NAVIGATION_TOOLS.includes(state.currentTool);

/**
 * Initialize pinch-to-zoom on a container element.
 * Tracks two-finger touch events and applies zoom changes.
 */
export function initPinchZoom(container) {
  let initialDistance = 0;
  let initialScale = 1;
  let isPinching = false;

  function getDistance(touches) {
    const dx = touches[0].clientX - touches[1].clientX;
    const dy = touches[0].clientY - touches[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  // Get the scrollable PDF container
  function getScrollContainer() {
    return container.querySelector('#pdf-container') || container;
  }

  container.addEventListener('touchstart', (e) => {
    if (e.touches.length === 2) {
      isPinching = true;
      initialDistance = getDistance(e.touches);
      const doc = getActiveDocument();
      initialScale = doc?.scale || 1.5;
    }
  }, { passive: true });

  container.addEventListener('touchmove', (e) => {
    if (!isPinching || e.touches.length !== 2) return;

    const currentDistance = getDistance(e.touches);
    const ratio = currentDistance / initialDistance;
    let newScale = initialScale * ratio;

    // Clamp between 0.25 and 5.0
    newScale = Math.max(0.25, Math.min(5.0, newScale));

    // Apply CSS transform for instant visual feedback
    const canvasWrapper = container.querySelector('#canvas-wrapper');
    if (canvasWrapper) {
      const moveDoc = getActiveDocument();
      const visualRatio = newScale / (moveDoc?.scale || 1.5);
      canvasWrapper.style.transform = `scale(${visualRatio})`;
      canvasWrapper.style.transformOrigin = 'center center';
    }
  }, { passive: true });

  container.addEventListener('touchend', (e) => {
    if (!isPinching) return;

    if (e.touches.length < 2) {
      isPinching = false;

      // Calculate final scale
      const canvasWrapper = container.querySelector('#canvas-wrapper');
      if (canvasWrapper) {
        const currentTransform = canvasWrapper.style.transform;
        const match = currentTransform.match(/scale\(([\d.]+)\)/);
        if (match) {
          const endDoc = getActiveDocument();
          const oldScale = endDoc?.scale || 1.5;
          let newScale = oldScale * parseFloat(match[1]);
          newScale = Math.max(0.25, Math.min(5.0, newScale));
          const zoomRatio = newScale / oldScale;

          // Record scroll center point before zoom
          const sc = getScrollContainer();
          const centerX = (sc.scrollLeft + sc.clientWidth / 2) / (sc.scrollWidth || 1);
          const centerY = (sc.scrollTop + sc.clientHeight / 2) / (sc.scrollHeight || 1);

          // Reset CSS transform
          canvasWrapper.style.transform = '';
          canvasWrapper.style.transformOrigin = '';

          // Apply proper re-render at new scale
          setZoom(newScale).then(() => {
            // Restore scroll so the same content point stays centered
            const newScrollWidth = sc.scrollWidth;
            const newScrollHeight = sc.scrollHeight;
            sc.scrollLeft = centerX * newScrollWidth - sc.clientWidth / 2;
            sc.scrollTop = centerY * newScrollHeight - sc.clientHeight / 2;
          });
        } else {
          canvasWrapper.style.transform = '';
          canvasWrapper.style.transformOrigin = '';
        }
      }
    }
  }, { passive: true });
}

/**
 * Initialize swipe left/right to change pages.
 * A horizontal single-finger swipe (>80px, mostly horizontal) triggers navigation.
 * Swipe left = next page, swipe right = previous page.
 */
export function initSwipeNavigation(container) {
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let tracking = false;

  container.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) return;
    tracking = true;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    startTime = Date.now();
  }, { passive: true });

  container.addEventListener('touchmove', (e) => {
    // If two fingers appear, cancel swipe tracking (it's a pinch)
    if (e.touches.length !== 1) {
      tracking = false;
    }
  }, { passive: true });

  container.addEventListener('touchend', (e) => {
    if (!tracking) return;
    tracking = false;
    if (!navigating()) return;

    if (e.changedTouches.length !== 1) return;

    const endX = e.changedTouches[0].clientX;
    const endY = e.changedTouches[0].clientY;
    const dx = endX - startX;
    const dy = endY - startY;
    const elapsed = Date.now() - startTime;

    // Must be a quick gesture (<400ms), mostly horizontal, and >80px distance
    if (elapsed > 400) return;
    if (Math.abs(dx) < 80) return;
    if (Math.abs(dy) > Math.abs(dx) * 0.6) return;

    const numPages = getActiveDocument()?.pdfDoc?.numPages || 0;
    if (!numPages) return;

    // In RTL layout, swipe directions are reversed
    const rtl = document.documentElement.getAttribute('dir') === 'rtl';
    const nextSwipe = rtl ? dx > 0 : dx < 0;
    const prevSwipe = rtl ? dx < 0 : dx > 0;

    const doc = getActiveDocument();
    const curPage = doc ? doc.currentPage : 1;
    if (nextSwipe && curPage < numPages) {
      goToPage(curPage + 1);
    } else if (prevSwipe && curPage > 1) {
      goToPage(curPage - 1);
    }
  }, { passive: true });
}

/**
 * Initialize double-tap to fit width on a container element.
 * Detects two taps within 300ms in the same general area.
 * Toggles between fit-width and fit-page.
 */
export function initDoubleTap(container) {
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;
  let isFitWidth = false;

  container.addEventListener('touchend', (e) => {
    // Only handle single-finger taps
    if (e.changedTouches.length !== 1 || e.touches.length > 0) return;
    if (!navigating()) { lastTapTime = 0; return; }

    const touch = e.changedTouches[0];
    const now = Date.now();
    const timeDiff = now - lastTapTime;
    const dx = Math.abs(touch.clientX - lastTapX);
    const dy = Math.abs(touch.clientY - lastTapY);

    if (timeDiff < 300 && dx < 40 && dy < 40) {
      // Double tap detected
      e.preventDefault();
      if (isFitWidth) {
        fitPage();
        isFitWidth = false;
      } else {
        fitWidth();
        isFitWidth = true;
      }
      lastTapTime = 0;
    } else {
      lastTapTime = now;
      lastTapX = touch.clientX;
      lastTapY = touch.clientY;
    }
  }, { passive: false });
}
