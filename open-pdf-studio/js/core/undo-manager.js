import { batch } from 'solid-js';
import { state, getActiveDocument, getPageRotation, setPageRotation, imageCache } from './state.js';
import { cloneAnnotation } from '../annotations/factory.js';
import { noteValueChanges } from '../annotations/value-change-revision.js';
import { stampRasterStale } from '../annotations/stamp-appearance-sync.js';
import { applyOcrShift } from '../pdf/shift-page-geometry.js';
import { trimUndoStack } from './undo-byte-budget.js';
import { withHistoryLock, historyBusy } from './history-lock.js';
import { paginaOfDocumentSchaal } from '../annotations/schaal-op-punt.js';
import { unwrap } from 'solid-js/store';
import { holdInDocumentState } from './markup-proxy.js';
import {
  rawOf, undoStackOf, redoStackOf, clearRedoStack, historyChanged,
} from './undo-stacks.js';
import { setSheetNamesState } from '../sets/sheet-names-state.js';
export {
  undoStackOf, redoStackOf, trackUndoHistory, undoDepth, redoDepth,
} from './undo-stacks.js';
// Page-structure commands also obey the PDF-byte ceiling in undo-byte-budget.js.
const MAX_UNDO_STACK = 100;
let undoTransactionDepth = 0;
let undoTransactionCommands = null;
let undoTransactionDocumentId = null;
let undoTransactionBeforeSelectionIds = null;

function clonePlainValue(value) {
  if (value == null) return value;
  return JSON.parse(JSON.stringify(rawOf(value)));
}

// The document's Markups list settings: the custom column slots (two text,
// two choice, two number, the checkmark and the formula column) and the
// status set (false: statuses turned off).
export const MARKUP_COLUMN_SETTINGS = Object.freeze(['markupTextColumnName', 'markupTextColumn2Name', 'markupChoiceColumn',
  'markupChoiceColumn2', 'markupNumberColumn', 'markupNumberColumn2', 'markupCheckmarkColumn', 'markupFormulaColumn',
  'markupStatusSet']);

/**
 * A plain copy of the document's Markups list settings, for
 * recordMarkupColumnsChange: only the settings the document has (a slot
 * never set, or left undefined, is not in it).
 */
export function markupColumnSettings(doc) {
  const out = {};
  if (!doc) return out;
  for (const key of MARKUP_COLUMN_SETTINGS) {
    const value = rawOf(doc)[key];
    if (value !== undefined) out[key] = clonePlainValue(value);
  }
  return out;
}

// Put the settings of a snapshot back: a slot the snapshot does not hold is removed.
function restoreMarkupColumnSettings(doc, snapshot) {
  for (const key of MARKUP_COLUMN_SETTINGS) {
    if (snapshot && Object.prototype.hasOwnProperty.call(snapshot, key)) doc[key] = clonePlainValue(snapshot[key]);
    else if (rawOf(doc)[key] !== undefined) delete doc[key];
  }
}

// Snapshot an annotation for the history from its raw object: reading the
// store proxy would wrap every nested value and, inside a computation,
// subscribe it to every property.
function historyClone(annotation) {
  return cloneAnnotation(rawOf(annotation));
}

// A command enters the history as plain data. The stacks are outside the
// store, so nothing unwraps a proxy that a caller put in a command (a shallow
// copy of a markup still holds its nested arrays as proxies); do it once here.
function plainCommand(cmd) {
  return unwrap(cmd);
}

// Sync the modified flag based on whether the undo stack matches the saved clean point
function syncModifiedState(doc = getActiveDocument()) {
  if (!doc) return;
  const isClean = doc.savedUndoStackLength >= 0 &&
                  undoStackOf(doc).length === doc.savedUndoStackLength;
  doc.modified = !isClean;
}

// Per-document undo stack, kept outside the store (undo-stacks.js)
function getUndoStack() {
  return undoStackOf(getActiveDocument());
}

function getRedoStack() {
  return redoStackOf(getActiveDocument());
}

function pushUndo(cmd, doc = getActiveDocument()) {
  const stack = undoStackOf(doc);
  stack.push(plainCommand(cmd));
  const removed = trimUndoStack(stack, MAX_UNDO_STACK);
  historyChanged();
  if (removed && doc && doc.savedUndoStackLength >= 0) {
    doc.savedUndoStackLength -= removed;
    if (doc.savedUndoStackLength < 0) doc.savedUndoStackLength = -1;
  }
}

function clearRedo(doc = getActiveDocument()) {
  if (doc) clearRedoStack(doc);
}

// No-op: TitleBar.jsx now derives undo/redo enabled from reactive state
function updateButtons() {}

// ---- Thumbnail refresh on annotation change ----
// Every committed annotation mutation (add/delete/modify/clear/bulk) flows
// through execute()/undo()/redo(). Page thumbnails composite the live
// annotations on top of the page bitmap (see overlayAnnotationsOnCanvas in
// left-panel.js), so a mutation must re-render the affected page's thumbnail.
// We debounce to coalesce rapid edits (drag-resize, property sliders, repeated
// deletes) into a single refresh, and we only invalidate the pages the command
// actually touched — never a full sweep.

// Extract the page number(s) a command affects. Tolerant: pulls .page from any
// annotation-shaped field and pageNum from rotate/clear commands. Unknown
// shapes fall back to the current page so the visible thumbnail still updates.
function pagesForCommand(cmd) {
  const pages = new Set();
  if (!cmd) return pages;
  const addPage = (p) => { if (Number.isInteger(p) && p >= 1) pages.add(p); };
  const addFrom = (obj) => { if (obj && typeof obj === 'object') addPage(obj.page); };

  if (Number.isInteger(cmd.pageNum)) addPage(cmd.pageNum);
  addFrom(cmd.annotation);
  addFrom(cmd.oldState);
  addFrom(cmd.newState);
  addFrom(cmd.textEdit);
  addFrom(cmd.oldTextEdit);
  addFrom(cmd.newTextEdit);
  if (Array.isArray(cmd.annotations)) cmd.annotations.forEach(addFrom);
  if (Array.isArray(cmd.items)) {
    cmd.items.forEach(it => {
      addFrom(it);
      addFrom(it.annotation);
      addFrom(it.oldState);
      addFrom(it.newState);
    });
  }
  if (Array.isArray(cmd.commands)) {
    for (const command of cmd.commands) {
      for (const page of pagesForCommand(command)) pages.add(page);
    }
  }

  // Watermark/bookmark commands don't carry a page and don't affect the page
  // thumbnail composite — skip them entirely (empty set = no refresh).
  const skipTypes = new Set([
    'addWatermark', 'removeWatermark', 'modifyWatermark',
    'addBookmark', 'removeBookmark', 'modifyBookmark',
    'modifyExtensionState', 'modifyAnnotationLayers', 'modifyMarkupColumns', 'modifySheetNames',
    // pageStructure (insert/delete/reorder pages) shifts page numbers and is
    // handled by restorePageState → clearThumbnailCache + generateThumbnails,
    // which regenerates every thumbnail. A per-page hook here would be wrong.
    'pageStructure',
  ]);
  if (pages.size === 0 && !skipTypes.has(cmd.type)) {
    const doc = getActiveDocument();
    if (doc && Number.isInteger(doc.currentPage)) addPage(doc.currentPage);
  }
  return pages;
}

const _pendingThumbPages = new Set();
let _thumbRefreshTimer = null;

