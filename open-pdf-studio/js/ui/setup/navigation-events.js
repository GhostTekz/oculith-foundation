import { rekHuidigBeeld } from '../../pdf/zoom-rek.js';
import { state, getActiveDocument } from '../../core/state.js';
import { goToPage } from '../../pdf/renderer.js';
import { viewport, zoomStepAtPoint, suppressNextFit, wielPanViewport, stopPanMomentum, schermPaginaMaat } from '../../pdf/pdf-viewport.js';
import { leesWielDelta, maakWielHerkenning, maakWielScroller, maakElementVerschuiver } from '../../pdf/wiel-scroll.js';
import { getTool } from '../../tools/tool-registry.js';
import { makeWheelPageTurn, wheelPageMode } from '../../pdf/wheel-page-turn.js';
import { makeWheelZoom } from './wiel-zoom-zonder-viewport.js';

// ─── Wheel Zoom + Pan + Page Navigation ───────────────────────────────────
// Single source of truth for the wheel event on the main view.
// In vector viewport mode:
//   Ctrl+wheel  → zoom at cursor (snaps to discrete preset levels)
//   plain wheel → pan inside the current page, stopping at its edges.
// Whether the wheel turns the page at the page edge in the single-page view
// is the wheelChangesPage preference (js/pdf/wheel-page-turn.js): 'never'
// (default) keeps the wheel on the page, 'edge' turns one page per wheel
// gesture that starts at the edge. Same rule without the vector viewport
// (browser build), where #pdf-container scrolls.
// Scrollende weergaven (doorlopend, boek, naast elkaar, lege documenten):
//   plain wheel → scrollt #pdf-container (lege documenten bladeren op de rand).
// Gewoon wielen loopt in ALLE weergaven via dezelfde helper (wiel-scroll.js,
// issue #522): een muiswielklik schuift zijn delta op met een korte ease-out
// (~180 ms), touchpad- en fijne delta's gaan 1-op-1 door (in de viewport via
// de helper, in de scrollende weergaven door de browser zelf).

// Eén herkenning (muiswielklik of touchpad) voor alle weergaven, en de
// wielscroller van de scrollende weergaven. De viewport heeft zijn eigen
// exemplaar, dat zijn render-lus pompt (pdf-viewport.js). Is de viewport
// actief, dan hoort #pdf-container niet te scrollen: geen element, dan stopt
// een nog lopende uitloop vanzelf. Het scrollbereik van de container beperkt
// een klik tot de rand, zoals de browser zijn eigen scrolldoel klemt.
const _wielHerkenning = maakWielHerkenning();
const _containerVerschuiver = maakElementVerschuiver(() => (viewport.active ? null : document.getElementById('pdf-container')));
const _containerWiel = maakWielScroller({
  nu: () => performance.now(),
  vraagFrame: (f) => requestAnimationFrame(f),
  verschuif: _containerVerschuiver,
  ruimte: _containerVerschuiver.ruimte,
});

// Page turns by the wheel (single-page view): one per gesture, and only
// when the preference allows it.
const _pageTurn = makeWheelPageTurn();
// Pixels of slack at the page edge before we treat the page as "at the edge"
// and trigger a page change. Without this, sub-pixel float offsets prevent nav.
const EDGE_SLACK = 1;

// Trackpad pinch-zoom synthesizes wheel events with `ctrlKey` set and small
// deltaY values (often 1–10). A real mouse wheel notch sends ~100. We
// accumulate small deltas across events and only fire a discrete zoom step
// when the accumulator exceeds the threshold, so a single trackpad pinch
// doesn't slingshot through 5 zoom levels.
let _zoomAccum = 0;
let _zoomAccumSign = 0;
const ZOOM_DELTA_THRESHOLD = 50;
let _zoomAccumResetTimer = null;
function _resetZoomAccumSoon() {
  if (_zoomAccumResetTimer) clearTimeout(_zoomAccumResetTimer);
  _zoomAccumResetTimer = setTimeout(() => {
    _zoomAccum = 0;
    _zoomAccumSign = 0;
    _zoomAccumResetTimer = null;
  }, 200);
}

// Coalescing-staat voor continu zoomen: factoren binnen een frame worden
// vermenigvuldigd en 1x per rAF toegepast (zie de continue tak hieronder).
let _contZoomFactor = 1;
let _contZoomAnchor = { anchorY: null, anchorX: null };
let _contZoomRaf = 0;

