import { createEffect, createRoot } from 'solid-js';
import { getActiveDocument } from '../core/state.js';
import { rawOf } from '../core/undo-stacks.js';
import { recordModify } from '../core/undo-manager.js';
import { cloneAnnotation } from '../annotations/factory.js';
import { isAnnotationPickableInView } from '../annotations/view-filters.js';
import { distanceLabelBox } from '../annotations/distance-label-hit.js';
import { applyDistanceLabelEdit, distanceLabelEdit } from '../annotations/distance-label-edit.js';
import { paginaNaarClient } from '../pdf/weergave-ruimte.js';
import { isPdfAReadOnly } from '../pdf/loader.js';
import { showProperties } from '../ui/panels/properties-panel.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';

let dismissCurrent = null;
export const distanceLabelEditorOpen = () => dismissCurrent !== null;

function selected(ann, doc) {
  return !!doc && rawOf(doc) === rawOf(getActiveDocument()) && doc.selectedAnnotations?.length === 1
    && rawOf(doc.selectedAnnotations[0]) === rawOf(ann)
    && (doc.viewMode === 'continuous' || doc.currentPage === ann.page)
    && isAnnotationPickableInView(ann) && !isPdfAReadOnly();
}

// Only an explicit submission writes to history. The calculator validates
// the original scale and endpoints, then updates this measurement alone.
export function commitDistanceLabelEdit(ann, text, doc, initial) {
  if (!selected(ann, doc)) return { ok: false, reason: 'selection', message: 'Select one editable measurement.' };
  const before = cloneAnnotation(ann);
  const result = applyDistanceLabelEdit(ann, text, doc, initial);
  if (result.ok && result.changed) {
    recordModify(ann.id, before, ann);
    showProperties(ann);
  }
  return result;
}

function anchor(ann, doc) {
  const box = distanceLabelBox(ann);
  if (!box) return null;
  return paginaNaarClient(ann.page, box.x, box.y, doc);
}

function position(form, point) {
  const margin = 8;
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  const right = left + (viewport?.width || window.innerWidth);
  const bottom = top + (viewport?.height || window.innerHeight);
  const { width, height } = form.getBoundingClientRect();
  const x = Math.max(left + margin, Math.min(right - width - margin, point.x - width / 2));
  const y = point.y + 16 + height + margin <= bottom ? point.y + 16 : point.y - 16 - height;
  form.style.left = `${x}px`;
  form.style.top = `${Math.max(top + margin, Math.min(bottom - height - margin, y))}px`;
}

/** Open at the caption after a tap or from the selected measurement's toolbar. */
export function openDistanceLabelEditor(ann, doc, initial) {
  dismissCurrent?.();
  if (!selected(ann, doc)) return false;
  initial ??= distanceLabelEdit(ann, doc);
  if (!initial.ok) {
    updateStatusMessage(initial.message, 5000);
    return false;
  }
  const point = anchor(ann, doc);
  if (!point) {
    updateStatusMessage('Show the measurement label on the page to edit its length.', 5000);
    return false;
  }

  const restore = document.activeElement;
  const form = document.createElement('form');
  form.className = 'distance-label-editor';
  // A tap inside the form must not trigger the global touch focus release.
  form.setAttribute('data-keep-tap-focus', '');
  form.setAttribute('aria-label', 'Edit length');
  const label = document.createElement('label');
  label.textContent = `Length (${initial.unit})`;
  const input = document.createElement('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.value = initial.text;
  input.setAttribute('aria-describedby', 'distance-label-error');
  label.append(input);
  const apply = document.createElement('button');
  apply.type = 'submit';
  apply.textContent = 'Apply';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const error = document.createElement('div');
  error.id = 'distance-label-error';
  error.setAttribute('role', 'alert');
  form.append(label, apply, cancel, error);
  document.body.append(form);

  const events = new AbortController();
  const { signal } = events;
  let dispose;
  function close(returnFocus = false) {
    if (signal.aborted) return;
    events.abort();
    dispose?.();
    form.remove();
    dismissCurrent = null;
    if (returnFocus && restore?.isConnected) restore.focus?.({ preventScroll: true });
  }
  dismissCurrent = close;
  function reposition() {
    const here = anchor(ann, doc);
    if (here) position(form, here);
    else close();
  }
  function submit() {
    const result = commitDistanceLabelEdit(ann, input.value, doc, initial);
    if (result.ok) { close(true); return; }
    error.textContent = result.message;
    input.setAttribute('aria-invalid', 'true');
    input.focus({ preventScroll: true });
    input.select();
    reposition();
  }

  // Keep normal text selection, clipboard, input undo and Tab navigation.
  // Leaving the editor always cancels, even with a valid, changed value.
  form.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.isComposing) return;
    if (e.key === 'Escape') { e.preventDefault(); close(true); }
    if (e.key === 'Enter' && e.target === input) { e.preventDefault(); submit(); }
  });
  form.addEventListener('submit', e => { e.preventDefault(); submit(); });
  form.addEventListener('focusout', e => { if (!form.contains(e.relatedTarget)) close(); });
  for (const button of [apply, cancel]) {
    button.addEventListener('pointerdown', e => e.preventDefault());
    button.addEventListener('mousedown', e => e.preventDefault());
  }
  cancel.addEventListener('click', () => close(true));
  input.addEventListener('input', () => {
    if (!error.textContent) return;
    error.textContent = '';
    input.removeAttribute('aria-invalid');
    reposition();
  });
  document.addEventListener('pointerdown', e => { if (!form.contains(e.target)) close(); }, { capture: true, signal });
  window.addEventListener('blur', () => close(), { signal });
  window.addEventListener('resize', reposition, { signal });
  window.addEventListener('scroll', reposition, { capture: true, signal });
  window.visualViewport?.addEventListener('resize', reposition, { signal });
  createRoot(stop => {
    dispose = stop;
    createEffect(() => {
      if (!selected(ann, doc)) close();
    });
  });
  position(form, point);
  input.focus({ preventScroll: true });
  input.select();
  return true;
}
