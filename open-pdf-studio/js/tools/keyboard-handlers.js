import { batch } from 'solid-js';
import { rawOf } from '../core/undo-stacks.js';
import { state, getActiveDocument, selectAllOnPage, clearSelection } from '../core/state.js';
import { useNativeClipboard } from '../core/system-clipboard.js';
import { undo, redo, recordAdd, recordModify, recordBulkModify } from '../core/undo-manager.js';
import { cancelActiveStroke } from '../input/pen-touch-input.js';
import { setTool } from './manager.js';
import { setAsDefaultStyle } from '../core/preferences.js';
import { getAnnotationType } from '../plugins/annotation-type-registry.js';
import { copyAndMove } from './edit-ops.js';
import { showNewDocDialog } from '../ui/chrome/dialogs.js';
import { copyAnnotation, copyAnnotations, pasteAnnotation, pasteAnnotations } from '../annotations/clipboard.js';
import { copyRegionSelection, pasteRegion, regionPasteIsLatest } from '../annotations/region-clipboard.js';
import { hasRegionSelection } from './region-selection.js';
import { redrawAnnotations, redrawContinuous } from '../annotations/rendering.js';
import { applyMove } from '../annotations/transforms.js';
import { cloneAnnotation } from '../annotations/factory.js';
import { openPDFFile, isPdfAReadOnly } from '../pdf/loader.js';
import { actualSize, fitWidth, fitPage, goToPage } from '../pdf/renderer.js';
import { draaiVanafKnop } from '../pdf/pagina-draaien.js';
import { weergaveVectorNaarPagina } from '../pdf/weergave-ruimte.js';
import { activeTab } from '../solid/stores/leftPanelStore.js';
import { savePDF, savePDFAs } from '../pdf/saver.js';
import { toggleAnnotationsListPanel } from '../ui/panels/annotations-list.js';
import { switchRibbonTab as switchToTab } from '../bridge.js';
import { openFindBar, closeFindBar, onFindNext } from '../search/find-bar.js';
import { closeActiveTab } from '../ui/chrome/tabs.js';
import { hideProperties, showProperties, showMultiSelectionProperties, togglePropertiesPanel } from '../ui/panels/properties-panel.js';
import { wisselTagEnRuimte } from '../plattegrond/ruimte-selectie.js';
import { openDialog, getDialogs } from '../bridge.js';
import { getTool } from './tool-registry.js';
import { snapToggleForKey, toggleSnapPreference } from './snap-toggles.js';
import { resolvePointerCoords, buildToolContext, isModalOpen } from './tool-context.js';
import { tryStartGMove, isGMoveModeActive } from './g-move-mode.js';
import { tryStartGRotate, isGRotateModeActive } from './g-rotate-mode.js';
import { toggleFullscreen, exitFullscreen, getFullscreenState } from '../ui/chrome/fullscreen.js';
import { typeLengthActive, consumeKey as typeLengthConsumeKey, typeLengthCursor } from './type-length-input.js';
import { startGripLengteInvoer, cancelPointerGesture } from './tool-dispatcher.js';
import { tabDoorOnderdelen, verwijderOnderdeel } from '../gevelelement/app-bewerking.js';
import { gevelPreset } from '../gevelelement/herkenning.js';
import { isTextAnchored, expandCorrectionGroups, replaceParentOf } from '../annotations/corrections/model.js';
import { deleteAnnotationsWithUndo } from '../annotations/mutations.js';
import { editableOnLayers } from '../annotations/annotatie-lagen.js';
import { resolveShortcut, resolveRegistryShortcut, singleLetterEntry, MEASURE_TOOL_NAMES, eventKeys, myToolsSlotForKey, isTextEntryTarget } from './shortcut-table.js';
import { shouldHandleGlobalKey } from '../ui/chrome/global-key-guard.js';
import { getCommand, runCommand } from '../solid/commands/registry.js';
import { useMyToolsSlot } from './tool-chest-use.js';
import { pickAndAddImage } from '../annotations/image-drop.js';
import { createCollection, explodeCollection } from '../annotations/segment-ops.js';
import { startFormatPainter } from './tools/format-painter-tool.js';

function redraw() {
  if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
}

// Edits and undo steps stay synchronous. Like a drag, repeated arrows only
// need to paint the latest position once per frame. Refresh the index and
// panels after the last step, even if the keyup went to another window.
let nudgeTarget = null;
let nudgeFramePending = false;
let nudgeTimer = 0;

function paintNudgeFrame() {
  nudgeFramePending = false;
  if (!nudgeTarget || getActiveDocument() !== nudgeTarget) return;
  if (nudgeTarget.viewMode === 'continuous') redrawContinuous(true);
  else redrawAnnotations(true, { movingSelection: true });
}

function finishNudge() {
  const doc = nudgeTarget;
  nudgeTarget = null;
  nudgeTimer = 0;
  if (doc && getActiveDocument() === doc) redraw();
}

function redrawNudge(doc) {
  if (typeof requestAnimationFrame !== 'function') return redraw();
  nudgeTarget = doc;
  if (!nudgeFramePending) {
    nudgeFramePending = true;
    requestAnimationFrame(paintNudgeFrame);
  }
  if (nudgeTimer) clearTimeout(nudgeTimer);
  nudgeTimer = setTimeout(finishNudge, 120);
}

// Paginarotatie via sneltoets. Zelfde undo-bare pad als de draaiknoppen op de
// tabbladen Beeld en Organiseren (pagina-draaien.js, #464).
const rotateCurrentPageBy = (delta) => draaiVanafKnop(delta);

// Live preview while TYPING a measurement: re-fire the normal pointermove
// pipeline at the last known cursor position so the active tool re-renders
// its rubber-band with the new constrained length ("5" → "50" → "500" grows
// on screen as you type). One generic mechanism for every tool — line,
// arrow, dimension, area, hatch area, polyline — no per-tool preview code.
function _refreshTypeLengthPreview(srcEvent) {
  try {
    const pos = typeLengthCursor();
    if (!pos || (pos.x === 0 && pos.y === 0)) { redraw(); return; }
    let target = document.elementFromPoint(pos.x, pos.y);
    target = target && target.closest
      ? (target.closest('#annotation-canvas') || target.closest('.annotation-canvas'))
      : null;
    if (!target) target = document.getElementById('annotation-canvas');
    if (!target) { redraw(); return; }
    const ev = new PointerEvent('pointermove', {
      clientX: pos.x,
      clientY: pos.y,
      bubbles: true,
      cancelable: true,
      pointerType: 'mouse',
      shiftKey: !!srcEvent?.shiftKey,
      ctrlKey: !!srcEvent?.ctrlKey,
      altKey: !!srcEvent?.altKey,
    });
    target.dispatchEvent(ev);
  } catch (_) {
    redraw();
  }
}

