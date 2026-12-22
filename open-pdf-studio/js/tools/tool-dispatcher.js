import { batch } from 'solid-js';
import { state, getActiveDocument } from '../core/state.js';
import { resolvePointerCoords, buildToolContext, isModalOpen, applyToolTransform, getEffectiveScale } from './tool-context.js';
import { zetRechtopRond } from '../pdf/weergave-ruimte.js';
import { getTool } from './tool-registry.js';
import { cloneAnnotation } from '../annotations/factory.js';
import { applyResize, applyMove, applyRotation } from '../annotations/transforms.js';
import { redrawAnnotations, redrawContinuous, snapToGrid, alsPointerBeweging } from '../annotations/rendering.js';
import { showProperties, showMultiSelectionProperties } from '../ui/panels/properties-panel.js';
import { startTextEditing, finishTextEditing } from './text-editing.js';
import { openStickyPopup } from '../bridge.js';
import { findAnnotationAt } from '../annotations/geometry.js';
import { handlePanEnd, handleMiddleButtonPanEnd } from './pan-handler.js';
import { performSnap, drawSnapIndicator, drawAlignmentGuides, setPolarAnchor, clearPolarAnchor } from './snap-engine.js';
import { onSnapGeometryLanded, snapGeometryOnItsWay } from './pdf-snap-extractor.js';
import { takeHoverSnapPage } from './pointer-snap.js';
import { collectImageAlignRefs, snapImageMove, snapImageResize, drawImageAlignGuides } from './image-align-snap.js';
import {
  recordAdd,
  recordModify,
  recordBulkModify,
  recordBulkAdd,
  recordMeasureScale,
  beginUndoTransaction,
  endUndoTransaction,
} from '../core/undo-manager.js';
import { cloneForInsert } from './edit-ops.js';
import { relinkCopiedGroups } from '../annotations/markup-groups.js';
import { markDocumentModified } from '../ui/chrome/tabs.js';
import { isPdfAReadOnly } from '../pdf/loader.js';
import {
  setTypeLengthCursorScreen,
  typeLengthActive,
  typeLengthHasBuffer,
  typeLengthBuffer,
  enterTypeLengthMode,
  setTypeLengthUnit,
  exitTypeLengthMode,
} from './type-length-input.js';
import { getAnnotationType } from '../plugins/annotation-type-registry.js';
import { getTemplate } from '../symbols/registry.js';
import { hideMenu } from '../bridge.js';
import { syncDocScale } from '../annotations/scale-bar.js';
import { isMeasurement, isScaleSource, recordMeasurementRefresh, snapshotMeasurements } from '../annotations/measurement-refresh.js';
import { getMeasureScale } from '../annotations/measurement.js';
import { parseCoordBuffer } from './coord-invoer.js';
import { eventWithHeldModifiers, heldModifiers, queuedModifiers } from './measure-axis.js';
import { liftMove } from './lift-position.js';
import { distanceLabelEditorOpen, openDistanceLabelEditor } from './distance-label-editor.js';
import {
  gripLengteEindpunten,
  pixelsPerEenheidVoor,
  nieuwEindpuntVoorInvoer,
  eenheidVoor,
  isGripLengteStartToets,
} from './grip-lengte.js';
import {
  isStramien, startMeeslepen, sleepMee, meesleepWijzigingen, herstelMeeslepen,
} from '../annotations/stramien-koppeling.js';
import { magMeeVeranderen } from '../annotations/stramien-slot.js';
import { snapOptionsForTool, snapOptionsForGrip } from './snap-aim.js';

// ── Gekoppelde stramienuiteinden meeslepen ─────────────────────────────────
// Sleep je de maatgreep aan het uiteinde van een stramienlijn waarvan dat
// uiteinde gekoppeld is, dan schuiven de gekoppelde uiteinden van de andere
// lijnen evenveel mee, elk langs de eigen lijn (stramien-koppeling.js). De
// sessie hoort bij één sleepgebaar: ze wordt bij de eerste sleepbeweging
// opgebouwd en is gekoppeld aan de begintoestand van dat gebaar
// (state.originalAnnotation), zodat een afgebroken gebaar nooit in het
// volgende doorwerkt. sessie null = er gaat niets mee.
let _stramienMee = null; // { voor, greep, sessie }

function _stramienMeeSessie() {
  const orig = state.originalAnnotation;
  if (!orig || !isStramien(orig)) return null;
  if (!_stramienMee || _stramienMee.voor !== orig || _stramienMee.greep !== state.activeHandle) {
    const doc = getActiveDocument();
    _stramienMee = {
      voor: orig,
      greep: state.activeHandle,
      sessie: startMeeslepen(
        doc?.annotations || [], orig, state.activeHandle, cloneAnnotation,
        { magMee: (a) => magMeeVeranderen(doc, a) },
      ),
    };
  }
  return _stramienMee.sessie;
}

function _sleepStramienMee(ann) {
  const sessie = _stramienMeeSessie();
  if (sessie && ann) sleepMee(sessie, state.originalAnnotation, ann);
}

/** Sleep afgebroken (Escape): meegeschoven uiteinden terug en sessie weg. */
export function herstelStramienMeeslepen() {
  if (_stramienMee?.sessie) herstelMeeslepen(_stramienMee.sessie);
  _stramienMee = null;
}

// ── Lengte intypen tijdens het slepen van een eindpunt-handvat ─────────────
// Hergebruikt de invoer van de tekengereedschappen (type-length-input.js:
// zelfde buffer, HUD bij de cursor, notatie en schaal). Het vaste eindpunt
// is het anker; de richting wordt bij het eerste getypte teken vastgezet op
// de laatst getoonde (gesnapte/orthogonale) sleeprichting, net als bij het
// tekenen van een maatlijn.
const _gripLengte = {
  actief: false,
  richting: null, // vastgezette richting (punt) zolang er invoer is
  laatste: null,  // gesleept punt van het laatste frame, vóór de invoer
};

function _enkeleSelectie() {
  const doc = getActiveDocument();
  const sel = doc ? doc.selectedAnnotations : [];
  return sel.length === 1 ? sel[0] : null;
}

/** Opent de lengte-invoer als er een eindpunt-handvat gesleept wordt. */
export function startGripLengteInvoer(key) {
  if (typeLengthActive() || !isGripLengteStartToets(key)) return false;
  if (!state.isResizing || !state.originalAnnotation || !_enkeleSelectie()) return false;
  const orig = gripLengteEindpunten(state.originalAnnotation, state.activeHandle);
  if (!orig) return false;
  enterTypeLengthMode(orig.vast.x, orig.vast.y);
  // A typed 12' 6" is read in the unit the dragged markup measures in.
  const bron = state.originalAnnotation;
  setTypeLengthUnit(eenheidVoor(bron, getMeasureScale(bron.page, orig.vast.x, orig.vast.y)));
  _gripLengte.actief = true;
  _gripLengte.richting = _gripLengte.laatste || orig.beweeg;
  state._typeLengthCommit = () => _commitGripLengte();
  return true;
}

/** Sluit de lengte-invoer van het handvat-slepen (idempotent). */
export function stopGripLengteInvoer() {
  if (_gripLengte.actief) {
    exitTypeLengthMode();
    state._typeLengthCommit = null;
  }
  _gripLengte.actief = false;
  _gripLengte.richting = null;
  _gripLengte.laatste = null;
}

// Na applyResize: onthoud de sleeprichting, en leg bij getypte invoer het
// gesleepte eindpunt op de getypte lengte. Het resultaat gaat opnieuw door
// applyResize zodat maatlijn-hulplijnen, offset en maattekst meelopen.
function _pasGripLengteToe(ann) {
  const orig = state.originalAnnotation;
  const h = state.activeHandle;
  const o = gripLengteEindpunten(orig, h);
  const nu = gripLengteEindpunten(ann, h);
  if (!o || !nu) return;
  if (!_gripLengte.actief || !typeLengthHasBuffer()) {
    _gripLengte.laatste = nu.beweeg;
    if (_gripLengte.actief) _gripLengte.richting = nu.beweeg;
    return;
  }
  const buffer = typeLengthBuffer();
  const schaalHier = getMeasureScale(ann.page, o.vast.x, o.vast.y);
  const px = pixelsPerEenheidVoor(orig, schaalHier.pixelsPerUnit);
  const eenheid = eenheidVoor(orig, schaalHier);
  let doel = nieuwEindpuntVoorInvoer(buffer, o.vast, _gripLengte.richting || nu.beweeg, px, o.beweeg, eenheid);
  if (!doel) return;
  const herhaal = parseCoordBuffer(buffer).kind === 'length' ? 2 : 1;
  for (let i = 0; i < herhaal; i++) {
    Object.assign(ann, cloneAnnotation(orig));
    applyResize(ann, h, doel.x - o.beweeg.x, doel.y - o.beweeg.y, orig, false, false);
    // Uitlijn-snap van de maatlijn kan het punt een fractie verzetten; leg
    // de lengte dan opnieuw langs de zo ontstane richting.
    const na = gripLengteEindpunten(ann, h);
    const volgende = na && nieuwEindpuntVoorInvoer(buffer, o.vast, na.beweeg, px, o.beweeg, eenheid);
    if (!volgende || (Math.abs(volgende.x - doel.x) < 1e-9 && Math.abs(volgende.y - doel.y) < 1e-9)) break;
    doel = volgende;
  }
  state.lastSnapResult = null;
}