function scheduleThumbnailRefresh(cmd) {
  const pages = pagesForCommand(cmd);
  if (pages.size === 0) return;
  for (const p of pages) _pendingThumbPages.add(p);
  if (_thumbRefreshTimer) clearTimeout(_thumbRefreshTimer);
  _thumbRefreshTimer = setTimeout(async () => {
    _thumbRefreshTimer = null;
    const batch = Array.from(_pendingThumbPages);
    _pendingThumbPages.clear();
    if (batch.length === 0) return;
    try {
      const { invalidateThumbnails } = await import('../ui/panels/left-panel.js');
      invalidateThumbnails(batch);
    } catch (e) {
      console.warn('[undo] thumbnail refresh failed:', e);
    }
  }, 250);
}

function commandPreservesSelection(cmd) {
  if (!cmd) return false;
  if (cmd.type === 'modifyAnnotation' || cmd.type === 'bulkModify' ||
      cmd.type === 'reorderAnnotations' || cmd.type === 'modifyMeasureScale' ||
      cmd.type === 'modifyPageScales' || cmd.type === 'modifySpaces' ||
      cmd.type === 'modifyAssemblies' || cmd.type === 'modifyExtensionState' ||
      cmd.type === 'modifyAnnotationLayers' || cmd.type === 'modifyMarkupColumns' || cmd.type === 'modifySheetNames') {
    return true;
  }
  if (cmd.type !== 'compound') return false;
  if (Array.isArray(cmd.beforeSelectionIds) && Array.isArray(cmd.afterSelectionIds)) return true;
  return cmd.commands.length > 0 && cmd.commands.every(commandPreservesSelection);
}

// Een paginarotatie verandert het paginabeeld zelf; refresh() tekent alleen de
// annotaties opnieuw, dus na ongedaan maken bleef de pagina gedraaid staan.
function raaktPaginaRotatie(cmd) {
  if (!cmd) return false;
  if (cmd.type === 'rotatePage') return true;
  return cmd.type === 'compound' && cmd.commands.some(raaktPaginaRotatie);
}

function zetViewports(doc, pageNum, lijst) {
  if (lijst === undefined) {
    if (doc.pdfViewports) delete doc.pdfViewports[pageNum];
    return;
  }
  doc.pdfViewports ||= {};
  doc.pdfViewports[pageNum] = lijst;
}

function commandChangesMeasureScale(cmd) {
  if (!cmd) return false;
  if (cmd.type === 'modifyMeasureScale') return true;
  return cmd.type === 'compound' && cmd.commands.some(commandChangesMeasureScale);
}

async function persistMeasureScaleIfNeeded(cmd) {
  if (!commandChangesMeasureScale(cmd)) return;
  const { saveDocumentScale } = await import('../annotations/measurement.js');
  saveDocumentScale();
}

// Execute a command: push to undo, clear redo, sync modified state.
// `doc` is the document the command changed; by default the active one. A
// caller that awaited since it started passes the document it captured.
export function execute(cmd, doc = getActiveDocument()) {
  if (pendingPropertyChange) flushPropertyChange();
  if (undoTransactionDepth > 0) {
    // Tagged with its document: a transaction held open across awaits may
    // see edits of another tab, which belong in that tab's history.
    undoTransactionCommands.push({ cmd, docId: doc?.id ?? null });
    return;
  }
  if (!doc || !state.documents.includes(doc)) return;
  // If clean point was beyond current position, it's now unreachable (divergent edit)
  if (doc.savedUndoStackLength > undoStackOf(doc).length) {
    doc.savedUndoStackLength = -1;
  }
  pushUndo(cmd, doc);
  clearRedo(doc);
  syncModifiedState(doc);
  updateButtons();
  scheduleThumbnailRefresh(cmd);
}

// Who is told of each undo and redo step (onHistoryStep): once before the
// step is applied and once after the whole step is, with its direction.
const stepListeners = new Set();

/**
 * Be told of every undo and redo step: `listener({ phase, direction, doc,
 * command })`, `phase` 'before' (the step taken off its stack, nothing
 * applied yet) or 'after' (the whole step applied and drawn, its note said),
 * `direction` 'undo' or 'redo'. 'after' follows every 'before', also when
 * applying the step failed. Returns the call that stops it.
 */
export function onHistoryStep(listener) {
  if (typeof listener !== 'function') return () => {};
  stepListeners.add(listener);
  return () => { stepListeners.delete(listener); };
}

function tellStep(phase, direction, doc, command) {
  for (const listener of [...stepListeners]) {
    try { listener({ phase, direction, doc, command }); } catch (error) { console.error('History step listener failed:', error); }
  }
}

// One undo or redo step between its two notifications.
async function toldStep(direction, doc, command, apply) {
  tellStep('before', direction, doc, command);
  try { await apply(); } finally { tellStep('after', direction, doc, command); }
}

// Undo. Refused while a page operation, or the undo or redo of one, still
// replaces the PDF (history-lock.js); undoing a page operation holds that
// lock until its PDF is restored. Other steps apply at once and hold nothing.
export async function undo() {
  if (historyBusy()) return;
  if (undoStackOf(getActiveDocument()).at(-1)?.type === 'pageStructure') return withHistoryLock(undoNu);
  return undoNu();
}

async function undoNu() {
  flushPropertyChange();
  const doc = getActiveDocument();
  const undoStack = getUndoStack();
  if (undoStack.length === 0) return;

  const cmd = undoStack.pop();
  const redoStack = getRedoStack();
  redoStack.push(cmd);
  historyChanged();
  scheduleThumbnailRefresh(cmd);
  await toldStep('undo', doc, cmd, () => undoCommand(doc, cmd));
}

async function undoCommand(doc, cmd) {

  if (cmd.type === 'pageStructure') {
    const { restorePageState } = await import('../pdf/page-manager.js');
    await restorePageState(cmd.oldBytes, cmd.oldAnnotations, cmd.oldRotations, cmd.oldPage, cmd.readBefore,
      { doc, pageData: cmd.oldPageData || null });
    applyOcrShift(doc?.ocrResults, cmd.ocrShift, -1);
    if (cmd.pageChange) await import('../pdf/page-changes.js').then((m) => m.announcePageChangeStep(cmd.pageChange, true));
    syncModifiedState(doc);
    updateButtons();
    return;
  }

  // One reactive update for the whole command: restoring an annotation sets
  // its properties one by one, and a bulk command touches many annotations.
  // Without the batch every single write reran every view that watches the
  // annotations (#491).
  batch(() => applyUndo(cmd));
  // An acknowledged recalculated value may be pending again (value-change.js).
  noteValueChanges();
  if (raaktPaginaRotatie(cmd) && getActiveDocument()?.pdfDoc) {
    const { tekenNaPaginaRotatie } = await import('../pdf/renderer.js');
    await tekenNaPaginaRotatie();
  }
  await rerasterizeStaleStamps();
  await persistMeasureScaleIfNeeded(cmd);
  syncModifiedState();

  // For modify operations, keep selection intact and refresh properties.
  // No redraw from the panel: refresh() below draws once for the whole step.
  if (commandPreservesSelection(cmd)) {
    const { showProperties, showMultiSelectionProperties } = await import('../ui/panels/properties-panel.js');
    const _uDoc = getActiveDocument();
    const _uSel = _uDoc ? _uDoc.selectedAnnotations : [];
    if (_uSel.length > 1) {
      showMultiSelectionProperties();
    } else if (_uDoc?.selectedAnnotation) {
      showProperties(_uDoc.selectedAnnotation, { redraw: false });
    }
  } else {
    // Clear selection of annotations that no longer exist
    const doc = getActiveDocument();
    if (doc) dropRemovedFromSelection(doc);
    const { hideProperties } = await import('../ui/panels/properties-panel.js');
    hideProperties({ redraw: false });
  }
  await refresh();
  refineAreasAfterHistory(cmd);
  await sayHistoryNote(cmd, true);
}