// ── Escape → tool-afronding (GitHub #273) ─────────────────────────────────
// Bouw een VOLWAARDIGE tool-context voor de Escape-afhandeling, zodat een
// tool zijn onEscape-hook met exact dezelfde context kan draaien als de
// rechtermuisklik-afronding in de dispatcher (createAnnotation, recordAdd,
// createMeasureAreaAnnotation, redraw, ...). De coördinaten komen van de
// laatst bekende cursorpositie (typeLengthCursor-tracker); de afrondroutines
// gebruiken die niet voor het committen zelf.
function _buildEscapeToolContext() {
  try {
    const pos = typeLengthCursor();
    let target = null;
    if (pos && (pos.x || pos.y) && document.elementFromPoint) {
      const el = document.elementFromPoint(pos.x, pos.y);
      target = el && el.closest
        ? (el.closest('#annotation-canvas') || el.closest('.annotation-canvas'))
        : null;
    }
    if (!target) {
      target = document.getElementById('annotation-canvas')
        || document.querySelector('.annotation-canvas');
    }
    if (!target) return null;
    const fakeEvent = {
      clientX: pos ? pos.x : 0,
      clientY: pos ? pos.y : 0,
      button: 2,
      detail: 0,
      target,
      shiftKey: false, ctrlKey: false, altKey: false, metaKey: false,
      preventDefault() {}, stopPropagation() {},
    };
    const coords = resolvePointerCoords(fakeEvent);
    return buildToolContext(fakeEvent, coords);
  } catch (_) {
    return null;
  }
}

// ── CAD-style two-letter command chords (AutoCAD-style command line) ──
// Map of command → action. Two-letter codes win over one-letter codes; if a
// one-letter prefix is also a valid command, the timeout fires it after CHORD_MS.
// A single letter that starts a chord (T, E, C, M, R) is also an external editor tool key
// in shortcut-table.js: that tool switches at once (provisionally), and when
// the chord completes the previous tool comes back before the chord runs.
const CAD_CHORDS = {
  'tr': () => setTool('trim'),
  'ex': () => setTool('extend'),
  'tx': () => setTool('textbox'),
  'cs': () => createSimilarFromSelection(),
  // 'mv' = Move: same engine as the G key, but AutoCAD-style — first click
  // picks the (object-snapped) BASE point, second click drops. ALL
  // interactive moving funnels through g-move-mode.js (one move session,
  // applyMove as the single per-type primitive).
  'mv': () => tryStartGMove({ basePoint: true }),
  // 'tl' = Toggle Lineweight display (CAD LWDISPLAY): draw everything with a
  // max 1pt hairline instead of true widths. Pure display toggle —
  // annotation lineWidth values stay untouched.
  'tl': () => {
    state.preferences.thinLines = !state.preferences.thinLines;
    // '[render]' prefix lands in the MCP console ring → observable in tests.
    console.log('[render] thinLines =', state.preferences.thinLines);
    import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
    redraw();
  },
  // 'co' = Copy: duplicate + move via the EDIT-OPS layer (edit-ops.js) —
  // the one place where target resolution, cloning and the move session
  // live. Never reimplement copying per-tool or per-type.
  'co': () => copyAndMove(),
  // 'ro' = Rotate: interactive rotate session around the joint selection
  // centre (g-rotate-mode.js — applyRotateGeneric as the single per-type
  // primitive, same walker tables as move). Shift = angle snap.
  'ro': () => tryStartGRotate(),
  // Reserved for future: 'l' line, 'c' circle, 'mi' mirror, 'ar' array, etc.
};

// "CS" — Create Similar (BricsCAD-style): take the selected annotation,
// persist its style as the default for its type, and activate the tool that
// draws that type. The next annotation the user draws comes out identical in
// style to the selected one. Works for every annotation type that has a
// matching tool (which is all built-ins: annotation.type === tool name).
function createSimilarFromSelection() {
  const doc = getActiveDocument();
  const selArr = doc?.selectedAnnotations || [];
  const sel = selArr.length >= 1 ? selArr[0] : (doc?.selectedAnnotation || null);
  if (!sel) return; // nothing selected → no-op

  // Style of the selected annotation becomes the tool default for its type
  // (same mechanism as the context-menu "Set as Default Style").
  try { setAsDefaultStyle(sel); } catch (_) {}

  // Walls carry their material + thickness through toolOverrides (the same
  // channel the palette uses) so the NEXT wall comes out identical.
  if (sel.type === 'wall') {
    state.toolOverrides = {
      wallPattern: sel.hatchPattern || 'nen47-metselwerk-baksteen',
      wallDikteMm: sel.dikteMm || 100,
      wallIsolatieType: sel.isolatieType,
    };
  }

  // Built-in annotation types share their tool's name; plugin types resolve
  // via the annotation-type registry (the dispatcher handles those tools).
  const toolName = sel.type;
  if (getTool(toolName) || getAnnotationType(toolName)) {
    setTool(toolName);
  }
}
const CHORD_MS = 1200;
let _chordBuffer = '';
let _chordTimer = null;
// Tool before a provisional single-letter switch (see CAD_CHORDS).
let _chordPrevTool = null;

function _resetChord() {
  _chordBuffer = '';
  _chordPrevTool = null;
  if (_chordTimer) { clearTimeout(_chordTimer); _chordTimer = null; }
}

// Returns true if the keystroke was consumed by the chord system.
// `provisional`: the single-key action of this letter, run at once when the
// letter only starts a chord.
function _cadChordTry(letter, provisional) {
  // G (move / snapshot) and A (arc mode while drawing, Arrow otherwise) never
  // start a chord.
  if (letter === 'g' || letter === 'a') return false;

  const next = _chordBuffer + letter;

  // Langere chords winnen van korte: een exacte match vuurt alleen direct
  // als hij GEEN prefix van een langere chord is ('t' wacht dus op de
  // time-out zodat 'tr'/'tx'/'tl' bereikbaar blijven).
  const isPrefix = Object.keys(CAD_CHORDS).some(k => k.startsWith(next) && k !== next);

  // Exact match zonder langere kandidaat: fire and clear.
  if (CAD_CHORDS[next] && !isPrefix) {
    const prevTool = _chordPrevTool;
    _resetChord();
    if (prevTool && state.currentTool !== prevTool) setTool(prevTool);
    try { CAD_CHORDS[next](); } catch (_) {}
    return true;
  }

  // Prefix of some longer chord? Buffer and wait.
  if (isPrefix) {
    const first = _chordBuffer === '';
    _chordBuffer = next;
    if (first && provisional) {
      const prevTool = state.currentTool;
      if (provisional()) _chordPrevTool = prevTool;
    }
    if (_chordTimer) clearTimeout(_chordTimer);
    _chordTimer = setTimeout(() => {
      // Timeout: if the buffer itself is a valid (single-letter) command, fire it.
      if (CAD_CHORDS[_chordBuffer]) {
        try { CAD_CHORDS[_chordBuffer](); } catch (_) {}
      }
      _resetChord();
    }, CHORD_MS);
    return true;
  }

  // No match and not a prefix → reset and let the keystroke fall through.
  _resetChord();
  return false;
}