// Enter: getypte lengte vastleggen en de sleep afronden (één undo-stap).
function _commitGripLengte() {
  flushWachtendeMove();
  const ann = _enkeleSelectie();
  if (!state.isResizing || !state.originalAnnotation || !ann) {
    stopGripLengteInvoer();
    return;
  }
  _pasGripLengteToe(ann);
  stopGripLengteInvoer();
  _finishDragResize();
}

// Tijdens een lopende sleep- of resize-gesture hoeft alleen het canvas mee te
// bewegen. De zware UI-staart van een volledige hertekening (annotatielijst
// opnieuw opbouwen + sorteren, contextuele ribbon-tabs, snelknoppen) hoort
// daar niet bij: die draaide voorheen bij ELKE muisbeweging en is de
// hoofdoorzaak van de haperende sleep. Bij het loslaten volgt sowieso nog een
// volledige hertekening, dus de panelen lopen niet achter.
function redraw() {
  // Ook tijdens het opspannen van een selectiekader en tijdens het tekenen van
  // een vorm verandert de selectie niet, dus hoeft het paneel niet mee te
  // lopen; beide eindigen met een volledige hertekening.
  const interactief = state.isDragging || state.isResizing
    || state.isRubberBanding || state.isDrawing;
  if (getActiveDocument()?.viewMode === 'continuous') redrawContinuous(interactief);
  else redrawAnnotations(interactief);
}

/**
 * Main pointer-down handler (replaces handleMouseDown + handleContinuousMouseDown)
 */
export function handlePointerDown(e) {
  flushWachtendeMove();
  _dropHoverRetry();
  _lastDragMove = null;
  state._distanceLabelPress = null;
  _shapeCursor = null;
  if (!getActiveDocument()?.pdfDoc) return;
  if (isModalOpen()) return;
  // Middelknop: de pan loopt via de centrale middelmuis-pan
  // (middelmuis-pan.js, capture op window) — nooit als gereedschapsklik.
  if (e.button === 1) return;

  // Dismiss context menu on any canvas click (left or right)
  hideMenu();

  // Reclaim focus from a non-canvas text input (assistant chat, a properties
  // field, the OpenAEC controls, etc.) when the user clicks the page. Without
  // this the keydown lands on that input and handleKeydown's "typing in an
  // input" guard silently swallows Ctrl+Z / Ctrl+C / Ctrl+V for annotations.
  const _ae = document.activeElement;
  if (_ae && typeof _ae.matches === 'function'
      && _ae.matches('input, textarea')
      && !_ae.classList.contains('inline-text-editor')) {
    _ae.blur();
  }

  // Safety: reset stuck drag/resize state
  if (state.isDragging || state.isResizing) {
    cancelPointerGesture();
  }

  // Finish inline text editing. A left-click while editing is the user
  // clicking AWAY to commit the text — consume that click so the SAME gesture
  // doesn't also place a brand-new textbox/shape (the old behaviour dropped a
  // fresh textbox every time you clicked away, so editing never "ended").
  // The right button falls through so the 2D-cursor gesture keeps working
  // while a textbox is open.
  if (state.isEditingText) {
    finishTextEditing();
    if (e.button === 0) return;
  }

  const coords = resolvePointerCoords(e);
  const ctx = buildToolContext(e, coords);

  // Object snap start point, fall back to grid. A snap throw must not
  // swallow the click: the tool still runs at the raw point.
  const doc = getActiveDocument();
  const scale = doc?.scale || 1.5;
  let startSnap;
  try {
    startSnap = performSnap(coords.x, coords.y, doc?.annotations || [], coords.pageNum, scale, undefined, undefined,
      snapOptionsForTool(state.currentTool));
  } catch (err) {
    console.error('Snap failed; the click still reaches the tool.', err);
    startSnap = { x: coords.x, y: coords.y, snapped: false };
  }
  state.startX = startSnap.snapped ? startSnap.x : snapToGrid(coords.x);
  state.startY = startSnap.snapped ? startSnap.y : snapToGrid(coords.y);
  state.lastSnapResult = startSnap.snapped ? startSnap : null;
  // Polar tracking: anchor at the drag-start point so subsequent moves can
  // engage the polar pass. Cleared in _finishDrawing / Escape.
  setPolarAnchor(state.startX, state.startY, coords.pageNum);
  state.dragStartX = coords.x;
  state.dragStartY = coords.y;
  state._dragExitedDeadzone = false;

  // Set continuous mode context
  if (getActiveDocument()?.viewMode === 'continuous') {
    state.activeContinuousCanvas = coords.canvas;
    state.activeContinuousPage = coords.pageNum;
    const __doc = getActiveDocument();
    if (__doc) __doc.currentPage = coords.pageNum;
  }

  // Blender-style 2D cursor: Shift+RIGHT-click places (or moves) it —
  // regardless of the active tool. Hidden until first placed; drawn in the
  // overlay pass (rendering.js) and exposed as a snap point (snap-engine).
  // While the right button stays down the cursor FOLLOWS the pointer
  // (drag-to-place); release fixes it.
  if (e.button === 2 && e.shiftKey) {
    e.preventDefault();
    e.stopPropagation();
    if (doc) {
      doc.cursor2D = {
        page: coords.pageNum || doc.currentPage || 1,
        x: state.startX,   // snapped position (object snap ran above)
        y: state.startY,
      };
    }
    state._cursor2DDragging = true;
    state._suppressNextContextmenu = true;
    redraw();
    return;
  }

  // Look up current tool
  const tool = getTool(state.currentTool);
  if (!tool) {
    // Fallback: check plugin registry for non-click drawModes
    const typeHandler = getAnnotationType(state.currentTool);
    if (typeHandler?.drawMode === 'click') {
      const clickTool = getTool('_plugin_click');
      if (clickTool) clickTool.onPointerDown(ctx, e);
    } else if (typeHandler?.drawMode === 'polyline') {
      // Polyline-mode plugin: delegate to native polyline-tool;
      // plugin's typeHandler.create() is invoked from _finishPolyline (see patch in polyline-tool.js).
      const polyTool = getTool('polyline');
      if (polyTool) polyTool.onPointerDown(ctx, e);
    } else if (typeHandler) {
      // Drag-mode plugin: use shape tool behavior
      const shapeTool = getTool('box'); // shape tool handles all drag-to-create
      if (shapeTool) shapeTool.onPointerDown(ctx, e);
    }
    return;
  }

  // Block annotation tools when PDF/A read-only
  if (isPdfAReadOnly() && !['hand', 'select', 'selectText', 'editText'].includes(state.currentTool)) {
    return;
  }

  // Right-click: delegate to tool (for polyline/measurement finish)
  // or handle dimension/polyline/cloudPolyline cancellation
  if (e.button === 2) {
    if (tool.onPointerDown) tool.onPointerDown(ctx, e);
    return;
  }

  // Capture pointer for reliable event delivery
  if (coords.canvas && e.pointerId !== undefined) {
    try { coords.canvas.setPointerCapture(e.pointerId); } catch (_) {}
  }

  if (tool.onPointerDown) tool.onPointerDown(ctx, _shapeShift(e));
}

/**
 * Main pointer-move handler (replaces handleMouseMove + handleContinuousMouseMove)
 */
// Pointermove-coalescing. Moderne muizen en pennen vuren 120-1000 events per
// seconde; elk event deed een volledige hertekening, dus het canvas liep
// structureel achter op de cursor. Tijdens een gesture bewaren we alleen het
// laatste event en verwerken dat één keer per beeldframe.
let _wachtendeMove = null;
let _wachtendeMods = null;
let _moveRafId = 0;
// Modifier keys captured outside the pointer event. A reused PointerEvent can
// report shiftKey false by the time the frame runs, so Shift only landed on
// some frames. These track the key that is actually held.
let _toetsShift = false;
let _toetsCtrl = false;
let _toetsAlt = false;
let _toetsMeta = false;
let _toetsLuister = false;

const _SHIFT_SHAPES = new Set(['ellipse', 'circle', 'box', 'line', 'arrow']);
let _shapeCursor = null;

function _shapeShift(e, mods) {
  if (!_SHIFT_SHAPES.has(state.currentTool)) return e;
  mods ??= queuedModifiers(e);
  return eventWithHeldModifiers(e, { ...mods, shiftKey: mods.shiftKey || _toetsShift });
}

// Redraw at the last screen position when Shift changes without a move.
// Never hold onto a pointer event, page canvas or document between frames.
function _refreshShapeShift() {
  if (!state.isDrawing || !_SHIFT_SHAPES.has(state.currentTool)) return;
  if (_wachtendeMods) {
    _wachtendeMods.shiftKey = _toetsShift;
    return;
  }
  const doc = getActiveDocument();
  const pos = _shapeCursor;
  if (!pos || !doc || pos.tool !== state.currentTool || pos.id !== doc.id || pos.page !== doc.currentPage) return;
  const target = doc.viewMode === 'continuous' ? state.activeContinuousCanvas : document.getElementById('annotation-canvas');
  if (target && target.isConnected !== false) handlePointerMove({ clientX: pos.x, clientY: pos.y, target, shiftKey: _toetsShift });
}

function _zetToets(e) {
  const neer = e.type === 'keydown';
  if (neer && e.key === 'Escape') _dropHoverRetry();
  if (e.key === 'Shift' && _toetsShift !== neer) {
    _toetsShift = neer;
    _refreshShapeShift();
  } else if (e.key === 'Control') _toetsCtrl = neer;
  else if (e.key === 'Alt') _toetsAlt = neer;
  else if (e.key === 'Meta') _toetsMeta = neer;
}