function historyAreaIds(cmd) {
  if (!cmd) return new Set();
  if (cmd.type === 'modifyMeasureScale' || cmd.type === 'modifyPageScales') return null;
  if (cmd.type === 'compound' && Array.isArray(cmd.commands)) {
    const ids = new Set();
    for (const child of cmd.commands) {
      const part = historyAreaIds(child);
      if (part == null) return null;
      part.forEach((id) => ids.add(id));
    }
    return ids;
  }
  const ids = new Set();
  const take = (item) => {
    if (!item) return;
    if (item.id) ids.add(item.id);
    if (item.annotation?.id) ids.add(item.annotation.id);
  };
  take(cmd);
  take(cmd.annotation);
  if (Array.isArray(cmd.items)) cmd.items.forEach(take);
  if (Array.isArray(cmd.annotations)) cmd.annotations.forEach(take);
  return ids;
}

function refineAreasAfterHistory(cmd) {
  const doc = getActiveDocument();
  if (!doc?.annotations) return;
  const ids = historyAreaIds(cmd);
  const areas = ids == null
    ? doc.annotations
    : doc.annotations.filter((ann) => ids.has(ann.id));
  if (!areas.length) return;
  void import('../annotations/geos-area.js').then((mod) => mod.scheduleAreaRefine(areas));
  void import('../annotations/path-cross.js').then((mod) => {
    mod.scheduleCrossRefine(areas);
    mod.scheduleSplitRefine(areas);
  });
  void import('../annotations/count-cover.js').then((mod) => mod.scheduleCountCover(areas));
}

// Redo; refused and locked like undo.
export async function redo() {
  if (historyBusy()) return;
  if (redoStackOf(getActiveDocument()).at(-1)?.type === 'pageStructure') return withHistoryLock(redoNu);
  return redoNu();
}

async function redoNu() {
  flushPropertyChange();
  const doc = getActiveDocument();
  const redoStack = getRedoStack();
  if (redoStack.length === 0) return;

  const cmd = redoStack.pop();
  const undoStack = getUndoStack();
  undoStack.push(cmd);
  historyChanged();
  scheduleThumbnailRefresh(cmd);
  await toldStep('redo', doc, cmd, () => redoCommand(doc, cmd));
}

async function redoCommand(doc, cmd) {

  if (cmd.type === 'pageStructure') {
    const { restorePageState } = await import('../pdf/page-manager.js');
    await restorePageState(cmd.newBytes, cmd.newAnnotations, cmd.newRotations, cmd.newPage, cmd.readAfter,
      { doc, pageData: cmd.newPageData || null });
    applyOcrShift(doc?.ocrResults, cmd.ocrShift, 1);
    if (cmd.pageChange) await import('../pdf/page-changes.js').then((m) => m.announcePageChangeStep(cmd.pageChange, false));
    syncModifiedState(doc);
    updateButtons();
    return;
  }

  batch(() => applyRedo(cmd));
  noteValueChanges();
  if (raaktPaginaRotatie(cmd) && getActiveDocument()?.pdfDoc) {
    const { tekenNaPaginaRotatie } = await import('../pdf/renderer.js');
    await tekenNaPaginaRotatie();
  }
  await rerasterizeStaleStamps();
  await persistMeasureScaleIfNeeded(cmd);
  syncModifiedState();

  // For modify operations, keep selection intact and refresh properties.
  // No redraw from the panel: refresh() below draws once for the whole step.
  if (commandPreservesSelection(cmd)) {
    const { showProperties, showMultiSelectionProperties } = await import('../ui/panels/properties-panel.js');
    const _uDoc = getActiveDocument();
    const _uSel = _uDoc ? _uDoc.selectedAnnotations : [];
    if (_uSel.length > 1) {
      showMultiSelectionProperties();
    } else if (_uDoc?.selectedAnnotation) {
      showProperties(_uDoc.selectedAnnotation, { redraw: false });
    }
  } else {
    // Clear selection of annotations that no longer exist
    const doc = getActiveDocument();
    if (doc) dropRemovedFromSelection(doc);
    const { hideProperties } = await import('../ui/panels/properties-panel.js');
    hideProperties({ redraw: false });
  }
  await refresh();
  refineAreasAfterHistory(cmd);
  await sayHistoryNote(cmd, false);
}

// Edit > Undo History (docs/reference/editor/markup-tools.md): jump n steps back or forward.
// Exactly n single undo()/redo() calls, so the result equals pressing
// Ctrl+Z / Ctrl+Y n times (page-structure steps included). Stops early when
// the stack runs out. Returns the number of steps taken.
export async function undoSteps(n) {
  let done = 0;
  while (done < n && getUndoStack().length > 0) { await undo(); done++; }
  return done;
}

export async function redoSteps(n) {
  let done = 0;
  while (done < n && getRedoStack().length > 0) { await redo(); done++; }
  return done;
}

// Read-only view of the active document's stacks for the Undo History list
// (oldest first; the redo stack's last entry is the next redo).
export function getUndoHistory() {
  return { undo: [...getUndoStack()], redo: [...getRedoStack()] };
}

export function canUndo() {
  return getUndoStack().length > 0;
}

export function canRedo() {
  return getRedoStack().length > 0;
}

function restoreAnnotationOrder(doc, orderedIds) {
  const byId = new Map(doc.annotations.map(annotation => [annotation.id, annotation]));
  const restored = [];
  const restoredIds = new Set();
  for (const id of orderedIds) {
    const annotation = byId.get(id);
    if (!annotation) continue;
    restored.push(annotation);
    restoredIds.add(id);
  }
  for (const annotation of doc.annotations) {
    if (!restoredIds.has(annotation.id)) restored.push(annotation);
  }
  doc.annotations.splice(0, doc.annotations.length, ...restored);
}

// Symbolen waarvan het beeld na het terugzetten niet meer bij de SVG past.
// Gevuld door restoreAnnotationState, afgehandeld na applyUndo/applyRedo.
let staleStamps = [];

function restoreAnnotationState(annotation, snapshot) {
  const stale = stampRasterStale(annotation, snapshot);
  // PDF identity describes the saved bytes, not the earlier editing state.
  // A snapshot made before the first save must not remove it on Undo/Redo.
  const identity = annotation.id === snapshot.id
    ? { nm: annotation.nm, pdfSource: clonePlainValue(annotation.pdfSource) } : null;
  for (const key of Object.keys(annotation)) {
    if (!Object.prototype.hasOwnProperty.call(snapshot, key)) delete annotation[key];
  }
  Object.assign(annotation, cloneAnnotation(snapshot));
  if (identity?.nm) annotation.nm = identity.nm;
  if (identity?.pdfSource?.modelId === annotation.id) annotation.pdfSource = identity.pdfSource;
  if (stale) {
    // Direct het oude raster uit de cache halen, zodat er tussendoor niet
    // nog de vorige kleur of dikte getekend wordt.
    if (annotation.imageId) imageCache.delete(annotation.imageId);
    annotation._cachedImg = null;
    staleStamps.push(annotation);
  }
}

