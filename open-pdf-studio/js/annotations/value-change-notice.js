// What the app does with recalculated values (value-change.js): the review
// when a file's markups are read, the counts the document's bar, the
// schedule and the Markups List follow, stepping through the flagged
// markups, acknowledging them, and the messages about an area that could
// not be measured exactly.

import { $RAW } from 'solid-js/store';
import { state, getActiveDocument } from '../core/state.js';
import {
  acknowledgeValueChange, isDocumentLine, pendingValueChange,
} from './value-change.js';
import { noteValueChanges, valueChangeRevision } from './value-change-revision.js';

export { noteValueChanges, valueChangeRevision };

const REVIEWED = new Set(['measureArea', 'filledArea', 'polygon', 'cloudPolyline']);

// A new mark or a selection refreshes the notice. Scan the raw slots so
// reading an empty notice never constructs a proxy for every mark. Return
// the actual store objects for the matches, including edits and undo.
function pendingByScope(doc, documentLine) {
  const list = doc?.annotations;
  if (!Array.isArray(list)) return [];
  const raw = list[$RAW] || list;
  const pending = [];
  for (let i = 0; i < raw.length; i++) {
    if (!raw[i]?.valueChange) continue;
    const change = pendingValueChange(list[i]);
    if (change && isDocumentLine(change) === documentLine) pending.push(list[i]);
  }
  return pending;
}

/** The document's markups with an unacknowledged change of their own. */
export function pendingInDocument(doc = getActiveDocument()) {
  return pendingByScope(doc, false);
}

/**
 * The document's markups whose change is told as one line for the whole
 * document (regular polygons that were scheduled as their box).
 */
export function pendingDocumentLine(doc = getActiveDocument()) {
  return pendingByScope(doc, true);
}

function redraw(doc) {
  if (doc !== getActiveDocument()) return;
  void import('./rendering.js').then((m) => {
    if (doc.viewMode === 'continuous') m.redrawContinuous(); else m.redrawAnnotations();
  }).catch(() => {});
  void import('../ui/panels/annotations-list.js').then((m) => m.updateAnnotationsList?.()).catch(() => {});
}

function changed(doc) {
  void import('../ui/chrome/tabs.js').then((m) => m.markDocumentModified(doc)).catch(() => {});
  void import('./geometry-revision.js').then((m) => m.noteGeometry()).catch(() => {});
  noteValueChanges();
  redraw(doc);
}

/**
 * Review the areas just read from a file (measurement.js reviewStoredAreas)
 * and tell the person when any were recalculated. (An area that cannot be
 * measured exactly is marked and announced where the loader settles the
 * areas it read: geos-area.js scheduleAreaRefine.) `models`: the markups a page load pushed, or nothing for the
 * whole document.
 */
export async function reviewOpenedAreas(doc, models) {
  if (!doc) return 0;
  const list = Array.isArray(models) ? models : doc.annotations;
  if (!Array.isArray(list) || !list.some((a) => REVIEWED.has(a?.type))) return 0;
  const { reviewStoredAreas } = await import('./measurement.js');
  if (!state.documents.includes(doc)) return 0;
  const flagged = reviewStoredAreas(doc, list);
  if (flagged.length) {
    changed(doc);
    void announce(doc);
  } else if (list.some((a) => a?.valueChange)) {
    // Flagged by an earlier session and saved unacknowledged.
    noteValueChanges();
  }
  return flagged.length;
}

/**
 * A recalculation after the file was read replaced a value that could not
 * be checked then (measurement.js flagOverwrittenArea). Many can arrive in
 * one recalculation: one update and one message for the lot.
 */
let later = null;
export function noteFlaggedLater(ann) {
  const doc = state.documents.find((d) => (d?.annotations || []).some((a) => a && ann && a.id === ann.id)) || getActiveDocument();
  if (later) { later.add(doc); return; }
  later = new Set([doc]);
  queueMicrotask(() => {
    const docs = later;
    later = null;
    for (const d of docs) {
      if (!d) continue;
      changed(d);
      void announce(d);
    }
  });
}