function _luisterToetsen() {
  if (_toetsLuister || typeof window === 'undefined') return;
  _toetsLuister = true;
  window.addEventListener('keydown', _zetToets, true);
  window.addEventListener('keyup', _zetToets, true);
  // Any press ends a waiting hover repeat (below), also one that never
  // reaches the handlers here (pen-touch-input.js holds some back).
  window.addEventListener('pointerdown', _dropHoverRetry, { capture: true, passive: true });
  window.addEventListener('blur', () => {
    _shapeCursor = null;
    _toetsShift = false;
    _toetsCtrl = false;
    _toetsAlt = false;
    _toetsMeta = false;
  });
}
_luisterToetsen();

// Measurements also use the other held modifiers.
const _MEET_SHIFT = new Set([
  'measureDistance', 'measureArea', 'measurePerimeter', 'addHole',
  'measurePolylength', 'measureVolume',
]);

function _meetShiftFrame(ev, queued) {
  if (!_MEET_SHIFT.has(state.currentTool)) return _shapeShift(ev, queued);
  return eventWithHeldModifiers(ev, heldModifiers(queued, {
    shiftKey: _toetsShift,
    ctrlKey: _toetsCtrl,
    altKey: _toetsAlt,
    metaKey: _toetsMeta,
  }));
}
// Uit de pen (vrije hand) gaan per beeldframe alle tussenposities mee, ook
// die de browser zelf al samenvoegde (getCoalescedEvents): anders wordt een
// snelle streek een hoekige lijn door één punt per frame.
let _penPunten = [];

function verzamelPenPunten(e) {
  const lijst = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : null;
  if (lijst && lijst.length) for (const c of lijst) _penPunten.push({ clientX: c.clientX, clientY: c.clientY });
  else _penPunten.push({ clientX: e.clientX, clientY: e.clientY });
}

function _verwerkWachtendeMove() {
  _moveRafId = 0;
  const ev = _wachtendeMove;
  const queued = _wachtendeMods;
  _wachtendeMove = null;
  _wachtendeMods = null;
  const penPunten = _penPunten;
  _penPunten = [];
  if (!ev) return;
  const frame = _meetShiftFrame(ev, queued);
  if (penPunten.length > 1) frame._penPunten = penPunten;
  // Eén reactieve update per beeldframe: verslepen schrijft x én y (en
  // vergroten tot vier velden); zonder batch liep alles wat de annotatie
  // volgt per geschreven veld opnieuw (#491).
  // Panelen (Markups List e.d.) pas na de beweging: werkPanelenBij in
  // annotations/rendering.js.
  alsPointerBeweging(() => batch(() => _handlePointerMoveNu(frame)));
}

// Laat een uitgestelde move alsnog los vóór pointerup/pointerdown, zodat de
// eindpositie van de gesture niet één frame achterblijft.
function flushWachtendeMove() {
  if (!_moveRafId) return;
  cancelAnimationFrame(_moveRafId);
  _verwerkWachtendeMove();
}

// The last move a grip drag or body drag handled (null: none since the press).
let _lastDragMove = null;

// The lift position as a last move, before a grip drag or body drag finishes:
// the release can lie past the last move that was handled (lift-position.js).
function applyLiftPosition(e) {
  const lift = liftMove(_lastDragMove, e);
  _lastDragMove = null;
  if (!lift) return;
  const coords = resolvePointerCoords(lift);
  const ctx = buildToolContext(lift, coords);
  if (state.isResizing && state.activeHandle) {
    _handleResize(ctx, lift, coords);
  } else if (state.isDragging && (getActiveDocument()?.selectedAnnotations?.length || 0) > 0) {
    _handleDrag(ctx, lift, coords);
  }
}

export function handlePointerMove(e) {
  // Elke beweging, ook hover en een meting die geen isDrawing zet: een muis
  // levert veel meer events dan het scherm frames heeft. Eén afhandeling per
  // frame houdt de voorvertoning bij de cursor zonder het blad elk event
  // opnieuw te tekenen. De pen bewaart de tussenpunten van dat frame.
  if (state.isDrawing && state.currentTool === 'draw') verzamelPenPunten(e);
  _wachtendeMove = e;
  // Snapshot modifiers now. The event object may drop shiftKey before the frame.
  _wachtendeMods = queuedModifiers(e);
  if (!_moveRafId) _moveRafId = requestAnimationFrame(_verwerkWachtendeMove);
}

// ── A hover on a sheet whose snap geometry is still being read ─────────────
// The first move over a sheet starts the read of its snap geometry
// (pdf-snap-extractor.js) and finds no snap points yet, so no marker shows,
// and nothing showed one when the geometry arrived: a pointer that stayed
// still got its marker only on the next move. Now a hover snap
// (pointer-snap.js paintHoverSnap) on such a page is repeated once when the
// page's geometry arrives, at the same pointer position, if nothing happened
// since: no other pointer move, press or Escape, the pointer still over the
// page, the same document, page, tool and view, and no gesture running. A
// click never waits for this: it reads the geometry it needs itself. A
// finger has no hover (its moves press), so a tap leaves no marker behind;
// a hovering pen gets it as the mouse does.
let _hoverRetry = null; // { e, doc, page, tool, x, y, target, off }

function _dropHoverRetry() {
  const r = _hoverRetry;
  if (!r) return;
  _hoverRetry = null;
  r.off();
  r.target?.removeEventListener?.('pointerleave', _dropHoverRetry);
}

function _armHoverRetry(e, coords) {
  const page = takeHoverSnapPage();
  if (page == null || page !== coords.pageNum) return;
  if (e.pointerType === 'touch' || e.buttons) return;
  if (!snapGeometryOnItsWay(page)) return;
  const r = { e, doc: getActiveDocument(), page, tool: state.currentTool, x: coords.x, y: coords.y, target: e.target, off: null };
  r.off = onSnapGeometryLanded((p) => {
    if (p === page && _hoverRetry === r) requestAnimationFrame(() => _repeatHover(r));
  });
  _hoverRetry = r;
  r.target?.addEventListener?.('pointerleave', _dropHoverRetry);
}

function _repeatHover(r) {
  if (_hoverRetry !== r) return;
  _dropHoverRetry();
  if (_moveRafId) return; // a newer move is queued and snaps by itself
  const doc = getActiveDocument();
  if (doc !== r.doc || !doc?.pdfDoc || state.currentTool !== r.tool) return;
  if (doc.viewMode !== 'continuous' && doc.currentPage !== r.page) return;
  if (state.isDrawing || state.isDragging || state.isResizing || state.isPanning
      || state.isRubberBanding || state._cursor2DDragging || isModalOpen()) return;
  // Zoomed, scrolled or turned since: the pointer is over another spot.
  const c = resolvePointerCoords(r.e);
  if (c.pageNum !== r.page || Math.abs(c.x - r.x) > 1e-6 || Math.abs(c.y - r.y) > 1e-6) return;
  alsPointerBeweging(() => batch(() => _handlePointerMoveNu(r.e)));
}

// Only these move handlers paint a temporary overlay on an unchanged
// sheet. Erasing, editing, extensions and every commit keep a full redraw.
const previewTools = new Set([
  'box', 'mask', 'circle', 'ellipse', 'highlight', 'cloud', 'polygon', 'textbox',
  'callout', 'line', 'arrow', 'arc', 'spline', 'splineArrow', 'polyline', 'cloudPolyline',
  'measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle', 'measurePolylength',
  'measureVolume', 'measureArc', 'measureRadius3', 'radius', 'diameter', 'addHole',
  'array', 'filledArea', 'raceway', 'spaceRect', 'spacePolygon', 'offset', 'viewport', 'scaleRegion',
]);

function _handlePointerMoveNu(e) {
  _dropHoverRetry();
  if (!getActiveDocument()?.pdfDoc) return;
  if (isModalOpen()) return;
  if (state.isPanning) return;

  const coords = resolvePointerCoords(e);
  const preview = state.isRubberBanding || previewTools.has(state.currentTool)
    || (state.currentTool === 'lasso' && e.buttons !== 0);
  const ctx = buildToolContext(e, coords, preview);
  // Pen: de tussenposities van dit frame (zonder de laatste, dat is e zelf).
  if (Array.isArray(e._penPunten)) {
    ctx.penTussenpunten = e._penPunten.slice(0, -1).map((p) => {
      const c = resolvePointerCoords({ clientX: p.clientX, clientY: p.clientY, target: e.target });
      return { x: c.x, y: c.y };
    });
  }

  // 2D-cursor drag: while Shift+right stays down the cursor follows the
  // pointer (object-snapped); release ends the drag.
  if (state._cursor2DDragging) {
    const doc2d = getActiveDocument();
    if (doc2d?.cursor2D) {
      const snap2d = performSnap(coords.x, coords.y, doc2d.annotations || [], coords.pageNum, doc2d.scale || 1.5);
      doc2d.cursor2D = {
        page: coords.pageNum || doc2d.currentPage || 1,
        x: snap2d.snapped ? snap2d.x : coords.x,
        y: snap2d.snapped ? snap2d.y : coords.y,
      };
      redraw();
    }
    return;
  }

  // Track screen-space cursor for the TypeLengthHUD overlay
  setTypeLengthCursorScreen(e.clientX, e.clientY);

  // Handle resizing (shared across hand/select tools)
  if (state.isResizing && state.activeHandle) {
    _lastDragMove = e;
    _handleResize(ctx, e, coords);
    return;
  }

  // Handle dragging/moving (shared across hand/select tools)
  const _dragDoc = getActiveDocument();
  if (state.isDragging && _dragDoc && _dragDoc.selectedAnnotations.length > 0) {
    _lastDragMove = e;
    _handleDrag(ctx, e, coords);
    return;
  }

  // Delegate to the active tool
  takeHoverSnapPage();
  const tool = getTool(state.currentTool);
  if (tool && tool.onPointerMove) {
    if (state.isDrawing && _SHIFT_SHAPES.has(state.currentTool)) {
      _shapeCursor = { x: e.clientX, y: e.clientY, id: _dragDoc.id, page: _dragDoc.currentPage, tool: state.currentTool };
    }
    tool.onPointerMove(ctx, e);
  } else {
    // Plugin tool fallback: drag/polyline-mode preview
    const typeHandler = getAnnotationType(state.currentTool);
    if (typeHandler?.drawMode === 'polyline') {
      const polyTool = getTool('polyline');
      if (polyTool && polyTool.onPointerMove) polyTool.onPointerMove(ctx, e);
    } else if (typeHandler) {
      const shapeTool = getTool('box');
      if (shapeTool && shapeTool.onPointerMove) shapeTool.onPointerMove(ctx, e);
    }
  }
  _armHoverRetry(e, coords);
}