// Nieuw beeld maken voor symbolen die restoreAnnotationState markeerde — via
// hetzelfde pad als kleur/lijndikte in de eigenschappen (stamp-line-width.js).
// Dynamische import: die module trekt de render-keten mee.
async function rerasterizeStaleStamps() {
  if (staleStamps.length === 0) return;
  const stamps = staleStamps;
  staleStamps = [];
  const { rerasterizeStamp } = await import('../annotations/stamp-line-width.js');
  for (const annotation of stamps) rerasterizeStamp(annotation);
}

// Keep only the selected annotations that are still in the document. One pass
// over the list instead of one includes() per selected annotation.
function dropRemovedFromSelection(doc) {
  const selected = doc.selectedAnnotations;
  if (!selected || selected.length === 0) return;
  const present = new Set(doc.annotations);
  const remaining = selected.filter(a => present.has(a));
  if (remaining.length !== selected.length) {
    doc.selectedAnnotations = remaining;
    doc.selectedAnnotation = remaining.length > 0 ? remaining[0] : null;
  }
}

// Annotations by id for one undo/redo, built on first use with one pass over
// the list instead of a findIndex per item (#491). The first annotation with
// an id wins, as with findIndex. A change to the list itself (or to an id)
// makes the next lookup rebuild it.
function annotationsById(doc) {
  let byId = null;
  return {
    get(id) {
      if (!byId) {
        byId = new Map();
        for (const annotation of doc.annotations) {
          if (!byId.has(annotation.id)) byId.set(annotation.id, annotation);
        }
      }
      return byId.get(id);
    },
    reset() { byId = null; },
  };
}

// Restore the annotation with this id (if it is still there) to a snapshot.
function restoreById(lookup, id, snapshot) {
  const annotation = lookup.get(id);
  if (!annotation) return;
  restoreAnnotationState(annotation, snapshot);
  if (annotation.id !== id) lookup.reset();
}

// Remove, for every id in `ids`, the first annotation with that id: the same
// result as a findIndex + splice per id, in one pass and one splice.
function removeFirstById(doc, ids) {
  const toRemove = new Map();
  for (const id of ids) toRemove.set(id, (toRemove.get(id) || 0) + 1);
  const kept = [];
  let removed = 0;
  for (const annotation of doc.annotations) {
    const left = toRemove.get(annotation.id);
    if (left) {
      toRemove.set(annotation.id, left - 1);
      removed++;
    } else {
      kept.push(annotation);
    }
  }
  if (removed > 0) doc.annotations.splice(0, doc.annotations.length, ...kept);
}

function restoreSelectionByIds(doc, ids) {
  const byId = new Map(doc.annotations.map(annotation => [annotation.id, annotation]));
  doc.selectedAnnotations = (ids || []).map(id => byId.get(id)).filter(Boolean);
  doc.selectedAnnotation = doc.selectedAnnotations[0] || null;
}

