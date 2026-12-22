// The navigation bar follows the requested page immediately. Until its
// pixels and overlay agree, only a preview of that page may be visible.
// The bar stays live so the reader can keep flipping or leave a bad page.
import { onDocumentClosed, onLeavingSheet } from '../core/document-lifecycle.js';
import i18next from '../i18n/config.js';
import { hidePagePlaceholder } from './page-transition.js';

let turn;

export function turningTo(doc, page) {
  return turn?.doc === doc && turn?.page === page;
}

export function endMobileTurn(doc) {
  if (!turn || turn.doc !== doc) return;
  const { view, status, timer, preview } = turn;
  turn = null;
  clearTimeout(timer);
  hidePagePlaceholder(preview);
  status.remove();
  view.removeAttribute('aria-busy');
  view.removeAttribute('data-page-turn');
  view.inert = false;
}

onLeavingSheet(endMobileTurn);
onDocumentClosed(endMobileTurn);

export function beginMobileTurn(doc, page, preview) {
  if (turn) endMobileTurn(turn.doc);
  const view = document.getElementById('pdf-container');
  if (!view) return;
  view.inert = true;
  view.setAttribute('aria-busy', 'true');
  view.dataset.pageTurn = 'pending';
  const status = document.createElement('div');
  status.className = 'mobile-page-turn';
  status.setAttribute('role', 'status');
  view.after(status);
  const timer = setTimeout(() => {
    status.textContent = i18next.t('tabletOpeningPage', { page });
  }, 150);
  turn = { doc, page, preview, view, status, timer };
}

export function failMobileTurn(doc, page, retry) {
  if (!turningTo(doc, page)) return;
  const { view, status, timer, preview } = turn;
  clearTimeout(timer);
  hidePagePlaceholder(preview);
  view.dataset.pageTurn = 'failed';
  view.removeAttribute('aria-busy');
  status.textContent = i18next.t('tabletPageFailed', { page });
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = i18next.t('retry');
  button.onclick = (event) => {
    event.stopPropagation();
    if (turningTo(doc, page)) retry();
  };
  status.appendChild(button);
}