/**
 * Main pointer-up handler (replaces handleMouseUp + handleContinuousMouseUp)
 */
export function handlePointerUp(e) {
  flushWachtendeMove();
  _shapeCursor = null;
  _dropHoverRetry();
  if (!getActiveDocument()?.pdfDoc) return;
  if (isModalOpen()) return;
  // End the 2D-cursor drag on right-button release.
  if (state._cursor2DDragging && (e.button === 2 || e.buttons === 0)) {
    state._cursor2DDragging = false;
    state._suppressNextContextmenu = true;
    return;
  }
  if (state.isPanning) {
    // End the pan — pointer capture may prevent document-level listeners from firing
    if (state.isMiddleButtonPanning) {
      handleMiddleButtonPanEnd(e);
    } else {
      handlePanEnd(e);
    }
    return;
  }

  const coords = resolvePointerCoords(e);
  const ctx = buildToolContext(e, coords);

  // Handle end of drag/resize (shared logic)
  if (state.isDragging || state.isResizing) {
    // Loslaten zonder Enter: getypte lengte vervalt, de sleep eindigt gewoon
    // op de cursorpositie.
    if (_gripLengte.actief) {
      const hadInvoer = typeLengthHasBuffer();
      stopGripLengteInvoer();
      if (hadInvoer && state.isResizing && state.activeHandle) _handleResize(ctx, e, coords);
    }
    batch(() => applyLiftPosition(e));
    _finishDragResize(ctx, e, coords);
    return;
  }

  // Delegate to the active tool
  const tool = getTool(state.currentTool);
  if (tool && tool.onPointerUp) {
    const handled = tool.onPointerUp(ctx, _shapeShift(e));
    if (handled) return;
  } else {
    // Plugin tool fallback: shape tool up
    const typeHandler = getAnnotationType(state.currentTool);
    if (typeHandler?.drawMode === 'polyline') {
      // Polyline-mode plugin: pointer-up is a no-op (placement is click-driven,
      // finish happens on right-click / double-click in polyline-tool itself).
      return;
    }
    if (typeHandler && typeHandler.drawMode !== 'click') {
      const shapeTool = getTool('box');
      if (shapeTool && shapeTool.onPointerUp) shapeTool.onPointerUp(ctx, e);
      return;
    }
  }

  // Generic drawing tool up (for tools that set isDrawing=true and haven't handled up)
  if (state.isDrawing) {
    _finishDrawing(ctx, e, coords);
  }
}

/**
 * Double-click handler (replaces handleDblClick + handleContinuousDblClick)
 */
export function handleDblClick(e) {
  // Tapping an already selected markup sends a double-click after release.
  // The release already opened the field. Re-selecting the markup clears
  // the text selection, so the first digit would be inserted into the value.
  if (state.currentTool === 'select' && distanceLabelEditorOpen()) {
    e.preventDefault?.();
    return;
  }
  if (!getActiveDocument()?.pdfDoc) return;
  if (isModalOpen()) return;
  if (isPdfAReadOnly()) return;

  const coords = resolvePointerCoords(e);
  if (!coords.canvas) return;

  // Set correct page for continuous mode
  if (getActiveDocument()?.viewMode === 'continuous') {
    const dblClickDoc = getActiveDocument();
    if (dblClickDoc) dblClickDoc.currentPage = coords.pageNum;
  }

  // Chromium pointerdown has detail 0. Only tools that finish a path
  // on detail 2 need the extra event. A third press on an ordinary tool
  // places an extra item or starts a stroke with no matching release.
  const activeTool = state.currentTool && getTool(state.currentTool);
  const finishPath = ['polyline', 'cloudPolyline', 'spline', 'splineArrow',
    'raceway', 'spacePolygon', 'dynamicFill'].includes(state.currentTool);
  if (finishPath && typeof activeTool?.onPointerDown === 'function') {
    const synth = { detail: 2, button: 0, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey, clientX: e.clientX, clientY: e.clientY, target: e.target, preventDefault: ()=>e.preventDefault?.(), stopPropagation: ()=>e.stopPropagation?.() };
    const ctx = buildToolContext(synth, coords);
    if (ctx) {
      const was = { dragging: state.isDragging, resizing: state.isResizing, band: state.isRubberBanding };
      try { activeTool.onPointerDown(ctx, synth); } catch(err) { console.error('[dispatcher] tool dblclick delegation error', err); }
      // The double click is not a press: no pointer is down and no pointer-up
      // will follow. A drag, resize or rubber band the tool started for it
      // (a second click on a grip of the selection) would stay running and
      // move the markup on the next touch: end it here.
      if (!was.resizing && state.isResizing) { state.isResizing = false; state.activeHandle = null; state.originalAnnotation = null; }
      if (!was.dragging && state.isDragging) { state.isDragging = false; state.originalAnnotation = null; state.originalAnnotations = []; state._commentPopupPending = null; }
      if (!was.band && state.isRubberBanding) state.isRubberBanding = false;
    }
    return;
  }

  const clicked = findAnnotationAt(coords.x, coords.y);
  if (clicked) {
    const dblDoc = getActiveDocument();
    if (['textbox', 'callout'].includes(clicked.type)) {
      state.isDrawing = false;
      if (dblDoc) { dblDoc.selectedAnnotations = [clicked]; dblDoc.selectedAnnotation = clicked; }
      showProperties(clicked);
      startTextEditing(clicked);
    } else if (clicked.type === 'stavenreeks') {
      // Aantal en diameter direct op het object invullen (compacte inline
      // invoer bij het label). showProperties() eerst: de invoer schrijft via
      // updateAnnotProp, dat op de annotatie werkt die de paneelstore kent.
      state.isDrawing = false;
      if (dblDoc) { dblDoc.selectedAnnotations = [clicked]; dblDoc.selectedAnnotation = clicked; }
      showProperties(clicked);
      import('./stavenreeks-editing.js')
        .then(m => m.startStavenreeksInput(clicked))
        .catch(err => console.error('[dispatcher] stavenreeks inline input error', err));
    } else if (clicked.type === 'parametricSymbol') {
      state.isDrawing = false;
      if (dblDoc) {
        dblDoc.selectedAnnotations = [clicked];
        dblDoc.selectedAnnotation = clicked;
      }
      showProperties(clicked);
      import('./parametric-symbol-editing.js')
        .then((module) =>
          module.startParametricSymbolInput(clicked, coords.x, coords.y))
        .catch((error) =>
          console.error('[dispatcher] parametric label input error', error));
    } else if (clicked.type === 'comment') {
      state.isDrawing = false;
      if (dblDoc) { dblDoc.selectedAnnotations = [clicked]; dblDoc.selectedAnnotation = clicked; }
      showProperties(clicked);
      // File Attachment markup: open (or save) its file (capture-actions.js).
      if (clicked.attachedFile) {
        import('../annotations/capture-actions.js').then(m => m.openAttachedFile(clicked)).catch(() => {});
        return;
      }
      openStickyPopup(clicked);
    } else if (clicked.type === 'stamp' && clicked.stampSvgBuilder) {
      state.isDrawing = false;
      if (dblDoc) { dblDoc.selectedAnnotations = [clicked]; dblDoc.selectedAnnotation = clicked; }
      import('../bridge.js').then(m => {
        m.openDialog('title-block-edit', {
          annotation: clicked,
          rebuildAndUpdate: async (ann) => {
            const { updateStampImage } = await import('../annotations/stamps.js');
            const fields = {};
            for (const key of Object.keys(ann)) {
              if (key.startsWith('tb')) fields[key] = ann[key];
            }
            if (typeof ann.stampSvgBuilder === 'function') {
              await updateStampImage(ann, ann.stampSvgBuilder(fields));
            }
          }
        });
      });
    }
  }
}

// --- Shared drag/resize/drawing logic ---