// Apply undo for a command
function applyUndo(cmd, lookup) {
  const doc = getActiveDocument();
  if (!doc) return;
  if (!lookup) lookup = annotationsById(doc);

  switch (cmd.type) {
    case 'addAnnotation': {
      const idx = doc.annotations.findIndex(a => a.id === cmd.annotation.id);
      if (idx !== -1) {
        // Saving can assign PDF identity after this addition was recorded.
        // Redo must restore the saved markup that Undo actually removes.
        cmd.annotation = historyClone(doc.annotations[idx]);
        doc.annotations.splice(idx, 1);
      }
      lookup.reset();
      break;
    }
    case 'deleteAnnotation': {
      const insertIdx = Math.min(cmd.index, doc.annotations.length);
      doc.annotations.splice(insertIdx, 0, cmd.annotation);
      holdInDocumentState(cmd.annotation);
      lookup.reset();
      break;
    }
    case 'clearPage': {
      doc.annotations.push(...cmd.annotations);
      holdInDocumentState(cmd.annotations);
      lookup.reset();
      break;
    }
    case 'clearAll': {
      doc.annotations.push(...cmd.annotations);
      holdInDocumentState(cmd.annotations);
      lookup.reset();
      break;
    }
    case 'modifyAnnotation': {
      restoreById(lookup, cmd.id, cmd.oldState);
      break;
    }
    case 'rotatePage': {
      // Relative: a save may have written the rotation into the file
      // (/Rotate) and cleared the in-app one since (saver.js).
      setPageRotation(cmd.pageNum, getPageRotation(cmd.pageNum) + cmd.oldRotation - cmd.newRotation);
      if (cmd.viewports) zetViewports(doc, cmd.pageNum, cmd.viewports.oud);
      break;
    }
    case 'modifyMeasureScale': {
      doc.measureScale = clonePlainValue(cmd.oldState);
      break;
    }
    case 'modifyPageScales': {
      doc.pageScales = restoredPageScales(doc, cmd.oldState, cmd.followed);
      break;
    }
    case 'modifySpaces': {
      doc.spaces = clonePlainValue(cmd.oldState) || [];
      break;
    }
    case 'modifyAssemblies': {
      doc.assemblies = clonePlainValue(cmd.oldState);
      break;
    }
    // The sheets' names (sets/sheet-names-app.js applySheetNames): the page
    // labels waiting for the save, the bookmarks, the names kept on this device.
    case 'modifySheetNames': {
      setSheetNamesState(doc, cmd.oldState);
      break;
    }
    case 'modifyExtensionState': {
      globalThis.__ocudrawEdition?.undo?.restoreExtensionState?.(doc, cmd.extensionId,
        clonePlainValue(cmd.oldState), clonePlainValue(cmd.oldMeta), 'undo');
      break;
    }
    case 'modifyAnnotationLayers': {
      doc.annotationLayers = clonePlainValue(cmd.oldState);
      break;
    }
    case 'modifyMarkupColumns': {
      restoreMarkupColumnSettings(doc, cmd.oldState);
      break;
    }
    case 'bulkModify': {
      for (const item of cmd.items) restoreById(lookup, item.id, item.oldState);
      break;
    }
    case 'reorderAnnotations': {
      restoreAnnotationOrder(doc, cmd.oldOrder);
      lookup.reset();
      break;
    }
    case 'compound': {
      for (let index = cmd.commands.length - 1; index >= 0; index--) {
        applyUndo(cmd.commands[index], lookup);
      }
      if (Array.isArray(cmd.beforeSelectionIds)) {
        restoreSelectionByIds(doc, cmd.beforeSelectionIds);
      }
      break;
    }
    case 'bulkDelete': {
      // Put every item back at its original index, lowest index first: the
      // same order as one splice per item, worked out on a plain copy and
      // written back with a single splice.
      const itemsByOriginalIndex = [...cmd.items].sort((a, b) => a.index - b.index);
      const list = [...doc.annotations];
      for (const item of itemsByOriginalIndex) {
        const insertIdx = Math.min(item.index, list.length);
        list.splice(insertIdx, 0, item.annotation);
      }
      doc.annotations.splice(0, doc.annotations.length, ...list);
      holdInDocumentState(cmd.items.map(item => item.annotation));
      lookup.reset();
      break;
    }
    case 'bulkAdd': {
      const updates = new Map();
      for (const item of cmd.items) {
        const id = item.annotation.id;
        if (!updates.has(id)) updates.set(id, { items: [], next: 0 });
        updates.get(id).items.push(item);
      }
      // Consume snapshots in removal order, including repeated IDs, just
      // as removeFirstById consumes the matching live annotations.
      for (const annotation of doc.annotations) {
        const queue = updates.get(annotation.id);
        if (queue && queue.next < queue.items.length) {
          queue.items[queue.next++].annotation = historyClone(annotation);
        }
      }
      removeFirstById(doc, cmd.items.map(item => item.annotation.id));
      lookup.reset();
      break;
    }
    case 'addTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      const idx = doc.textEdits.findIndex(e => e.id === cmd.textEdit.id);
      if (idx !== -1) doc.textEdits.splice(idx, 1);
      // Restore original span text in the text layer
      if (cmd.textEdit.originalSpanTexts) {
        const pageNum = cmd.textEdit.page;
        const textLayer = document.querySelector(`.textLayer[data-page="${pageNum}"]`)
          || document.querySelector('.textLayer');
        if (textLayer) {
          const spans = Array.from(textLayer.querySelectorAll('span[data-pdf-transform]'));
          // Find spans matching the edit's PDF position
          const editPdfY = cmd.textEdit.pdfY;
          const editPdfX = cmd.textEdit.pdfX;
          const fontSize = cmd.textEdit.fontSize;
          const tolerance = fontSize * 0.3;
          // Group spans into lines by pdfY
          const lineMap = new Map();
          for (const span of spans) {
            const transform = JSON.parse(span.dataset.pdfTransform);
            const pdfY = transform[5];
            let foundKey = null;
            for (const key of lineMap.keys()) {
              if (Math.abs(pdfY - key) <= tolerance) { foundKey = key; break; }
            }
            if (foundKey !== null) {
              lineMap.get(foundKey).push({ span, pdfX: transform[4], pdfY });
            } else {
              lineMap.set(pdfY, [{ span, pdfX: transform[4], pdfY }]);
            }
          }
          // Match lines from originalSpanTexts to text layer lines
          const origTexts = cmd.textEdit.originalSpanTexts;
          const ls = cmd.textEdit.lineSpacing || fontSize * 1.2;
          for (let li = 0; li < origTexts.length; li++) {
            const expectedY = editPdfY - li * ls;
            let bestLine = null;
            let bestDist = Infinity;
            for (const [key, lineSpans] of lineMap) {
              const dist = Math.abs(key - expectedY);
              if (dist < bestDist) { bestDist = dist; bestLine = lineSpans; }
            }
            if (bestLine && bestDist <= tolerance * 3) {
              bestLine.sort((a, b) => a.pdfX - b.pdfX);
              // Find starting span that matches the edit's pdfX position
              let startIdx = 0;
              let bestXDist = Infinity;
              for (let si = 0; si < bestLine.length; si++) {
                const dist = Math.abs(bestLine[si].pdfX - editPdfX);
                if (dist < bestXDist) { bestXDist = dist; startIdx = si; }
              }
              for (let si = 0; si < origTexts[li].length && (startIdx + si) < bestLine.length; si++) {
                bestLine[startIdx + si].span.textContent = origTexts[li][si];
              }
            }
          }
        }
      }
      break;
    }
    case 'removeTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      const insertIdx = Math.min(cmd.index, doc.textEdits.length);
      doc.textEdits.splice(insertIdx, 0, { ...cmd.textEdit });
      break;
    }
    case 'modifyTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      const idx = doc.textEdits.findIndex(e => e.id === cmd.newTextEdit.id);
      if (idx !== -1) doc.textEdits[idx] = { ...cmd.oldTextEdit };
      break;
    }
    case 'addWatermark': {
      const idx = doc.watermarks.findIndex(w => w.id === cmd.watermark.id);
      if (idx !== -1) doc.watermarks.splice(idx, 1);
      break;
    }
    case 'removeWatermark': {
      const insertIdx = Math.min(cmd.index, doc.watermarks.length);
      doc.watermarks.splice(insertIdx, 0, { ...cmd.watermark });
      break;
    }
    case 'modifyWatermark': {
      const idx = doc.watermarks.findIndex(w => w.id === cmd.id);
      if (idx !== -1) Object.assign(doc.watermarks[idx], cmd.oldState);
      break;
    }
    case 'addBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      const idx = doc.bookmarks.findIndex(b => b.id === cmd.bookmark.id);
      if (idx !== -1) doc.bookmarks.splice(idx, 1);
      break;
    }
    case 'removeBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      for (const bm of cmd.bookmarks) {
        doc.bookmarks.push({ ...bm });
      }
      break;
    }
    case 'modifyBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      const idx = doc.bookmarks.findIndex(b => b.id === cmd.id);
      if (idx !== -1) Object.assign(doc.bookmarks[idx], cmd.oldState);
      break;
    }
  }
}

// Apply redo for a command
function applyRedo(cmd, lookup) {
  const doc = getActiveDocument();
  if (!doc) return;
  if (!lookup) lookup = annotationsById(doc);

  switch (cmd.type) {
    case 'addAnnotation': {
      const restored = cloneAnnotation(cmd.annotation);
      doc.annotations.push(restored);
      holdInDocumentState(restored);
      lookup.reset();
      break;
    }
    case 'deleteAnnotation': {
      const idx = doc.annotations.findIndex(a => a.id === cmd.annotation.id);
      if (idx !== -1) doc.annotations.splice(idx, 1);
      lookup.reset();
      break;
    }
    case 'clearPage': {
      doc.annotations = doc.annotations.filter(a => a.page !== cmd.pageNum);
      lookup.reset();
      break;
    }
    case 'clearAll': {
      doc.annotations = [];
      lookup.reset();
      break;
    }
    case 'modifyAnnotation': {
      restoreById(lookup, cmd.id, cmd.newState);
      break;
    }
    case 'rotatePage': {
      setPageRotation(cmd.pageNum, getPageRotation(cmd.pageNum) + cmd.newRotation - cmd.oldRotation);
      if (cmd.viewports) zetViewports(doc, cmd.pageNum, cmd.viewports.nieuw);
      break;
    }
    case 'modifyMeasureScale': {
      doc.measureScale = clonePlainValue(cmd.newState);
      break;
    }
    case 'modifyPageScales': {
      doc.pageScales = clonePlainValue(cmd.newState);
      break;
    }
    case 'modifySpaces': {
      doc.spaces = clonePlainValue(cmd.newState) || [];
      break;
    }
    case 'modifyAssemblies': {
      doc.assemblies = clonePlainValue(cmd.newState);
      break;
    }
    case 'modifySheetNames': {
      setSheetNamesState(doc, cmd.newState);
      break;
    }
    case 'modifyExtensionState': {
      globalThis.__ocudrawEdition?.undo?.restoreExtensionState?.(doc, cmd.extensionId,
        clonePlainValue(cmd.newState), clonePlainValue(cmd.newMeta), 'redo');
      break;
    }
    case 'modifyAnnotationLayers': {
      doc.annotationLayers = clonePlainValue(cmd.newState);
      break;
    }
    case 'modifyMarkupColumns': {
      restoreMarkupColumnSettings(doc, cmd.newState);
      break;
    }
    case 'bulkModify': {
      for (const item of cmd.items) restoreById(lookup, item.id, item.newState);
      break;
    }
    case 'reorderAnnotations': {
      restoreAnnotationOrder(doc, cmd.newOrder);
      lookup.reset();
      break;
    }
    case 'compound': {
      for (const command of cmd.commands) applyRedo(command, lookup);
      if (Array.isArray(cmd.afterSelectionIds)) {
        restoreSelectionByIds(doc, cmd.afterSelectionIds);
      }
      break;
    }
    case 'bulkDelete': {
      removeFirstById(doc, cmd.items.map(item => item.annotation.id));
      lookup.reset();
      break;
    }
    case 'bulkAdd': {
      for (const item of cmd.items) {
        const restored = cloneAnnotation(item.annotation);
        doc.annotations.push(restored);
        holdInDocumentState(restored);
      }
      lookup.reset();
      break;
    }
    case 'addTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      doc.textEdits.push({ ...cmd.textEdit });
      break;
    }
    case 'removeTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      const idx = doc.textEdits.findIndex(e => e.id === cmd.textEdit.id);
      if (idx !== -1) doc.textEdits.splice(idx, 1);
      break;
    }
    case 'modifyTextEdit': {
      if (!doc.textEdits) doc.textEdits = [];
      const idx = doc.textEdits.findIndex(e => e.id === cmd.oldTextEdit.id);
      if (idx !== -1) doc.textEdits[idx] = { ...cmd.newTextEdit };
      break;
    }
    case 'addWatermark': {
      doc.watermarks.push({ ...cmd.watermark });
      break;
    }
    case 'removeWatermark': {
      const idx = doc.watermarks.findIndex(w => w.id === cmd.watermark.id);
      if (idx !== -1) doc.watermarks.splice(idx, 1);
      break;
    }
    case 'modifyWatermark': {
      const idx = doc.watermarks.findIndex(w => w.id === cmd.id);
      if (idx !== -1) Object.assign(doc.watermarks[idx], cmd.newState);
      break;
    }
    case 'addBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      doc.bookmarks.push({ ...cmd.bookmark });
      break;
    }
    case 'removeBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      const idsToRemove = new Set(cmd.bookmarks.map(b => b.id));
      doc.bookmarks = doc.bookmarks.filter(b => !idsToRemove.has(b.id));
      break;
    }
    case 'modifyBookmark': {
      if (!doc.bookmarks) doc.bookmarks = [];
      const idx = doc.bookmarks.findIndex(b => b.id === cmd.id);
      if (idx !== -1) Object.assign(doc.bookmarks[idx], cmd.newState);
      break;
    }
  }
}

