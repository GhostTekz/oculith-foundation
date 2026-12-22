// Maatketting bewerken (#477): een bestaande maat of ketting verlengen met
// extra meetpunten, of er een hulplijn uit halen - zonder een nieuwe maatlijn
// te tekenen.
//
// Start via het rechtsklikmenu van een maat ("Punten toevoegen aan
// maatketting" / "Hulplijn uit maatketting halen"); het menu zet
// `state.dimChainTargetId` en kiest het gereedschap.
//   - dimChainAdd: elke klik (met objectsnap, ook op het wandvlak) voegt een
//     hulplijn toe: ertussen splitst het segment, erbuiten wordt de ketting
//     langer. Blijf klikken voor meer punten.
//   - dimChainRemove: klik op een hulplijn (het gemeten punt of ergens langs
//     de hulplijn) en de twee segmenten worden er een.
// Esc of rechtsklik stopt; daarna de selectietool.
//
// Ongedaan maken: ELKE KLIK is een eigen stap. Zo haalt Ctrl+Z alleen het
// laatst gezette punt weg terwijl je doorgaat - net als "vorig punt terug" in
// een tekenprogramma - en blijft een lange reeks niet in een keer hangen.
//
// Het rekenwerk (maatketting-bewerken.js) en het uitvoeren gaan via dezelfde
// weg als `app_floorplan {action:"dimensions", chainOf, addPoints|removePoints}`:
// verankerde maten blijven verankerd en een punt op een wandvlak wordt aan die
// wand verankerd.

import { state, getActiveDocument } from '../../core/state.js';
import { rawOf } from '../../core/undo-stacks.js';
import { drawingPage } from './drawing-page.js';
import { isAnnotationPickableInView } from '../../annotations/view-filters.js';
import { isPdfAReadOnly } from '../../pdf/loader.js';

let targetSheet;
let targetIndex = -1;
export function setDimensionChainTarget(ann) {
  // Preserve identity when the same file is open in more than one tab.
  targetIndex = (rawOf(getActiveDocument()?.annotations) || []).indexOf(rawOf(ann));
  if (targetIndex < 0) {
    targetSheet = null;
    state.dimChainTargetId = null;
    return;
  }
  targetSheet = drawingPage();
  targetSheet.start({ pageNum: ann.page ?? 1 });
  state.dimChainTargetId = ann.id;
}

// Splitting or removing one segment can move, replace or delete a neighbor
// and update the total. Validate the whole chain before starting a change.
export function canEditDimensionChain(ann) {
  const doc = getActiveDocument();
  if (!doc || doc.readOnly || isPdfAReadOnly() || ann?.type !== 'measureDistance') return false;
  const editable = a => !a.locked && !a.readOnly && isAnnotationPickableInView(a);
  if (!editable(ann)) return false;
  return !ann.opsKettingId || !(doc.annotations || []).some(a => a.type === 'measureDistance'
    && a.opsKettingId === ann.opsKettingId && (a.page ?? 1) === (ann.page ?? 1) && !editable(a));
}

function _doel(ctx) {
  const doc = getActiveDocument();
  const id = state.dimChainTargetId;
  if (!id || !targetSheet?.matches(ctx)) return null;
  // A hover should not walk the entire markup list. Undo and removal can
  // move the target, in which case resolve its id again.
  const list = doc.annotations;
  if (list[targetIndex]?.id !== id) targetIndex = rawOf(list).findIndex(a => a.id === id);
  const a = list[targetIndex];
  return a?.type === 'measureDistance' && (a.page ?? 1) === (doc.currentPage ?? 1) ? a : null;
}

function _stop(ctx) {
  state.dimChainTargetId = null;
  targetSheet = null;
  ctx.redraw();
  import('../manager.js').then((m) => m.setTool && m.setTool('select'));
}

let _bezig = false;

async function _voerUit(ctx, doel, veld, punt) {
  if (_bezig) return;
  _bezig = true;
  const sheet = targetSheet;
  const current = () => sheet === targetSheet && _doel() === doel && canEditDimensionChain(doel);
  try {
    const { plattegrondInApp } = await import('../../mcp-bridge.js');
    if (!current()) return;
    const r = await plattegrondInApp({
      action: 'dimensions', page: doel.page ?? 1, chainOf: doel.id, [veld]: [punt],
      tolerance: 8 / (ctx.scale || 1),
    }, current);
    // Is de aangewezen maat zelf weggevallen (een buitenste hulplijn eraf),
    // dan gaat het gereedschap verder met een overgebleven lid.
    if (sheet === targetSheet && sheet.matches() && !_doel() && r?.dimensions?.length) state.dimChainTargetId = r.dimensions[0].id;
  } catch (err) {
    console.error('[maatketting] bewerken mislukt', err);
  } finally {
    _bezig = false;
    ctx.redraw();
  }
}

function _gesnapt(ctx, doel) {
  const snap = ctx.snap(ctx.x, ctx.y, doel.id);
  return { snap, punt: snap.snapped ? { x: snap.x, y: snap.y } : { x: ctx.x, y: ctx.y } };
}

function _maakGereedschap(naam, veld) {
  return {
    name: naam,
    cursor: 'crosshair',

    onPointerDown(ctx, e) {
      if (e.button === 2) { _stop(ctx); return; }
      if (e.button !== 0) return;
      const doel = _doel(ctx);
      if (!doel || !canEditDimensionChain(doel)) { _stop(ctx); return; }
      const { punt } = veld === 'addPoints' ? _gesnapt(ctx, doel) : { punt: { x: ctx.x, y: ctx.y } };
      _voerUit(ctx, doel, veld, punt);
    },

    onPointerMove(ctx) {
      if (veld !== 'addPoints') return;
      const doel = _doel(ctx);
      if (!doel) return;
      const { snap } = _gesnapt(ctx, doel);
      ctx.redraw();
      if (snap.snapped) ctx.drawSnapIndicator(snap);
    },

    onEscape(ctx) {
      if (!state.dimChainTargetId) return false;
      _stop(ctx);
      return true;
    },

    onDeactivate() {
      state.dimChainTargetId = null;
      targetSheet = null;
    },
  };
}

export const dimChainAddTool = _maakGereedschap('dimChainAdd', 'addPoints');
export const dimChainRemoveTool = _maakGereedschap('dimChainRemove', 'removePoints');