function _handleResize(ctx, e, coords) {
  const _resDoc = getActiveDocument();
  const _selAnns = _resDoc ? _resDoc.selectedAnnotations : [];
  const ann = _selAnns.length === 1 ? _selAnns[0] : null;
  if (!ann || !state.originalAnnotation) return;
  const canvasCtx = coords.canvasCtx;

  if (state.activeHandle === 'rotate') {
    Object.assign(ann, cloneAnnotation(state.originalAnnotation));
    state.shiftKeyPressed = e.shiftKey;
    applyRotation(ann, coords.x, coords.y, state.originalAnnotation);
    redraw();
    return;
  }

  // Deadzone van 3 SCHERMpixels, zoals bij verplaatsen. Schalen had er geen:
  // een klik op een greep met één pixel trilling vervormde de vorm al — bij
  // een piepkleine vorm is dat meteen een zichtbare maatfout. Getypte
  // lengte-invoer gaat er langs (die is bewust, geen trilling).
  if (!state._dragExitedDeadzone) {
    const dz = 3 / (getEffectiveScale() || 1);
    const getypt = _gripLengte.actief && typeLengthHasBuffer();
    if (!getypt
        && Math.abs(coords.x - state.dragStartX) < dz
        && Math.abs(coords.y - state.dragStartY) < dz) return;
    state._dragExitedDeadzone = true;
  }

  // Snap cursor position during resize.
  // Exception: the 8 box-resize handles (corners + edges) of a text box or
  // callout must NOT object-snap. On content-dense drawings object snap
  // (enableObjectSnap + snapToPdfContent, both on by default) pins the dragged
  // edge onto nearby PDF/annotation geometry, so the height/width can't be
  // dragged freely past those points and the box appears "capped" at a certain
  // size (issue #284). Leader tip/knee handles keep snapping — a leader is
  // meant to point AT something.
  const resizeDoc = getActiveDocument();
  const resizeScale = getEffectiveScale();
  const RECT_RESIZE_HANDLES = ['tl', 'tr', 'bl', 'br', 't', 'b', 'l', 'r'];
  const skipResizeSnap = (ann.type === 'textbox' || ann.type === 'callout') &&
    RECT_RESIZE_HANDLES.includes(state.activeHandle);
  // Meeschuivende stramienuiteinden zijn geen snapdoel: ze bewegen zelf met
  // de sleep mee en zouden de greep op hun vorige positie vasthouden.
  const _meeSessie = _stramienMeeSessie();
  const _meeIds = _meeSessie ? new Set(_meeSessie.leden.map(l => l.ann.id)) : null;
  const snapAnnotations = _meeIds
    ? (resizeDoc?.annotations || []).filter(a => !_meeIds.has(a.id))
    : (resizeDoc?.annotations || []);
  const snap = skipResizeSnap
    ? { snapped: false }
    : performSnap(coords.x, coords.y, snapAnnotations, coords.pageNum, resizeScale, ann.id, undefined,
      snapOptionsForGrip(ann, state.activeHandle));
  const snappedX = snap.snapped ? snap.x : coords.x;
  const snappedY = snap.snapped ? snap.y : coords.y;
  state.lastSnapResult = snap.snapped ? snap : null;

  let deltaX, deltaY;
  if (snap.snapped) {
    const orig = state.originalAnnotation;
    const h = state.activeHandle;
    let ox, oy;
    // Textbox leader tip/knee: pull origin from the matching leader on originalAnn
    if (typeof h === 'string' && (h.startsWith('leader_tip_') || h.startsWith('leader_knee_'))) {
      const isTipL = h.startsWith('leader_tip_');
      const lid = h.substring(isTipL ? 'leader_tip_'.length : 'leader_knee_'.length);
      const ldrs = Array.isArray(orig.leaders) ? orig.leaders : [];
      const found = ldrs.find(l => l.id === lid);
      if (found) {
        ox = isTipL ? found.tipX : found.kneeX;
        oy = isTipL ? found.tipY : found.kneeY;
      }
    } else
    if (typeof h === 'string' && h.startsWith('polyline_node_')) {
      // Check for hole node: polyline_node_hole_<holeIdx>_<nodeIdx>
      const holeSnapMatch = h.match(/^polyline_node_hole_(\d+)_(\d+)$/);
      if (holeSnapMatch && orig.holes) {
        const hi = parseInt(holeSnapMatch[1], 10);
        const ni = parseInt(holeSnapMatch[2], 10);
        if (hi < orig.holes.length && ni < orig.holes[hi].length) {
          ox = orig.holes[hi][ni].x;
          oy = orig.holes[hi][ni].y;
        }
      } else if (orig.points) {
        const nodeIdx = parseInt(h.split('_').pop(), 10);
        if (!isNaN(nodeIdx) && nodeIdx < orig.points.length) {
          ox = orig.points[nodeIdx].x;
          oy = orig.points[nodeIdx].y;
        }
      } else if (orig.type === 'measureAngle' && orig.point1 && orig.vertex && orig.point2) {
        const maNodeIdx = parseInt(h.split('_').pop(), 10);
        const maPts = [orig.point1, orig.vertex, orig.point2];
        if (!isNaN(maNodeIdx) && maNodeIdx < 3) {
          ox = maPts[maNodeIdx].x;
          oy = maPts[maNodeIdx].y;
        }
      }
    }
    // Label move handle
    if (h === 'label_move' && orig.points) {
      if (orig.labelX != null && orig.labelY != null) {
        ox = orig.labelX;
        oy = orig.labelY;
      } else {
        let clx = 0, cly = 0;
        for (const p of orig.points) { clx += p.x; cly += p.y; }
        ox = clx / orig.points.length;
        oy = cly / orig.points.length;
      }
    }
    // Label move on a dimension line (measureDistance text handle): anchor =
    // dimension-line midpoint + textOffset. Without this the generic x/width
    // fallback below would produce NaN (dimensions have no x/width).
    if (h === 'label_move' && ox === undefined
        && typeof orig.startX === 'number' && typeof orig.endX === 'number') {
      ox = (orig.startX + orig.endX) / 2 + (orig.textOffsetX || 0);
      oy = (orig.startY + orig.endY) / 2 + (orig.textOffsetY || 0);
    }
    // Sjabloon-eigen greep van een parametrisch symbool (bijv. de stijl van
    // een gevelelement): het sjabloon weet waar die greep zat.
    if (ox === undefined && orig.type === 'parametricSymbol') {
      const o = getTemplate(orig.symbolId)?.greepOorsprong?.(orig, h);
      if (o) { ox = o.x; oy = o.y; }
    }
    if (ox === undefined) {
      ox = h === 'line_start' ? orig.startX
        : h === 'line_end' ? orig.endX
        : h === 'line_mid' ? (orig.startX + orig.endX) / 2
        : h === 'leader_start' ? orig.leaderStartX
        : h === 'leader_end' ? orig.leaderEndX
        : h === 'callout_arrow' ? (orig.arrowX || orig.x)
        : h === 'callout_knee' ? (orig.kneeX || orig.x)
        : h === 'circle_center' ? ((orig.x !== undefined ? orig.x : orig.centerX - (orig.radius || 0)) + (orig.width || (orig.radius || 0) * 2) / 2)
        : h === 'rect_center' ? (orig.x + (orig.width || 0) / 2)
        : (h === 'tl' || h === 'l' || h === 'bl') ? orig.x
        : (h === 'tr' || h === 'r' || h === 'br') ? orig.x + orig.width
        : orig.x + orig.width / 2;
      oy = h === 'line_start' ? orig.startY
        : h === 'line_end' ? orig.endY
        : h === 'line_mid' ? (orig.startY + orig.endY) / 2
        : h === 'leader_start' ? orig.leaderStartY
        : h === 'leader_end' ? orig.leaderEndY
        : h === 'callout_arrow' ? (orig.arrowY || orig.y)
        : h === 'callout_knee' ? (orig.kneeY || orig.y)
        : h === 'circle_center' ? ((orig.y !== undefined ? orig.y : orig.centerY - (orig.radius || 0)) + (orig.height || (orig.radius || 0) * 2) / 2)
        : h === 'rect_center' ? (orig.y + (orig.height || 0) / 2)
        : (h === 'tl' || h === 't' || h === 'tr') ? orig.y
        : (h === 'bl' || h === 'b' || h === 'br') ? orig.y + orig.height
        : orig.y + orig.height / 2;
    }
    deltaX = snappedX - ox;
    deltaY = snappedY - oy;
  } else {
    deltaX = coords.x - state.dragStartX;
    deltaY = coords.y - state.dragStartY;
  }

  Object.assign(ann, cloneAnnotation(state.originalAnnotation));
  // De zoom gaat mee: ondergrenzen die over het scherm gaan (schaalgebied,
  // viewport, schaalbalk) rekenen in schermpixels, niet in paginapunten.
  applyResize(ann, state.activeHandle, deltaX, deltaY, state.originalAnnotation, e.shiftKey, e.ctrlKey,
    { schaal: resizeScale });
  _pasGripLengteToe(ann);
  _sleepStramienMee(ann);

  // Image "equal width/height" snapping: after the resize is applied, snap the
  // resulting width/height to another image's width/height within tolerance.
  // Only the box-style side/corner handles change size, so guard on those.
  // When the aspect ratio is locked (images do this by default), snapImageResize
  // snaps a single axis and derives the other from the ratio, so the lock is
  // preserved — hence we no longer skip locked images here. Shift is a caller
  // override that we keep respecting via lockRatio below.
  state._imageAlignGuides = null;
  const _rh = state.activeHandle;
  const _isBoxHandle = _rh === 'tl' || _rh === 'tr' || _rh === 'bl' || _rh === 'br' ||
    _rh === 't' || _rh === 'b' || _rh === 'l' || _rh === 'r';
  const _lockRatio = e.shiftKey || ann.lockAspectRatio;
  if (state.preferences.enableImageAlignSnap && ann.type === 'image' && _isBoxHandle) {
    const excludeIds = new Set([ann.id]);
    const refs = collectImageAlignRefs(resizeDoc?.annotations || [], coords.pageNum, excludeIds);
    const tol = (state.preferences.objectSnapRadius || 12) / resizeScale;
    const box = { x: ann.x, y: ann.y, w: ann.width, h: ann.height };
    const _aspectRatio = state.originalAnnotation.originalWidth && state.originalAnnotation.originalHeight
      ? state.originalAnnotation.originalWidth / state.originalAnnotation.originalHeight
      : (state.originalAnnotation.height ? state.originalAnnotation.width / state.originalAnnotation.height : 1);
    const res = snapImageResize(box, _rh, refs, tol, { lockRatio: _lockRatio, aspectRatio: _aspectRatio });
    if (res.guides.length > 0) {
      ann.x = res.box.x; ann.y = res.box.y;
      ann.width = res.box.w; ann.height = res.box.h;
      state._imageAlignGuides = res.guides;
      state._imageAlignGuidesPage = coords.pageNum;
    }
  }

  redraw();

  if (state.lastSnapResult) {
    canvasCtx.save();
    applyToolTransform(canvasCtx);
    drawSnapIndicator(canvasCtx, state.lastSnapResult, resizeScale);
    canvasCtx.restore();
  }

  if (state._imageAlignGuides) {
    canvasCtx.save();
    applyToolTransform(canvasCtx);
    drawImageAlignGuides(canvasCtx, state._imageAlignGuides, resizeScale);
    canvasCtx.restore();
  }

  // ─── Grip-stretch tracking line + tooltip ──────────────────────────────
  // While dragging any grip-style handle, draw a 1 px dashed line from the
  // grip's original location (basePoint) to the current cursor position
  // (livePoint), plus a small "<length> < <angle>°" tooltip. Per the
  // grippoints design spec.
  {
    const orig = state.originalAnnotation;
    const h = state.activeHandle;
    let bx, by;
    if (typeof h === 'string' && h.startsWith('polyline_node_') && !h.includes('hole') && Array.isArray(orig.points)) {
      const ni = parseInt(h.split('_').pop(), 10);
      if (!isNaN(ni) && ni < orig.points.length) {
        bx = orig.points[ni].x; by = orig.points[ni].y;
      }
    } else if (h === 'line_start') { bx = orig.startX; by = orig.startY; }
    else if (h === 'line_end') { bx = orig.endX; by = orig.endY; }
    else if (h === 'line_mid') { bx = (orig.startX + orig.endX) / 2; by = (orig.startY + orig.endY) / 2; }
    else if (h === 'rect_center') { bx = orig.x + (orig.width || 0) / 2; by = orig.y + (orig.height || 0) / 2; }
    else if (h === 'circle_center') {
      const cw = orig.width || (orig.radius || 0) * 2;
      const ch = orig.height || (orig.radius || 0) * 2;
      const cx0 = orig.x !== undefined ? orig.x : (orig.centerX - (orig.radius || 0));
      const cy0 = orig.y !== undefined ? orig.y : (orig.centerY - (orig.radius || 0));
      bx = cx0 + cw / 2; by = cy0 + ch / 2;
    } else if (h === 'tl') { bx = orig.x; by = orig.y; }
    else if (h === 'tr') { bx = orig.x + orig.width; by = orig.y; }
    else if (h === 'bl') { bx = orig.x; by = orig.y + orig.height; }
    else if (h === 'br') { bx = orig.x + orig.width; by = orig.y + orig.height; }
    else if (h === 't') { bx = orig.x + orig.width / 2; by = orig.y; }
    else if (h === 'b') { bx = orig.x + orig.width / 2; by = orig.y + orig.height; }
    else if (h === 'l') { bx = orig.x; by = orig.y + orig.height / 2; }
    else if (h === 'r') { bx = orig.x + orig.width; by = orig.y + orig.height / 2; }

    if (bx !== undefined && by !== undefined) {
      const lx = state.lastSnapResult ? state.lastSnapResult.x : coords.x;
      const ly = state.lastSnapResult ? state.lastSnapResult.y : coords.y;
      const lineColor = ann.strokeColor || ann.color || ann.lineColor || '#0078d4';
      canvasCtx.save();
      applyToolTransform(canvasCtx);
      canvasCtx.strokeStyle = lineColor;
      canvasCtx.lineWidth = 1 / resizeScale;
      canvasCtx.setLineDash([4 / resizeScale, 4 / resizeScale]);
      canvasCtx.beginPath();
      canvasCtx.moveTo(bx, by);
      canvasCtx.lineTo(lx, ly);
      canvasCtx.stroke();
      canvasCtx.setLineDash([]);
      // Tooltip text "<length> < <angle>°" near cursor
      const dxT = lx - bx, dyT = ly - by;
      const len = Math.sqrt(dxT * dxT + dyT * dyT);
      const ang = Math.atan2(dyT, dxT) * 180 / Math.PI;
      const measureScale = (getActiveDocument()?.measureScale) || 1;
      const measureUnit = (getActiveDocument()?.measureUnit) || 'px';
      const lenLabel = (len * measureScale).toFixed(1) + ' ' + measureUnit;
      const label = `${lenLabel} < ${ang.toFixed(1)}°`;
      // Rechtop op het scherm, ook in een gedraaide weergave (#200).
      zetRechtopRond(canvasCtx, lx, ly);
      const fontPx = 11 / resizeScale;
      canvasCtx.font = `${fontPx}px sans-serif`;
      const textW = canvasCtx.measureText(label).width;
      const padTT = 3 / resizeScale;
      const tx = lx + 10 / resizeScale;
      const ty = ly - 10 / resizeScale - fontPx;
      canvasCtx.fillStyle = 'rgba(255, 255, 255, 0.95)';
      canvasCtx.fillRect(tx - padTT, ty - padTT, textW + padTT * 2, fontPx + padTT * 2);
      canvasCtx.strokeStyle = '#888';
      canvasCtx.lineWidth = 1 / resizeScale;
      canvasCtx.strokeRect(tx - padTT, ty - padTT, textW + padTT * 2, fontPx + padTT * 2);
      canvasCtx.fillStyle = '#000';
      canvasCtx.textBaseline = 'top';
      canvasCtx.fillText(label, tx, ty);
      canvasCtx.restore();
    }
  }

  // Draw alignment guides for polyline/polygon node dragging
  const h = state.activeHandle;
  if (typeof h === 'string' && h.startsWith('polyline_node_') && !h.includes('hole') && ann.points) {
    const nodeIdx = parseInt(h.split('_').pop(), 10);
    if (!isNaN(nodeIdx) && nodeIdx < ann.points.length) {
      canvasCtx.save();
      applyToolTransform(canvasCtx);
      drawAlignmentGuides(canvasCtx, ann, nodeIdx, resizeScale);
      canvasCtx.restore();
    }
  }

  // Draw alignment guides for measureDistance leader handle dragging
  if (ann.type === 'measureDistance' && (h === 'leader_start' || h === 'leader_end')) {
    const dimPts = { points: [
      { x: ann.leaderStartX, y: ann.leaderStartY },
      { x: ann.leaderEndX, y: ann.leaderEndY },
    ]};
    const dragIdx = h === 'leader_start' ? 0 : 1;
    canvasCtx.save();
    applyToolTransform(canvasCtx);
    drawAlignmentGuides(canvasCtx, dimPts, dragIdx, resizeScale);
    canvasCtx.restore();
  }

  // Draw alignment guides for measureAngle node dragging
  if (ann.type === 'measureAngle' && typeof h === 'string' && h.startsWith('polyline_node_') && ann.point1 && ann.vertex && ann.point2) {
    const angleIdx = parseInt(h.split('_').pop(), 10);
    if (!isNaN(angleIdx) && angleIdx < 3) {
      const anglePts = { points: [ann.point1, ann.vertex, ann.point2] };
      canvasCtx.save();
      applyToolTransform(canvasCtx);
      drawAlignmentGuides(canvasCtx, anglePts, angleIdx, resizeScale);
      canvasCtx.restore();
    }
  }
}