async function refresh() {
  const { refreshAnnotationLayers } = await import('../solid/stores/annotationLayersStore.js');
  refreshAnnotationLayers();
  const { redrawAnnotations, redrawContinuous, updateQuickAccessButtons } = await import('../annotations/rendering.js');
  if (getActiveDocument()?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }
  updateQuickAccessButtons();

  // Refresh bookmarks panel if active
  const { panelShown } = await import('../solid/stores/leftPanelStore.js');
  if (panelShown('bookmarks')) {
    const { updateBookmarksList } = await import('../ui/panels/bookmarks.js');
    updateBookmarksList();
  }
}

// ---- Helper recorders ----

function scheduleStoredGeometry(annotations) {
  const list = (Array.isArray(annotations) ? annotations : [annotations]).filter(Boolean);
  if (list.length === 0) return;
  void import('../annotations/geos-area.js')
    .then((mod) => mod.scheduleAreaRefine(list))
    .catch(() => {});
  void import('../annotations/path-cross.js')
    .then((mod) => {
      mod.scheduleCrossRefine(list);
      mod.scheduleSplitRefine(list);
    })
    .catch(() => {});
  void import('../annotations/count-cover.js')
    .then((mod) => mod.scheduleCountCover(list))
    .catch(() => {});
}

export function recordAdd(annotation) {
  holdInDocumentState(annotation);
  execute({
    type: 'addAnnotation',
    annotation: historyClone(annotation)
  });
  scheduleStoredGeometry(annotation);
}

export function recordDelete(annotation, index) {
  execute({
    type: 'deleteAnnotation',
    annotation: historyClone(annotation),
    index: index
  });
}

export function recordClearPage(pageNum, annotations) {
  const pageAnnotations = rawOf(annotations).filter(a => a.page === pageNum).map(a => historyClone(a));
  if (pageAnnotations.length === 0) return;
  execute({
    type: 'clearPage',
    pageNum,
    annotations: pageAnnotations
  });
}

export function recordClearAll(annotations) {
  if (annotations.length === 0) return;
  execute({
    type: 'clearAll',
    annotations: rawOf(annotations).map(a => historyClone(a))
  });
}

export function recordModify(annotationId, oldState, newState) {
  execute({
    type: 'modifyAnnotation',
    id: annotationId,
    oldState: historyClone(oldState),
    newState: historyClone(newState)
  });
  const ann = getActiveDocument()?.annotations?.find((item) => item.id === annotationId);
  if (ann) scheduleStoredGeometry(ann);
}

// `viewports` ({oud, nieuw}): de meetschalen uit de PDF (/VP) van de pagina
// vóór en na het draaien; rotatePage() draait ze mee (zie pagina-draaien.js).
export function recordPageRotation(pageNum, oldRotation, newRotation, viewports) {
  execute({
    type: 'rotatePage',
    pageNum,
    oldRotation,
    newRotation,
    ...(viewports ? { viewports } : {}),
  });
}

// Record bulk modification (multi-selection drag/resize)
export function recordBulkModify(currentAnnotations, originalAnnotations) {
  if (!currentAnnotations || currentAnnotations.length === 0) return;
  const items = [];
  for (let i = 0; i < currentAnnotations.length; i++) {
    if (originalAnnotations[i]) {
      items.push({
        id: currentAnnotations[i].id,
        oldState: historyClone(originalAnnotations[i]),
        newState: historyClone(currentAnnotations[i])
      });
    }
  }
  if (items.length === 0) return;
  execute({ type: 'bulkModify', items });
  scheduleStoredGeometry(currentAnnotations);
}

// Record bulk deletion (multi-selection delete)
export function recordBulkDelete(annotations) {
  if (!annotations || annotations.length === 0) return;
  const doc = getActiveDocument();
  if (!doc) return;
  const items = annotations.map(ann => ({
    annotation: historyClone(ann),
    index: doc.annotations.indexOf(ann)
  }));
  execute({ type: 'bulkDelete', items });
}

// Record bulk addition (multi-paste)
export function recordBulkAdd(annotations) {
  if (!annotations || annotations.length === 0) return;
  holdInDocumentState(annotations);
  const items = annotations.map(ann => ({
    annotation: historyClone(ann)
  }));
  execute({ type: 'bulkAdd', items });
  scheduleStoredGeometry(annotations);
}

export function recordAnnotationOrder(oldOrder, newOrder) {
  if (!Array.isArray(oldOrder) || !Array.isArray(newOrder)) return;
  if (oldOrder.length !== newOrder.length) return;
  if (oldOrder.every((id, index) => id === newOrder[index])) return;
  execute({
    type: 'reorderAnnotations',
    oldOrder: [...oldOrder],
    newOrder: [...newOrder],
  });
}

export function recordMeasureScale(oldState, newState) {
  if (JSON.stringify(oldState) === JSON.stringify(newState)) return;
  execute({
    type: 'modifyMeasureScale',
    oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState),
  });
}