// Handle keydown events
// Typing in a text entry (input, textarea, select, contenteditable such as the
// PDF text editor): isTextEntryTarget in shortcut-table.js. Single-key
// shortcuts and Space never interrupt it; a focused <select> keeps its arrows.

// Lock / unlock the selection in one undo step: lock all when any is
// unlocked, otherwise unlock all (the external editor Ctrl+Shift+L).
function toggleLockSelection() {
  const doc = getActiveDocument();
  const sel = (doc?.selectedAnnotations || []).filter(Boolean);
  if (sel.length === 0 || isPdfAReadOnly()) return;
  const lock = sel.some(a => !a.locked);
  const originals = sel.map(a => cloneAnnotation(a));
  const now = new Date().toISOString();
  for (const a of sel) { a.locked = lock; a.modifiedAt = now; }
  recordBulkModify(sel, originals);
  if (sel.length === 1) showProperties(sel[0]);
  else showMultiSelectionProperties();
  redraw();
}

// Commands of the shortcut table (shortcut-table.js `command`).
const TABLE_COMMANDS = {
  pickImage: () => { if (!isPdfAReadOnly()) pickAndAddImage(); },
  lastMeasure: () => setTool(MEASURE_TOOL_NAMES.includes(state.lastMeasureTool)
    ? state.lastMeasureTool : 'measureDistance'),
  group: () => { if (!isPdfAReadOnly()) createCollection(); },
  ungroup: () => { if (!isPdfAReadOnly()) explodeCollection(); },
  toggleLock: () => toggleLockSelection(),
  formatPainter: () => { if (!isPdfAReadOnly()) startFormatPainter(); },
  // Digit keys 1-9, 0: My Tools slots 1-10 (the external editor). An empty slot does nothing.
  myToolsSlot: (keys) => useMyToolsSlot(myToolsSlotForKey(keys)),
};

// Run a shortcut-table entry; false when it does not apply (no PDF open, or
// the command reports false). `keys` is the pressed binding ('3').
function runTableShortcut(entry, keys) {
  if (!entry || !getActiveDocument()?.pdfDoc) return false;
  if (entry.tool) {
    setTool(entry.tool);
    return true;
  }
  const command = TABLE_COMMANDS[entry.command];
  if (!command) return false;
  return command(keys) !== false;
}