function _handleDrag(ctx, e, coords) {
  const deltaX = coords.x - state.dragStartX;
  const deltaY = coords.y - state.dragStartY;

  // Deadzone: don't start moving until cursor exceeds 3 screen-pixels from click point
  const dragScale = getEffectiveScale();
  // A photo pin or callout opens its photos on a tap: a finger or pen tap
  // that rolls up to 20 px (Android slop) is still a tap, not a move.
  const _photoTap = (e.pointerType === 'touch' || e.pointerType === 'pen')
    && (getActiveDocument()?.selectedAnnotations || []).some((a) => a.type === 'photoCallout' || a.issue?.look === 'photo');
  const deadzone = (_photoTap ? 22 : 3) / dragScale;
  if (!state._dragExitedDeadzone) {
    if (Math.abs(deltaX) < deadzone && Math.abs(deltaY) < deadzone) return;
    state._dragExitedDeadzone = true;
  }

  const _dDoc = getActiveDocument();
  const _dSel = _dDoc ? _dDoc.selectedAnnotations : [];

  // Ctrl+drag copy: create clones on first meaningful move. Duplication
  // goes through the edit-ops primitive (cloneForInsert) — same identity
  // convention as CO and the array tool.
  // De sleep is hier de deadzone van 3 SCHERMpixels al voorbij; een extra
  // drempel van 2 paginapunten (128 px bij 6400 %) maakte het onmogelijk een
  // klein vormpje een klein stukje te kopiëren.
  if (state._ctrlDragCopy && !state._ctrlCopiesCreated) {
    _maakCtrlKopieen(_dDoc, _dSel);
  }

  // Re-read after potential copy (selectedAnnotations may have changed)
  const _dSel2 = _dDoc ? _dDoc.selectedAnnotations : [];

  // Image alignment snapping: when the moving selection is images only, nudge
  // the delta so the selection's edges/centres click onto other images'
  // edges/centres. Purely additive to the raw drag delta; falls through to the
  // unmodified delta when nothing is within tolerance.
  let adjDX = deltaX, adjDY = deltaY;
  state._imageAlignGuides = null;
  if (state.preferences.enableImageAlignSnap && _dSel2.length > 0 &&
      _dSel2.every(a => a.type === 'image') && !e.shiftKey) {
    // Origin (pre-move) union bbox of the selection, from the captured originals.
    const origs = _dSel2.length === 1
      ? [state.originalAnnotation || state.originalAnnotations[0]]
      : state.originalAnnotations;
    const validOrigs = origs.filter(Boolean);
    if (validOrigs.length === _dSel2.length) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const o of validOrigs) {
        if (o.x < minX) minX = o.x;
        if (o.y < minY) minY = o.y;
        if (o.x + o.width > maxX) maxX = o.x + o.width;
        if (o.y + o.height > maxY) maxY = o.y + o.height;
      }
      const movingBox = { x: minX + deltaX, y: minY + deltaY, w: maxX - minX, h: maxY - minY };
      const excludeIds = new Set(_dSel2.map(a => a.id));
      const refs = collectImageAlignRefs(_dDoc?.annotations || [], coords.pageNum, excludeIds);
      const alignScale = getActiveDocument()?.scale || 1.5;
      const tol = (state.preferences.objectSnapRadius || 12) / alignScale;
      const snap = snapImageMove(movingBox, refs, tol);
      adjDX += snap.dx;
      adjDY += snap.dy;
      if (snap.guides.length > 0) {
        state._imageAlignGuides = snap.guides;
        state._imageAlignGuidesPage = coords.pageNum;
      }
    }
  }

  // Apply move to all selected annotations
  if (_dSel2.length > 1 && state.originalAnnotations.length > 0) {
    for (let i = 0; i < _dSel2.length; i++) {
      if (state.originalAnnotations[i]) {
        Object.assign(_dSel2[i], cloneAnnotation(state.originalAnnotations[i]));
        applyMove(_dSel2[i], adjDX, adjDY);
      }
    }
  } else if (_dSel2.length === 1) {
    const ann = _dSel2[0];
    const orig = state.originalAnnotation || state.originalAnnotations[0];
    if (ann && orig) {
      Object.assign(ann, cloneAnnotation(orig));
      applyMove(ann, adjDX, adjDY);
    }
  }

  redraw();

  // Overlay the alignment guides after the redraw (same pattern as the resize
  // grip line — drawn straight onto the page canvas in app-space).
  if (state._imageAlignGuides && coords.canvasCtx) {
    const gScale = getEffectiveScale();
    coords.canvasCtx.save();
    applyToolTransform(coords.canvasCtx);
    drawImageAlignGuides(coords.canvasCtx, state._imageAlignGuides, gScale);
    coords.canvasCtx.restore();
  }
}