const sameScale = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// The page scale map Undo returns to. Pages that followed the PDF get no entry
// again, unless the PDF's own scale has changed since (a save writes the newer
// calibration into the file): then they keep the earlier one explicitly.
function restoredPageScales(doc, oldState, followed) {
  const restored = clonePlainValue(oldState);
  if (!followed) return restored;
  // Only what the page scale lookup reads (schaal-op-punt.paginaOfDocumentSchaal).
  const probe = { pageScales: restored, pdfViewports: doc.pdfViewports, measureScale: doc.measureScale };
  let map = restored;
  for (const [page, earlier] of Object.entries(followed)) {
    if (sameScale(paginaOfDocumentSchaal(probe, Number(page)), earlier)) continue;
    map = { ...(map || {}) };
    map[page] = earlier ? { ...earlier, method: earlier.method === 'pdfPage' ? 'ratio' : earlier.method } : null;
    probe.pageScales = map;
  }
  return map;
}

// Per-page scale map (doc.pageScales) before and after a scale change.
// `followed` holds, for pages that had no entry of their own, the scale they
// took from the PDF at the time ({ [page]: scaleData | null }).
export function recordPageScales(oldState, newState, followed = null, { note = null } = {}) {
  if (JSON.stringify(oldState) === JSON.stringify(newState)) return;
  execute({
    type: 'modifyPageScales',
    oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState),
    followed: followed && Object.keys(followed).length ? clonePlainValue(followed) : null,
    ...(historyNote(note) ? { note: historyNote(note) } : {}),
  });
}

// What a step that changes nothing on the drawing says on the status bar when
// it is undone or redone (a kept scale check): `{ undone, redone }` texts.
function historyNote(note) {
  if (!note || typeof note.undone !== 'string' || typeof note.redone !== 'string') return null;
  return { undone: note.undone, redone: note.redone };
}

async function sayHistoryNote(cmd, undone) {
  const text = cmd?.note?.[undone ? 'undone' : 'redone'];
  if (!text) return;
  const { updateStatusMessage } = await import('../ui/chrome/status-bar.js');
  updateStatusMessage(text, 4000);
}

// Stored spaces (doc.spaces, Spaces panel) before and after an edit.
export function recordSpaces(oldState, newState) {
  if (JSON.stringify(oldState) === JSON.stringify(newState)) return;
  execute({
    type: 'modifySpaces',
    oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState),
  });
}

// Stored assemblies (doc.assemblies) before and after an edit of the parts lists.
export function recordAssemblies(oldState, newState) {
  if (JSON.stringify(oldState) === JSON.stringify(newState)) return;
  execute({
    type: 'modifyAssemblies',
    oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState),
  });
}

// Extension-owned PDF workspace state follows the same document history and
// clean point as ordinary annotations. Refuse a stale or background document
// so an asynchronous import cannot record its change on another tab's stack.
export function recordExtensionStateChange(doc, extensionId, oldState, newState,
  { oldMeta = null, newMeta = null } = {}) {
  if (!doc || doc !== getActiveDocument()) return false;
  if (JSON.stringify(oldState) === JSON.stringify(newState)
      && JSON.stringify(oldMeta) === JSON.stringify(newMeta)) return false;
  execute({
    type: 'modifyExtensionState', extensionId,
    oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState),
    oldMeta: clonePlainValue(oldMeta),
    newMeta: clonePlainValue(newMeta),
  });
  return true;
}
export function recordAnnotationLayersChange(doc, oldState, newState) {
  if (!doc || doc !== getActiveDocument()) return false;
  if (JSON.stringify(oldState) === JSON.stringify(newState)) return false;
  execute({ type: 'modifyAnnotationLayers', oldState: clonePlainValue(oldState),
    newState: clonePlainValue(newState) });
  return true;
}

/**
 * Record a change of the Markups list settings (the column slots and the
 * status set, MARKUP_COLUMN_SETTINGS) as an undo step, or as part of the
 * open undo transaction. `before` is markupColumnSettings(doc) taken before
 * the change; the document as it is now is the state after. Refuses a
 * document that is not the one shown, and a change that changed nothing.
 */
export function recordMarkupColumnsChange(doc, before, after = markupColumnSettings(doc)) {
  if (!doc || doc !== getActiveDocument()) return false;
  if (JSON.stringify(before || {}) === JSON.stringify(after || {})) return false;
  execute({ type: 'modifyMarkupColumns', oldState: clonePlainValue(before || {}), newState: clonePlainValue(after || {}) });
  return true;
}

export function beginUndoTransaction() {
  if (undoTransactionDepth === 0) {
    const doc = getActiveDocument();
    undoTransactionCommands = [];
    undoTransactionDocumentId = doc?.id || null;
    undoTransactionBeforeSelectionIds = (doc?.selectedAnnotations || []).map(annotation => annotation.id);
  }
  undoTransactionDepth++;
}

export function endUndoTransaction() {
  if (undoTransactionDepth === 0) return;
  undoTransactionDepth--;
  if (undoTransactionDepth > 0) return;
  const queued = undoTransactionCommands || [];
  const startId = undoTransactionDocumentId;
  const targetDoc = state.documents.find(doc => doc.id === startId);
  const beforeSelectionIds = undoTransactionBeforeSelectionIds || [];
  const afterSelectionIds = (targetDoc?.selectedAnnotations || []).map(annotation => annotation.id);
  undoTransactionCommands = null;
  undoTransactionDocumentId = null;
  undoTransactionBeforeSelectionIds = null;
  // Edits another tab made meanwhile go onto that tab's history, one step each tab.
  const perDocument = new Map();
  for (const { cmd, docId } of queued) {
    if (docId === startId) continue;
    if (!perDocument.has(docId)) perDocument.set(docId, []);
    perDocument.get(docId).push(cmd);
  }
  for (const [docId, list] of perDocument) {
    const other = state.documents.find(doc => doc.id === docId);
    if (other) execute(list.length === 1 ? list[0] : { type: 'compound', commands: list }, other);
  }
  const commands = queued.filter(item => item.docId === startId).map(item => item.cmd);
  if (commands.length === 0 || !targetDoc) return;
  const selectionChanged = beforeSelectionIds.length !== afterSelectionIds.length ||
    beforeSelectionIds.some((id, index) => id !== afterSelectionIds[index]);
  if (commands.length === 1 && !selectionChanged) execute(commands[0], targetDoc);
  else execute({ type: 'compound', commands, beforeSelectionIds, afterSelectionIds }, targetDoc);
}

// Debounced property change recording (for rapid slider/input changes)
let propertyChangeTimer = null;
let pendingPropertyChange = null;

export function recordPropertyChange(annotation) {
  if (!annotation || !annotation.id) return;

  const doc = getActiveDocument();
  if (!doc) return;

  if (pendingPropertyChange &&
      (pendingPropertyChange.docId !== doc.id || pendingPropertyChange.id !== annotation.id)) {
    flushPropertyChange();
  }

  if (!pendingPropertyChange) {
    pendingPropertyChange = {
      id: annotation.id,
      docId: doc.id,
      oldState: historyClone(annotation)
    };
  }

  clearTimeout(propertyChangeTimer);
  const pendingId = annotation.id;
  const pendingDocId = doc.id;
  queueMicrotask(() => {
    if (!pendingPropertyChange ||
        pendingPropertyChange.id !== pendingId ||
        pendingPropertyChange.docId !== pendingDocId) return;
    const targetDoc = state.documents.find(candidate => candidate.id === pendingDocId);
    const current = targetDoc?.annotations.find(candidate => candidate.id === pendingId);
    if (current) pendingPropertyChange.newState = historyClone(current);
  });
  propertyChangeTimer = setTimeout(() => {
    flushPropertyChange();
  }, 400);
}