export async function handleKeydown(e) {
  const ctrl = e.ctrlKey || e.metaKey;
  const shift = e.shiftKey;
  const shortcutKey = typeof e.key === 'string' ? e.key.toLowerCase() : '';

  // The on-screen keyboard composes text (IME): its keydowns are not
  // shortcuts (Android reports them as key "Unidentified", keyCode 229).
  if (e.isComposing || e.key === 'Unidentified' || e.keyCode === 229) return;

  // An open modal dialog owns the keyboard: nothing acts on the drawing
  // behind it. Escape has its own ladder below, which also yields to modals.
  if (e.key !== 'Escape' && !shouldHandleGlobalKey(e, { modalOpen: isModalOpen })) return;

  // Allow certain shortcuts even when in input fields
  const isInInput = isTextEntryTarget(e.target);
  const isFindInput = e.target.id === 'find-input';

  // Keep Select All scoped to an active text-edit session, even when focus
  // temporarily moved to the properties panel or the document itself.
  if (ctrl && !shift && !e.altKey && shortcutKey === 'a'
      && (state.isEditingText || state.pdfTextEditState)) {
    const editor = document.querySelector('.inline-text-editor, .pdf-text-editor');
    if (editor) {
      e.preventDefault();
      e.stopPropagation();
      editor.focus();
      if (typeof editor.select === 'function') {
        editor.select();
      } else {
        // contenteditable: selecteer de volledige editor-inhoud
        const range = document.createRange();
        range.selectNodeContents(editor);
        const sel = window.getSelection();
        if (sel) { sel.removeAllRanges(); sel.addRange(range); }
      }
      return;
    }
  }

  // Handle find-related shortcuts even in inputs
  if (ctrl && e.key === 'f') {
    e.preventDefault();
    openFindBar();
    return;
  }



  if (e.key === 'F3' && !isFindInput) {
    e.preventDefault();
    if (e.shiftKey) {
      // Shift+F3: toggle master Object Snap (OSNAP) setting
      try {
        state.preferences.enableObjectSnap = !state.preferences.enableObjectSnap;
        import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
      } catch (_) {}
      return;
    }
    if (state.search.isOpen) {
      onFindNext();
    } else {
      openFindBar();
    }
    return;
  }

  // Skip other shortcuts if typing in an input field (except find input which handles its own keys)
  if (isInInput && !isFindInput) {
    return;
  }

  // Menu, panel and workspace keys run their command-registry command
  // (shortcut-table.js entries with `run`); no open PDF needed.
  const registryEntry = resolveRegistryShortcut(e);
  if (registryEntry && getCommand(registryEntry.run)) {
    e.preventDefault();
    runCommand(registryEntry.run);
    return;
  }

  // Type-length capture (CAD-style "type length"). Active when a tool that
  // supports it has called enterTypeLengthMode after committing the start
  // point. We forward digits / '.' / ',' / Backspace / Enter / Escape to the
  // capture module. Enter triggers the active tool's _typeLengthCommit hook
  // (set by the tool when it activates the mode).
  // NOTE: this runs before any tool's own onKeyDown, so while a length is
  // being typed, Backspace edits the typed digits (handled below) instead
  // of falling through to a tool's own Backspace binding (e.g. the filled-
  // area tool's "undo last point"). That's intentional — deleting a typo
  // in the number you're mid-typing should not also delete a vertex.
  // Tijdens het slepen van een eindpunt-handvat (maatlijn, lijn, pijl) opent
  // het eerste cijfer dezelfde invoer; het vaste eindpunt is dan het anker.
  if (!ctrl && !e.altKey) startGripLengteInvoer(e.key);
  if (typeLengthActive()) {
    const result = typeLengthConsumeKey(e.key);
    if (result.handled) {
      e.preventDefault();
      if (result.committed && typeof state._typeLengthCommit === 'function') {
        state._typeLengthCommit(result.length);
      } else {
        // Buffer changed → re-run the tool's preview at the current cursor so
        // the rubber-band live-updates to the typed length while typing.
        _refreshTypeLengthPreview(e);
      }
      return;
    }
  }

  // A — in edit-contour mode, toggle "next inserted vertex is an arc vertex"
  // flag. The flag is consumed (reset) by select-tool.js when an edge-midpoint
  // click inserts a new vertex.
  if ((e.key === 'a' || e.key === 'A') && !ctrl && !e.altKey && !shift && state.editingContour) {
    e.preventDefault();
    state._editArcMode = !state._editArcMode;
    redraw();
    return;
  }

  // Tab op een ruimtetag of ruimte (plattegrond): wissel tussen de tag en
  // zijn ruimte - een ruimte is met een klik niet te pakken.
  if (e.key === 'Tab' && !ctrl && !e.altKey && !shift && wisselTagEnRuimte()) {
    e.preventDefault();
    return;
  }

  // Tab — toggle "edit contour" mode for a single selected filledArea annotation
  if (e.key === 'Tab' && !ctrl && !e.altKey) {
    const _doc = getActiveDocument();
    const _sel = _doc ? _doc.selectedAnnotations : [];
    if (_sel.length === 1 && _sel[0].type === 'filledArea') {
      e.preventDefault();
      if (state.editingContour === _sel[0].id) {
        state.editingContour = null;
        state._editArcMode = false;
      } else {
        state.editingContour = _sel[0].id;
      }
      redraw();
      return;
    }
    // Gevelelement (vliesgevel/kozijn): Tab loopt door de onderdelen —
    // stijlen, dan panelen, dan weer het geheel; Shift+Tab terug. Zonder
    // selectie geldt het element onder de aanwijzer.
    if (tabDoorOnderdelen(shift ? -1 : 1)) {
      e.preventDefault();
      return;
    }
  }

  // G-key Blender-style move mode (issue #210) — only trigger when not already
  // in G-mode (g-move-mode.js intercepts subsequent keys at capture phase).
  // Only with an explicit selection: without one, G is Snapshot (the external editor, see
  // shortcut-table.js), also while the pointer hovers a markup.
  if (!ctrl && !shift && !e.altKey && !isGMoveModeActive() && !isGRotateModeActive() && (e.key === 'g' || e.key === 'G')
      && (getActiveDocument()?.selectedAnnotations || []).length > 0) {
    if (tryStartGMove()) {
      e.preventDefault();
      return;
    }
  }

  // CAD-style two-letter command chords (AutoCAD-style: "TR"=Trim, "EX"=Extend,
  // "L"=Line, "C"=Circle, "M"=Move, "CO"=Copy, "TR"=Trim, "EX"=Extend, ...).
  // Buffer alphabetic keys for ~1.2s; on each keystroke check for a match.
  // No modifier keys (ctrl/alt) and not while a tool is mid-operation.
  if (!ctrl && !e.altKey && !shift && /^[a-zA-Z]$/.test(e.key) && !isGMoveModeActive() && !isGRotateModeActive() && !typeLengthActive()) {
    const letterEntry = singleLetterEntry(e.key);
    if (_cadChordTry(e.key.toLowerCase(), letterEntry && !e.repeat ? () => runTableShortcut(letterEntry) : null)) {
      e.preventDefault();
      return;
    }
  }

  // Find input handles Enter, Shift+Enter, and Escape internally
  if (isFindInput) {
    return;
  }

  // Delegate keydown to active tool (e.g. arc mode toggle for measureArea)
  const _activeTool = getTool(state.currentTool);
  if (_activeTool && _activeTool.onKeyDown) {
    // Finishing a path from the keyboard must record the same edit as a pointer finish.
    const _keyCtx = { state, redraw, recordAdd, scale: getActiveDocument()?.scale || 1 };
    _activeTool.onKeyDown(_keyCtx, e);
    if (e.defaultPrevented) return;
  }

  // Shortcut table (shortcut-table.js): the external editor tool keys, measure keys and the
  // markup edit keys. Before the Ctrl chain below, so Ctrl+Shift+L is not
  // read as Ctrl+L.
  const tableEntry = resolveShortcut(e);
  if (tableEntry && runTableShortcut(tableEntry, eventKeys(e))) {
    e.preventDefault();
    return;
  }

  // File shortcuts
  if (ctrl && e.key === 'n') {
    e.preventDefault();
    showNewDocDialog();
  } else if (ctrl && e.key === 'o') {
    e.preventDefault();
    openPDFFile();
  } else if (ctrl && shift && e.key === 'S') {
    e.preventDefault();
    savePDFAs();
  } else if (ctrl && e.key === 's') {
    e.preventDefault();
    savePDF();
  } else if (ctrl && e.key === 'w') {
    e.preventDefault();
    closeActiveTab();
  }
  // Ctrl+P is intercepted earlier in the capture phase (main.js
  // disableBrowserShortcuts) so it can suppress WebView2's native print
  // dialog; handling it here as well would open ours twice.

  // Edit shortcuts
  else if (ctrl && !e.altKey && !shift && shortcutKey === 'z') {
    e.preventDefault();
    undo();
  } else if (ctrl && shortcutKey === 'y') {
    e.preventDefault();
    redo();
  } else if (ctrl && !e.altKey && shift && shortcutKey === 'z') {
    e.preventDefault();
    redo();
  } else if (ctrl && !shift && e.key === 'a') {
    // Ctrl+A: Select all annotations on current page
    e.preventDefault();
    const _selDoc = getActiveDocument();
    if (_selDoc?.pdfDoc) {
      selectAllOnPage();
      const _selAnns = _selDoc.selectedAnnotations;
      if (_selAnns.length === 1) {
        showProperties(_selAnns[0]);
      } else if (_selAnns.length > 1) {
        showMultiSelectionProperties();
      }
      redraw();
    }
  } else if (e.key === 'Delete') {
    e.preventDefault();
    if (isPdfAReadOnly()) { /* block */ }
    else if ((getActiveDocument()?.selectedAnnotations || []).length > 0) {
      // The document this Delete is for; after each await below the user may
      // have switched or closed tabs, and then nothing is deleted.
      const delDoc = getActiveDocument();
      const stillActive = () => getActiveDocument() === delDoc && state.documents.includes(delDoc);
      // Een vervanging (#508) telt met beide helften, ook in de vraag.
      // Markeringen op een verborgen of vergrendelde laag (#468) blijven staan.
      const selected = expandCorrectionGroups(delDoc.annotations,
        editableOnLayers(delDoc, [...delDoc.selectedAnnotations]).filter(a => !a.locked && !a.readOnly));
      if (selected.length === 0) return;
      // Gevelelement met een geselecteerd onderdeel: Delete verwijdert de
      // STIJL (velden samengevoegd) of zet het standaardpaneel terug — nooit
      // per ongeluk het hele element.
      if (selected.length === 1 && gevelPreset(selected[0]) && selected[0].selectedSub) {
        if (!selected[0].locked && verwijderOnderdeel(selected[0])) return;
        if (selected[0].locked) return;
      }
      // Systeem-sub-element geselecteerd: Delete reset het ONDERDEEL naar
      // het type-default (paneel-override weg = tegel/typedefault; rand-
      // override weg = profiel van het type) en verwijdert NOOIT per
      // ongeluk het hele component. Rasterlijn: niets te resetten —
      // consumeren zodat het component blijft staan.
      if (selected.length === 1 && selected[0].type === 'systeemraster'
          && selected[0].selectedSub) {
        const subAnn = selected[0];
        const sub = subAnn.selectedSub;
        if (!subAnn.locked) {
          const { setPaneelType, setRandProfiel, removeSparing } =
            await import('../annotations/systeemraster.js');
          if (!stillActive()) return;
          const before = cloneAnnotation(subAnn);
          if (sub.kind === 'paneel') setPaneelType(subAnn, sub.ix, sub.iy, 'tegel');
          else if (sub.kind === 'rand') setRandProfiel(subAnn, sub.seg, null);
          else if (sub.kind === 'sparing') {
            // Delete op een sparing VERWIJDERT de sparing zelf.
            removeSparing(subAnn, sub.id);
            subAnn.selectedSub = null;
          }
          subAnn.modifiedAt = new Date().toISOString();
          recordModify(subAnn.id, before, cloneAnnotation(subAnn));
          showProperties(subAnn);
          redraw();
        }
        return;
      }
      // Single locked check. Een vervanging (#508) telt als één annotatie:
      // vergrendeld als een van beide helften vergrendeld is.
      if ((selected.length === 1 || replaceParentOf(selected, delDoc.annotations)) && selected.some(a => a.locked)) return;

      // Confirmation dialog
      {
        const { showConfirm } = await import('../ui/chrome/confirm-dialog.js');
        const msg = selected.length > 1
          ? `Delete ${selected.length} annotations?`
          : 'Delete this annotation?';
        const title = selected.length > 1 ? 'Delete Annotations' : 'Delete Annotation';
        const confirmed = await showConfirm({ title, message: msg, confirm: 'delete', destructive: true, preferenceKey: 'confirmBeforeDelete' });
        if (!confirmed || !stillActive()) return;
        const current = new Set(delDoc.annotations);
        if (selected.some(a => !current.has(a) || a.locked || a.readOnly)) return;
      }

      // Een vervanging (#508) gaat in haar geheel, met één ongedaan-stap.
      deleteAnnotationsWithUndo(delDoc, selected);
      clearSelection();
      hideProperties();
      redraw();
    }
  }
  // Arrow keys: nudge selected annotations (skip when Ctrl held)
  else if (!ctrl && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
    if (isPdfAReadOnly()) { /* block nudge */ }
    else if ((getActiveDocument()?.selectedAnnotations || []).length > 0 && getActiveDocument()?.pdfDoc) {
      // Text markup annotations (and carets, #508) are anchored to text — skip nudge
      const movable = editableOnLayers(getActiveDocument(), getActiveDocument().selectedAnnotations)
        .filter(a => !a.locked && !a.readOnly && !a.hidden && !isTextAnchored(a));
      if (movable.length === 0) return;

      e.preventDefault();
      const nudgeDoc = getActiveDocument();
      const step = (shift ? 10 : 1) / (nudgeDoc?.scale || 1);
      let dx = 0, dy = 0;
      if (e.key === 'ArrowLeft') dx = -step;
      else if (e.key === 'ArrowRight') dx = step;
      else if (e.key === 'ArrowUp') dy = -step;
      else if (e.key === 'ArrowDown') dy = step;
      // De pijl wijst een richting op het SCHERM aan; bij een gedraaide
      // weergave (#200) is dat op de pagina een andere richting.
      ({ x: dx, y: dy } = weergaveVectorNaarPagina(dx, dy, nudgeDoc));

      // applyMove also changes nested points in place (e.g. an angle's
      // vertex). Snapshot their values before the first selected item moves.
      const originals = movable.map(a => cloneAnnotation(rawOf(a)));
      batch(() => {
        for (const ann of movable) applyMove(ann, dx, dy);
        if (movable.length > 1) recordBulkModify(movable, originals);
        else recordModify(movable[0].id, originals[0], movable[0]);
      });
      redrawNudge(nudgeDoc);
    }
    // Inhoudsopgave (TOC / bladwijzers) actief → met pijl omhoog/omlaag pagina-voor-
    // pagina door het document lopen i.p.v. de bladwijzerlijst te scrollen (GitHub #248).
    // Draait alleen als de nudge de toets niet al gebruikte (geen selectie) — ook read-only.
    if (!e.defaultPrevented && (e.key === 'ArrowDown' || e.key === 'ArrowUp')
        && ['thumbnails', 'bookmarks'].includes(activeTab())
        && !['INPUT', 'TEXTAREA'].includes(e.target?.tagName) && !e.target?.isContentEditable) {
      e.preventDefault();
      const navDoc = getActiveDocument();
      if (navDoc?.pdfDoc) {
        const total = navDoc.pdfDoc.numPages || 1;
        const cur = navDoc.currentPage || 1;
        const next = e.key === 'ArrowDown' ? Math.min(total, cur + 1) : Math.max(1, cur - 1);
        if (next !== cur) goToPage(next, { step: true });
      }
    }
  }

  // Ctrl+Shift+C was Clear Page; it belongs to Format Painter now (the external editor).
  // Clear Page stays on the ribbon.
  else if (ctrl && !shift && (e.key === 'x' || e.key === 'X')) {
    // Knippen: kopieer de selectie naar het interne klembord (en, voor
    // afbeeldingen, naar het systeemklembord) en verwijder haar daarna.
    // Zonder deze tak deed Ctrl+X niets — knippen bestond alleen als naam.
    // Geen bevestigingsdialoog: het geknipte zit op het klembord en de
    // verwijdering loopt via het gewone undo-pad.
    const cutDoc = getActiveDocument();
    // Een vervanging (#508) wordt in haar geheel geknipt.
    // Markeringen op een verborgen of vergrendelde laag (#468) blijven staan.
    const cutKeuze = cutDoc ? editableOnLayers(cutDoc, [...(cutDoc.selectedAnnotations || [])]) : [];
    const cutSel = cutDoc ? expandCorrectionGroups(cutDoc.annotations, cutKeuze) : [];
    if (cutSel.length > 0) {
      e.preventDefault();
      if (isPdfAReadOnly()) return;
      if (cutSel.some(a => a.locked || a.readOnly)) return;
      if (cutSel.length > 1) copyAnnotations(cutSel);
      else copyAnnotation(cutSel[0]);
      deleteAnnotationsWithUndo(cutDoc, cutSel);
      clearSelection();
      hideProperties();
      redraw();
    } else if (hasRegionSelection()) {
      // Geen markeringen maar een selectiegebied: dat deel van het blad gaat
      // als vectorknipsel op het klembord. Het blad zelf blijft zoals het is.
      e.preventDefault();
      void copyRegionSelection();
    }
  } else if (ctrl && !shift && e.key === 'c') {
    // Copy selected annotations (if none selected, let native copy handle text selection)
    const _copyDoc = getActiveDocument();
    const selected = _copyDoc ? _copyDoc.selectedAnnotations : [];
    if (selected.length > 0) {
      e.preventDefault();
      if (selected.length > 1) copyAnnotations(selected);
      else copyAnnotation(selected[0]);
    } else if (hasRegionSelection()) {
      e.preventDefault();
      void copyRegionSelection();
    }
  } else if (ctrl && shift && (e.key === 'V' || e.key === 'v')) {
    // Plakken op plaats (paste in place) — GitHub #269: plak het interne
    // clipboard op de HUIDIGE pagina op exact de gekopieerde coördinaten.
    // preventDefault mag hier wél — dit pad gebruikt alleen het interne
    // annotatie-clipboard, geen native paste-event.
    e.preventDefault();
    const pasteDoc = getActiveDocument();
    if (!pasteDoc?.pdfDoc) return;
    if (isPdfAReadOnly()) return;
    import('../annotations/clipboard.js').then(({ pasteAnnotationsInPlace, pasteTargetCurrent }) => {
      if (pasteTargetCurrent(pasteDoc)) pasteAnnotationsInPlace();
    });
  } else if (ctrl && !shift && e.key === 'v') {
    // Een geknipt gebied (selectiegebied, Ctrl+X/C) dat de laatste kopie is,
    // ook als het knippen nog loopt: plakken wacht daarop.
    if (!isInInput && getActiveDocument()?.pdfDoc && regionPasteIsLatest()) {
      e.preventDefault();
      if (isPdfAReadOnly()) return;
      void pasteRegion();
      return;
    }
    // An annotation copied inside the app must be pasted directly. Asking the
    // native Clipboard API first can open a WebView permission prompt and
    // indefinitely postpone the internal paste (notably for line annotations).
    //
    // MAAR: is de app ná de interne kopie uit focus geweest, dan kan de
    // gebruiker elders iets nieuwers gekopieerd hebben. Het interne snelpad
    // zou dan het OUDE exemplaar plakken ("klembord loopt één achter").
    // In dat geval de native route nemen: die pakt een systeembeeld en valt
    // anders alsnog terug op het interne annotatie-klembord.
    // A snapshot (G) taken after the last internal copy, without leaving
    // the app since: Ctrl+V places it as an image markup (the external editor).
    if (state._snapshotAt && !(state._internalCopyAt > state._snapshotAt)
        && !(state._appBlurAt > state._snapshotAt)) {
      e.preventDefault();
      const pasteDoc = getActiveDocument();
      if (!pasteDoc?.pdfDoc || isPdfAReadOnly()) return;
      import('./screenshot.js').then(m => m.placeLastScreenshotAsOverlay({ opacity: 1, offset: 10, doc: pasteDoc }));
      return;
    }
    const internalClips = state.clipboardAnnotations;
    const interneKopieVers = state._internalCopyAt
      && !(state._appBlurAt && state._appBlurAt > state._internalCopyAt);
    if ((((internalClips && internalClips.length > 0) || state.clipboardAnnotation)) && interneKopieVers) {
      e.preventDefault();
      if (!getActiveDocument()?.pdfDoc) return;
      if (isPdfAReadOnly()) return;
      if (internalClips && internalClips.length > 1) pasteAnnotations();
      else pasteAnnotation();
      return;
    }
    // Linux: the webview's own paste read the clipboard through GTK in the
    // app's process and crashed it (system-clipboard.js). The image is read
    // natively instead; no paste event, no second read.
    if (useNativeClipboard() && !isInInput) {
      e.preventDefault();
      const pasteDoc = getActiveDocument();
      if (!pasteDoc?.pdfDoc || isPdfAReadOnly()) return;
      import('../annotations/clipboard.js').then(({ pasteImageOrMarkups }) => pasteImageOrMarkups(pasteDoc));
      return;
    }
    // Don't preventDefault — let native paste event fire so handlePaste can
    // read clipboardData.items.
    //
    // Fallback: in some Tauri webview contexts the native 'paste' event does
    // not fire when no editable element has focus (canvas focused, or no focus
    // at all). Schedule a deferred check — if the native handler did not run,
    // try the async Clipboard API for image data, then fall back to the
    // internal annotation clipboard. All of it into the drawing active at the
    // key press: a tab switched or closed meanwhile gets nothing, and neither
    // does the tab active by then.
    const beforeMark = state._lastNativePasteAt || 0;
    const pasteDoc = getActiveDocument();
    setTimeout(async () => {
      const afterMark = state._lastNativePasteAt || 0;
      if (afterMark > beforeMark) return; // native paste already handled
      if (!pasteDoc?.pdfDoc || getActiveDocument() !== pasteDoc) return;
      if (isPdfAReadOnly()) return;
      // Try async Clipboard API for image data
      let handledImage = false;
      try {
        if (navigator.clipboard?.read) {
          const items = await navigator.clipboard.read();
          for (const it of items) {
            const imgType = it.types.find(t => t.startsWith('image/'));
            if (imgType) {
              const blob = await it.getType(imgType);
              const { pasteImageFromBlob } = await import('../annotations/clipboard.js');
              await pasteImageFromBlob(blob, pasteDoc);
              handledImage = true;
              break;
            }
          }
        }
      } catch (_) { /* permission denied or no focus — fall through */ }
      if (handledImage) return;
      // No image — fall back to internal annotation clipboard
      const { pasteAnnotation, pasteAnnotations, pasteTargetCurrent } = await import('../annotations/clipboard.js');
      if (!pasteTargetCurrent(pasteDoc)) return;
      const clips = state.clipboardAnnotations;
      if (clips && clips.length > 1) pasteAnnotations();
      else if ((clips && clips.length === 1) || state.clipboardAnnotation) pasteAnnotation();
    }, 50);
  } else if (ctrl && (e.key === 'l' || e.key === 'L')) {
    e.preventDefault();
    toggleFullscreen();
  }

  // ── ESC — prioriteitsladder (GitHub #273) ────────────────────────────────
  // 1. Open dialoog/overlay/editor → die context handelt Escape zelf af
  //    (Dialog.jsx, app-menu, crop-overlay, Edit-Type, CompareView). Geen
  //    tool-wissel, geen selectie-reset.
  // 2. Actieve tekening/bewerking → afronden zoals de rechtermuisklik dat
  //    doet (tool.onEscape → zelfde afrondroutines), daarna selectietool.
  // 3. Teken-tool actief zonder actieve tekening → selectietool.
  // 4. Selectietool actief → selectie legen (bestaand gedrag).
  else if (e.key === 'Escape') {
    // Trede 1: modale dialogen (vanilla overlays + Solid dialogStore), de
    // Edit-Type-editor en de crop-modus handelen Escape volledig zelf af.
    if (isModalOpen()
        || (typeof getDialogs === 'function' && (getDialogs() || []).length > 0)
        || state.imageCropMode
        || document.querySelector('.ste-overlay')) {
      return;
    }
    e.preventDefault();
    // A pen, finger or mouse stroke in progress: drop it (no markup) and
    // keep the tool. The next Escape leaves the tool as usual.
    if ((state.isDrawing || state.isDragging || state.isResizing || state.isRubberBanding) && cancelActiveStroke()) return;
    if (state.isDragging || state.isResizing || state.isRubberBanding) {
      cancelPointerGesture();
      return;
    }
    // End an in-progress text edit (commit the typed text) and return to the
    // select tool — Esc as an alternative to right-click / clicking away.
    if (state.isEditingText) {
      import('./text-editing.js').then(m => { m.finishTextEditing(); setTool('select'); });
      return;
    }
    // Exit fullscreen first if active
    if (getFullscreenState()) {
      exitFullscreen();
      return;
    }
    // First check if find bar is open
    if (state.search.isOpen) {
      closeFindBar();
      return;
    }
    // Exit edit-contour mode if active
    if (state.editingContour) {
      state.editingContour = null;
      state._editArcMode = false;
      redraw();
      return;
    }
    // Systeem-sub-element (paneel/rand/rasterlijn) geselecteerd? Escape gaat
    // dan EERST één niveau terug: sub-element → component; de volgende
    // Escape wist zoals altijd de hele selectie.
    {
      const escSel = getActiveDocument()?.selectedAnnotations || [];
      const escAnn = escSel.length === 1 ? escSel[0] : null;
      if (escAnn && (escAnn.type === 'systeemraster' || gevelPreset(escAnn)) && escAnn.selectedSub) {
        escAnn.selectedSub = null;
        escAnn._hoverSub = null;
        showProperties(escAnn);
        redraw();
        return;
      }
    }
    // Trede 2: de actieve tekening afronden of annuleren (_finishActiveDrawing).
    _finishActiveDrawing(e);
    // Always clear any lingering polar anchor on Escape
    import('./snap-engine.js').then(m => m.clearPolarAnchor && m.clearPolarAnchor()).catch(() => {});
    // ESC always jumps to the select tool, regardless of whether
    // annotations are selected. Selection is also cleared in the same
    // gesture (so a second ESC isn't needed). Ribbon tab stays put.
    if ((getActiveDocument()?.selectedAnnotations || []).length > 0) {
      clearSelection();
      hideProperties();
      redraw();
    }
    setTool('select');
    // Arm the marquee so a drag immediately after Escape starts a
    // cross-selection (even when it begins on an element), mirroring the
    // Select ribbon button. Consumed on the next pointerdown in select-tool.
    state.armedMarquee = true;
  }

  // Paginarotatie: Ctrl+Shift+Plus = rechtsom, Ctrl+Shift+Min = linksom.
  // Bewust e.code i.p.v. e.key: mét Shift levert de '='-toets een '+' en de
  // '-'-toets een '_', en die tekens verschillen per toetsenbordindeling —
  // de code van de fysieke toets niet. Staat vóór de zoom-sneltoetsen zodat
  // Ctrl+Shift nooit als Ctrl+zoom wordt gelezen.
  else if (ctrl && shift && (e.code === 'Equal' || e.code === 'NumpadAdd')) {
    e.preventDefault();
    rotateCurrentPageBy(90);
  } else if (ctrl && shift && (e.code === 'Minus' || e.code === 'NumpadSubtract')) {
    e.preventDefault();
    rotateCurrentPageBy(-90);
  }

  // View shortcuts
  else if (ctrl && e.key === '=') {
    e.preventDefault();
    import('../pdf/renderer.js').then(m => m.zoomIn());
  } else if (ctrl && e.key === '-') {
    e.preventDefault();
    import('../pdf/renderer.js').then(m => m.zoomOut());
  } else if (ctrl && e.key === '0') {
    e.preventDefault();
    actualSize();
  } else if (ctrl && e.key === '1') {
    e.preventDefault();
    fitWidth();
  } else if (ctrl && e.key === '2') {
    e.preventDefault();
    fitPage();
  } else if (ctrl && e.key === '5') {
    e.preventDefault();
    state.preferences.thinLines = !state.preferences.thinLines;
    if (getActiveDocument()?.pdfDoc) {
      if (getActiveDocument()?.viewMode === 'continuous') {
        import('../pdf/renderer.js').then(m => m.renderContinuous());
      } else {
        import('../pdf/renderer.js').then(m => m.renderPage(getActiveDocument()?.currentPage || 1));
      }
    }
  }

  // Single-key tool shortcuts live in the shortcut table (dispatched above).

  // Snap toggles (same as the status-bar buttons): Ctrl+Shift+F8 content,
  // Ctrl+Shift+F7 markup, Ctrl+Shift+F9 grid snap, Shift+F9 show grid.
  // Checked before the plain F7/F8/F9 keys, which ignore modifiers.
  const snapToggle = snapToggleForKey(e);
  if (snapToggle) {
    e.preventDefault();
    toggleSnapPreference(snapToggle);
    return;
  }

  // Help / drafting shortcuts
  if (e.key === 'F1') {
    e.preventDefault();
    openDialog('shortcuts');
  } else if (e.key === 'F7') {
    // F7 — toggle dot grid visibility (AutoCAD convention)
    e.preventDefault();
    state.preferences.showGrid = !state.preferences.showGrid;
    import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
    redraw();
  } else if (e.key === 'F10') {
    // F10 — toggle polar tracking (AutoCAD convention)
    e.preventDefault();
    state.preferences.polarTrackingEnabled = !state.preferences.polarTrackingEnabled;
    import('../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
    redraw();
  } else if (e.key === 'F12') {
    e.preventDefault();
    togglePropertiesPanel();
  } else if (e.key === 'F11') {
    e.preventDefault();
    toggleAnnotationsListPanel();
  }
}

// Handle native paste event — works reliably on all platforms including Linux/WebKitGTK
function handlePaste(e) {
  // The drawing the paste lands in, whatever is active once the clipboard
  // module and the image are loaded (clipboard.js pasteTargetCurrent).
  const pasteDoc = getActiveDocument();
  if (!pasteDoc?.pdfDoc) return;
  if (isPdfAReadOnly()) return;
  const isInInput = isTextEntryTarget(e.target);
  if (isInInput) return;
  if (!shouldHandleGlobalKey(e, { modalOpen: isModalOpen })) return;

  // Mark that the native paste fired so the Ctrl+V keydown fallback skips itself.
  state._lastNativePasteAt = Date.now();

  // Must preventDefault synchronously before any async work
  e.preventDefault();

  // Check for image data in the native clipboard event
  const items = e.clipboardData?.items;
  if (items) {
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const blob = item.getAsFile();
        if (blob) {
          import('../annotations/clipboard.js').then(({ pasteImageFromBlob }) => {
            pasteImageFromBlob(blob, pasteDoc);
          });
        }
        return;
      }
    }
  }

  // No image found — paste from internal annotation clipboard
  import('../annotations/clipboard.js').then(({ pasteAnnotation, pasteAnnotations, pasteTargetCurrent }) => {
    if (!pasteTargetCurrent(pasteDoc)) return;
    const clips = state.clipboardAnnotations;
    if (clips && clips.length > 1) {
      pasteAnnotations();
    } else if ((clips && clips.length === 1) || state.clipboardAnnotation) {
      pasteAnnotation();
    }
  });
}