function _annotationChanged(oldState, newState) {
  const keys = new Set([...Object.keys(oldState), ...Object.keys(newState)]);
  for (const k of keys) {
    if (k === 'id') continue;
    const a = oldState[k], b = newState[k];
    if (a !== b && JSON.stringify(a) !== JSON.stringify(b)) return true;
  }
  return false;
}

// A Ctrl-drag inserts provisional copies for live painting. Only release
// records them. Cancellation must remove them and select the originals.
let copyGesture = null;
function discardDragCopies() {
  const pending = copyGesture;
  copyGesture = null;
  if (!pending) return;
  const { doc, ids, originals, primary } = pending;
  doc.annotations = doc.annotations.filter(a => !ids.has(a.id));
  const remaining = new Set(doc.annotations);
  doc.selectedAnnotations = originals.filter(a => remaining.has(a));
  doc.selectedAnnotation = doc.selectedAnnotations.includes(primary) ? primary : doc.selectedAnnotations[0] || null;
  if (doc === getActiveDocument()) {
    if (doc.selectedAnnotations.length === 1) showProperties(doc.selectedAnnotation);
    else if (doc.selectedAnnotations.length > 1) showMultiSelectionProperties();
  }
}

// Maakt de Ctrl-kopieën van de huidige selectie: de originelen krijgen hun
// begintoestand terug, de kopieën worden de selectie (en het sleepdoel).
function _maakCtrlKopieen(doc, selected) {
  if (!doc) return;
  const originals = state.originalAnnotations;
  const insert = copies => {
    copyGesture = { doc, ids: new Set(copies.map(c => c.id)), originals: [...selected], primary: doc.selectedAnnotation };
    doc.annotations.push(...copies);
    doc.selectedAnnotations = copies;
    doc.selectedAnnotation = copies[0];
  };
  try {
    if (selected.length > 1) {
      for (let i = 0; i < selected.length; i++) {
        if (originals[i]) Object.assign(selected[i], cloneAnnotation(originals[i]));
      }
      const copies = originals.map(orig => cloneForInsert(orig));
      // A copied group is a new group (markup-groups.js).
      relinkCopiedGroups(originals, copies);
      insert(copies);
      state.originalAnnotations = copies.map(c => cloneAnnotation(c));
      state._ctrlCopiesCreated = true;
    } else if (selected.length === 1) {
      const ann = selected[0];
      const orig = state.originalAnnotation || originals[0];
      if (ann && orig) {
        Object.assign(ann, cloneAnnotation(orig));
        const copy = cloneForInsert(orig);
        // One member copied alone is not a member of its group.
        relinkCopiedGroups([orig], [copy]);
        insert([copy]);
        state.originalAnnotation = cloneAnnotation(copy);
        state.originalAnnotations = [cloneAnnotation(copy)];
        state._ctrlCopiesCreated = true;
        showProperties(copy);
      }
    }
  } catch (err) {
    discardDragCopies();
    console.error('[dispatcher] copy error:', err);
  }
}