// Ctrl+wheel without the vector viewport: one re-render per gesture.
const _legacyWheelZoom = makeWheelZoom({
  getScale: () => getActiveDocument()?.scale || 1.5,
  apply: async (scale, at) => {
    const doc = getActiveDocument();
    if (!doc?.pdfDoc) return;
    const container = document.getElementById('pdf-container');
    const canvas = document.getElementById('pdf-canvas');
    const before = canvas?.getBoundingClientRect();
    const old = doc.scale || 1.5;
    // Page point under the cursor (CSS px at scale 1).
    const px = before && at ? (at.clientX - before.left) / old : null;
    const py = before && at ? (at.clientY - before.top) / old : null;
    doc.scale = scale;
    // Meteen zichtbaar: de huidige bitmap en overlays op de nieuwe maat
    // rekken en het punt onder de cursor vasthouden. De render hieronder kan
    // op een zwaar blad seconden duren; zonder dit stond het beeld al die tijd
    // stil op de oude zoom en sprong het daarna.
    rekHuidigBeeld(scale / old);
    const mid = canvas?.getBoundingClientRect();
    if (container && mid && px != null) {
      container.scrollLeft += (mid.left + px * scale) - at.clientX;
      container.scrollTop += (mid.top + py * scale) - at.clientY;
    }
    const m = await import('../../pdf/renderer.js');
    await m.renderPage(doc.currentPage);
    const after = canvas?.getBoundingClientRect();
    if (container && after && px != null) {
      container.scrollLeft += (after.left + px * scale) - at.clientX;
      container.scrollTop += (after.top + py * scale) - at.clientY;
    }
  },
});