async function announce(doc) {
  if (doc !== getActiveDocument()) return;
  const count = pendingInDocument(doc).length;
  const line = pendingDocumentLine(doc).length > 0;
  if (!count && !line) return;
  const [{ default: i18next }, words, snackbar] = await Promise.all([
    import('i18next'), import('./value-change-words.js'), import('../ui/chrome/snackbar.js'),
  ]);
  const t = words.plainT(i18next);
  snackbar.showSnackbar({
    text: count ? words.valueChangeSummary(t, count) : words.polygonBoxLine(t),
    actions: count ? [{ id: 'review', label: words.valueChangeActions(t).review, run: () => stepValueChange(1, doc) }] : [],
    ms: 12000,
  });
}

/**
 * Select and show the next (`delta` 1) or previous (-1) unacknowledged
 * markup after the selected one. Returns it, or null when none is left.
 */
export async function stepValueChange(delta = 1, doc = getActiveDocument()) {
  const pending = pendingInDocument(doc);
  if (!pending.length) return null;
  const selectedId = doc.selectedAnnotation?.id ?? null;
  const at = pending.findIndex((a) => a.id === selectedId);
  const next = pending[at < 0 ? (delta > 0 ? 0 : pending.length - 1) : (at + delta + pending.length) % pending.length];
  const list = await import('../ui/panels/annotations-list.js');
  await list.selectAnnotationItem(next.id, next.page, false);
  void import('./markup-flash.js').then((m) => m.flashMarkup(next.id)).catch(() => {});
  noteValueChanges();
  return next;
}

// Acknowledging is an edit like any other: it changes what the file will
// hold, so it is one step in the history. Undo brings the flag back.
async function acknowledge(doc, targets) {
  const { cloneAnnotation } = await import('./factory.js');
  const before = [];
  const done = [];
  for (const ann of targets) {
    const was = cloneAnnotation(ann);
    if (!acknowledgeValueChange(ann)) continue;
    before.push(was);
    done.push(ann);
  }
  if (!done.length) return 0;
  const { recordBulkModify } = await import('../core/undo-manager.js');
  recordBulkModify(done, before);
  changed(doc);
  return done.length;
}

/** Acknowledge one markup's change (the selected one by default). */
export async function acknowledgeOne(ann = getActiveDocument()?.selectedAnnotation, doc = getActiveDocument()) {
  const target = (doc?.annotations || []).find((a) => a && ann && a.id === ann.id);
  return target ? (await acknowledge(doc, [target])) === 1 : false;
}

/** Acknowledge every markup's own pending change in the document. Returns how many. */
export function acknowledgeAll(doc = getActiveDocument()) {
  return acknowledge(doc, pendingInDocument(doc));
}

/** Acknowledge the document's line about regular polygons. Returns how many polygons it covered. */
export function acknowledgeDocumentLine(doc = getActiveDocument()) {
  return acknowledge(doc, pendingDocumentLine(doc));
}

/** The selected markup when its change is pending, else null. */
export function selectedPending(doc = getActiveDocument()) {
  const ann = doc?.selectedAnnotation;
  return ann && pendingValueChange(ann) && !isDocumentLine(ann.valueChange) ? ann : null;
}

/**
 * A new outline that crosses itself was measured as every part it encloses:
 * say so, briefly, where the tools show their messages (the snackbar, which
 * the desktop and the tablet both have).
 */
export async function announceSelfCrossingDrawn() {
  const [{ default: i18next }, words, snackbar] = await Promise.all([
    import('i18next'), import('./value-change-words.js'), import('../ui/chrome/snackbar.js'),
  ]);
  snackbar.showSnackbar({ text: words.selfCrossingDrawn(words.plainT(i18next)) });
}

/**
 * A new or edited outline could not be measured exactly (`state` from
 * area-rule.js areaState): its label is marked, and this says why.
 */
export async function announceAreaState(areaStateNow) {
  if (!areaStateNow) return;
  const [{ default: i18next }, words, snackbar] = await Promise.all([
    import('i18next'), import('./value-change-words.js'), import('../ui/chrome/snackbar.js'),
  ]);
  const t = words.plainT(i18next);
  snackbar.showSnackbar({ text: areaStateNow === 'invalid' ? words.invalidOutline(t) : words.approximateArea(t), ms: 12000 });
}