function _finishDragResize(ctx, e, coords) {
  const _fDoc = getActiveDocument();
  const _fSel = _fDoc ? _fDoc.selectedAnnotations : [];
  const press = state._distanceLabelPress;
  state._distanceLabelPress = null;
  const labelPress = press && state.currentTool === 'select' && state.isResizing
    && state.activeHandle === 'label_move' && _fSel.length === 1 && _fSel[0].type === 'measureDistance'
    && press.id === _fSel[0].id && press.page === _fSel[0].page && press.docId === _fDoc.id;
  const editLength = labelPress && !state._dragExitedDeadzone && e.button === 0
    && coords.pageNum === press.page && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey
    && Math.max(Math.abs(coords.x - state.dragStartX), Math.abs(coords.y - state.dragStartY)) * (ctx.scale || 1) < 3;
  // Ctrl+klik op een geselecteerd object zónder te slepen: nieuwe instantie
  // op dezelfde plek, die meteen de selectie wordt. Ctrl+klik op een NIET
  // geselecteerd object blijft alleen aan de selectie toevoegen.
  let _fSelNa = _fSel;
  if (state._ctrlDragCopy && !state._ctrlCopiesCreated && state._ctrlClickOpGeselecteerd) {
    _maakCtrlKopieen(_fDoc, _fSel);
    if (state._ctrlCopiesCreated) {
      // _maakCtrlKopieen vervangt doc.selectedAnnotations door een NIEUWE
      // array; _fSel wijst dan nog naar de originelen. Zonder deze herlezing
      // registreerde de undo-stap de originelen als "toegevoegd" en haalde
      // Ctrl+Z dus het verkeerde object weg.
      _fSelNa = _fDoc ? _fDoc.selectedAnnotations : [];
      // Klik zonder slepen: de kopie landt exact op het origineel en is dus
      // onzichtbaar — het voelt alsof er niets gebeurt. Zet hem een vaste
      // stap opzij (10 schermpixels, dus zoom-onafhankelijk).
      const _kStap = 10 / (_fDoc?.scale || 1.5);
      for (const kopie of _fSelNa) applyMove(kopie, _kStap, _kStap);
      state.originalAnnotations = _fSelNa.map(a => cloneAnnotation(a));
      state.originalAnnotation = _fSelNa.length === 1 ? cloneAnnotation(_fSelNa[0]) : null;
    }
  }
  state._ctrlClickOpGeselecteerd = false;
  if (state._ctrlDragCopy && state._ctrlCopiesCreated) {
    recordBulkAdd(_fSelNa);
    copyGesture = null;
    markDocumentModified();
  } else {
    const modifiedScaleBars = _fSel.filter(a => a.type === 'scaleBar');
    const hasScaleBarChange = modifiedScaleBars.length > 0;
    // Moving a viewport, scale bar or scale region (or a measurement into
    // another one) changes measured values: recompute them in this undo step.
    // A label press or offset drag leaves the measured points and scale
    // alone. Recalculating the document here could change values on a tap.
    const scaleMoved = !labelPress && (hasScaleBarChange || _fSel.some(a => isScaleSource(a) || isMeasurement(a)));
    const measureSnapshot = scaleMoved ? snapshotMeasurements(_fDoc) : null;
    if (scaleMoved) beginUndoTransaction();
    const upAnn = _fSel.length === 1 ? _fSel[0] : null;
    if (_fSel.length > 1 && state.originalAnnotations.length > 0) {
      // Only record if at least one annotation actually changed
      const anyChanged = _fSel.some((ann, i) =>
        state.originalAnnotations[i] && _annotationChanged(state.originalAnnotations[i], ann)
      );
      if (anyChanged) recordBulkModify(_fSel, state.originalAnnotations);
    } else if (state.originalAnnotation && upAnn) {
      // For edit-contour insert-vertex operations, the "true" before state is
      // _editContourBefore (pre-insert); originalAnnotation is post-insert and
      // is only used as the drag-math baseline.
      const beforeForUndo = state._editContourBefore || state.originalAnnotation;
      // Gekoppelde stramienuiteinden: de versleepte lijn en alle meegeschoven
      // lijnen in één ongedaan-stap. Eerst nog één keer bijwerken: een getypte
      // lengte (Enter) wijzigt de lijn na de laatste sleepbeweging.
      const meeSessie = state.isResizing ? _stramienMeeSessie() : null;
      if (meeSessie) _sleepStramienMee(upAnn);
      const meeStap = meeSessie ? meesleepWijzigingen(meeSessie, upAnn, beforeForUndo) : null;
      if (meeStap && meeStap.huidig.length > 1) {
        recordBulkModify(meeStap.huidig, meeStap.origineel);
      } else if (_annotationChanged(beforeForUndo, upAnn)) {
        recordModify(upAnn.id, beforeForUndo, upAnn);
      }
    }

    // If a scaleBar was modified, recalculate pixelsPerUnit from the new width
    // and sync doc.measureScale; then recalculate the measurements.
    if (scaleMoved) {
      const oldMeasureScale = _fDoc.measureScale == null
        ? _fDoc.measureScale
        : JSON.parse(JSON.stringify(_fDoc.measureScale));
      for (const sb of modifiedScaleBars) {
        if (sb.totalUnits > 0) {
          sb.pixelsPerUnit = sb.width / sb.totalUnits;
        }
        syncDocScale(sb);
      }
      recordMeasurementRefresh(_fDoc, measureSnapshot);
      if (hasScaleBarChange) recordMeasureScale(oldMeasureScale, _fDoc.measureScale);
      endUndoTransaction();
    }
  }

  // Whether the press moved the markup it grabbed (a click on the selection
  // at the same spot steps to the next markup of the stack: afterDrag).
  const _cycleUp = _fSel.length === 1 ? _fSel[0] : null;
  const _cycleMoved = !_cycleUp || !state.originalAnnotation || _annotationChanged(state.originalAnnotation, _cycleUp);
  const _wasDragging = state.isDragging && !state.isResizing;

  state.isDragging = false;
  state.isResizing = false;
  state.activeHandle = null;
  state._dragExitedDeadzone = false;
  _stramienMee = null;
  state.originalAnnotation = null;
  state.originalAnnotations = [];
  state._ctrlDragCopy = false;
  state._ctrlCopiesCreated = false;
  state._editContourBefore = null;
  state.lastSnapResult = null;
  state._imageAlignGuides = null;
  state._imageAlignGuidesPage = null;
  state.dragCursor = null;
  stopGripLengteInvoer();
  // Cursor is reactive — clearing the drag flags above causes the cursor
  // module to recompute and revert to the appropriate hover/tool cursor.

  // Repaint once so any image-alignment guides that were showing during the
  // drag are cleared now that state._imageAlignGuides is null (the redraw pass
  // is what draws them, so it is also what removes them).
  const _cycled = _wasDragging ? getTool(state.currentTool)?.afterDrag?.(state, _cycleMoved) : null;
  if (!_wasDragging) state._cycleOnRelease = null;
  if (_cycled) _fSelNa = [_cycled];
  redraw();

  if (_fSelNa.length === 1) showProperties(_fSelNa[0], { redraw: false });
  else if (_fSelNa.length > 1) showMultiSelectionProperties();
  if (editLength) openDistanceLabelEditor(_fSelNa[0], _fDoc, press.initial);
  void import('../annotations/geos-area.js').then((mod) => mod.scheduleAreaRefine(_fSelNa));
}

function _finishDrawing(ctx, e, coords) {
  // Generic drag-to-create finalization — used when tool doesn't handle onPointerUp
  const rawEndX = coords.x, rawEndY = coords.y;
  const drawDoc = getActiveDocument();
  const drawScale = drawDoc?.scale || 1.5;
  const endSnap = performSnap(rawEndX, rawEndY, drawDoc?.annotations || [], coords.pageNum, drawScale, undefined, undefined,
    snapOptionsForTool(state.currentTool));
  const endX = endSnap.snapped ? endSnap.x : snapToGrid(rawEndX);
  const endY = endSnap.snapped ? endSnap.y : snapToGrid(rawEndY);
  state.lastSnapResult = null;
  state.isDrawing = false;
  clearPolarAnchor();

  const { createAnnotationFromTool } = ctx;
  const ann = createAnnotationFromTool(state.currentTool, state.startX, state.startY, endX, endY, e);
  if (ann) {
    if (drawDoc) drawDoc.annotations.push(ann);
    recordAdd(ann);
  }
  redraw();

  if (ann && ['textbox', 'callout'].includes(ann.type)) {
    // For text annotations, switch to select FIRST then start editing
    // (startTextEditing requires select tool active to receive keyboard input)
    if (drawDoc) { drawDoc.selectedAnnotations = [ann]; drawDoc.selectedAnnotation = ann; }
    showProperties(ann);
    import('./manager.js').then(m => {
      m.setTool('select');
      startTextEditing(ann);
    });
  } else {
    // Auto-reset to select tool for non-text annotations
    import('./manager.js').then(m => m.setTool('select'));
  }

  // Clear continuous mode state
  if (getActiveDocument()?.viewMode === 'continuous') {
    state.activeContinuousCanvas = null;
    state.activeContinuousPage = null;
  }
}

/**
 * Abort the pointer gesture in progress without creating or changing a
 * markup: the system cancelled the pointer (palm rejection, a pointercancel),
 * a second finger turned a finger stroke into a pinch, or Escape was pressed
 * during a stroke. Multi-click tools (polyline, measurements) keep the points
 * they already have; only the drag that is running stops.
 * @returns {boolean} whether a gesture was running
 */
export function cancelPointerGesture() {
  state._distanceLabelPress = null;
  state._justPlacedTap = null;
  if (_moveRafId) { cancelAnimationFrame(_moveRafId); _moveRafId = 0; }
  _dropHoverRetry();
  _wachtendeMove = null;
  _wachtendeMods = null;
  _penPunten = [];
  let running = false;
  const tool = getTool(state.currentTool);
  if (tool && typeof tool.onPointerCancel === 'function') {
    const ctx = { state, redraw, clearPolarAnchor };
    try { running = !!tool.onPointerCancel(ctx); } catch (err) { console.error('[dispatcher] onPointerCancel error', err); }
  }
  if (state.isDragging || state.isResizing) {
    running = true;
    const doc = getActiveDocument();
    const sel = doc ? doc.selectedAnnotations : [];
    if (copyGesture) {
      discardDragCopies();
    } else if (state.isResizing && state.originalAnnotation && sel.length === 1) {
      // Inserting a contour grip happens before the resize snapshot.
      Object.assign(sel[0], state._editContourBefore || state.originalAnnotation);
      if (state.activeHandle === 'label_move' && sel[0].type === 'measureDistance') {
        // Object.assign cannot remove offsets introduced by this drag.
        for (const key of ['textOffsetX', 'textOffsetY', 'modifiedAt']) {
          if (!Object.hasOwn(state.originalAnnotation, key)) delete sel[0][key];
        }
      }
    } else {
      const byId = new Map((state.originalAnnotations || []).map((o) => [o.id, o]));
      for (const ann of sel) { const o = byId.get(ann.id); if (o) Object.assign(ann, cloneAnnotation(o)); }
    }
    herstelStramienMeeslepen();
    stopGripLengteInvoer();
    state.isDragging = false;
    state.isResizing = false;
    state.activeHandle = null;
    state.originalAnnotation = null;
    state.originalAnnotations = [];
    state._ctrlDragCopy = false;
    state._ctrlCopiesCreated = false;
    state._ctrlClickOpGeselecteerd = false;
    state._commentPopupPending = null;
    state._cycleOnRelease = null;
    state._imageAlignGuides = null;
    state._imageAlignGuidesPage = null;
    state._editContourBefore = null;
    state.dragCursor = null;
  }
  if (state.isRubberBanding) { running = true; state.isRubberBanding = false; }
  if (state.isDrawing) { running = true; state.isDrawing = false; }
  state.currentPath = [];
  state.lastSnapResult = null;
  state._cursor2DDragging = false;
  clearPolarAnchor();
  if (running) redraw();
  return running;
}
