import { state, getActiveDocument, getPageRotation } from '../core/state.js';
import { redrawAnnotations, redrawContinuous } from '../annotations/rendering.js';
import { hasFill } from '../annotations/fill-utils.js';
import { showProperties } from '../ui/panels/properties-panel.js';
import { recordAdd, recordModify, execute } from '../core/undo-manager.js';
import { cloneAnnotation } from '../annotations/factory.js';
import { rawOf } from '../core/undo-stacks.js';
import { markDocumentModified } from '../ui/chrome/tabs.js';
import { injectSyntheticTextSpans } from '../text/text-layer.js';
import { invertPageRotation, normalizeRuns, resolveTextEditPageGeometry } from '../text/text-edit-appearance.js';
import { annotationCanvas } from '../ui/dom-elements.js';
import { viewport as vpState } from '../pdf/pdf-viewport.js';
import { paginaNaarClient, weergaveRotatie } from '../pdf/weergave-ruimte.js';
import { hasMixedRuns, textboxLineRuns } from '../annotations/rendering/textbox-layout.js';
import { editorVakOpmaak } from './text-edit-vak.js';
import { isLayerLocked, layerForNewAnnotation } from '../annotations/annotatie-lagen.js';
import {
  showTextEditOverlay, hideTextEditOverlay,
  getTextEditValue as getTextValue, getTextEditHeightGrowth as getHeightGrowth,
  getTextEditLineRuns as getLineRuns,
  openStickyPopup,
} from '../bridge.js';

// Only compare styles the markup editor exposes. An untouched imported
// box may have additional colours and decorations that the editor does not
// reproduce. Opening and closing it must leave those runs and its size alone.
function inlineStyles(lines) {
  return JSON.stringify(lines.map(line => normalizeRuns(line.map(({ text, bold, italic }) => ({ text, bold, italic })))));
}

function canEditText(doc, ann) {
  return !!doc && !doc.readOnly && !(doc.pdfaCompliance && !doc.pdfADismissed)
    && !ann.locked && !ann.readOnly && !isLayerLocked(doc, ann);
}

// Same commit for blur, Escape and switching tools. An unchanged edit
// cannot mark the drawing dirty, erase Redo or trigger a thumbnail refresh.
export function commitInlineText(ann, before, text, runs, growth) {
  const doc = getActiveDocument();
  if (!before || !ann?.id || !canEditText(doc, ann) ||
      !rawOf(doc.annotations)?.includes(rawOf(ann))) return false;
  const changed = text !== (before.text || '') ||
    (Array.isArray(runs) && inlineStyles(runs) !== inlineStyles(textboxLineRuns(before)));
  if (!changed && !!ann.fontUnderline === !!before.fontUnderline) return false;
  if (changed) {
    ann.text = text;
    if (runs?.length && hasMixedRuns({ ...ann, textRuns: runs })) ann.textRuns = runs;
    else delete ann.textRuns;
    if (growth > 0) ann.height = (ann.height || 50) + growth / (doc.scale || 1.5);
  }
  ann.modifiedAt = new Date().toISOString();
  // The panel already recorded its own formatting changes. The inline
  // editor itself toggles underline, which belongs to this undo step.
  for (const key of ['fontBold', 'fontItalic', 'textColor', 'fontFamily', 'fontSize',
    'fillColor', 'strokeColor', 'lineWidth', 'textAlign', 'lineSpacing', 'rotation', 'opacity']) {
    if (key in ann) before[key] = ann[key];
  }
  recordModify(ann.id, before, ann);
  return true;
}

function endInlineEdit(text, cancel = false) {
  if (!state.isEditingText || !state.editingAnnotation) return;
  const ann = state.editingAnnotation;
  const before = state._textEditSnapshot;
  if (!cancel) commitInlineText(ann, before, text, getLineRuns(), getHeightGrowth());
  else if (before && !!ann.fontUnderline !== !!before.fontUnderline) ann.fontUnderline = !!before.fontUnderline;
  state.isEditingText = false;
  state.editingAnnotation = null;
  state.textEditElement = null;
  state._textEditSnapshot = null;
  const doc = getActiveDocument();
  if (doc?.viewMode === 'continuous') redrawContinuous();
  else redrawAnnotations();
  if (doc?.selectedAnnotation === ann) showProperties(ann);
}