export function setupWheelZoom() {
  document.querySelector('.main-view')?.addEventListener('wheel', async (e) => {
    const activeDoc = getActiveDocument();
    if (!activeDoc?.pdfDoc) return;

    // Ctrl+wheel = zoom — handled FIRST, before tool delegation, so the
    // user can always zoom regardless of the active tool (line, pencil,
    // select, polygon, etc.). Previously the wheel was delegated to the
    // tool first; if any tool's onWheel preventDefault'd (even by accident
    // mid-arc/polyline construction), ctrl+wheel zoom silently broke.
    // When the wheelZoomWithoutCtrl voorkeur aan staat, zoomt een gewoon
    // wielrol ook (Ctrl+wiel blijft altijd werken).
    if (e.ctrlKey || e.metaKey || state.preferences.wheelZoomWithoutCtrl) {
      e.preventDefault();
      // Starting a zoom gesture: kill any in-flight wheel scroll so the page
      // doesn't keep gliding mid-zoom (would tear the cursor anchor away).
      stopPanMomentum();
      _containerWiel.stop();
      if (!viewport.active || !activeDoc.filePath) {
        // Continuous mode: the vector viewport is deliberately inactive
        // (renderContinuous() disables it) — route the zoom through the
        // continuous helper, anchored at the cursor's Y position so the
        // content under the mouse stays put.
        if (activeDoc.viewMode === 'continuous' && activeDoc.filePath) {
          const contDy = e.deltaY || 0;
          if (contDy !== 0) {
            const container = document.getElementById('pdf-container');
            // Anker op beide assen: ook horizontaal moet het punt onder de
            // cursor blijven staan (sinds #336 heeft de doorlopende weergave
            // echte horizontale scrollruimte).
            const containerRect = container?.getBoundingClientRect();
            const anchorY = containerRect ? e.clientY - containerRect.top : null;
            const anchorX = containerRect ? e.clientX - containerRect.left : null;
            // Proportional zoom: scale tracks the wheel delta directly so the
            // page follows the cursor immediately instead of jumping a fixed
            // chunk per notch.
            //
            // Coalescing per frame: een high-res wiel levert 60+ events/s en
            // elke continuousZoomBy doet twee geforceerde layouts over ALLE
            // pagina's. Daarom accumuleren we de factor en passen we hem 1x
            // per animatieframe toe met het anker van het laatste event (de
            // actuele cursorpositie). De clamp verhuist mee naar het
            // gecombineerde product per frame; de harde schaalgrenzen
            // (0.05-24) zitten al in continuousZoomBy.
            _contZoomFactor *= Math.pow(1.0012, -contDy);
            _contZoomAnchor = { anchorY, anchorX };
            if (!_contZoomRaf) {
              _contZoomRaf = requestAnimationFrame(async () => {
                _contZoomRaf = 0;
                const zf = Math.max(0.5, Math.min(2.0, _contZoomFactor));
                _contZoomFactor = 1;
                const anker = _contZoomAnchor;
                const m = await import('../../pdf/renderer.js');
                m.continuousZoomBy(zf, anker.anchorY, anker.anchorX);
              });
            }
          }
          return;
        }
        // No vector viewport (the browser build, blank documents): zoom
        // doc.scale. zoomStepAtPoint() below would mutate the stale viewport
        // state, so this path gathers the notches and re-renders once,
        // anchored at the cursor (wiel-zoom-zonder-viewport.js). Before, a PDF
        // opened from a file did not zoom at all and the view seemed frozen.
        if (activeDoc.pdfDoc) {
          _legacyWheelZoom(e.deltaY || 0, { clientX: e.clientX, clientY: e.clientY });
        }
        return;
      }
      // Always anchor to pdf-canvas rect. The cursor may be over a non-canvas
      // overlay (textLayer span, annotation overlay child) whose own rect is
      // offset from the canvas — using e.target.getBoundingClientRect() in
      // that case gives wrong sx/sy and the zoom anchor drifts. The
      // pdf-canvas, annotation-canvas and text-highlight-canvas all share the
      // same rect, so the pdf-canvas rect is the authoritative reference.
      const _pdfCanvas = document.getElementById('pdf-canvas');
      const rect = _pdfCanvas?.getBoundingClientRect()
        || e.target.closest('canvas')?.getBoundingClientRect()
        || e.target.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const dy = e.deltaY || 0;
      const direction = dy < 0 ? 1 : -1;  // wheel up = zoom in (+1)

      // Mouse wheel notch (large deltaY) → step immediately.
      // Trackpad pinch (small deltaY) → accumulate, only step at threshold.
      if (Math.abs(dy) >= ZOOM_DELTA_THRESHOLD) {
        _zoomAccum = 0;
        _zoomAccumSign = 0;
        zoomStepAtPoint(sx, sy, direction);
      } else {
        // Reset accumulator if direction reversed
        if (_zoomAccumSign !== 0 && _zoomAccumSign !== direction) {
          _zoomAccum = 0;
        }
        _zoomAccumSign = direction;
        _zoomAccum += Math.abs(dy);
        if (_zoomAccum >= ZOOM_DELTA_THRESHOLD) {
          _zoomAccum = 0;
          zoomStepAtPoint(sx, sy, direction);
        }
        _resetZoomAccumSoon();
      }
      return;
    }

    // Plain wheel (no modifier) — delegate to active tool first so tools
    // that consume wheel (e.g. arc-bulge adjustment in filled-area /
    // measurement tools) can intercept. If the tool preventDefaults, we
    // skip the pan/page-nav handling below.
    const _wheelTool = getTool(state.currentTool);
    if (_wheelTool && _wheelTool.onWheel) {
      const _wheelCtx = { state, redraw: () => {
        viewport.dirty = true;
      }};
      _wheelTool.onWheel(_wheelCtx, e);
      if (e.defaultPrevented) return;
    }

    // ─── Vector viewport mode: pan + edge-triggered page nav ──────────────
    if (viewport.active) {
      e.preventDefault();
      const pdfCanvas = document.getElementById('pdf-canvas');
      if (!pdfCanvas) return;

      // Maat op het scherm: na paginarotatie en weergaverotatie (#200).
      const _schermMaat = schermPaginaMaat();
      const pageScreenH = _schermMaat.h * viewport.zoom;
      const pageScreenW = _schermMaat.w * viewport.zoom;
      // CSS-pixels, niet de backing-store. viewport.offsetY/zoom rekenen in
      // CSS-pixels; `pdfCanvas.height` is dpr maal zo groot. Op een scherm met
      // dpr > 1 maakte dat het kijkvenster kunstmatig hoog, waardoor "onderaan
      // de pagina" te vroeg waar was en de pan-onderdrukking hieronder ook
      // pagina's blokkeerde die wél scrollruimte hadden.
      const canvasRect = pdfCanvas.getBoundingClientRect();
      const canvasH = canvasRect.height;
      const canvasW = canvasRect.width;

      // Delta in CSS-px (deltaMode regels/pagina's, Shift+wiel) en soort
      // invoer: muiswielklik (stap) of touchpad/fijn wiel.
      const { dx, dy } = leesWielDelta(e, canvasH);
      const stap = _wielHerkenning.isStap(e, dx, dy, performance.now());

      // Where the page edges sit on the visible canvas right now
      const pageTop = viewport.offsetY;
      const pageBottom = viewport.offsetY + pageScreenH;
      const pageLeft = viewport.offsetX;
      const pageRight = viewport.offsetX + pageScreenW;

      // "At edge" tests — true if the page bottom/top is already inside the viewport
      const atTop = pageTop >= -EDGE_SLACK;                       // can't pan up further
      const atBottom = pageBottom <= canvasH + EDGE_SLACK;        // can't pan down further

      // Page turn: only with wheelChangesPage 'edge', in the single-page
      // view, for a gesture that started at the edge in its direction.
      const turn = _pageTurn.decide({
        mode: wheelPageMode(state.preferences), single: activeDoc.viewMode === 'single',
        dx, dy, atTop, atBottom, page: activeDoc.currentPage, numPages: activeDoc.pdfDoc.numPages,
        now: e.timeStamp || performance.now(),
      });
      if (turn) {
        // Kill any in-flight pan momentum so the new page doesn't inherit
        // the previous page's residual scroll velocity.
        stopPanMomentum();
        // Tell the next setPage() to keep the current zoom instead of
        // running fitToViewport(), so the user's zoom level survives the
        // page change with no flash to fit-zoom in between.
        suppressNextFit();
        await goToPage(activeDoc.currentPage + turn, { step: true });
        if (turn > 0) alignPageToTop(); else alignPageToBottom();
        _pageTurn.turnDone(performance.now());
        return;
      }

      // Pan via de gedeelde wielhelper: een muiswielklik schuift precies zijn
      // delta op met een korte ease-out die de render-lus van pdf-viewport op
      // TIJD afspeelt (ook bij trage frames binnen ~180 ms stil); touchpad-
      // delta's gaan direct door. Skip the contribution on any axis where the
      // page already fits the viewport (no scroll headroom on that axis).
      const vx = (pageScreenW <= canvasW) ? 0 : dx;
      const vy = (pageScreenH <= canvasH) ? 0 : dy;
      if (vx !== 0 || vy !== 0) {
        wielPanViewport(vx, vy, stap);
      }
      return;
    }

    const pdfContainer = document.getElementById('pdf-container');
    if (!pdfContainer) return;

    // ─── Without the viewport: #pdf-container scrolls the page ─────────────
    // The page turns at the scroll edge only with wheelChangesPage 'edge'
    // (one page per gesture); otherwise the container scroll stops there.
    if (activeDoc.viewMode === 'single') {
      const canScroll = pdfContainer.scrollHeight > pdfContainer.clientHeight + 1;
      const atBottomLegacy = !canScroll || pdfContainer.scrollTop + pdfContainer.clientHeight >= pdfContainer.scrollHeight - 5;
      const atTopLegacy = !canScroll || pdfContainer.scrollTop <= 5;
      const { dx: ldx, dy: ldy } = leesWielDelta(e, pdfContainer.clientHeight);
      const turn = _pageTurn.decide({
        mode: wheelPageMode(state.preferences), single: true, dx: ldx, dy: ldy,
        atTop: atTopLegacy, atBottom: atBottomLegacy,
        page: activeDoc.currentPage, numPages: activeDoc.pdfDoc.numPages, now: e.timeStamp || performance.now(),
      });
      if (turn) {
        e.preventDefault();
        _containerWiel.stop();
        await goToPage(activeDoc.currentPage + turn, { step: true });
        _pageTurn.turnDone(performance.now());
        return;
      }
    }

    // ─── Scrollende weergaven: #pdf-container via de wielhelper ───────────
    // Doorlopend, boek en naast elkaar (viewMode 'continuous') en lege
    // documenten. Vroeger scrolde de webview hier elke wielklik zelf, met een
    // eigen uitloop die anders aanvoelde dan de enkelpagina-weergave (#522).
    // Nu krijgt een muiswielklik dezelfde korte uitloop als daar. Touchpad en
    // fijn wiel laten we aan de browser: die scrolt ze al 1-op-1 (met de
    // traagheid van het OS), en buiten de hoofdthread, ook als er net een
    // zware pagina rendert.
    const doel = e.target;
    // Alleen wielen binnen het documentgebied; de vergelijkingsweergave (ook
    // binnen #pdf-container) heeft haar eigen wielafhandeling.
    if (!(doel instanceof Element) || !pdfContainer.contains(doel) || doel.closest('.compare-view')) return;
    const delta = leesWielDelta(e, pdfContainer.clientHeight);
    if (!_wielHerkenning.isStap(e, delta.dx, delta.dy, performance.now())) return;
    // De browser houdt een scrollreeks vast: was het eerste event niet
    // tegengehouden, dan scrolt hij de rest zelf en is het niet annuleerbaar.
    // Dan niet nog eens scrollen.
    if (!e.cancelable) return;
    // Alleen langs een as die de container ook native zou scrollen.
    const stijl = getComputedStyle(pdfContainer);
    const dx = /(auto|scroll)/.test(stijl.overflowX) ? delta.dx : 0;
    const dy = /(auto|scroll)/.test(stijl.overflowY) ? delta.dy : 0;
    if (dx === 0 && dy === 0) return;
    // Een element met een eigen scrollgebied (formulierveld, lijst) dat in
    // de wielrichting nog kan scrollen, houdt het native wiel.
    if (_scrolltZelf(doel, pdfContainer, dx, dy)) return;
    e.preventDefault();
    _containerWiel.wiel(dx, dy, true);
  }, { passive: false });
}

