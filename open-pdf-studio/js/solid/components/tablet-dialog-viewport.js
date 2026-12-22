// Some WebViews keep the layout viewport at full size while the keyboard
// covers the bottom and pans the view. In others the layout itself shrinks.
// Use the visible rectangle for the tablet's dialogs in both cases.
export function fitTabletDialog(overlay, view = window.visualViewport) {
  if (!view?.width || !view.height || !document.documentElement.classList.contains('tablet-ui')) return;
  const { offsetTop, offsetLeft, width, height } = view;
  overlay.classList.add('tablet-dialog-overlay');
  Object.assign(overlay.style, {
    top: `${offsetTop}px`, left: `${offsetLeft}px`, width: `${width}px`, height: `${height}px`,
  });
}