export function startTextEditing(annotation) {
  // Idempotency guard: if already editing this same annotation, do nothing.
  // Without this, double-firing handlers (select-tool dblclick + dispatcher dblclick)
  // call finishTextEditing on a freshly-opened overlay, wiping the existing text.
  if (state.isEditingText && state.editingAnnotation === annotation) {
    return;
  }
  if (state.isEditingText) {
    finishTextEditing();
  }

  if (!['textbox', 'callout'].includes(annotation.type)) return;
  if (!canEditText(getActiveDocument(), annotation)) return;

  // In de doorlopende weergave is het enkelpagina-canvas 0x0 op de
  // vensteroorsprong; de overlay moet daar tegen het canvas van de PAGINA
  // van de annotatie gepositioneerd worden. Anders verschijnt de editor op
  // kale vensterco-ordinaten — als een leeg "spook-tekstvak" over het
  // linkerpaneel — terwijl de echte annotatie op de pagina staat.
  const _editDoc = getActiveDocument();
  const isContinuous = _editDoc?.viewMode === 'continuous';
  let canvas = null;
  if (isContinuous) {
    canvas = document.querySelector(
      `.page-wrapper[data-page="${annotation.page}"] .canvas-container-cont`);
  }
  if (!canvas) canvas = annotationCanvas || document.getElementById('annotation-canvas');
  if (!canvas) return;

  state.isEditingText = true;
  state.editingAnnotation = annotation;
  state._textEditSnapshot = cloneAnnotation(annotation);

  // Get canvas position
  const canvasRect = canvas.getBoundingClientRect();

  // Calculate position based on annotation.
  // Viewport mode (vector renderer): annotations are placed at
  //   screen = canvasRect + offset + ann_pos * zoom
  // Legacy mode: annotations are placed at
  //   screen = canvasRect + ann_pos * scale
  // The textarea overlay must use the SAME math the annotation canvas uses,
  // otherwise it appears off-screen and the user can't find/edit the text.
  // In de doorlopende weergave geldt: scherm = paginacanvas-rect + pos * doc.scale
  // (zelfde formule als clipboard/visibleCenterOnPage). Het viewport-singleton
  // (vpState) hoort bij de ENKELpagina-weergave en blijft na een moduswissel
  // `active` staan; zijn zoom/offsets meenemen zet de overlay naast het scherm.
  const doc = getActiveDocument();
  const useViewport = !isContinuous && vpState && vpState.active;
  const scale = useViewport ? vpState.zoom : (doc?.scale || 1.5);
  const offX = useViewport ? vpState.offsetX : 0;
  const offY = useViewport ? vpState.offsetY : 0;
  const width = annotation.width || 150;
  const height = annotation.height || 50;
  const scaledWidth = width * scale;
  const scaledHeight = height * scale;

  // Calculate center position of the annotation. Via de centrale omrekening
  // (pdf/weergave-ruimte.js), zodat het midden ook bij een gedraaide weergave
  // (#200) op het vak valt; de oude formule blijft de terugval.
  const midden = paginaNaarClient(annotation.page ?? doc?.currentPage ?? 1,
    annotation.x + width / 2, annotation.y + height / 2, doc);
  const centerX = midden ? midden.x : canvasRect.left + offX + (annotation.x + width / 2) * scale;
  const centerY = midden ? midden.y : canvasRect.top + offY + (annotation.y + height / 2) * scale;
  // Op het scherm staat het vak gedraaid over zijn eigen rotatie plus de
  // weergaverotatie: de editor draait mee zodat hij het vak exact bedekt.
  const schermRotatie = (Number(annotation.rotation) || 0) + weergaveRotatie(doc);

  // Build a CSS font-family fallback chain matching shapes.js
  // drawTextboxContent — some editors emit "SegoeUI" (no space)
  // which neither Canvas nor CSS resolves to the installed Segoe UI family
  // without the camelCase-expanded variant in the fallback list. Without
  // this, edit-mode textarea silently falls back to the browser default
  // (Times Serif on Windows), giving a font that differs from what the
  // canvas renders → user sees one shape while editing, another after
  // commit.
  const rawFontFamily = annotation.fontFamily || 'Arial';
  const _cssQuote = s => `"${s.replace(/"/g, '\\"')}"`;
  const _expanded = rawFontFamily.replace(/([a-z])([A-Z])/g, '$1 $2');
  const _chain = [];
  if (_expanded !== rawFontFamily) _chain.push(_cssQuote(_expanded));
  _chain.push(/[\s"',]/.test(rawFontFamily) ? _cssQuote(rawFontFamily) : rawFontFamily);
  _chain.push('sans-serif');
  const cssFontFamily = _chain.join(', ');

  // Rand en opvulling zo dat de editor op dezelfde breedte afbreekt als het
  // canvas (zie text-edit-vak.js): anders sprong een woord dat op het canvas
  // paste bij het bewerken naar een tweede regel en groeide het vak mee.
  const vakOpmaak = editorVakOpmaak(annotation, scale);

  // Build style object for the textarea overlay
  const styleObj = {
    position: 'fixed',
    left: `${centerX}px`,
    top: `${centerY}px`,
    width: `${scaledWidth}px`,
    height: `${scaledHeight}px`,
    'font-size': `${(annotation.fontSize || 14) * scale}px`,
    'font-family': cssFontFamily,
    color: annotation.textColor || annotation.color || '#000000',
    'background-color': hasFill(annotation.fillColor) ? annotation.fillColor : '#ffffff',
    ...vakOpmaak,
    'box-sizing': 'border-box',
    resize: 'none',
    outline: 'none',
    'z-index': '1200',
    overflow: 'hidden',
    // left/top zijn het MIDDEN. TextEditOverlay zet daar de linkerbovenhoek
    // van en draait alleen als de weergave dat vraagt. Geen translate:
    // die laag liet de paginacanvas wit tijdens het bewerken.
    // Voor de groei-correctie in TextEditOverlay (bovenrand blijft staan).
    '--scherm-rotatie': String(schermRotatie),
  };

  // Apply text styles
  if (annotation.fontBold) styleObj['font-weight'] = 'bold';
  if (annotation.fontItalic) styleObj['font-style'] = 'italic';
  if (annotation.textAlign) styleObj['text-align'] = annotation.textAlign;
  // Line spacing: CSS line-height adds half-leading above first line.
  // To show spacing only below text, we shift the textarea up inside a clipping wrapper.
  // Match shapes.js DEFAULT_LINE_SPACING (=1.2) so the edit overlay shows
  // the same line gap the canvas will draw on commit.
  const ls = annotation.lineSpacing || 1.2;
  styleObj['line-height'] = ls;
  const halfLeading = ((ls - 1) * (annotation.fontSize || 14) * scale) / 2;
  // Pass halfLeading offset to the overlay component via a custom property
  styleObj['--text-offset'] = `${halfLeading}px`;

  const initialText = annotation.text || '';
  // Inline opmaak meegeven; alleen geldig als de runs bij de tekst horen.
  const initialRuns = hasMixedRuns(annotation) ? textboxLineRuns(annotation) : null;

  showTextEditOverlay(styleObj, initialText, endInlineEdit, () => endInlineEdit(null, true), initialRuns);
  state.textEditElement = true;
}

// Finish inline text editing (called externally, e.g. when switching tools)
export function finishTextEditing() {
  if (!state.isEditingText || !state.editingAnnotation) return;
  endInlineEdit(getTextValue());
  hideTextEditOverlay();
}

// Show the text annotation dialog and return a promise with the result
function showTextAnnotationDialog() {
  return new Promise((resolve) => {
    import('../solid/stores/dialogStore.js').then(({ openDialog }) => {
      openDialog('text-annotation', { onResult: resolve });
    });
  });
}

// Add PDF content text at position (stored as textEdit, burned into PDF on save)
export async function addTextAnnotation(x, y, pageNum, canvasEl) {
  const result = await showTextAnnotationDialog();
  if (!result) return;

  const doc = getActiveDocument();
  const page = pageNum || (doc ? doc.currentPage : 1);

  // Determine page height for coordinate conversion
  const addTextScale = doc?.scale || 1.5;
  const dpr = window.devicePixelRatio || 1;
  const activeCanvas = canvasEl || annotationCanvas || document.getElementById('annotation-canvas');
  if (!activeCanvas) return;
  const geometry = resolveTextEditPageGeometry(
    doc?.pageDims?.[page],
    activeCanvas.width / (addTextScale * dpr),
    activeCanvas.height / (addTextScale * dpr),
    getPageRotation(page),
  );
  const unrotatedPoint = invertPageRotation(
    x,
    y,
    geometry.pageWidth,
    geometry.pageHeight,
    geometry.rotation,
  );

  // Convert visual page coordinates to PDF user-space (origin at bottom-left).
  const pdfX = unrotatedPoint.x;
  const pdfY = geometry.pageHeight - unrotatedPoint.y;

  // Map dialog font family + bold/italic to standard PDF font name
  const fn = (result.fontFamily || 'Arial').toLowerCase();
  const isBold = result.fontBold || false;
  const isItalic = result.fontItalic || false;
  let fontFamily;
  if (fn.includes('courier') || fn.includes('consolas') || fn.includes('mono')) {
    fontFamily = isBold && isItalic ? 'Courier-BoldOblique'
      : isBold ? 'Courier-Bold'
      : isItalic ? 'Courier-Oblique'
      : 'Courier';
  } else if (fn.includes('times') || fn.includes('garamond') || fn.includes('georgia')
      || fn.includes('palatino') || fn.includes('cambria') || fn.includes('bookman')) {
    fontFamily = isBold && isItalic ? 'TimesRoman-BoldItalic'
      : isBold ? 'TimesRoman-Bold'
      : isItalic ? 'TimesRoman-Italic'
      : 'TimesRoman';
  } else {
    fontFamily = isBold && isItalic ? 'Helvetica-BoldOblique'
      : isBold ? 'Helvetica-Bold'
      : isItalic ? 'Helvetica-Oblique'
      : 'Helvetica';
  }

  const fontSize = result.fontSize || 16;

  const editRecord = {
    id: Date.now() + Math.random().toString(36).substr(2, 9),
    page,
    originalText: '',
    newText: result.text,
    pdfX,
    pdfY,
    pdfWidth: 0,
    fontSize,
    lineSpacing: fontSize * 1.2,
    numOriginalLines: 0,
    fontFamily,
    loadedFontName: '',
    pdfFontName: '',
    color: result.color || '#000000',
    originalSpanTexts: []
  };

  if (doc) {
    if (!doc.textEdits) doc.textEdits = [];
    doc.textEdits.push(editRecord);
    execute({ type: 'addTextEdit', textEdit: { ...editRecord } });
    markDocumentModified();
  }

  // Inject synthetic text layer span so the text is selectable and editable
  const textLayer = document.querySelector(`.textLayer[data-page="${page}"]`)
    || document.querySelector('.textLayer');
  if (textLayer) {
    if (activeCanvas) {
      const pw = activeCanvas.width / addTextScale;
      const ph = activeCanvas.height / addTextScale;
      injectSyntheticTextSpans(textLayer, page, pw, ph);
    }
  }

  if (getActiveDocument()?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }
}

// Add comment/sticky note at position and open popup for editing
export function addComment(x, y) {
  const annotation = {
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 9),
    type: 'comment',
    page: getActiveDocument()?.currentPage || 1,
    x: x,
    y: y,
    width: 24,
    height: 24,
    text: '',
    color: state.preferences.commentColor || '#FFFF00',
    fillColor: state.preferences.commentColor || '#FFFF00',
    icon: state.preferences.commentIcon || 'comment',
    author: state.defaultAuthor,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    locked: false,
    printable: true,
    popupOpen: true
  };

  const doc = getActiveDocument();
  // Een nieuwe markering landt op de huidige laag (#468), zoals via createAnnotation.
  const laag = layerForNewAnnotation(doc);
  if (laag) annotation.layer = laag;
  if (doc) doc.annotations.push(annotation);
  recordAdd(annotation);

  if (doc?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }

  // Open popup immediately for text entry
  openStickyPopup(annotation);
}