// Kan een element tussen het wieldoel en #pdf-container zelf nog scrollen in
// de wielrichting, of is het een invoerveld? Dan hoort het wiel bij dat
// element en doet de browser het native, zoals voorheen.
function _scrolltZelf(doel, grens, dx, dy) {
  for (let el = doel; el && el !== grens; el = el.parentElement) {
    if (el.tagName === 'INPUT' || el.tagName === 'SELECT') return true;
    if (dy !== 0 && el.scrollHeight > el.clientHeight + 1) {
      const kan = dy > 0 ? el.scrollTop + el.clientHeight < el.scrollHeight - 1 : el.scrollTop > 0;
      if (kan && /(auto|scroll)/.test(getComputedStyle(el).overflowY)) return true;
    }
    if (dx !== 0 && el.scrollWidth > el.clientWidth + 1) {
      const kan = dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0;
      if (kan && /(auto|scroll)/.test(getComputedStyle(el).overflowX)) return true;
    }
  }
  return false;
}

// Verticale uitlijning van een pagina na wiel-navigatie.
//
// Past de pagina volledig in het kijkvenster, dan is er niets uit te lijnen:
// boven- én onderrand zijn al zichtbaar. In dat geval hoort de pagina gewoon
// gecentreerd te staan, precies zoals na Pagina passend.
//
// Deze twee functies leunden daarvoor op clampAndCenter(), die een passende
// pagina elke frame hercentreerde. Die functie is later leeggemaakt (vrije
// pan/zoom), waardoor het vangnet wegviel: sindsdien bleef een passende pagina
// staan waar hier neergezet — boven-uitgelijnd bij naar beneden scrollen,
// onder-uitgelijnd bij naar boven scrollen. De pagina leek daardoor bij elke
// wielrol een stukje op en neer te springen terwijl er niets te scrollen viel.
//
// Rekenen in CSS-pixels; viewport.offsetY doet dat ook.
function _viewportHeightCss() {
  const pdfCanvas = document.getElementById('pdf-canvas');
  if (!pdfCanvas) return 0;
  return pdfCanvas.getBoundingClientRect().height;
}

// After advancing forward via wheel, snap the new page so its TOP is at the
// top of the viewport (so the user can keep scrolling down through it).
function alignPageToTop() {
  const vpH = _viewportHeightCss();
  const pageScreenH = schermPaginaMaat().h * viewport.zoom;
  viewport.offsetY = (vpH > 0 && pageScreenH <= vpH)
    ? (vpH - pageScreenH) / 2
    : 0;
  viewport.dirty = true;
}

// After going back via wheel, snap the new page so its BOTTOM is at the
// bottom of the viewport.
function alignPageToBottom() {
  const vpH = _viewportHeightCss();
  if (!vpH) return;
  const pageScreenH = schermPaginaMaat().h * viewport.zoom;
  viewport.offsetY = (pageScreenH <= vpH)
    ? (vpH - pageScreenH) / 2
    : vpH - pageScreenH;
  viewport.dirty = true;
}

export function cancelPendingZoom() {
  // No-op — viewport zoom is instant, no pending renders
}
