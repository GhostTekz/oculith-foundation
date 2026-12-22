// Issue pins in the editor: placing one (the Issue Pin tool), the form that
// edits its record and photos, and going to a pin from the Issues list.
// Model: issue-pin.js. Look: issue-pin-draw.js. PDF: saver.js and
// loader/color-extraction.js (/OPS_IssueV1).

import i18next from '../i18n/config.js';
import { state, getActiveDocument } from '../core/state.js';
import { createAnnotation } from './factory.js';
import { commitAnnotationMutation } from './mutations.js';
import { recordAdd } from '../core/undo-manager.js';
import { normalizeIssue, newIssue, issueContents, isIssuePin, ISSUE_KINDS, ISSUE_PIN_SIZE, issueStatusColor } from './issue-pin.js';
import { isLayerEditable } from './annotatie-lagen.js';
import { pinBoxAt } from './issue-pin-draw.js';

const KIND_KEY = 'ocudraw.issueKind';
export const tr = (key, options = {}) => i18next.t(`issues.${key}`, { ns: 'common', ...options });

/** The kind the next pin gets (the last one used). */
export function lastIssueKind() {
  try {
    const k = localStorage.getItem(KIND_KEY);
    return ISSUE_KINDS.includes(k) ? k : 'punch';
  } catch {
    return 'punch';
  }
}

export function rememberIssueKind(kind) {
  try { if (ISSUE_KINDS.includes(kind)) localStorage.setItem(KIND_KEY, kind); } catch { /* no storage */ }
}

/** Labels for the note text other readers show, in the current language. */
export function contentLabels() {
  const out = { status: tr('fields.status'), assignee: tr('fields.assignee'), due: tr('fields.due'),
    location: tr('fields.location'), question: tr('fields.question'), answer: tr('fields.answer') };
  for (const s of ['open', 'inProgress', 'ready', 'closed']) out[`status_${s}`] = tr(`status.${s}`);
  return out;
}

/** The pin size in page units: bigger in glove mode, so it can be hit. */
export function pinSize(prefs = state.preferences) {
  return prefs?.gloveMode ? Math.round(ISSUE_PIN_SIZE * 1.4) : ISSUE_PIN_SIZE;
}

function redraw() {
  import('./rendering.js').then((m) => {
    if (getActiveDocument()?.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
  }).catch(() => {});
  import('../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList()).catch(() => {});
  window.dispatchEvent(new Event('ocudraw:issues-changed'));
}

/**
 * The Issue Pin tool's tap: opens the form for a new pin whose tip is at
 * (x, y) on `page`. The pin is added only when the form is saved.
 */
export async function startNewIssue(page, x, y, kind = lastIssueKind()) {
  const doc = getActiveDocument();
  if (!doc) return null;
  const draft = newIssue(kind, doc.annotations);
  const { openDialog } = await import('../solid/stores/dialogStore.js');
  if (doc !== getActiveDocument() || doc.currentPage !== page) return null;
  openDialog('issue-form', { mode: 'new', doc, page, x, y, issue: draft });
  return draft;
}

/** Adds a new pin from the form (one undo step). Returns the markup. */
export function addIssuePin(doc, { page, x, y, issue, photos = [] }) {
  if (!doc || getActiveDocument() !== doc) return null;
  const clean = normalizeIssue(issue);
  if (!clean) return null;
  const size = pinSize();
  const box = pinBoxAt(x, y, size);
  const color = issueStatusColor(clean.status);
  const ann = createAnnotation({
    type: 'comment', page, ...box, icon: 'comment', color, fillColor: color, popupOpen: false,
    issue: clean, text: issueContents(clean, contentLabels()), subject: tr(`kind.${clean.kind}`),
    ...(photos.length ? { capturePhotos: photos } : {}),
  });
  doc.annotations.push(ann);
  recordAdd(ann);
  doc.selectedAnnotations = [ann];
  doc.selectedAnnotation = ann;
  rememberIssueKind(clean.kind);
  redraw();
  return ann;
}

/** Saves an edited record (and added photos) on an existing pin, one undo step. */
export function updateIssuePin(ann, issue, addedPhotos = []) {
  const clean = normalizeIssue(issue);
  const doc = getActiveDocument();
  if (!clean || !isIssuePin(ann) || ann.locked || ann.readOnly || !doc?.annotations.includes(ann)
      || !isLayerEditable(doc, ann)) return false;
  commitAnnotationMutation(ann, (a) => {
    a.issue = clean;
    a.text = issueContents(clean, contentLabels());
    a.color = issueStatusColor(clean.status);
    a.fillColor = a.color;
    a.subject = tr(`kind.${clean.kind}`);
    if (addedPhotos.length) a.capturePhotos = [...(a.capturePhotos || []), ...addedPhotos];
  });
  redraw();
  import('./capture-actions.js').then((m) => m.bumpCapture()).catch(() => {});
  return true;
}

/** Opens the form on an existing pin. */
export async function editIssue(ann) {
  if (!isIssuePin(ann)) return false;
  const { openDialog } = await import('../solid/stores/dialogStore.js');
  openDialog('issue-form', { mode: 'edit', doc: getActiveDocument(), annotationId: ann.id, issue: { ...ann.issue } });
  return true;
}

/** Shows a pin: its page, selected and centred. */
export async function goToIssue(ann) {
  const doc = getActiveDocument();
  if (!doc || !doc.annotations.includes(ann)) return false;
  if (ann.page !== doc.currentPage) {
    const { goToPage } = await import('../pdf/renderer.js');
    await goToPage(ann.page);
    if (getActiveDocument() !== doc) return false;
  }
  doc.selectedAnnotations = [ann];
  doc.selectedAnnotation = ann;
  redraw();
  const list = await import('../ui/panels/annotations-list.js');
  setTimeout(() => list.scrollToAnnotation(ann), 50);
  return true;
}