// Initialize keyboard handlers
export function initKeyboardHandlers() {
  document.addEventListener('keydown', handleKeydown);
  document.addEventListener('paste', handlePaste);
  // Focusverlies bijhouden voor de plak-voorrangsregel (zie Ctrl+V hierboven).
  window.addEventListener('blur', () => { state._appBlurAt = Date.now(); });
  // G-move-mode requires knowing the current cursor position when G is pressed,
  // so install a passive tracker that updates state._lastMouseAppX/Y, once per
  // frame for the latest mousemove (flushed when a key reads it).
  import('./g-move-mode.js').then(m => m.installGMoveMouseTracker());
}

// Trede 2 of Escape, shared with the tablet's Done button.
function _finishActiveDrawing(e) {
  // Trede 2: actieve tekening/bewerking van de huidige tool → afronden of
  // annuleren via de tool's onEscape-hook. Elke hook roept EXACT dezelfde
  // afrondroutine aan als de rechtermuisklik-tak van die tool (polyline/
  // spline/wolk/meting committen punten-tot-nu-toe; lijn/dimensie/hoek/
  // kalibratie/schaalgebied annuleren). Daarna valt de flow door naar de
  // selectietool-wissel onderaan. Plugin-polylijnen mappen op de native
  // polyline-tool, zelfde mapping als de dispatcher.
  let escTool = getTool(state.currentTool);
  if (!escTool && getAnnotationType(state.currentTool)?.drawMode === 'polyline') {
    escTool = getTool('polyline');
  }
  if (escTool && typeof escTool.onEscape === 'function') {
    const escCtx = _buildEscapeToolContext();
    if (escCtx) {
      try { escTool.onEscape(escCtx, e); }
      catch (err) { console.error('[keyboard] tool onEscape error', err); }
    }
  }
  // Vangnet voor tools zonder onEscape-hook: ruim bekende teken-state op
  // (zelfde opruiming als voorheen), maar val daarna door naar de
  // selectietool-wissel in plaats van hier te stoppen.
  if (state.isDrawingDimension) {
    state.dimPoints = [];
    state.isDrawingDimension = false;
    redraw();
  }
  if (state.measurePoints) {
    state.measurePoints = null;
    redraw();
  }
}