// A field typed in Properties with several markups selected: the field writes
// on every keystroke and again on Enter and on leaving it. The first write is
// one undo step at once; later writes of the same field to the same selection,
// each within 400 ms of the one before, change that step instead of adding
// steps, so one Undo gives every markup its own value back. Another field,
// another selection, a pause, or any other step starts a new one.
// A write that changes no markup (the value it already had, as Enter or
// leaving the field writes after a pause) is no step at all and leaves the
// markups as they were.
let lastBulkProperty = null;

// Whether two snapshots of a markup hold the same values, field by field and
// exactly (Object.is: no tolerance, no rounding), apart from when it was last
// changed (modifiedAt, at the top level only).
function sameValues(a, b, top = true) {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = (o) => Object.keys(o).filter((k) => !(top && k === 'modifiedAt') && o[k] !== undefined);
  const ka = keys(a);
  const kb = keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameValues(a[k], b[k], false));
}
function unchangedMarkup(current, original) {
  return !!current && !!original && sameValues(historyClone(current), historyClone(original));
}

export function recordBulkPropertyChange(currentAnnotations, originalAnnotations, key = '') {
  if (!currentAnnotations || currentAnnotations.length === 0) return;
  const doc = getActiveDocument();
  if (!doc) return;
  const originalOf = (id) => (originalAnnotations || []).find(o => o?.id === id);
  const unchanged = currentAnnotations.every((ann) => {
    const original = originalOf(ann.id);
    return unchangedMarkup(ann, original);
  });
  if (unchanged) {
    for (const ann of currentAnnotations) {
      const original = originalOf(ann.id);
      if (original && ann.modifiedAt !== original.modifiedAt) ann.modifiedAt = original.modifiedAt;
    }
    return;
  }
  const ids = currentAnnotations.map(a => a.id).join('\u0000');
  const at = Date.now();
  const last = lastBulkProperty;
  const top = undoStackOf(doc).at(-1);
  if (last && top && last.cmd === top && last.docId === doc.id && last.key === key && last.ids === ids
      && at - last.at < 400 && redoStackOf(doc).length === 0) {
    for (const item of top.items) {
      const ann = currentAnnotations.find(a => a.id === item.id);
      if (ann) item.newState = historyClone(ann);
    }
    last.at = at;
    syncModifiedState(doc);
    scheduleStoredGeometry(currentAnnotations);
    return;
  }
  lastBulkProperty = null;
  recordBulkModify(currentAnnotations, originalAnnotations);
  const pushed = undoStackOf(doc).at(-1);
  if (pushed?.type === 'bulkModify') lastBulkProperty = { cmd: pushed, docId: doc.id, key, ids, at };
}

export function flushPropertyChange() {
  lastBulkProperty = null;
  if (!pendingPropertyChange) return;

  const targetDoc = state.documents.find(d => d.id === pendingPropertyChange.docId);
  if (!targetDoc) { pendingPropertyChange = null; return; }

  const current = targetDoc.annotations.find(a => a.id === pendingPropertyChange.id);
  const newState = current ? (pendingPropertyChange.newState || historyClone(current)) : null;
  // A change that changed nothing (the value it already had, as Enter or
  // leaving a field writes after a pause) is no step, and the markup keeps
  // the time it was last changed.
  if (current && unchangedMarkup(newState, pendingPropertyChange.oldState)) {
    if (current.modifiedAt !== pendingPropertyChange.oldState?.modifiedAt) current.modifiedAt = pendingPropertyChange.oldState?.modifiedAt;
  } else if (current) {
    const cmd = {
      type: 'modifyAnnotation',
      id: pendingPropertyChange.id,
      oldState: pendingPropertyChange.oldState,
      newState
    };
    const undoStack = undoStackOf(targetDoc);
    // If clean point was beyond current position, it's now unreachable
    if (targetDoc.savedUndoStackLength > undoStack.length) {
      targetDoc.savedUndoStackLength = -1;
    }
    // The same count and PDF-byte limits as every other command.
    pushUndo(cmd, targetDoc);
    clearRedoStack(targetDoc);
    scheduleStoredGeometry(current);
    // Sync modified state
    const isClean = targetDoc.savedUndoStackLength >= 0 &&
                    undoStack.length === targetDoc.savedUndoStackLength;
    targetDoc.modified = !isClean;
  }

  pendingPropertyChange = null;
  clearTimeout(propertyChangeTimer);
  updateButtons();
}

// Watermark undo/redo helpers
export function recordAddWatermark(watermark) {
  execute({ type: 'addWatermark', watermark: { ...watermark } });
}

export function recordRemoveWatermark(watermark, index) {
  execute({ type: 'removeWatermark', watermark: { ...watermark }, index });
}

export function recordModifyWatermark(id, oldState, newState) {
  execute({ type: 'modifyWatermark', id, oldState: { ...oldState }, newState: { ...newState } });
}

// Bookmark undo/redo helpers
export function recordAddBookmark(bookmark) {
  execute({ type: 'addBookmark', bookmark: { ...bookmark } });
}

export function recordRemoveBookmark(bookmarks) {
  execute({ type: 'removeBookmark', bookmarks: bookmarks.map(b => ({ ...b })) });
}

export function recordModifyBookmark(id, oldState, newState) {
  execute({ type: 'modifyBookmark', id, oldState: { ...oldState }, newState: { ...newState } });
}

// Record a page structure change (insert, delete, reorder) for undo/redo.
// `extra.ocrShift` ({pages, dx, dy}) is set by Shift Page: the pending OCR word
// boxes of those pages moved with the content and move back on undo.
// `extra.doc`: the document changed (default: the active one). `extra.oldPageData`
// and `extra.newPageData` ({pageScales, spaces}): restored by undo and redo.
export function recordPageStructure(oldBytes, oldAnnotations, oldRotations, oldPage, newBytes, newAnnotations, newRotations, newPage, extra = {}) {
  execute({
    type: 'pageStructure',
    oldBytes: oldBytes,
    oldAnnotations: rawOf(oldAnnotations).map(a => ({ ...rawOf(a) })),
    oldRotations: { ...rawOf(oldRotations) },
    oldPage: oldPage,
    newBytes: newBytes,
    newAnnotations: rawOf(newAnnotations).map(a => ({ ...rawOf(a) })),
    newRotations: { ...rawOf(newRotations) },
    newPage: newPage,
    ...(extra.ocrShift ? { ocrShift: { ...extra.ocrShift, pages: [...extra.ocrShift.pages] } } : {}),
    // Which page went where (page-changes.js): announced again on undo and redo.
    ...(extra.pageChange ? { pageChange: extra.pageChange } : {}),
    // The pages whose markups the model held before and after: on undo and
    // redo the other pages are read from the restored file again.
    ...(extra.readBefore ? { readBefore: [...extra.readBefore] } : {}),
    ...(extra.readAfter ? { readAfter: [...extra.readAfter] } : {}),
    ...(extra.oldPageData ? { oldPageData: extra.oldPageData, newPageData: extra.newPageData } : {}),
  }, extra.doc || getActiveDocument());
}