/**
 * Finish the multi-point drawing in progress (polyline, area, perimeter,
 * polylength, dimension) the way Escape does, but keep the tool: the
 * tablet's Done button (a pen or finger has no double-click or
 * right-click). Returns whether something was in progress.
 */
export function finishDrawingInProgress() {
  const before = state.currentTool;
  const busy = !!(state.isDrawingPolyline || state.isDrawingCloudPolyline || state.isDrawingDimension
    || (state.measurePoints && state.measurePoints.length) || (state.polylinePoints && state.polylinePoints.length)
    || state.measurePhase === 'holes' || state.isDrawingSpline || state.isDrawingSplineArrow
    || state.currentTool === 'raceway');
  if (!busy) return false;
  _finishActiveDrawing(new KeyboardEvent('keydown', { key: 'Escape' }));
  if (state.currentTool !== before) setTool(before);
  redraw();
  return true;
}

/** Points placed so far by the multi-point drawing in progress. */
export function pointsInProgress() {
  return (state.measurePoints?.length || 0)
    + (state.isDrawingPolyline ? (state.polylinePoints?.length || 0) : 0)
    + (state.isDrawingCloudPolyline ? (state.cloudPolylinePoints?.length || 0) : 0)
    + (state.isDrawingDimension ? (state.dimPoints?.length || 0) : 0)
    + (state.isDrawingSpline ? (state.splinePoints?.length || 0) : 0)
    + (state.isDrawingSplineArrow ? (state.splineArrowPoints?.length || 0) : 0);
}

/**
 * Take back the last point of the multi-point drawing in progress (the
 * tablet's Undo point button, a two-finger tap while placing points, a
 * pointer the system cancelled). The last point gone, the drawing is
 * dropped. Returns whether a point was taken back.
 */
export function undoLastPoint() {
  let done = false;
  if (state.measurePoints?.length) {
    state.measurePoints = state.measurePoints.slice(0, -1);
    if (!state.measurePoints.length && state.measurePhase !== 'holes') state.measurePoints = null;
    done = true;
  } else if (state.isDrawingCloudPolyline && state.cloudPolylinePoints?.length) {
    state.cloudPolylinePoints = state.cloudPolylinePoints.slice(0, -1);
    if (!state.cloudPolylinePoints.length) state.isDrawingCloudPolyline = false;
    done = true;
  } else if (state.isDrawingPolyline && state.polylinePoints?.length) {
    state.polylinePoints = state.polylinePoints.slice(0, -1);
    if (!state.polylinePoints.length) state.isDrawingPolyline = false;
    done = true;
  } else if (state.isDrawingDimension && state.dimPoints?.length) {
    state.dimPoints = state.dimPoints.slice(0, -1);
    if (!state.dimPoints.length) state.isDrawingDimension = false;
    done = true;
  } else if (state.isDrawingSpline && state.splinePoints?.length) {
    state.splinePoints = state.splinePoints.slice(0, -1);
    if (!state.splinePoints.length) state.isDrawingSpline = false;
    done = true;
  } else if (state.isDrawingSplineArrow && state.splineArrowPoints?.length) {
    state.splineArrowPoints = state.splineArrowPoints.slice(0, -1);
    if (!state.splineArrowPoints.length) state.isDrawingSplineArrow = false;
    done = true;
  } else if (state.currentTool === 'raceway') {
    // The raceway run takes its last corner back as Backspace does.
    const tool = getTool('raceway');
    const ctx = _buildEscapeToolContext();
    if (tool?.onKeyDown && ctx) {
      tool.onKeyDown(ctx, new KeyboardEvent('keydown', { key: 'Backspace' }));
      done = true;
    }
  }
  if (done) {
    if (!pointsInProgress()) import('./measure-readout.js').then((m) => m.clearMeasureReadout()).catch(() => {});
    redraw();
  }
  return done;
}
