import { perfRecord } from '../core/perf.js';
import { $RAW } from 'solid-js/store';
import { state, getActiveDocument } from '../core/state.js';
import { ifcCategoryForAnnotationType } from '../solid/data/ifcCategoryMap.js';
import { showLoading, hideLoading } from '../ui/chrome/dialogs.js';
import { hexToColorArray } from '../utils/colors.js';
import { hasFill, hasStroke, colorWithoutStroke } from '../annotations/fill-utils.js';
import { validDurableMarkupId, uniqueDurableMarkupId } from '../annotations/durable-markup-id.js';
import { carriedFromText } from '../annotations/carried-from.js';
import { storedCountCategoryId } from '../annotations/count-category-ids.js';
import { layoutTextboxForExport, verticaleTekstVerschuiving } from '../annotations/rendering/shapes.js';
import { markDocumentSaved, updateWindowTitle } from '../ui/chrome/tabs.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import { isTauri, isMobile as isMobilePlatform, nativePathAccess, invoke, readBinaryFile, writeBinaryFileAtomic, appendBinaryFileAtomic, saveFileDialog, unlockFile, lockFile, mobileDocumentAppend } from '../core/platform.js';
import { getCachedPdfBytes, getPdfBytes, setCachedPdfBytes, hidePdfABar, adoptSavedGeneration, tooLargeToParseWhole } from './loader.js';
import { diskIdentityOf, matchesIdentity, rememberDiskIdentity, isChangedOnDisk, asChangedOnDisk } from './disk-identity.js';
import { CHANGED_ON_DISK as SOURCE_CHANGED } from './file-range.js';
import { PDFDocument, PDFString, PDFHexString, PDFName, PDFArray, PDFStream, PDFRef, PDFDict, degrees,
  PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup, PDFOptionList } from 'pdf-lib';
// pdf-lib reads the non-number words an older save could write (pdf-lib-nonfinite.js).
import './pdf-lib-nonfinite.js';
import { kopNaarLE, koppenSleutel } from './lijnkoppen.js';
import { ruimOnbereikbaarOp } from './saver/vervangen-opruimen.js';
import { inspectSource, snapshotObjects, reserveObjectNumbers, buildIncrement, prepareForWrite,
  appendBytes, compactionDue, MAX_REVISIONS } from './saver/incremental.js';
import { extPaginaPlan, extHoudtPlek, extVoorRegistratie, extPlekkenVanPagina } from './saver/ext-behoud.js';
import { untouchedMarkupPlan, keepsUntouched } from './saver/untouched-markups.js';
import { volgExtBronNaOpslaan } from './ext-interop.js';
import { rangeSaveBlocker, openRangeSave, trackMisses, rangeCleanupGuard, spaceShortfall, missReason, RANGE_SAVE_REASONS } from './saver/range-save.js';
import { correctDerivedMeasures } from './saver/measure-userunit.js';
import { saveFailureMessage, isEncryptedRefusal } from './saver/save-failure.js';
import { openProtectedForSave, saveProtectedBytes } from './saver/protected-save.js';
import { isContentUri } from '../core/document-name.js';
import { LARGE_FILE_BYTES } from './large-open.js';
import { stagedCopyGone } from './staged-range.js';
import { writeExactValues } from './exact-values.js';
import { writeValueChange, writeAreaRule, writeOutlineNote } from './value-change-pdf.js';
import { carryUnmodeledAnnotationKeys, hasUnmodeledAnnotationKeys, sourceOptionalContent } from './saver/unmodeled-annotation-keys.js';
import { writeMarkupGroups } from './markup-group-pdf.js';
import { extNatief } from './saver/ext-natief.js';
import { ONDERWERP_IN_SUBJ } from './loader/annotatie-opmerking.js';
import { bouwKnipselAppearance, tekenKnipselInPagina, alInBasis, markeerGebakken, ruimKnipselRestenOp, CATALOGUS_SLEUTEL as KNIPSEL_CATALOGUS } from './saver/vector-snippet.js';
import { schrijfHatchMeta } from './saver/hatch-meta.js';
import { schrijfLijnstijlAppearance } from './saver/line-style-meta.js';
import { syncHatchPatternsFromPreferences } from '../annotations/custom-style-prefs.js';
import { schrijfWandJoinMeta } from './saver/wand-join-meta.js';
import { schrijfPlattegrondMeta } from './saver/plattegrond-meta.js';
import { schrijfMeetExtra } from './saver/meet-extra.js';
import { calloutBounds, calloutBox, calloutAnchor, calloutCaption, calloutLayout, calloutRecord, photoCalloutAppearance, PHOTO_CALLOUT_KEY } from '../annotations/photo-callout.js';
import { writeCapturePhotos, buildFileAttachmentDict, isEmbeddedFileAttachment, syncCaptureEmbeddedFiles } from './saver/capture-files.js';
import { ISSUE_KEY, ISSUE_PIN_SIZE, isIssuePin, issueJson, issueContents, issueStatusColor } from '../annotations/issue-pin.js';
import { issuePinAppearance } from '../annotations/issue-pin-draw.js';
import { PHOTO_PIN_COLOR } from '../annotations/photo-pin-draw.js';
import { SYMBOL_DEF_KEY, symbolDefJson } from '../symbols/symbol-in-pdf.js';
import { StandardFonts as IssuePinFonts, StandardFontEmbedder as IssuePinFontMetrics } from 'pdf-lib';
import { formulaCaptionsForSave, saveFormulaCaptions, writeCaptionTemplate } from './formula-captions-pdf.js';
import { assembliesForSave, saveAssemblies } from './assemblies-pdf.js';
import { assemblyIdText } from '../annotations/assemblies.js';
import { segmentLabels, centroidMarker } from '../annotations/measure-extras.js';
import { racewayDrawing, racewayLabelPlace, branchJunction, isRacewayRun } from '../annotations/raceway.js';
import { maatlijnAnnotatie, kopVullingSleutels } from './saver/maatlijn-opslaan.js';
import { attachVectorAP } from './saver/vector-ap.js';
import { writeAreaArcs, writeAreaCurve, measuredAreaFile, fileHoles, withFileArcs } from './saver/area-arcs.js';
import { buildCountSymbolAP } from './saver/count-symbol-ap.js';
import { countSymbolSize } from '../annotations/count-marker.js';
import { bytesVan as knipselBytesVan } from '../annotations/vector-snippet-store.js';
import { getAnnotationStorage, getAnnotIdToFieldName } from './form-layer.js';
import { getAnnotationType } from '../plugins/annotation-type-registry.js';
import { createPluginPdfAnnotation, renderPluginAnnotationPng, readPluginPdfAnnotation } from '../plugins/plugin-pdf.js';
import i18next from '../i18n/config.js';
import { showMessage } from '../bridge.js';
import { noteFileFailure } from '../core/problem-log.js';

// Sub-modules
import { hexToRgb, buildBorderStyle, computeAnnotFlags, mapFontToPdfName,
  ensureAcroFormFonts, stripPdfAMetadata, generateAppearanceStream, zetDoorzichtigheidInAp, tekstvakFontDict, boogHoekenNaRotatie,
  randSleutelZonderRand, markeerZonderRand, onzichtbaarVlak, vlakRect } from './saver/utils.js';
import { saveTextEditsToPages } from './saver/text-edits.js';
import { commitOpenTextEdit } from './saver/open-text-edit.js';
import { hasMixedRuns, textboxLineRuns, runsToText, dsMargeUitInzet } from '../annotations/rendering/textbox-layout.js';
import { saveWatermarksToPages } from './saver/watermarks.js';
import { writeOcrResults } from './saver/ocr-text-layer.js';
import { saveBookmarksToOutline, bladwijzerHandtekening } from './saver/bookmarks.js';
import { writePageLabelsIfChanged } from './page-labels.js';
import { saveStylePresetsToCatalog } from './saver/style-presets.js';
import { unreadSheetCause } from './unread-markups.js';
import { unreadSheetSaveRefusal } from './unread-markups-words.js';
import { stylePresetsForSave, toolSequencesForSave, markupLayersForSave, bookmarksUnread,
  bookmarksUnreadMessage } from './saver/unread-catalog.js';
import { saveToolSequencesToCatalog } from './saver/tool-sequences-catalog.js';
import { markupTextColumnForSave, saveMarkupTextColumn, secondTextColumnForSave,
  saveMarkupSecondTextColumn } from './markup-text-column.js';
import { customTextValue } from '../annotations/custom-text-column.js';
import { markupChoiceColumnForSave, saveMarkupChoiceColumn } from './markup-choice-column.js';
import { secondChoiceColumnForSave, saveMarkupSecondChoiceColumn } from './markup-second-choice-column.js';
import { choiceValue } from '../annotations/custom-choice-column.js';
import { beginSourceWrite, sourceRenderRevision, sourceWriteActive } from './source-render-revision.js';
import { pageUserUnit } from './page-user-unit.js';
import { markupNumberColumnForSave, saveMarkupNumberColumn } from './markup-number-column.js';
import { secondNumberColumnForSave, saveMarkupSecondNumberColumn } from './markup-second-number-column.js';
import { numberText } from '../annotations/custom-number-column.js';
import { markupCheckmarkColumnForSave, saveMarkupCheckmarkColumn } from './markup-checkmark-column.js';
import { checkmarkValue } from '../annotations/custom-checkmark-column.js';
import { markupFormulaColumnForSave, saveMarkupFormulaColumn } from './markup-formula-column.js';
import { schrijfAnnotatieLagen, ocVoorHerschreven } from './saver/annotatie-lagen.js';
import { writeNativeOcgDefault } from './saver/native-ocg-default.js';
import { layersForSave, currentLayerId } from '../annotations/annotatie-lagen.js';
import { pdfTextString, toWinAnsiText, winAnsiLiteral, asciiPdfName } from './saver/pdf-text.js';
import { buildHyperlinkDict, isAppHyperlinkDict } from './saver/hyperlink-dict.js';
import { writeReplyDicts, writeStatusReplyDicts } from './saver/reply-dicts.js';
import { documentName } from '../core/document-name.js';
import { markupStatusSetForSave, saveMarkupStatusSet } from './markup-status-set.js';
import { edition } from '../editions/active.js';
import { getTemplate } from '../symbols/registry.js';
import { typemachineVak, typemachineRegelBreedte } from './saver/typemachine.js';
import { catmullRomSpline } from '../tools/tools/spline-tool.js';
import { catmullRomToBezier, splineArrowEndTangent } from '../annotations/spline-arrow-geometry.js';
import { buildFilledAreaAP, buildMeasureAreaAP, buildPolylineMeasureAP, buildRacewayAP,
  buildWallAP, buildCloudAP, buildSplineArrowAP,
  buildStavenreeksAP, buildBetonbalkAP, buildSysteemrasterAP, buildLineAP, buildPolylineAP, polylijnOmhullende, lijnOmhullende, buildLeiderAP, leiderOmhullende, apLijndikte,
  cloudRectOutlinePts, cloudPolyOutlinePts } from './saver/appearance-vectors.js';
import { veelhoekGrondvorm } from './saver/veelhoek-grondvorm.js';
import { isBoxPolygon } from '../annotations/area-rule.js';
import { _rotVisualMapper, _remapRect } from './saver/rotatie-mapper.js';
import { stampDesignRect, writeStampDesignAppearance } from './saver/stamp-design-ap.js';
import { stampAnnotObject } from './saver/stamp-annot.js';
import { rotatePdfLibPage } from './rotate-pages-core.js';
import { cleanStampDesign } from '../annotations/stamp-templates.js';
import { makePointMapper, buildTextEditStrikeDict, buildCaretDict, addLoadedMarkupKeys,
  applyGroupLinks, correctionRefKeys, dropOrphanPopups } from './saver/correction-dicts.js';
import { buildTextMarkupDict, bronMarkeringen } from './saver/text-markup-dict.js';
import { linkPlanForSave, isTextEditStrike, saveColor } from '../annotations/corrections/model.js';
import { buildStavenreeks, toLocalPrimitives, labelText } from '../annotations/stavenreeks.js';
import { stavenreeksPxPerMm } from '../annotations/stavenreeks-scale.js';
import { buildBetonbalk, approxTextWidth as betonbalkApproxTextWidth } from '../annotations/betonbalk.js';
import { betonbalkBuildOpts } from '../annotations/betonbalk-scale.js';
import { effectiveDraftingLineWidth } from '../annotations/drafting-rules.js';
import { buildSysteemraster, systeemToOps, sparingenToJson } from '../annotations/systeemraster.js';
import { systeemTypeToJson } from '../annotations/systeem-typen.js';
import { getSysteemTypeById } from '../annotations/systeem-typen-registry.js';
import { systeemrasterBuildOpts } from '../annotations/systeemraster-scale.js';
import { computeWallShape, resolveWallMaterial } from '../annotations/rendering/walls.js';
import { syncTwoPointGeometry } from '../symbols/two-point.js';
import { holdMarkupReads } from './markup-read-hold.js';
import { settleDerivedUpdates } from './derived-updates.js';
import { documentPathChanged } from '../core/document-lifecycle.js';
import { clearRenderCachesForPath } from './render-cache-invalidation.js';

// Tekstvak zoals de WinAnsi-appearance het toont: tekst en runs per teken
// omgezet met toWinAnsiText, zodat afbreekpunten en regelbreedtes over
// dezelfde tekst gaan als de '(...) Tj'-strings. De omzetting werkt per teken,
// dus omgezette runs blijven bij de omgezette tekst horen. ASCII verandert niet.
function winAnsiTekstvak(ann) {
  const origineel = String(ann.text ?? '');
  const runsHoren = Array.isArray(ann.textRuns) && runsToText(ann.textRuns) === origineel;
  return {
    ...ann,
    text: toWinAnsiText(origineel),
    textRuns: runsHoren
      ? ann.textRuns.map(line => (line || []).map(r => ({ ...r, text: toWinAnsiText(r?.text) })))
      : undefined,
  };
}

// Een typemachine-tekst (noWrap) breekt niet af: zijn vak wordt zo breed dat
// elke regel er ook in andere lezers in past (saver/typemachine.js). Elk ander
// vlak komt ongewijzigd terug.
function typemachineVoorOpslag(ann) {
  if (ann?.type !== 'textbox' || !ann.noWrap || !ann.text) return ann;
  return typemachineVak(ann, layoutTextboxForExport(winAnsiTekstvak(ann)));
}

// A regular polygon starts at the top centre of its box in the displayed
// sheet. Remapping the box first would put that vertex on another edge.
// Generate the points on a save-only copy. The normal page mapper then
// treats them exactly like vertices supplied by an imported polygon.
function polygonForSave(ann) {
  if (!isBoxPolygon(ann)) return ann;
  const points = veelhoekGrondvorm(ann);
  if (ann.rotation || ann.flipX || ann.flipY) {
    // Match drawAnnotation's canvas transform about the box centre.
    const cx = ann.x + ann.width / 2;
    const cy = ann.y + ann.height / 2;
    const angle = (ann.rotation || 0) * Math.PI / 180;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    for (const p of points) {
      const dx = (p.x - cx) * (ann.flipX ? -1 : 1);
      const dy = (p.y - cy) * (ann.flipY ? -1 : 1);
      p.x = cx + dx * cos - dy * sin;
      p.y = cy + dx * sin + dy * cos;
    }
  }
  return { ...ann, points };
}

function remapAnnotationForRotatedPage(annRaw, rot, cw, ch) {
  const m = _rotVisualMapper(rot, cw, ch);
  const ann = { ...annRaw };
  // Bounding rect (also covers box/circle/textbox/etc. dimensions).
  if (['x', 'y', 'width', 'height'].every(k => typeof ann[k] === 'number')) {
    Object.assign(ann, _remapRect(ann, m));
  } else if (typeof ann.x === 'number' && typeof ann.y === 'number') {
    Object.assign(ann, m(ann.x, ann.y));
  }
  // Scalar coordinate pairs.
  const PAIRS = [
    ['startX', 'startY'], ['endX', 'endY'], ['centerX', 'centerY'],
    ['arrowX', 'arrowY'], ['kneeX', 'kneeY'], ['armOriginX', 'armOriginY'],
    ['leaderStartX', 'leaderStartY'], ['leaderEndX', 'leaderEndY'],
    ['labelX', 'labelY'], ['cx', 'cy'],
  ];
  for (const [kx, ky] of PAIRS) {
    if (typeof ann[kx] === 'number' && typeof ann[ky] === 'number') {
      const p = m(ann[kx], ann[ky]); ann[kx] = p.x; ann[ky] = p.y;
    }
  }
  // Boog: met het middelpunt draaien ook de hoeken mee.
  if (ann.type === 'arc' && typeof ann.startAngle === 'number' && typeof ann.endAngle === 'number') {
    Object.assign(ann, boogHoekenNaRotatie(ann, rot));
  }
  // Nested {x,y} objects.
  for (const k of ['vertex', 'point1', 'point2', 'at', 'opsRuimteZaad']) {
    const o = ann[k];
    if (o && typeof o.x === 'number' && typeof o.y === 'number') ann[k] = { ...o, ...m(o.x, o.y) };
  }
  // Arrays of {x,y} points.
  for (const k of ['points', 'path', 'controlPoints', 'vertices']) {
    if (Array.isArray(ann[k])) ann[k] = ann[k].map(p => ({ ...p, ...m(p.x, p.y) }));
  }
  // Holes: array of point rings.
  if (Array.isArray(ann.holes)) {
    ann.holes = ann.holes.map(r => Array.isArray(r) ? r.map(p => ({ ...p, ...m(p.x, p.y) })) : r);
  }
  // Text-markup rectangles (highlight/underline/strikeout quadpoints).
  if (Array.isArray(ann.rects)) {
    ann.rects = ann.rects.map(r => (typeof r.width === 'number') ? { ...r, ..._remapRect(r, m) } : r);
  }
  // Textbox multi-leaders.
  if (Array.isArray(ann.leaders)) {
    ann.leaders = ann.leaders.map(l => {
      const nl = { ...l };
      if (typeof l.tipX === 'number' && typeof l.tipY === 'number') { const p = m(l.tipX, l.tipY); nl.tipX = p.x; nl.tipY = p.y; }
      if (typeof l.kneeX === 'number' && typeof l.kneeY === 'number') { const p = m(l.kneeX, l.kneeY); nl.kneeX = p.x; nl.kneeY = p.y; }
      return nl;
    });
  }
  return ann;
}

// Pagina-/Rotate-compensatie voor beeldvullende AP-inhoud (stempels en
// afbeeldingen). De AP leeft in ongedraaide PDF-ruimte, maar de viewer draait
// de hele pagina — inclusief de AP — mee met /Rotate. De inhoud moet dus
// tegengesteld voorgedraaid worden, met dezelfde conventie als het
// FreeText-pad (één rotatie-cm rond het BBox-midden, /Matrix blijft
// identiteit). Zonder deze compensatie stond een afbeeldingsstempel op een
// /Rotate-90-blad na opslaan een kwartslag gedraaid in elke andere viewer.
// Geeft { prefix, visW, visH }: cm-prefix binnen q…Q en de visuele
// afmetingen waarop de inhoud getekend moet worden. Bij /Rotate 0 is de
// prefix leeg en zijn visW/visH gelijk aan w/h — de uitvoer verandert dan
// niet.
// Afbeeldingsbytes uit ann.imageData voor pdf-lib-embedding. Normaal een
// data:-URL; een blob:-URL (regressie of oude sessie-staat, #352) wordt via
// fetch gelezen zodat de afbeelding alsnog in het bestand belandt in plaats
// van een leeg stempel. JPEG wordt aan de magic bytes herkend, want een
// blob:-URL draagt geen mimetype in zijn tekst.
async function imageBytesFromDataUrl(dataUrl) {
  let bytes;
  if (dataUrl.startsWith('blob:')) {
    bytes = new Uint8Array(await (await fetch(dataUrl)).arrayBuffer());
  } else {
    const base64 = dataUrl.split(',')[1];
    bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  }
  const isJpeg = bytes.length > 2 && bytes[0] === 0xFF && bytes[1] === 0xD8;
  return { bytes, isJpeg };
}

// The photo a callout shows in other readers: drawn upright and no larger
// than about 200 dpi at the box size (at most 1600 px on the long edge). The
// full photo stays in the embedded file. Without a canvas (tests), as it is.
async function calloutImageBytes(dataUrl, area) {
  const raw = await imageBytesFromDataUrl(dataUrl);
  try {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return raw;
    const bmp = await createImageBitmap(new Blob([raw.bytes]));
    const want = Math.min(1600, Math.ceil(Math.max(area.width, area.height) * 200 / 72));
    const k = Math.min(1, want / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const canvas = new OffscreenCanvas(w, h);
    const c2d = canvas.getContext('2d');
    c2d.fillStyle = '#ffffff';
    c2d.fillRect(0, 0, w, h);
    c2d.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    return { bytes: new Uint8Array(await blob.arrayBuffer()), isJpeg: true, width: w, height: h };
  } catch {
    return raw;
  }
}

// Standard-font metrics for the issue pin's label (no font file needed).
let _issuePinFont = null;
function issuePinFont() {
  if (!_issuePinFont) _issuePinFont = IssuePinFontMetrics.for(IssuePinFonts.HelveticaBold);
  return _issuePinFont;
}

function pageCompensationForAp(w, h, pageRot) {
  const apRotation = (((-pageRot) % 360) + 360) % 360;
  const pageSwapsDims = pageRot === 90 || pageRot === 270;
  const visW = pageSwapsDims ? h : w;
  const visH = pageSwapsDims ? w : h;
  if (apRotation === 0) return { prefix: '', visW, visH };
  const rad = -apRotation * Math.PI / 180;
  // Afronden: rechte hoeken moeten als exact 0/±1 serialiseren — rauwe
  // Math.cos geeft 6.1e-17 en exponent-notatie is geen geldig PDF-getal.
  const cosR = Math.round(Math.cos(rad) * 1e6) / 1e6;
  const sinR = Math.round(Math.sin(rad) * 1e6) / 1e6;
  const prefix = `1 0 0 1 ${w / 2} ${h / 2} cm\n` +
    `${cosR} ${sinR} ${-sinR} ${cosR} 0 0 cm\n` +
    `1 0 0 1 ${-visW / 2} ${-visH / 2} cm\n`;
  return { prefix, visW, visH };
}

// Save PDF with annotations
// Eén save tegelijk. Twee overlappende saves (Ctrl+S twee keer snel, of
// opslaan-bij-sluiten tijdens een lopende save) lazen allebei dezelfde
// basisbytes en schreven na elkaar: de tweede overschreef het resultaat
// van de eerste, en de verversing na text-edits (reloadFromBytes) liep dan
// door elkaar. De tweede aanroep wacht nu op de eerste en werkt daarna op
// het bijgewerkte document. (#345)
let _saveBezig = null;

// A save refused because the document's file is not the one the editor last
// read or wrote (disk-identity.js): kept per document from the save that was
// refused until savePDF, which started it, asks the user what to do.
const changedOnDiskRefusals = new WeakMap();

/** The failure of a range source whose file was written by another program (file-range.js). */
function sourceChanged(error) {
  return error?.code === SOURCE_CHANGED || String(error?.message ?? error).startsWith(`${SOURCE_CHANGED}: `);
}

// Saving yields to PDF parsing, image embedding, disk I/O and native cache
// invalidation. Keep a snapshot of the editable model so a later edit cannot
// be silently marked clean by a save that serialized an earlier revision.
// Internal pending bake data is produced by the save itself and is promoted
// only after the write succeeds.
function saveEditSnapshot(doc) {
  const fields = [
    'annotations', 'textEdits', 'pageScales', 'pageRotations', 'bookmarks', 'pageLabelEdit',
    'ocrResults', 'watermarks', 'spaces', 'stylePresets', 'toolSequences',
    'annotationLayers', 'markupTextColumnName', 'markupTextColumn2Name',
    'markupChoiceColumn', 'markupChoiceColumn2', 'markupNumberColumn',
    'markupNumberColumn2', 'markupCheckmarkColumn', 'markupStatusSet',
    'markupFormulaColumn',
  ];
  // A fingerprint of the same data JSON.stringify used to compare, walked on
  // the raw objects: the string it built (every markup, image data URLs
  // included) ran to hundreds of MB on a large set, several times per save.
  const h = { a: 0x811c9dc5, b: 0x9e3779b9 };
  for (const field of fields) { snapshotMix(h, field); snapshotValue(h, doc?.[field], 0); }
  return `${h.a.toString(36)}.${h.b.toString(36)}`;
}

const snapshotRaw = (value) => (value && value[$RAW]) || value;
function snapshotWord(h, n) {
  h.a = Math.imul(h.a ^ (n >>> 0), 0x01000193) >>> 0;
  h.b = Math.imul((h.b ^ (n >>> 0)) >>> 0, 0x7feb352d) >>> 0;
  h.b = (h.b ^ (h.b >>> 15)) >>> 0;
}
// Strings up to 64 KB are read whole; a longer one (an embedded image) by
// its length and a dense spread of samples, head and tail.
function snapshotMix(h, str) {
  const n = str.length;
  snapshotWord(h, n);
  if (n <= 65536) { for (let i = 0; i < n; i++) snapshotWord(h, str.charCodeAt(i)); return; }
  for (let i = 0; i < 512; i++) { snapshotWord(h, str.charCodeAt(i)); snapshotWord(h, str.charCodeAt(n - 1 - i)); }
  const step = Math.floor(n / 1024);
  for (let i = 0; i < n; i += step) snapshotWord(h, str.charCodeAt(i));
}
function snapshotValue(h, value, depth) {
  value = snapshotRaw(value);
  if (value === null || value === undefined) { snapshotWord(h, value === null ? 1 : 2); return; }
  switch (typeof value) {
    case 'string': snapshotWord(h, 3); snapshotMix(h, value); return;
    case 'number': snapshotWord(h, 4); snapshotMix(h, String(value)); return;
    case 'boolean': snapshotWord(h, value ? 5 : 6); return;
    case 'object': break;
    default: return; // functions and symbols: JSON leaves them out too
  }
  if (depth > 64) { snapshotWord(h, 7); return; }
  if (typeof value.toJSON === 'function' && !Array.isArray(value)) {
    try { snapshotValue(h, value.toJSON(), depth + 1); } catch { snapshotWord(h, 8); }
    return;
  }
  if (Array.isArray(value)) {
    snapshotWord(h, 9 + value.length);
    for (let i = 0; i < value.length; i++) snapshotValue(h, value[i], depth + 1);
    return;
  }
  if (ArrayBuffer.isView(value)) {
    snapshotWord(h, 10 + value.byteLength);
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const step = Math.max(1, Math.floor(bytes.length / 4096));
    for (let i = 0; i < bytes.length; i += step) snapshotWord(h, bytes[i]);
    return;
  }
  snapshotWord(h, 11);
  for (const key in value) {
    if (key.startsWith('_pending') || key === 'nm' || key === 'pdfSource') continue;
    const v = value[key];
    if (v === undefined || typeof v === 'function') continue;
    snapshotMix(h, key);
    snapshotValue(h, v, depth + 1);
  }
}

// ── Incremental save (preference `incrementalSave`, saver/incremental.js) ──
// A save that qualifies appends the objects it changed to the original file
// instead of rewriting it. Pages whose markups did not change since the last
// save (same models, same document-level settings) are not rebuilt at all:
// their /Annots stay the file's, exactly like a page whose annotations have
// not loaded yet. Everything that does not qualify writes the whole file.

/** A fingerprint of one page's models (the same walk as saveEditSnapshot). */
function pageModelHash(models) {
  const h = { a: 0x811c9dc5, b: 0x9e3779b9 };
  snapshotValue(h, models, 0);
  return `${h.a.toString(36)}.${h.b.toString(36)}`;
}

// appendBytes copied the entire old file unchanged at offset zero. The
// readers for still-unread sheets must keep seeing the opened version, even
// after several appends. Share that exact prefix of the new cache instead
// of holding a second file for the lifetime of the tab. The range reader
// copies each request before PDF.js takes ownership of its buffer.
function shareOpenedPrefix(doc, original, saved) {
  const isPrefix = (bytes) => bytes instanceof Uint8Array && bytes.buffer === original.buffer
    && bytes.byteOffset === original.byteOffset && bytes.byteLength <= original.byteLength;
  const range = doc._rangeSource;
  const catalog = doc._pdfLibSource;
  if (isPrefix(range?.memory)) range.memory = saved.subarray(0, range.memory.byteLength);
  if (isPrefix(catalog?.bytes)) catalog.bytes = saved.subarray(0, catalog.bytes.byteLength);
}

/** Why this save cannot be incremental, or null when it can be tried. */
function incrementalBlocker(activeDoc, { saveAsPath, alleenBytes, currentPath, basisVanPad }) {
  if (!state.preferences?.incrementalSave) return 'off';
  if (saveAsPath || alleenBytes) return 'save-as';
  if (!nativePathAccess() || !basisVanPad || activeDoc.isUntitled || activeDoc._renderTemp) return 'source';
  if ((activeDoc.saveTargetPath || currentPath) !== currentPath) return 'target';
  // These rewrite page content; leave them to the full rewrite.
  if ((activeDoc.textEdits || []).some((te) => !te.baked)) return 'text-edits';
  if (activeDoc.ocrResults && Object.keys(activeDoc.ocrResults).length) return 'ocr';
  if (Array.isArray(activeDoc.watermarks) ? activeDoc.watermarks.length : !!activeDoc.watermarks) return 'watermarks';
  return null;
}

/**
 * The page fingerprints of the last save, if this save starts from exactly
 * the bytes that save wrote (the same cached array, at the same path).
 */
function geldigeBasis(activeDoc, currentPath, bytes) {
  const b = activeDoc._saveBaseline;
  return b && b.path === currentPath && b.bytes?.deref?.() === bytes ? b : null;
}

/** True when a page of `doc` has an in-app rotation a save writes as /Rotate. */
function heeftAppRotatie(doc) {
  return Object.values(doc?.pageRotations || {}).some((r) => (((Number(r) || 0) % 360) + 360) % 360 !== 0);
}

/**
 * After Save As (or another save whose output became the document's file),
 * the next save starts from the bytes just written, which already carry the
 * in-app page rotations as /Rotate. Reload the document from them with the
 * rotations cleared, so they are not applied twice.
 */
export async function rotationsIntoSavedBase(doc) {
  if (!heeftAppRotatie(doc) || !state.documents.includes(doc)) return;
  const bytes = getCachedPdfBytes(doc.filePath);
  if (!bytes) return;
  const { reloadFromBytes } = await import('./page-manager.js');
  await reloadFromBytes(bytes, doc.annotations, {}, doc.currentPage, null, doc);
  if (state.documents.includes(doc)) markDocumentSaved(doc);
}

/** True when an open document other than `except` goes by `path` or saves to it. */
function pathInUse(path, except = null) {
  return !!path && state.documents.some((d) => d !== except && (d.filePath === path || d.saveTargetPath === path));
}

/**
 * Release the app's lock on `path` once no open document uses it any more
 * (after Save As moved a tab to another file, or when a tab closes). The lock
 * is one per path, not per tab: a path another tab still shows stays locked.
 * `except` is a document that no longer counts (the tab being closed).
 */
export async function unlockIfUnused(path, except = null) {
  if (!path || pathInUse(path, except)) return;
  await unlockFile(path);
}

/**
 * True for a document on a tablet that is larger than a whole-file save can
 * hold. The one place this limit is decided: the notice at open and at Save
 * (large-set-notice.js) follow it, so a save path without the limit lifts
 * both by changing this function.
 */
export async function tooLargeToSaveOnTablet(doc) {
  if (!doc?.filePath || !isMobilePlatform()) return false;
  const { getPdfByteLength, TABLET_WHOLE_PARSE_MAX_BYTES } = await import('./loader.js');
  const length = getPdfByteLength(doc.filePath);
  return Number.isFinite(length) && length > TABLET_WHOLE_PARSE_MAX_BYTES;
}

function refreshVisibleSource(renderer, doc) {
  try {
    const pending = doc.viewMode === 'continuous'
      ? renderer.renderContinuous(true) : renderer.renderPage(doc.currentPage);
    Promise.resolve(pending).catch(error => console.error('[saver] refresh after source write failed:', error));
  } catch (error) {
    console.error('[saver] refresh after source write failed:', error);
  }
}

/** Whether the save would write form field values (AnnotationStorage). */
function hasFormValues(doc) {
  const storage = getAnnotationStorage(doc);
  return !!(storage && storage.size > 0 && getAnnotIdToFieldName(doc)?.size > 0);
}

/** A set whose staged copy is gone and could not be made again (staged-range.js). */
function setOpenAgainMessage() {
  return i18next.t('tabletSetOpenAgain', {
    defaultValue: 'The tablet lost its working copy of this set and could not make it again. Close the set and open it again. Your markups are kept in recovery.',
  });
}

/** The message for a save by range that `reason` stops (saver/range-save.js). */
function rangeSaveMessage(reason) {
  const entry = RANGE_SAVE_REASONS[reason];
  if (!entry) {
    return i18next.t('tabletSaveTooLarge', {
      defaultValue: 'This set is too large to save on the tablet yet. Your markups are kept in recovery.',
    });
  }
  return i18next.t(entry[0], { defaultValue: entry[1] });
}

export async function savePDF(saveAsPath = null, opties = {}, activeDoc = getActiveDocument()) {
  // A drawing its provider lets the tablet read but not write (picked from
  // the picker's "Documents" category): Save makes a copy the person chooses
  // (mobile/read-only-document.js).
  if (!saveAsPath && isMobilePlatform()) {
    const ro = await import('../mobile/read-only-document.js');
    if (ro.readOnlyHere(activeDoc)) return ro.saveReadOnly(activeDoc, await readOnlySaveDeps(activeDoc));
  }
  // A set over the tablet's whole-file limit cannot be parsed whole in the
  // page's process. Its markups save by range (saver/range-save.js); any
  // other change keeps that limit: say which, and keep the changes in the
  // crash-recovery store (written while they are unsaved).
  if (await tooLargeToSaveOnTablet(activeDoc)) {
    const reason = rangeSaveBlocker(activeDoc, { saveAsPath, formValues: hasFormValues(activeDoc) });
    if (reason) {
      // What is refused, in its own words, with the markup export as the
      // way to keep the work (large-set-notice.js).
      const message = rangeSaveMessage(reason);
      import('./large-set-notice.js').then((m) => m.showLargeSetNotice(activeDoc, 'save', { message }))
        .catch(() => showMessage(message));
      return false;
    }
    opties = { ...opties, rangeSave: true };
  }
  const perfT0 = performance.now();
  try { return await savePDFNow(saveAsPath, opties, activeDoc); } finally { perfRecord('save', performance.now() - perfT0); }
}

// What a read-only drawing's Save needs (mobile/read-only-document.js).
async function readOnlySaveDeps(doc) {
  return {
    large: await tooLargeToSaveOnTablet(doc),
    saveAs: (d) => savePDFAs(d),
    largeNotice: async (d, message) => (await import('./large-set-notice.js')).showLargeSetNotice(d, 'save', { message }),
    say: (text) => import('../ui/chrome/status-bar.js').then((m) => m.updateStatusMessage(text, 8000)).catch(() => {}),
  };
}

// An optional fast save can still need page resources from the whole file.
// Only preparation can return this result, never a failed or uncertain write.
const NEED_WHOLE_FILE = Symbol('whole-file save required');

async function savePDFNow(saveAsPath = null, opties = {}, activeDoc = getActiveDocument()) {
  if (!activeDoc?.pdfDoc || !state.documents.includes(activeDoc)) return false;
  const currentPath = activeDoc?.filePath;
  // Redirect to "Save As" for untitled docs. These now have a temp-file
  // `filePath` (so they render via the real pipeline), so we ALSO check the
  // `isUntitled` flag — otherwise "Save" would silently overwrite the temp
  // file and the user would never be asked where to keep their document.
  if ((!currentPath || activeDoc?.isUntitled) && !saveAsPath) {
    return await savePDFAs(activeDoc);
  }

  // Files opened from an email attachment live in Outlook's secure temp
  // cache. Outlook keeps a lock on that copy (in-place saves fail with a
  // sharing violation), and anything written there is invisible to the email
  // and cleaned up with the cache anyway. Route straight to "Save As", same
  // as untitled documents.
  const OUTLOOK_TEMP = /[\\/]INetCache[\\/]Content\.Outlook[\\/]|Microsoft\.OutlookForWindows/i;
  if (!saveAsPath && OUTLOOK_TEMP.test(currentPath)) {
    return await savePDFAs(activeDoc);
  }

  // Loopt er al een save, dan eerst die afwachten: pas daarna is bekend of
  // dit document nog intacte handtekeningen heeft (anders vroeg een tweede
  // Ctrl+S tijdens het opslaan nogmaals).
  if (_saveBezig) {
    await _saveBezig.catch(() => {});
    return savePDF(saveAsPath, opties, activeDoc);
  }

  // Ondertekend document: gewoon opslaan maakt de handtekeningen ongeldig.
  // De vraag wacht op een lopende verificatie en staat maar één keer open per
  // document.
  if (!opties.zonderHandtekeningVraag) {
    const { bevestigOpslaanMetHandtekeningen } = await import('./handtekeningen/verificatie.js');
    const _svSig = performance.now();
    const doorgaan = await bevestigOpslaanMetHandtekeningen(activeDoc, saveAsPath);
    perfRecord('save.signatureWait', performance.now() - _svSig);
    if (!doorgaan) return false;
  }

  if (_saveBezig) {
    await _saveBezig.catch(() => {});
    return savePDF(saveAsPath, { ...opties, zonderHandtekeningVraag: true }, activeDoc);
  }
  if (!state.documents.includes(activeDoc)) return false;
  const doel = saveAsPath || activeDoc?.saveTargetPath || currentPath;
  const options = {
    nativeOcgDefault: opties.nativeOcgDefault, becomesFile: !!opties.becomesFile, rangeSave: !!opties.rangeSave,
    overwriteChanged: opties.changedOnDisk === 'overwrite',
  };
  _saveBezig = _savePDFNu(saveAsPath, activeDoc, null, { ...options, tryRange: !options.rangeSave })
    .then(result => result === NEED_WHOLE_FILE ? _savePDFNu(saveAsPath, activeDoc, null, options) : result)
    .finally(() => { _saveBezig = null; });
  const gelukt = await _saveBezig;
  // The file was changed by another program or person since it was opened:
  // nothing was written and the document is still unsaved. The user chooses
  // what happens (changed-on-disk.js); a save nobody can answer for
  // (`changedOnDisk: 'refuse'`) rejects with the refusal instead of asking.
  const refusal = gelukt ? null : changedOnDiskRefusals.get(activeDoc);
  if (refusal) {
    changedOnDiskRefusals.delete(activeDoc);
    if (opties.changedOnDisk === 'refuse') throw refusal;
    const { resolveChangedOnDisk } = await import('./changed-on-disk.js');
    return resolveChangedOnDisk(activeDoc, refusal, { saveAsPath, opties });
  }
  if (gelukt && activeDoc) {
    // De vorige uitkomst gold voor het oude bestand: opnieuw verifiëren. Het
    // nieuwe verzoek maakt lopende en eerdere uitkomsten direct ongeldig en
    // zet de belofte klaar vóór savePDF terugkeert, zodat een volgende
    // opslaanvraag erop wacht.
    try {
      const { moetOpnieuwVerifieren } = await import('./handtekeningen/opslaan.js');
      if (moetOpnieuwVerifieren(activeDoc)) {
        const { verifieerHandtekeningen } = await import('./handtekeningen/verificatie.js');
        verifieerHandtekeningen(activeDoc, doel)
          .catch(e => console.warn('[handtekening] opnieuw verifiëren na opslaan mislukt:', e));
      }
    } catch (e) {
      console.warn('[handtekening] opnieuw verifiëren na opslaan mislukt:', e);
    }
  }
  return gelukt;
}

/**
 * The bytes a save would write, without writing them (Flatten, js/pdf/
 * flatten-document.js). `refs` receives each written markup's annotation
 * ref, keyed by its model object. Text edits, OCR text and watermarks are
 * left out: they stay pending in the document and go into the real save.
 * Resolves to null when the document could not be serialized.
 * @returns {Promise<Uint8Array|null>}
 */
export async function savedPdfBytes(activeDoc = getActiveDocument(), refs = new Map()) {
  if (!activeDoc?.pdfDoc || !state.documents.includes(activeDoc)) return null;
  while (_saveBezig) await _saveBezig.catch(() => {});
  const run = _savePDFNu(null, activeDoc, { refs });
  _saveBezig = run.then(() => true, () => false).finally(() => { _saveBezig = null; });
  const bytes = await run;
  return bytes instanceof Uint8Array ? bytes : null;
}

// Run on the same queue as Save. The selected pages are copied directly
// from the assembled document, without serializing and reparsing the set.
// Any refusal must reach the caller. Falling back to the open bytes here
// would silently lose markups and could then delete them from the source.
export async function extractedPdfBytes(activeDoc, numbers, options = {}) {
  const pdf = activeDoc.pdfDoc;
  while (_saveBezig) await _saveBezig.catch(() => {});
  if (!pdf || activeDoc.pdfDoc !== pdf || getActiveDocument() !== activeDoc) {
    throw new Error(i18next.t('dialogs:extractPages.changed'));
  }
  const extract = { numbers, total: pdf.numPages, selected: new Set(numbers),
    pagesAndMarkupsOnly: options.pagesAndMarkupsOnly === true };
  const run = _savePDFNu(null, activeDoc, { refs: new Map(), extract });
  _saveBezig = run.then(() => true, () => false).finally(() => { _saveBezig = null; });
  const { bytes, editSnapshot } = await run;
  return { bytes, editsUnchanged: () => saveEditSnapshot(activeDoc) === editSnapshot };
}

// The opened version of a set as a whole, for a page extract its range reader
// refused. A tablet keeps its limit: a very large set does not fit in memory.
async function wholeExtractSource(source, { reason }) {
  if (tooLargeToParseWhole(source)) {
    throw new Error(i18next.t(`dialogs:extractPages.${reason ? 'failedRead' : 'missing'}`));
  }
  try {
    // A closed handle, or a file another program changed, still fails here.
    return source.readAll ? await source.readAll() : await source.read(0, source.length);
  } catch (cause) {
    throw new Error(i18next.t('dialogs:extractPages.failedRead'), { cause });
  }
}

// The render revision of a path as the loader stamps a read with it
// (loader.js pdfLibSource): -1 (no version) while a write to it runs.
function renderRevisieVan(pad) {
  if (!pad || sourceWriteActive(pad)) return -1;
  const revisie = sourceRenderRevision(pad);
  return Number.isInteger(revisie) ? revisie : -1;
}

// `becomesFile`: the caller makes the output the document's file after the
// save (Save As), so the next save starts from the bytes written here.
// `rangeSave`: a markup save of a set read by range, appended without the
// whole file in memory (saver/range-save.js).
// `tryRange`: use the same path when Fast save is on and a whole rewrite
// is still available if the index or a required object is unsupported.
// `overwriteChanged`: the user was told that the file changed on disk and
// chose to write over it; the file is then replaced whatever it holds.
async function _savePDFNu(saveAsPath, activeDoc, alleenBytes = null, { nativeOcgDefault = null, becomesFile = false, rangeSave = false, tryRange = false, overwriteChanged = false } = {}) {
  const currentPath = activeDoc?.filePath;
  const extract = alleenBytes?.extract;
  // A save by range moves the open document to the file it wrote.
  let sourcePdf = activeDoc?.pdfDoc;
  const stillCurrent = () => state.documents.includes(activeDoc)
    && activeDoc.pdfDoc === sourcePdf && activeDoc.filePath === currentPath;
  const changedDuringSave = () => new Error(i18next.t('documentChangedDuringSave', {
    defaultValue: 'The document changed while saving. Save again.',
  }));
  let rewrittenSource = false;
  let _svAfter = 0;
  let refreshFailure = null;
  let rendererForRefresh = null;
  let releaseMarkupReads = null;
  try {
    // Text being typed in this document goes into the file (open-text-edit.js).
    if (state.isEditingText) {
      const { finishTextEditing } = await import('../tools/text-editing.js');
      commitOpenTextEdit(state, activeDoc, finishTextEditing);
    }
    showLoading(extract ? i18next.t('dialogs:extractPages.saving') : 'Saving PDF...');

    // The loader's catalog reads (spaces, columns, presets, viewports) fill
    // the model after the document opens. Take the snapshot after they land:
    // one landing mid-save would otherwise fail it as an edit.
    if (activeDoc?._catalogApplied) {
      const _svCatalog = performance.now();
      await activeDoc._catalogApplied;
      perfRecord('save.catalogWait', performance.now() - _svCatalog);
      if (!stillCurrent()) throw changedDuringSave();
    }

    let existingPdfBytes = null;
    let pdfDocLib;
    // The protection of an encrypted file this save writes back (saver/protected-save.js).
    let protection = null;
    // A save by range: the small document of what the saver reads, the
    // source's cross-reference, and the record of what it left out.
    let range = null;
    const rangeSource = activeDoc._rangeSource;
    // Below the whole-file ceiling, prefer the staged copy for large drawings.
    // A previous full save or an in-memory edit can supersede that copy.
    if (!saveAsPath && !alleenBytes && isMobilePlatform() && activeDoc._rangeSaveStale) {
      throw new Error(setOpenAgainMessage());
    }
    const preferRange = tryRange && !saveAsPath && state.preferences?.incrementalSave
      && isMobilePlatform() && isContentUri(currentPath) && rangeSource?.path === currentPath
      && rangeSource.length >= LARGE_FILE_BYTES && !rangeSource.memory && !getCachedPdfBytes(currentPath)
      && !rangeSaveBlocker(activeDoc, { formValues: hasFormValues(activeDoc) });
    if (rangeSave || preferRange) {
      if (rangeSave) {
        const reason = rangeSaveBlocker(activeDoc, { saveAsPath, formValues: hasFormValues(activeDoc) });
        if (reason) throw new Error(rangeSaveMessage(reason));
        // A full rewrite can cross the limit while the old staged file
        // remains open for rendering. Never append to that older file.
        if (rangeSource.memory && rangeSource.memory !== getCachedPdfBytes(currentPath)) throw new Error(setOpenAgainMessage());
      }
      const _svRange = performance.now();
      range = await openRangeSave(rangeSource);
      perfRecord('save.rangeOpen', performance.now() - _svRange);
      if (!stillCurrent() || activeDoc._rangeSource !== rangeSource) throw changedDuringSave();
      if (range.reason) {
        console.warn(`[saver] save by range not possible: ${range.reason}`);
        // The staged copy is gone and could not be made again: nothing a
        // computer would do better. Open the set again.
        if (stagedCopyGone(range.reason)) throw new Error(setOpenAgainMessage());
        if (preferRange) return NEED_WHOLE_FILE;
        throw new Error(i18next.t('tabletLargeSaveUnreadable', {
          defaultValue: 'This set cannot be saved on a tablet ({{reason}}). Save it on a computer. Your markups are kept in recovery.',
          reason: range.reason,
        }));
      }
      range.rangeSource = rangeSource;
      pdfDocLib = range.pdfDoc;
      console.info(`[saver] save by range: ${range.stats.objects} objects (${(range.stats.bytes / 1048576).toFixed(1)} MB) read in ${range.stats.reads} reads of a ${(range.length / 1048576).toFixed(0)} MB file`);
      if (range.leftOut.size) console.info(`[saver] save by range: ${range.leftOut.size} stream(s) too long to read in one piece left out unread (${[...range.leftOut.values()].map((b) => `${(b / 1048576).toFixed(0)} MB`).join(', ')})`);
    }
    let basisVanPad = false;
    let selectedRefs = null;
    const extractSource = extract && activeDoc._rangeSource;
    if (extractSource && !getCachedPdfBytes(currentPath) && !extractSource.memory) {
      const { readRangeSaveDocument } = await import('./range-document.js');
      const read = await readRangeSaveDocument(extractSource, { extract });
      if (read.reason === 'encrypted') throw new Error(i18next.t('dialogs:extractPages.protected'));
      if (!stillCurrent() || activeDoc._rangeSource !== extractSource) throw changedDuringSave();
      if (read.reason || read.leftOut.size) {
        // The range reader is strict: one damaged object, an unusual
        // cross-reference or a very large set stops it. The whole file opens
        // for Save, so read it the same way here, from the opened version.
        console.warn(`[saver] page extract by range not possible (${read.reason || 'long stream'}): reading the whole file`);
        existingPdfBytes = await wholeExtractSource(extractSource, read);
        if (!stillCurrent() || activeDoc._rangeSource !== extractSource) throw changedDuringSave();
        try {
          pdfDocLib = await PDFDocument.load(existingPdfBytes, { updateMetadata: false });
        } catch (cause) {
          const key = isEncryptedRefusal(cause) ? 'protected' : 'failedRead';
          throw new Error(i18next.t(`dialogs:extractPages.${key}`), { cause });
        }
      } else {
        pdfDocLib = await PDFDocument.load(read.bytes, { updateMetadata: false, throwOnInvalidObject: true });
        // Unselected pages refer to streams absent from this temporary PDF.
        // Never let a new markup occupy one of those object numbers.
        reserveObjectNumbers(pdfDocLib.context, read.xref.size);
        selectedRefs = read.selected;
      }
    } else if (!range) {
      // Get original PDF bytes (from cache or disk, with memory key fallback for untitled docs)
      const _svBytes = performance.now();
      const cacheKey = extract && !currentPath ? `__memory__${activeDoc.id}` : currentPath;
      existingPdfBytes = getCachedPdfBytes(cacheKey) || extractSource?.memory || await getPdfBytes(cacheKey);
      // Only bytes of the file at currentPath can take an appended update.
      basisVanPad = !!existingPdfBytes;
      if (!existingPdfBytes) {
        if (activeDoc) {
          existingPdfBytes = getCachedPdfBytes(`__memory__${activeDoc.id}`);
        }
      }
      if (!existingPdfBytes) {
        if (extract && !currentPath) throw new Error(i18next.t('dialogs:extractPages.failedRead'));
        existingPdfBytes = await readBinaryFile(currentPath);
        if (extract) {
          const identity = diskIdentityOf(currentPath);
          if (!existingPdfBytes?.length) throw new Error(i18next.t('dialogs:extractPages.failedRead'));
          if (identity && !matchesIdentity(identity, existingPdfBytes)) throw changedDuringSave();
        }
        basisVanPad = !!existingPdfBytes;
      }

      perfRecord('save.bytes', performance.now() - _svBytes);
      const _svParse = performance.now();
      // The file's own info dictionary as it is: pdf-lib would replace
      // /Producer on load, and the next open tells the external editor's
      // markups by it (ext-interop.js producerIsExt).
      try {
        pdfDocLib = await PDFDocument.load(existingPdfBytes, { updateMetadata: false });
      } catch (loadError) {
        // A protected (encrypted) file: saved from a decrypted copy and written
        // back with its own protection (saver/protected-save.js), or refused.
        if (!isEncryptedRefusal(loadError)) throw loadError;
        if (extract) throw new Error(i18next.t('dialogs:extractPages.protected'));
        ({ pdfDoc: pdfDocLib, protection } = await openProtectedForSave(existingPdfBytes, loadError));
      }
      perfRecord('save.parse', performance.now() - _svParse);
    }
    // Incremental save: check the file's cross-reference chain and remember
    // every object as loaded, before anything changes the document.
    let incr = null;
    // The fingerprints this save leaves for the next one (page -> models).
    const nieuweBasis = !range && state.preferences?.incrementalSave && !alleenBytes && typeof WeakRef === 'function'
      ? { docHash: null, pages: new Map() } : null;
    if (range) {
      // Every object of the small document as loaded; a save by range always
      // appends (it has no whole file to rewrite).
      incr = { source: range.source, snap: snapshotObjects(pdfDocLib), basis: null, schoon: 0 };
      // Sheets not read in this session keep their markups as the file has
      // them: the app's own old derived /Measure there is corrected
      // (saver/measure-userunit.js).
      range.measures = correctDerivedMeasures(pdfDocLib, { isRead: (n) => (activeDoc._annotationPagesReady
        ? activeDoc._annotationPagesReady.has(n) : (activeDoc._loadedAnnotationPages ? activeDoc._loadedAnnotationPages.has(n) : true)) });
    } else {
      // A protected file is always a full rewrite: every object encrypted again.
      const blocker = protection ? 'protected' : incrementalBlocker(activeDoc, { saveAsPath, alleenBytes, currentPath, basisVanPad });
      if (!blocker) {
        const _svInc = performance.now();
        const source = inspectSource(existingPdfBytes);
        if (!source.ok) {
          console.info(`[saver] incremental save not possible for this file (${source.reason}): full rewrite`);
        } else if (source.revisions >= MAX_REVISIONS || compactionDue(existingPdfBytes.length, source.base)) {
          console.info('[saver] appended updates have grown large: compacting with a full rewrite');
        } else {
          reserveObjectNumbers(pdfDocLib.context, source.size);
          incr = {
            source, snap: snapshotObjects(pdfDocLib), basis: geldigeBasis(activeDoc, currentPath, existingPdfBytes),
            schoon: 0,
          };
        }
        perfRecord('save.incSnapshot', performance.now() - _svInc);
      }
    }
    const _svBuild = performance.now();
    // Een voorbeeld van het importvenster kan inhoud missen en wordt nooit
    // als document opgeslagen (#400).
    {
      const { isVoorbeeldPdf } = await import('./cad-import-logica.js');
      if (isVoorbeeldPdf(pdfDocLib, { PDFName })) throw new Error(i18next.t('previewPdfRefused'));
    }
    // Content that follows the markups on its own (a placed table that
    // lists them) is brought up to date now, so the snapshot below holds the
    // markups and what follows from them together; from the snapshot on,
    // such updates wait until the save is done (derived-updates.js). Nothing
    // below awaits before the snapshot.
    {
      const _svSettle = performance.now();
      await settleDerivedUpdates(activeDoc);
      perfRecord('save.derivedSettle', performance.now() - _svSettle);
      if (!stillCurrent()) throw changedDuringSave();
    }
    // Alles met een hoger objectnummer maakt deze save zelf aan — zie het
    // knipsel-opruimen vlak voor pdfDocLib.save().
    const eersteNieuwObject = pdfDocLib.context.largestObjectNumber;
    const oudeKnipselStempels = [];
    // Wat deze save uit /Annots haalt (herschreven markeringen, de oude
    // /Annots-array): wordt vlak voor save() opgeruimd als niets er nog naar
    // wijst, anders groeit het bestand bij elke save (saver/vervangen-opruimen.js).
    const vervangenObjecten = [];
    const rewrittenSources = [];
    // Per page whose /Annots this save writes: where each object lands in
    // it (saver/ext-behoud.js extPlekkenVanPagina). Exactly the pages the
    // page loop gives an /Annots; a page left out keeps the file's.
    const extPlekken = new Map();

    // Strip PDF/A metadata — saved file no longer conforms to PDF/A
    if (activeDoc && activeDoc.pdfaCompliance) {
      stripPdfAMetadata(pdfDocLib);
    }

    // Get the PDF pages
    const pages = pdfDocLib.getPages();
    const context = pdfDocLib.context;
    if (extract && (pages.length !== extract.total || selectedRefs?.some((ref, i) =>
      pages[extract.numbers[i] - 1]?.ref.objectNumber !== ref))) throw changedDuringSave();

    // Persist interactive form field values from AnnotationStorage
    const storage = getAnnotationStorage(activeDoc);
    const fieldNameMap = getAnnotIdToFieldName(activeDoc);
    if (storage && storage.size > 0 && fieldNameMap.size > 0) {
      try {
        const form = pdfDocLib.getForm();
        for (const [annotId, fieldName] of fieldNameMap.entries()) {
          const storedValue = storage.getRawValue(annotId);
          if (storedValue === undefined) continue;
          try {
            const field = form.getField(fieldName);
            if (field instanceof PDFTextField) {
              field.setText(storedValue.value != null ? String(storedValue.value) : '');
            } else if (field instanceof PDFCheckBox) {
              storedValue.value ? field.check() : field.uncheck();
            } else if (field instanceof PDFDropdown) {
              if (storedValue.value != null) field.select(storedValue.value);
            } else if (field instanceof PDFRadioGroup) {
              if (storedValue.value != null) field.select(storedValue.value);
            } else if (field instanceof PDFOptionList) {
              if (storedValue.value != null) {
                const vals = Array.isArray(storedValue.value) ? storedValue.value : [storedValue.value];
                field.select(vals);
              }
            }
          } catch (fieldErr) {
            // Skip fields that can't be set (e.g. read-only, signature, etc.)
          }
        }
      } catch (formErr) {
        console.warn('Failed to persist form field values:', formErr);
      }
    }

    // Ensure AcroForm DR (Default Resources) has fonts for FreeText annotations.
    // PDF viewers resolve font names in DA strings through these resources.
    const doc = activeDoc;
    const savedMarkupTextColumn = markupTextColumnForSave(doc, pdfDocLib);
    if (!doc.markupTextColumnName && savedMarkupTextColumn) doc.markupTextColumnName = savedMarkupTextColumn;
    const savedMarkupChoiceColumn = markupChoiceColumnForSave(doc, pdfDocLib);
    if (!doc.markupChoiceColumn && savedMarkupChoiceColumn) doc.markupChoiceColumn = savedMarkupChoiceColumn;
    const savedMarkupNumberColumn = markupNumberColumnForSave(doc, pdfDocLib,
      savedMarkupTextColumn, savedMarkupChoiceColumn);
    if (!doc.markupNumberColumn && savedMarkupNumberColumn) doc.markupNumberColumn = savedMarkupNumberColumn;
    const savedMarkupStatusSet = markupStatusSetForSave(doc, pdfDocLib);
    const savedExtensionWorkspace = extract?.pagesAndMarkupsOnly
      ? undefined : edition.pdf?.workspaceForSave?.(doc, pdfDocLib);
    if (!doc.markupStatusSet && doc.markupStatusSet !== false && savedMarkupStatusSet) doc.markupStatusSet = savedMarkupStatusSet;
    const savedMarkupCheckmarkColumn = markupCheckmarkColumnForSave(doc, pdfDocLib,
      savedMarkupTextColumn, savedMarkupChoiceColumn, savedMarkupNumberColumn);
    if (!doc.markupCheckmarkColumn && savedMarkupCheckmarkColumn) doc.markupCheckmarkColumn = savedMarkupCheckmarkColumn;
    const savedMarkupFormulaColumn = markupFormulaColumnForSave(doc, pdfDocLib,
      savedMarkupTextColumn, savedMarkupChoiceColumn, savedMarkupNumberColumn,
      savedMarkupCheckmarkColumn, doc.markupNumberColumn2);
    if (!doc.markupFormulaColumn && savedMarkupFormulaColumn) doc.markupFormulaColumn = savedMarkupFormulaColumn;
    const savedMarkupSecondTextColumn = secondTextColumnForSave(doc, pdfDocLib,
      [savedMarkupTextColumn, savedMarkupChoiceColumn?.name, savedMarkupNumberColumn?.name,
        savedMarkupCheckmarkColumn?.name, savedMarkupFormulaColumn?.name]);
    if (!doc.markupTextColumn2Name && savedMarkupSecondTextColumn) doc.markupTextColumn2Name = savedMarkupSecondTextColumn;
    const savedMarkupSecondChoiceColumn = secondChoiceColumnForSave(doc, pdfDocLib,
      [savedMarkupTextColumn, savedMarkupSecondTextColumn, savedMarkupChoiceColumn?.name,
        savedMarkupNumberColumn?.name, savedMarkupCheckmarkColumn?.name, savedMarkupFormulaColumn?.name]);
    if (!doc.markupChoiceColumn2 && savedMarkupSecondChoiceColumn) doc.markupChoiceColumn2 = savedMarkupSecondChoiceColumn;
    const savedMarkupSecondNumberColumn = secondNumberColumnForSave(doc, pdfDocLib,
      [savedMarkupTextColumn, savedMarkupSecondTextColumn, savedMarkupChoiceColumn?.name,
        savedMarkupSecondChoiceColumn?.name, savedMarkupNumberColumn?.name,
        savedMarkupCheckmarkColumn?.name, savedMarkupFormulaColumn?.name]);
    if (!doc.markupNumberColumn2 && savedMarkupSecondNumberColumn) doc.markupNumberColumn2 = savedMarkupSecondNumberColumn;
    // From here the save writes the markups and read pages of this moment:
    // markups read from the file meanwhile wait until it is done
    // (markup-read-hold.js), instead of failing it as an edit, and so do
    // automatic updates of derived content (derived-updates.js).
    releaseMarkupReads = holdMarkupReads(activeDoc);
    // Keep an extract's ID repairs and other save-time changes off the
    // original markups. Other sheets stay as they were in the source.
    const docAnnotations = extract
      ? (doc.annotations || []).filter(a => extract.selected.has(a.page)).map(a => ({ ...a }))
      : [...(doc?.annotations || [])];
    // A missing template cannot reproduce its existing /AP appearance. Check
    // the same snapshot this save will write, after asynchronous page loading
    // and before any annotation dictionaries are changed.
    const missingSymbol = docAnnotations.find((ann) =>
      ann.type === 'parametricSymbol' && !getTemplate(ann.symbolId));
    if (missingSymbol) {
      throw new Error(`Cannot save while the symbol template "${missingSymbol.symbolId || 'unknown'}" is unavailable. Open this PDF with the edition that provides it.`);
    }
    // Every markup's id goes into the file (/OPS_MarkupIdV1, written with
    // the dictionary below). Valid ids are kept; a collision or a malformed
    // id is repaired here, before writing, the first one keeping it
    // (durable-markup-id.js). A named viewport is no annotation and keeps
    // its own /OPS_Id as it is; a markup never takes one of those ids.
    const markupIds = new Set(docAnnotations.filter(a => a.type === 'scaleRegion').map(a => a.id));
    for (const ann of docAnnotations) {
      if (ann.type !== 'scaleRegion') ann.id = uniqueDurableMarkupId(ann.id, markupIds);
    }
    const editSnapshot = saveEditSnapshot(activeDoc);
    const editsUnchanged = () => saveEditSnapshot(activeDoc) === editSnapshot;
    const ftAnnotations = docAnnotations.filter(a => a.type === 'textbox' || a.type === 'callout');
    if (ftAnnotations.length > 0) {
      // Collect all font names actually used
      const usedFonts = new Set();
      for (const ann of ftAnnotations) {
        usedFonts.add(mapFontToPdfName(ann.fontFamily, ann.fontBold, ann.fontItalic));
      }
      ensureAcroFormFonts(pdfDocLib, context, usedFonts);
    }

    // Annotatielagen (#468): per laag een OCG in /OCProperties, zodat de lagen
    // ook in andere lezers aan en uit kunnen. Een document zonder lagen geeft
    // null en laat het bestand hier ongemoeid (saver/annotatie-lagen.js).
    // The file's layers not read (unread-catalog.js): they stay, and a
    // layer made meanwhile is written beside them.
    const lagen = markupLayersForSave(doc, pdfDocLib, layersForSave(doc));
    const laagOcgs = lagen.keep ? null : schrijfAnnotatieLagen(pdfDocLib, lagen.layers, {
      standaardNaam: i18next.t('ribbon:annotationLayers.defaultName'),
      huidigeLaag: currentLayerId(doc),
      annotaties: docAnnotations,
    });

    // "Save layer visibility as the PDF default" (native-ocg-selection.js):
    // only on that explicit command; an ordinary save keeps the PDF's own
    // default layer configuration untouched (docs/foundation/PDF-LAYERS.md).
    if (nativeOcgDefault?.length && !alleenBytes) writeNativeOcgDefault(pdfDocLib, nativeOcgDefault);

    // Everything outside the models that goes into a markup's dictionary:
    // when it changed, every page is rebuilt.
    if (nieuweBasis) {
      nieuweBasis.docHash = pageModelHash([
        savedMarkupTextColumn, savedMarkupSecondTextColumn, savedMarkupChoiceColumn,
        savedMarkupSecondChoiceColumn, savedMarkupNumberColumn, savedMarkupSecondNumberColumn,
        savedMarkupCheckmarkColumn, savedMarkupFormulaColumn, savedMarkupStatusSet,
        activeDoc.markupStatusSet ?? null, layersForSave(doc),
        laagOcgs ? [...laagOcgs].map(([id, ref]) => [id, String(ref)]) : null,
        activeDoc.pageScales ?? null, activeDoc.pageRotations ?? null,
      ]);
      if (incr?.basis && incr.basis.docHash !== nieuweBasis.docHash) incr.basis = null;
    }

    // Paginaschalen (doc.pageScales) als /VP + /Measure per pagina, zodat
    // the external editor/Acrobat en een volgende opening de schaal uit de PDF lezen. Alleen
    // de eigen /OPS_PageScale-viewports worden vervangen; CAD-viewports
    // blijven staan (pagina-schaal-vp.js).
    {
      const { schrijfPaginaSchalen } = await import('./pagina-schaal-vp.js');
      schrijfPaginaSchalen(pdfDocLib, doc.pageScales);
    }

    // Benoemde viewports (scaleRegion) als /VP-entries met /OPS_Viewport,
    // niet meer als zichtbare Square-annotatie: een oude Square van een
    // geladen pagina valt hieronder weg en komt als viewport terug. Zolang
    // de viewports uit het bestand nog niet in het model staan, blijven die
    // in het bestand staan (viewports-vp.js).
    {
      const { schrijfEigenViewports } = await import('./viewports-vp.js');
      schrijfEigenViewports(pdfDocLib, docAnnotations.filter(a => a.type === 'scaleRegion'), {
        extraRotatie: activeDoc.pageRotations || {},
        volledig: doc._eigenViewportsGelezen !== false,
      });
    }

    // Spaces (Spaces panel) per page in /OPS_Spaces; the file's spaces stay
    // until the loader has read them into the model (spaces/pdf-spaces.js).
    {
      const { writeSpaces } = await import('../spaces/pdf-spaces.js');
      writeSpaces(pdfDocLib, doc.spaces || [], {
        extraRotatie: activeDoc.pageRotations || {},
        volledig: doc._spacesRead !== false,
      });
    }

    // Group annotations by page
    const annotationsByPage = {};
    for (const ann of docAnnotations) {
      if (ann.type === 'scaleRegion') continue; // een viewport, hierboven als /VP geschreven
      if (!annotationsByPage[ann.page]) {
        annotationsByPage[ann.page] = [];
      }
      annotationsByPage[ann.page].push(ann);
    }

    // Annotations this save takes off their pages (capture-files.js frees
    // the attachment streams nothing references any more).
    const removedAnnotRefs = [];

    // Process each page
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex++) {
      const pageNum = pageIndex + 1;
      if (extract && !extract.selected.has(pageNum)) continue;
      const page = pages[pageIndex];

      // Apply page rotation if set (combine with existing PDF rotation)
      const appRotation = (activeDoc.pageRotations?.[pageNum] || 0);
      if (appRotation) rotatePdfLibPage(page, appRotation);

      // Total displayed rotation of this page (native /Rotate + any in-app
      // rotation just applied). Annotation coordinates are stored in this
      // rotated visual space; on rotated pages we remap them to the unrotated
      // page frame before writing so they don't drift on reopen.
      const pageRot = (((page.getRotation().angle) % 360) + 360) % 360;

      const pageAnnotations = annotationsByPage[pageNum] || [];

      // DATAVERLIES-WACHTER: annotaties laden lui per pagina, en bij zware
      // bestanden (stempel-extractie) kan dat tientallen seconden duren. Het
      // model is voor zo'n pagina dan nog leeg; de vervang-logica hieronder
      // zou alle bestaande annotaties van die pagina strippen en er niets
      // voor terugzetten. Zolang een pagina niet geladen is, is het BESTAND
      // de waarheid: alles ongemoeid laten.
      // _annotationPagesReady wordt pas ná de conversie gezet;
      // _loadedAnnotationPages markeert al bij de start van het laden
      // (dedupe) en is hier dus NIET betrouwbaar: onder belasting kan het
      // laden tientallen seconden duren en zou een save in dat venster de
      // pagina alsnog wissen.
      const pageAnnotsLoaded = activeDoc._annotationPagesReady
        ? activeDoc._annotationPagesReady.has(pageNum)
        : (activeDoc._loadedAnnotationPages
          ? activeDoc._loadedAnnotationPages.has(pageNum) : true);
      // Ongeldige toestand: model bevat annotaties voor een pagina die als
      // "niet geladen" te boek staat. Doorschrijven zou ze verdubbelen
      // (bestaande blijven staan én het model komt erbij). Dit trad op
      // wanneer de gereedheids-sets gewist werden terwijl doc.annotations
      // bleef staan (sluiten-met-opslaan). Breek af vóór de schijfschrijfactie.
      // A sheet whose markups could not be read (unread-markups.js): the
      // file's markups for it are not in the model, and a sheet is written
      // from the model or left as the file has it, nothing in between. A
      // markup added there is refused in its own words; the other sheets
      // save as long as nothing was added here.
      if (!pageAnnotsLoaded && pageAnnotations.length > 0 && unreadSheetCause(activeDoc, pageNum)) {
        throw new Error(unreadSheetSaveRefusal(i18next.t.bind(i18next), unreadSheetCause(activeDoc, pageNum), pageNum));
      }
      if (!pageAnnotsLoaded && pageAnnotations.length > 0) {
        console.warn(`[saver] pagina ${pageNum}: ${pageAnnotations.length} model-annotaties maar pagina niet als geladen gemarkeerd — opslaan afgebroken om duplicaten te voorkomen`);
        throw changedDuringSave();
      }

      // Incremental save: this page's markups are what the last save wrote.
      // Its /Annots stay the file's, like a page not loaded yet.
      if (incr?.basis && pageAnnotsLoaded && !appRotation) {
        const hash = pageModelHash(pageAnnotations);
        if (incr.basis.pages.get(pageNum) === hash) {
          nieuweBasis.pages.set(pageNum, hash);
          incr.schoon++;
          continue;
        }
      }

      // Build annotations array: keep existing annotations we don't handle (widgets, links, etc.)
      // and replace the ones we do with our document annotations (which is the source of truth)
      // '/Caret' (#508) hoort bij de 'caret'-tak van de converter: de een zonder
      // de ander verdubbelt of verliest invoegtekens bij elke save.
      const handledSubtypes = new Set([
        '/Highlight', '/Underline', '/StrikeOut', '/Squiggly',
        '/Square', '/Circle', '/Line', '/Ink', '/PolyLine', '/Polygon',
        '/Text', '/FreeText', '/Stamp', '/Caret', '/FileAttachment'
      ]);
      let annotsArray = [];
      const verwijderdeRefs = []; // weggehaald en uit het model herschreven
      const annotsRef = page.node.get(PDFName.of('Annots'));
      // externe markeringen (saver/ext-behoud.js): ongewijzigd = hetzelfde
      // object; gewijzigd = herschreven op hetzelfde objectnummer en dezelfde
      // plek in /Annots, met the external editor's eigen sleutels.
      const annotsLijst = annotsRef ? context.lookup(annotsRef) : null;
      const extPlan = pageAnnotsLoaded && annotsLijst instanceof PDFArray
        ? extPaginaPlan(context, pageAnnotations, annotsLijst.asArray(), activeDoc?._extBron) : null;
      // A markup of any other program the user did not change keeps its
      // object too (saver/untouched-markups.js).
      const ongemoeid = pageAnnotsLoaded && annotsLijst instanceof PDFArray
        ? untouchedMarkupPlan(context, pageAnnotations, annotsLijst.asArray(), activeDoc?._untouchedSources, laagOcgs) : null;
      const claimedSourceRefs = new Set(pageAnnotations.flatMap((model) => {
        const refs = [];
        if (model.pdfSource?.modelId === model.id) refs.push(model.pdfSource.ref);
        if (model.extBron?.ref) refs.push(model.extBron.ref);
        return refs;
      }));
      if (extPlan) vervangenObjecten.push(...extPlan.oudeVerwijzingen);
      if (annotsRef) {
        const lookedUp = context.lookup(annotsRef);
        if (lookedUp instanceof PDFArray) {
          for (const ref of lookedUp.asArray()) {
            if (!pageAnnotsLoaded) {
              annotsArray.push(ref); // Pagina niet geladen: bestand is de waarheid
              continue;
            }
            if (extHoudtPlek(extPlan, ref) || keepsUntouched(ongemoeid, ref)) {
              annotsArray.push(ref);
              continue;
            }
            const dict = context.lookup(ref);
            const subtype = dict?.get?.(PDFName.of('Subtype'))?.toString();
            if (subtype === '/Link' && isAppHyperlinkDict(dict)) {
              verwijderdeRefs.push(ref); // own hyperlink markup: rewritten from the model
            } else if (subtype === '/FileAttachment' && !isEmbeddedFileAttachment(dict, context)) {
              annotsArray.push(ref); // no embedded file: the loader does not model it
            } else if (!subtype || !handledSubtypes.has(subtype)) {
              annotsArray.push(ref); // Keep annotations we don't manage
            } else if (subtype === '/Square' && readPluginPdfAnnotation(dict, context) &&
                       !getAnnotationType(readPluginPdfAnnotation(dict, context).type)) {
              annotsArray.push(ref); // Preserve plugin data while its extension is unavailable.
            } else if (dict.get(PDFName.of('OPS_SnippetKey'))) {
              oudeKnipselStempels.push(ref); // wordt vervangen; resten opruimen
            } else {
              if (!(ref instanceof PDFRef) && hasUnmodeledAnnotationKeys(dict)
                  && !claimedSourceRefs.has(ref.toString())) {
                throw new Error('PDF annotation has unmodeled fields without a safe source match; save with its add-on available.');
              }
              verwijderdeRefs.push(ref);
            }
          }
        }
      }

      removedAnnotRefs.push(...verwijderdeRefs);

      // Skip pages with no changes: no annotations from us and no existing handled annotations removed
      if (pageAnnotations.length === 0 && !annotsRef) continue;

      // Helpers to convert viewport coordinates back to PDF coordinates (handles CropBox offsets)
      const cropBox = page.getCropBox();
      const userUnit = pageUserUnit(page);
      const viewLeft = cropBox.x;
      const viewTop = cropBox.y + cropBox.height;
      const convertX = (canvasX) => canvasX / userUnit + viewLeft;
      const convertY = (canvasY) => viewTop - canvasY / userUnit;
      // Geïmporteerde .PAT-patronen uit de voorkeuren voor OPS_HatchDef en de appearance.
      syncHatchPatternsFromPreferences();

      // Proefleescorrecties (#508): een doorhaling wordt alleen als kind van een
      // vervanging geschreven als haar invoegteken op deze pagina staat. Correcties
      // rekenen per punt om (geen assen-uitgelijnd vak na het draaien).
      const plan = linkPlanForSave(pageAnnotations);
      const gekoppeldeKinderen = new Set(plan.links.map(l => l.childId));
      const puntNaarPdf = makePointMapper(pageRot, cropBox, userUnit);
      // Gewone markeringen die al zonder /OPS_TextDir in het bestand stonden
      // (#527): hun quads geven bij het herschrijven de leesrichting.
      const markeringBronnen = bronMarkeringen(context, verwijderdeRefs);
      const refById = new Map();
      const dictById = new Map();
      // Markup groups (markup-group-pdf.js): the dictionaries written for the
      // models on this page, by model id.
      const groepDicts = new Map();
      // De /NM van wat ongewijzigd blijft staan: een nieuwe naam mag daar
      // niet op lijken (saver/ext-natief.js).
      const behoudenNm = new Set();
      for (const ref of annotsArray) {
        const nm = context.lookup(ref)?.get?.(PDFName.of('NM'));
        const t = nm && typeof nm.decodeText === 'function' ? nm.decodeText() : null;
        if (t) behoudenNm.add(t);
      }
      // /NM per pagina uniek: een kopie draagt de naam van het origineel mee.
      const gebruikteNm = new Set();

      // Add our annotations
      for (const annRaw of pageAnnotations) {
        // Ongewijzigde the external editor-markering: haar object staat al in /Annots.
        if (extPlan?.overslaan.has(annRaw.id)) continue;
        // An untouched markup of another program: its object stays in /Annots
        // (Flatten finds it there by its reference).
        if (ongemoeid?.skip.has(annRaw.id)) {
          alleenBytes?.refs.set(annRaw, ongemoeid.refs.get(annRaw.id));
          continue;
        }
        // On rotated pages, remap visual coords into the unrotated page frame
        // so the convert helpers below produce correct PDF coordinates. rot 0
        // returns the annotation unchanged (non-rotated pages untouched).
        // Resolve the visible polygon and typewriter box before page rotation.
        const annVak = annRaw.type === 'polygon' ? polygonForSave(annRaw) : typemachineVoorOpslag(annRaw);
        // A curved edge of an area whose bulge is no finite number is saved
        // as the straight edge (saver/area-arcs.js): the markup is kept.
        const ann = withFileArcs(pageRot ? remapAnnotationForRotatedPage(annVak, pageRot, cropBox.width * userUnit, cropBox.height * userUnit) : annVak);
        const colorArr = hexToColorArray(ann.color || '#000000');
        // Een wipeout-masker tekent de app altijd dekkend; zijn doorzichtigheid
        // mag dus ook in het bestand niet doorschijnen.
        const opacity = ann.type === 'mask' ? 1 : (ann.opacity !== undefined ? ann.opacity : 1);
        // Aparte vul-doorzichtigheid (PDF /ca). De annotatie-dict kent alleen
        // /CA voor het geheel; een afwijkende vul-alfa leeft normaal in de
        // graphics-state van de appearance-stream. Om hem niet te verliezen bij
        // opslaan bewaren we hem in een eigen sleutel, net als OPS_Subtype en
        // OPS_StampName elders in deze saver.
        const fillOpacity = ann.fillOpacity;
        const borderWidth = ann.lineWidth ?? 2;

        let annotDict;

        switch (ann.type) {
          case 'highlight':
          case 'textHighlight':
          case 'textStrikethrough':
          case 'textUnderline':
          case 'textSquiggly': {
            // Doorhaling als tekstcorrectie (#508): quads uit de NIET omgerekende
            // annotatie, in tekstvolgorde, met een eigen appearance.
            if (isTextEditStrike(annRaw)) {
              annotDict = buildTextEditStrikeDict(context, annRaw, puntNaarPdf, {
                rgb: hexToColorArray(saveColor(annRaw, pageAnnotations, plan)),
                opacity, pageRot, flags: computeAnnotFlags(annRaw),
                linked: gekoppeldeKinderen.has(annRaw.id), gebruikteNm,
              });
              break;
            }
            // Gewone markering (#527): ook de quads uit de NIET omgerekende
            // annotatie, in leesrichting, met een appearance langs de tekst (zie
            // saver/text-markup-dict.js). Een geladen markering krijgt /IT, /NM
            // en /Subj alleen terug als het model ze heeft. Een gekoppeld kind
            // zonder /IT tekent in de kleur die applyGroupLinks in /C zet.
            annotDict = buildTextMarkupDict(context, annRaw, puntNaarPdf, {
              opacity, pageRot, bronnen: markeringBronnen,
              rgb: gekoppeldeKinderen.has(annRaw.id) ? hexToColorArray(saveColor(annRaw, pageAnnotations, plan)) : undefined,
            });
            addLoadedMarkupKeys(annotDict, ann, gebruikteNm);
            break;
          }

          case 'caret': {
            // Invoegteken (#508). Een /IT /Replace zonder kind op deze pagina
            // wordt een gewone invoeging.
            const karet = plan.stripReplaceIntent.has(annRaw.id) ? { ...annRaw, intent: undefined } : annRaw;
            annotDict = buildCaretDict(context, karet, puntNaarPdf, {
              rgb: hexToColorArray(saveColor(karet, pageAnnotations, plan)),
              opacity, pageRot, flags: computeAnnotFlags(annRaw), gebruikteNm,
            });
            break;
          }

          case 'mask': // wipeout — Square with white IC + OPS_Subtype (set below)
          case 'redaction': // redaction MARK — Square + OPS_Subtype (set below)
          case 'box': {
            // Square annotation
            let bx1 = convertX(ann.x);
            let by1 = convertY(ann.y + ann.height);
            let bx2 = convertX(ann.x + ann.width);
            let by2 = convertY(ann.y);

            // Expand Rect to axis-aligned bounding box of rotated shape
            if (ann.rotation) {
              const rad = ann.rotation * Math.PI / 180;
              const cos = Math.abs(Math.cos(rad));
              const sin = Math.abs(Math.sin(rad));
              const pw = Math.abs(bx2 - bx1);
              const ph = Math.abs(by2 - by1);
              const newW = pw * cos + ph * sin;
              const newH = pw * sin + ph * cos;
              const cx = (bx1 + bx2) / 2;
              const cy = (by1 + by2) / 2;
              bx1 = cx - newW / 2;
              bx2 = cx + newW / 2;
              by1 = cy - newH / 2;
              by2 = cy + newH / 2;
            }

            // Stroke color
            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;
            const annDictObj = {
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [bx1, by1, bx2, by2],
              // Onzichtbaar vlak (#435): geen randkleur, precies zoals het
              // bestand hem aanleverde. Zonder /C blijft het vlak ook na
              // heropenen onzichtbaar en blijft de rondgang gelijk.
              ...(onzichtbaarVlak(ann) ? {} : { C: strokeColorArr }),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            annDictObj.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            // Add interior color (fill) if specified
            if (hasFill(ann.fillColor)) {
              annDictObj.IC = hexToColorArray(ann.fillColor);
            }
            // Kruis (beide diagonalen): privésleutel voor de rondgang; de
            // AP-stream hieronder tekent de diagonalen ook voor andere lezers.
            if (ann.type === 'box' && ann.cross) {
              annDictObj.OPS_Cross = true;
            }
            // Maskeer round-trips via the subtype key; other viewers see a
            // plain white-filled square (correct degradation).
            if (ann.type === 'mask') {
              annDictObj.OPS_Subtype = PDFString.of('mask');
              annDictObj.IC = hexToColorArray('#ffffff');
            }
            // Redaction MARK (not yet applied): round-trip via the subtype key so
            // pending marks survive save+reopen instead of being silently dropped.
            // Other viewers degrade to a plain filled square. (Applying a
            // redaction converts it to a permanent black box — see redaction.js.)
            if (ann.type === 'redaction') {
              const rcol = (typeof ann.overlayColor === 'string' && ann.overlayColor.startsWith('#')) ? ann.overlayColor : '#000000';
              annDictObj.OPS_Subtype = PDFString.of('redaction');
              annDictObj.IC = hexToColorArray(rcol);
            }

            if (ann.rotation) annDictObj.OPS_Rotation = ann.rotation;

            annotDict = context.obj(annDictObj);
            break;
          }

          // Vectorknipsel: een gebied uit een andere PDF, vectorieel geplakt.
          // Zolang het niet is vastgezet leeft het als stempel met een
          // vectoriele appearance — zichtbaar in elke lezer, en bij heropenen
          // weer een verplaatsbaar object. Zie saver/vector-snippet.js.
          case 'vectorSnippet': {
            // Vastgezet en al opgeslagen: het staat in de basisbytes. Nogmaals
            // tekenen zou het dubbel in de pagina zetten.
            if (alInBasis(ann, currentPath)) break;
            const kx1 = convertX(ann.x);
            const ky1 = convertY(ann.y + ann.height);
            const kx2 = convertX(ann.x + ann.width);
            const ky2 = convertY(ann.y);
            const kRect = [kx1, ky1, kx2, ky2];

            const bronBytes = knipselBytesVan(ann.snippetKey);
            if (!bronBytes) {
              console.warn(`[saver] knipsel ${ann.id}: bronbytes ontbreken (sleutel ${ann.snippetKey}) — overgeslagen`);
              break;
            }
            let gebouwd;
            try {
              gebouwd = await bouwKnipselAppearance(pdfDocLib, {
                bronBytes,
                srcBox: ann.srcBox,
                rect: kRect,
                sleutel: ann.snippetKey,
                paginaIndex: 0,
                paginaRot: pageRot,
                bewaarBron: !ann.flattened,
                opacity,
              });
            } catch (err) {
              console.warn(`[saver] knipsel ${ann.id} kon niet worden ingebed:`, err.message);
              break;
            }

            // Vastgezet: het XObject gaat de inhoudstroom van de pagina in en er
            // komt geen annotatie. Daarna is het gewone pagina-inhoud — niet
            // meer te verplaatsen, wel nog steeds vector.
            if (ann.flattened) {
              try {
                await tekenKnipselInPagina(page, gebouwd.ingebed.ref, gebouwd.plaatsing, opacity, ann.belowContent === true);
              } catch (err) {
                console.warn(`[saver] knipsel ${ann.id} vastleggen mislukt:`, err.message);
              }
              break;
            }

            annotDict = context.obj({
              Type: 'Annot',
              Subtype: 'Stamp',
              Rect: kRect,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.srcLabel || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('vectorSnippet'),
              OPS_SnippetKey: pdfTextString(String(ann.snippetKey)),
              OPS_SrcBox: [ann.srcBox.left, ann.srcBox.bottom, ann.srcBox.right, ann.srcBox.top],
              OPS_SrcLabel: pdfTextString(ann.srcLabel || ''),
              // Een tekening die als onderlegger geplaatst is, komt bij het
              // vastzetten onder de bestaande inhoud; dat blijft zo na heropenen.
              ...(ann.belowContent === true ? { OPS_BelowContent: true } : {}),
            });
            attachVectorAP(context, annotDict, gebouwd, kRect);
            break;
          }

          case 'count': {
            // Count markers are point annotations in the app. A Square with a
            // visible appearance keeps them readable in ordinary PDF viewers;
            // private metadata restores the editable count on reopen.
            const x = convertX(ann.x);
            const y = convertY(ann.y);
            // A count symbol saves as the recorded vector drawing of the
            // canvas marker (saver/count-symbol-ap.js); otherwise the dot.
            const symbolAP = buildCountSymbolAP(annRaw, puntNaarPdf);
            const rect = symbolAP ? symbolAP.rect : [x - 11, y - 11, x + 11, y + 11];
            const number = Number.isFinite(Number(ann.number)) ? Number(ann.number) : 0;
            const label = String(number);
            annotDict = context.obj({
              Type: 'Annot', Subtype: 'Square', Rect: rect,
              C: colorArr, CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('count'),
              OPS_CountCategory: pdfTextString(storedCountCategoryId(ann)),
              OPS_CountNumber: number,
              OPS_MarkerStyle: pdfTextString(ann.markerStyle || 'dot'),
              ...(ann.symbolId ? { OPS_SymbolId: pdfTextString(ann.symbolId) } : {}),
              ...(symbolAP && symbolDefJson(ann.symbolId) ? { [SYMBOL_DEF_KEY]: PDFHexString.fromText(symbolDefJson(ann.symbolId)) } : {}),
              ...(ann.markerStyle === 'symbol' && Number.isFinite(Number(ann.symbolSize))
                ? { OPS_SymbolSize: countSymbolSize(ann) } : {}),
              ...(ann.markerStyle === 'symbol' && ann.showNumber === false ? { OPS_CountShowNumber: false } : {}),
            });
            if (symbolAP) {
              attachVectorAP(context, annotDict, symbolAP.built, rect);
              break;
            }
            const [red, green, blue] = colorArr;
            const k = 9 * 0.55228475;
            const labelX = x - label.length * 3.1;
            const content = [
              'q', `${red} ${green} ${blue} rg`, '1 1 1 RG', '1.5 w',
              `${x + 9} ${y} m`,
              `${x + 9} ${y + k} ${x + k} ${y + 9} ${x} ${y + 9} c`,
              `${x - k} ${y + 9} ${x - 9} ${y + k} ${x - 9} ${y} c`,
              `${x - 9} ${y - k} ${x - k} ${y - 9} ${x} ${y - 9} c`,
              `${x + k} ${y - 9} ${x + 9} ${y - k} ${x + 9} ${y} c`,
              'B',
              'BT', '/Helv 11 Tf', '1 1 1 rg', `${labelX} ${y - 3.5} Td`,
              `(${label}) Tj`, 'ET', 'Q',
            ].join('\n');
            attachVectorAP(context, annotDict, { content, needsFont: true }, rect);
            break;
          }

          case 'circle': {
            // Circle annotation (ellipse)
            let ccx1 = convertX(ann.x);
            let ccy1 = convertY(ann.y + ann.height);
            let ccx2 = convertX(ann.x + ann.width);
            let ccy2 = convertY(ann.y);

            // Expand Rect to axis-aligned bounding box of rotated ellipse
            if (ann.rotation) {
              const rad = ann.rotation * Math.PI / 180;
              const cos = Math.abs(Math.cos(rad));
              const sin = Math.abs(Math.sin(rad));
              const pw = Math.abs(ccx2 - ccx1);
              const ph = Math.abs(ccy2 - ccy1);
              const newW = pw * cos + ph * sin;
              const newH = pw * sin + ph * cos;
              const cmx = (ccx1 + ccx2) / 2;
              const cmy = (ccy1 + ccy2) / 2;
              ccx1 = cmx - newW / 2;
              ccx2 = cmx + newW / 2;
              ccy1 = cmy - newH / 2;
              ccy2 = cmy + newH / 2;
            }

            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const annDictObj = {
              Type: 'Annot',
              Subtype: 'Circle',
              Rect: [ccx1, ccy1, ccx2, ccy2],
              // Onzichtbaar vlak (#435): zie de rechthoek hierboven.
              ...(onzichtbaarVlak(ann) ? {} : { C: strokeColorArr }),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };
            if (ann.pdfCircleSubtypePresent) {
              // A /Circle read with an OPS_Subtype keeps that key present, even
              // when its value was empty or malformed (normalized to empty text).
              annDictObj.OPS_Subtype = pdfTextString(ann.pdfCircleSubtype || '');
            }

            annDictObj.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            if (hasFill(ann.fillColor)) {
              annDictObj.IC = hexToColorArray(ann.fillColor);
            }

            if (ann.rotation) annDictObj.OPS_Rotation = ann.rotation;
            // Kruis (rond gat / sparing): zelfde privésleutel als bij de
            // rechthoek; de AP-stream tekent het kruis voor andere lezers.
            if (ann.cross) annDictObj.OPS_Cross = true;

            annotDict = context.obj(annDictObj);
            break;
          }

          case 'line':
          case 'arrow': {
            // Line annotation (arrows use LE entries)
            const x1 = convertX(ann.startX);
            const y1 = convertY(ann.startY);
            const x2 = convertX(ann.endX);
            const y2 = convertY(ann.endY);

            // Same defaults as the screen (rendering.js 'arrow'): an open end
            // head, no start head, size 8. /LE, /OPS_HeadSize and the
            // appearance all use these, so a reopened arrow stays the same.
            const isArrow = ann.type === 'arrow';
            const headSize = ann.headSize || 8;
            const startHead = isArrow ? (ann.startHead || 'none') : null;
            const endHead = isArrow ? (ann.endHead || 'open') : null;
            const [rectX1, rectY1, rectX2, rectY2] = lijnOmhullende({
              x1, y1, x2, y2, lineWidth: apLijndikte(borderWidth, { isPijl: isArrow, heeftVulling: hasFill(ann.fillColor) }), headSize,
              heeftKoppen: (startHead && startHead !== 'none') || (endHead && endHead !== 'none'),
            });

            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const lineDict = {
              Type: 'Annot',
              Subtype: 'Line',
              Rect: [rectX1, rectY1, rectX2, rectY2],
              L: [x1, y1, x2, y2],
              C: strokeColorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            // Border style
            lineDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            // Arrow line endings (LE)
            if (ann.type === 'arrow') {
              lineDict.LE = [PDFName.of(kopNaarLE(startHead)), PDFName.of(kopNaarLE(endHead))];
              lineDict.OPS_HeadSize = headSize;
              // Een kop die /LE niet exact kent (stealth), gaat apart mee.
              const koppen = koppenSleutel(startHead, endHead);
              if (koppen) lineDict.OPS_LineHeads = PDFString.of(koppen);

              // Interior color for closed arrowheads
              if (hasFill(ann.fillColor)) {
                lineDict.IC = hexToColorArray(ann.fillColor);
              }
              // Holle punten (gesloten /LE zonder /IC uit een ander programma).
              Object.assign(lineDict, kopVullingSleutels(ann));
            }

            annotDict = context.obj(lineDict);
            // Eigen lijnstijl (line-styles.js): lijnen, tekst en symbolen in de appearance.
            if (!isArrow && schrijfLijnstijlAppearance(context, annotDict, ann,
              [{ x: ann.startX, y: ann.startY }, { x: ann.endX, y: ann.endY }],
              { X: convertX, Y: convertY, pageRot, strokeColorHex: ann.strokeColor || ann.color, rect: lineDict.Rect })) break;
            // Other viewers do not draw a /Line from /L and /LE themselves.
            attachVectorAP(context, annotDict, buildLineAP({
              startX: ann.startX, startY: ann.startY, endX: ann.endX, endY: ann.endY,
              X: convertX, Y: convertY, strokeColorHex: ann.strokeColor || ann.color,
              fillColorHex: isArrow ? (ann.fillColor || ann.strokeColor || ann.color) : null,
              lineWidth: apLijndikte(borderWidth, { isPijl: isArrow, heeftVulling: hasFill(ann.fillColor) }), borderStyle: ann.borderStyle,
              startHead, endHead, headSize, headFill: ann.headFill,
            }), lineDict.Rect);
            break;
          }

          case 'draw': {
            // Ink annotation (freehand drawing)
            if (!ann.path || ann.path.length < 2) continue;

            const inkList = [];
            for (const pt of ann.path) {
              inkList.push(convertX(pt.x));
              inkList.push(convertY(pt.y));
            }

            // Calculate bounding rect
            let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
            for (let i = 0; i < inkList.length; i += 2) {
              minX = Math.min(minX, inkList[i]);
              maxX = Math.max(maxX, inkList[i]);
              minY = Math.min(minY, inkList[i + 1]);
              maxY = Math.max(maxY, inkList[i + 1]);
            }

            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const inkDict = {
              Type: 'Annot',
              Subtype: 'Ink',
              Rect: [minX - borderWidth, minY - borderWidth, maxX + borderWidth, maxY + borderWidth],
              InkList: [inkList],
              C: strokeColorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            inkDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            annotDict = context.obj(inkDict);
            break;
          }

          case 'arc': {
            // Approximate arc with polyline segments for PDF compatibility
            const arcSteps = 36;
            let arcSA = ann.startAngle, arcEA = ann.endAngle;
            if (arcEA < arcSA) arcEA += 2 * Math.PI;
            const arcVertices = [];
            const arcAppPts = [];
            for (let i = 0; i <= arcSteps; i++) {
              const angle = arcSA + (arcEA - arcSA) * i / arcSteps;
              const ax = ann.centerX + ann.radius * Math.cos(angle);
              const ay = ann.centerY + ann.radius * Math.sin(angle);
              arcAppPts.push({ x: ax, y: ay });
              arcVertices.push(convertX(ax), convertY(ay));
            }

            const arcStrokeColor = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const arcDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: polylijnOmhullende(arcAppPts.map((p) => [convertX(p.x), convertY(p.y)]), apLijndikte(borderWidth, { heeftVulling: false })),
              Vertices: arcVertices,
              C: arcStrokeColor,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('arc'),
              OPS_CenterX: ann.centerX,
              OPS_CenterY: ann.centerY,
              OPS_Radius: ann.radius,
              OPS_StartAngle: ann.startAngle,
              OPS_EndAngle: ann.endAngle
            };

            arcDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            annotDict = context.obj(arcDict);
            if (schrijfLijnstijlAppearance(context, annotDict, ann, arcAppPts,
              { X: convertX, Y: convertY, pageRot, strokeColorHex: ann.strokeColor || ann.color, rect: arcDict.Rect })) break;
            // Other viewers do not draw a /PolyLine from /Vertices themselves.
            attachVectorAP(context, annotDict, buildPolylineAP({
              points: arcAppPts, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || ann.color, lineWidth: apLijndikte(borderWidth, { heeftVulling: false }), borderStyle: ann.borderStyle,
            }), arcDict.Rect);
            break;
          }

          case 'spline': {
            if (!ann.controlPoints || ann.controlPoints.length < 3) continue;

            const samples = catmullRomSpline(ann.controlPoints, 16);

            const splineVertices = [];
            for (const sample of samples) splineVertices.push(convertX(sample.x), convertY(sample.y));

            const spStrokeColor = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            // Serialize control points as flat array for OPS_Points
            const opsPointsArr = [];
            for (const cp of ann.controlPoints) {
              opsPointsArr.push(convertX(cp.x), convertY(cp.y));
            }

            const splineDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: polylijnOmhullende(splineVertices, apLijndikte(borderWidth, { heeftVulling: false })),
              Vertices: splineVertices,
              C: spStrokeColor,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('spline'),
              OPS_Points: context.obj(opsPointsArr),
            };

            splineDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            annotDict = context.obj(splineDict);
            if (schrijfLijnstijlAppearance(context, annotDict, ann, samples,
              { X: convertX, Y: convertY, pageRot, strokeColorHex: ann.strokeColor || ann.color, rect: splineDict.Rect })) break;
            attachVectorAP(context, annotDict, buildPolylineAP({
              points: samples, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || ann.color, lineWidth: apLijndikte(borderWidth, { heeftVulling: false }), borderStyle: ann.borderStyle,
            }), splineDict.Rect);
            break;
          }

          case 'splineArrow': {
            // Curved (spline) arrow — issue #267. Persisted as a PolyLine whose
            // /Vertices trace the smooth curve (so third-party viewers show the
            // bend, not a straight chord) with /LE line-endings for the
            // arrowhead. The clicked control points are stored in /OPS_Points so
            // OPDS reloads it as an editable spline arrow, and an explicit /AP
            // draws the curve + arrowhead for pixel-faithful rendering.
            if (!ann.points || ann.points.length < 2) continue;

            const saSamples = catmullRomSpline(ann.points, 16);
            const saVertices = [];
            let saMinX = Infinity, saMinY = Infinity, saMaxX = -Infinity, saMaxY = -Infinity;
            for (const s of saSamples) {
              const px = convertX(s.x);
              const py = convertY(s.y);
              saVertices.push(px, py);
              saMinX = Math.min(saMinX, px); saMaxX = Math.max(saMaxX, px);
              saMinY = Math.min(saMinY, py); saMaxY = Math.max(saMaxY, py);
            }

            const saStrokeColor = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;
            const saHeadSize = ann.headSize || 8;
            const saPad = Math.max(borderWidth, saHeadSize) + 2;

            const saMapHead = kopNaarLE;

            // OPS_Points = clicked control points (app curve is rebuilt from these).
            const saOpsPoints = [];
            for (const cp of ann.points) saOpsPoints.push(convertX(cp.x), convertY(cp.y));

            const saRect = [saMinX - saPad, saMinY - saPad, saMaxX + saPad, saMaxY + saPad];
            const splineArrowDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: saRect,
              Vertices: saVertices,
              C: saStrokeColor,
              CA: opacity,
              LE: [PDFName.of(saMapHead(ann.startHead)), PDFName.of(saMapHead(ann.endHead || 'open'))],
              ...(koppenSleutel(ann.startHead, ann.endHead || 'open') ? { OPS_LineHeads: PDFString.of(koppenSleutel(ann.startHead, ann.endHead || 'open')) } : {}),
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('splineArrow'),
              OPS_Points: context.obj(saOpsPoints),
              OPS_HeadSize: saHeadSize,
            };
            if (hasFill(ann.fillColor)) splineArrowDict.IC = hexToColorArray(ann.fillColor);
            splineArrowDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            annotDict = context.obj(splineArrowDict);

            attachVectorAP(context, annotDict, buildSplineArrowAP({
              points: ann.points, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || ann.color || '#000000',
              fillColorHex: ann.fillColor,
              lineWidth: borderWidth, borderStyle: ann.borderStyle,
              startHead: ann.startHead || 'none', endHead: ann.endHead || 'open',
              headSize: saHeadSize,
            }), saRect);
            break;
          }

          case 'polyline': {
            // PolyLine annotation
            if (!ann.points || ann.points.length < 2) continue;

            const vertices = [];
            for (const pt of ann.points) vertices.push(convertX(pt.x), convertY(pt.y));

            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const polylineDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              // Met de verstekpunten van scherpe hoeken: de appearance wordt op de Rect geknipt.
              Rect: polylijnOmhullende(vertices, apLijndikte(borderWidth, { heeftVulling: false })),
              Vertices: vertices,
              C: strokeColorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            polylineDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            annotDict = context.obj(polylineDict);
            if (schrijfLijnstijlAppearance(context, annotDict, ann, ann.points,
              { X: convertX, Y: convertY, pageRot, strokeColorHex: ann.strokeColor || ann.color, rect: polylineDict.Rect })) break;
            attachVectorAP(context, annotDict, buildPolylineAP({
              points: ann.points, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || ann.color, lineWidth: apLijndikte(borderWidth, { heeftVulling: false }), borderStyle: ann.borderStyle,
            }), polylineDict.Rect);
            break;
          }

          case 'polygon':
          case 'cloud':
          case 'cloudPolyline': {
            // Polygon annotation
            let polyVertices = [];
            let polyMinX = Infinity, polyMinY = Infinity, polyMaxX = -Infinity, polyMaxY = -Infinity;

            // De grondvorm waar /Vertices uit komt: de eigen punten van de
            // vorm, anders de vorm die bij het vak hoort. De lader leidt het
            // vak weer af uit deze punten — zie saver/veelhoek-grondvorm.js.
            for (const pt of veelhoekGrondvorm(ann)) {
              const px = convertX(pt.x);
              const py = convertY(pt.y);
              polyVertices.push(px, py);
              polyMinX = Math.min(polyMinX, px); polyMaxX = Math.max(polyMaxX, px);
              polyMinY = Math.min(polyMinY, py); polyMaxY = Math.max(polyMaxY, py);
            }

            const polyStrokeColor = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;

            const polygonDict = {
              Type: 'Annot',
              Subtype: 'Polygon',
              Rect: [polyMinX - borderWidth, polyMinY - borderWidth, polyMaxX + borderWidth, polyMaxY + borderWidth],
              Vertices: polyVertices,
              C: polyStrokeColor,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            polygonDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);

            if (hasFill(ann.fillColor)) {
              polygonDict.IC = hexToColorArray(ann.fillColor);
            }

            // Save custom subtype to distinguish cloud/cloudPolyline from polygon
            if (ann.type === 'cloud') {
              polygonDict.OPS_Subtype = PDFString.of('cloud');
            } else if (ann.type === 'cloudPolyline') {
              polygonDict.OPS_Subtype = PDFString.of('cloudPolyline');
            }

            annotDict = context.obj(polygonDict);

            // Vector /AP voor GEWONE polygonen: viewers die zelf uit /Vertices
            // synthetiseren tekenen alleen de rand en laten /IC-vulling (en al
            // helemaal een transparante vulling) weg. Het origineel van
            // The.Map had een AP met gevuld vlak + ExtGState-alfa; zonder
            // her-generatie verdween dat vlak bij elke opslag. De vertices
            // staan in absolute PDF-coordinaten en draaien vanzelf met de
            // pagina mee — geen /Rotate-compensatie nodig, anders dan bij
            // tekst- en beeldinhoud.
            if (ann.type === 'polygon' && polyVertices.length >= 6) {
              const pgFill = hasFill(ann.fillColor);
              const pgStroke = borderWidth > 0 && hasStroke(ann.strokeColor);
              let pad = '';
              for (let vi = 0; vi < polyVertices.length; vi += 2) {
                pad += `${polyVertices[vi]} ${polyVertices[vi + 1]} ${vi === 0 ? 'm' : 'l'}\n`;
              }
              pad += 'h\n';
              const pgFillAlpha = (fillOpacity !== undefined && fillOpacity !== null) ? fillOpacity : 1;
              let pgContent = '';
              if (pgFill) {
                const [fr, fg, fb] = hexToRgb(ann.fillColor);
                // Vulling apart binnen q…Q zodat de vul-alfa de rand niet raakt.
                pgContent += `q\n${pgFillAlpha < 1 ? '/GSf gs\n' : ''}${fr} ${fg} ${fb} rg\n${pad}f\nQ\n`;
              }
              if (pgStroke) {
                const [psr, psg, psb] = hexToRgb(ann.strokeColor || ann.color || '#000000');
                const pgDash = ann.borderStyle === 'dashed' ? '[8 4] 0 d\n' : ann.borderStyle === 'dotted' ? '[2 2] 0 d\n' : '';
                pgContent += `q\n${borderWidth} w\n${pgDash}${psr} ${psg} ${psb} RG\n${pad}S\nQ\n`;
              }
              let pgNeedsFont = false;
              // An add-on may add to a polygon's appearance.
              const pgExtra = edition.pdf?.polygonAppearance?.(ann, { X: convertX, Y: convertY, pageRot, doc });
              if (pgExtra?.content) {
                pgContent += pgExtra.content;
                pgNeedsFont = !!pgExtra.needsFont;
                if (Array.isArray(pgExtra.rect)) {
                  const [ex1, ey1, ex2, ey2] = pgExtra.rect;
                  const [rx1, ry1, rx2, ry2] = polygonDict.Rect;
                  polygonDict.Rect = [Math.min(rx1, ex1), Math.min(ry1, ey1), Math.max(rx2, ex2), Math.max(ry2, ey2)];
                  annotDict.set(PDFName.of('Rect'), context.obj(polygonDict.Rect));
                }
              }
              if (pgContent) {
                attachVectorAP(context, annotDict, {
                  content: pgContent,
                  fillAlpha: pgFill ? pgFillAlpha : undefined,
                  needsFont: pgNeedsFont,
                }, polygonDict.Rect);
              }
            }

            // Vector /AP so the SCALLOPED cloud outline shows in other viewers.
            // Without it they synthesise a straight-edged polygon from /Vertices
            // and the cloud bumps are lost — issue #256.
            if (ann.type === 'cloud' || ann.type === 'cloudPolyline') {
              const canRect = ann.width != null && ann.height != null;
              const hasPts = Array.isArray(ann.points) && ann.points.length >= 3;
              const kind = (ann.type === 'cloud' && canRect && !hasPts) ? 'rect' : 'poly';
              const puff = (ann.cloudIntensity !== undefined && ann.cloudIntensity <= 1) ? 9 : 15;
              const outline = kind === 'rect'
                ? cloudRectOutlinePts(ann.x, ann.y, ann.width, ann.height, puff)
                : (hasPts ? cloudPolyOutlinePts(ann.points, true) : null);
              if (outline && outline.length >= 3) {
                const oxs = outline.map(p => convertX(p.x));
                const oys = outline.map(p => convertY(p.y));
                const cRect = [Math.min(...oxs) - 2, Math.min(...oys) - 2, Math.max(...oxs) + 2, Math.max(...oys) + 2];
                annotDict.set(PDFName.of('Rect'), context.obj(cRect));
                attachVectorAP(context, annotDict, buildCloudAP({
                  kind, x: ann.x, y: ann.y, w: ann.width, h: ann.height, points: ann.points, puff,
                  X: convertX, Y: convertY, fillColorHex: ann.fillColor,
                  strokeColorHex: ann.strokeColor || ann.color || '#000000',
                  lineWidth: borderWidth, borderStyle: ann.borderStyle,
                  heeftRand: !randSleutelZonderRand(ann),
                }), cRect);
              }
            }
            break;
          }

          case 'text':
          case 'textbox':
          case 'callout': {
            // FreeText annotation
            const ftW = ann.width || 150;
            const ftH = ann.height || 50;
            const ftRotation = ann.rotation || 0;

            // Compute Rect
            // Rotation is ONE continuous transform for every angle: /Rect is always
            // the rotation-expanded axis-aligned bounding box of the rotated box.
            // (Previously 90/180/270 were special-cased to the UNexpanded box, but
            // the loader always inverse-rotates /Rect as if it were the expanded
            // bbox — at exactly 90/270° that swaps W/H and squashed the box on
            // reopen. See #285.) The renderer uses the same expanded-bbox convention.
            let x1, y1, x2, y2;
            if (ftRotation !== 0) {
              const cxDoc = convertX(ann.x + ftW / 2);
              const cyDoc = ann.y + ftH / 2;
              const rad = ftRotation * Math.PI / 180;
              const cosA = Math.abs(Math.cos(rad));
              const sinA = Math.abs(Math.sin(rad));
              const rotHalfW = (ftW / 2) * cosA + (ftH / 2) * sinA;
              const rotHalfH = (ftW / 2) * sinA + (ftH / 2) * cosA;
              x1 = cxDoc - rotHalfW;
              y1 = convertY(cyDoc + rotHalfH);
              x2 = cxDoc + rotHalfW;
              y2 = convertY(cyDoc - rotHalfH);
            } else {
              x1 = convertX(ann.x);
              y1 = convertY(ann.y + ftH);
              x2 = convertX(ann.x + ftW);
              y2 = convertY(ann.y);
            }

            const fontSize = ann.fontSize || 14;
            const textColorArr = ann.textColor ? hexToColorArray(ann.textColor) : [0, 0, 0];

            // Map font family + bold/italic to PDF standard font name
            const pdfFontName = mapFontToPdfName(ann.fontFamily, ann.fontBold, ann.fontItalic);
            // the external editor reads the colour in /DA as the line (border, leader) colour
            // and the text colour from /DS; the text colour stays in /DS
            // below. Without a border the text colour, as before.
            const daKleur = (ann.strokeColor && hasStroke(ann.strokeColor) && (ann.lineWidth ?? 1) > 0)
              ? hexToColorArray(ann.strokeColor) : textColorArr;
            const da = `${daKleur[0]} ${daKleur[1]} ${daKleur[2]} rg /${pdfFontName} ${fontSize} Tf`;

            // FreeText color mapping (must match loader):
            //   C entry  = fill/background color (annot.color in pdf.js)
            //   IC entry = stroke/border color (extraColors.ic in loader)
            const ftStrokeColorArr = (ann.strokeColor && ann.strokeColor !== 'none' && ann.strokeColor !== 'transparent')
              ? hexToColorArray(ann.strokeColor) : [0, 0, 0];
            // 'transparent' = NO fill (same as 'none'/null). Without this guard
            // hexToColorArray('transparent') → black, so /C was written black
            // and the textbox came back as a black box on reopen.
            const ftFillColorArr = (ann.fillColor && ann.fillColor !== 'none' && ann.fillColor !== 'transparent')
              ? hexToColorArray(ann.fillColor) : null;

            // Build DS (Default Style) string for better interop with other viewers
            const textColorCss = ann.textColor || '#000000';
            // /DS is CSS and mixed-run /RC below is XHTML. Imported or
            // programmatic font names must not become CSS/XML syntax.
            const dsFontFamily = typeof ann.fontFamily === 'string' &&
              /^[\p{L}\p{N}][\p{L}\p{N} ,._-]{0,127}$/u.test(ann.fontFamily)
              ? ann.fontFamily : 'Arial';
            // In points: a CSS line-height without a unit is a multiple of the
            // font size, so the external editor drew 13.8 x 12pt between the lines.
            const dsLineHeight = ann.lineSpacing ? `line-height:${Math.round(fontSize * ann.lineSpacing * 100) / 100}pt;` : '';
            const dsFontWeight = ann.fontBold ? 'font-weight:bold;' : '';
            const dsFontStyle = ann.fontItalic ? 'font-style:italic;' : '';
            const dsTextDecoration = ann.fontUnderline ? 'text-decoration:underline;' : '';
            // Een eigen binnenmarge (uit /DS van een ander programma) gaat
            // mee terug; zonder die opgave is de marge de randdikte.
            const dsMargin = ann.textPadding != null ? `margin:${dsMargeUitInzet(ann.textPadding, ann.lineWidth)}pt;` : '';
            // Uitlijning (ook uit the external editor: text-align / text-valign in /DS).
            const dsAlign = ann.textAlign === 'center' || ann.textAlign === 'right' ? `text-align:${ann.textAlign};` : '';
            const dsVAlign = ann.textVAlign === 'middle' || ann.textVAlign === 'bottom' ? `text-valign:${ann.textVAlign};` : '';
            const dsStr = `font-family:${dsFontFamily};font-size:${fontSize}pt;color:${textColorCss};${dsFontWeight}${dsFontStyle}${dsTextDecoration}${dsLineHeight}${dsMargin}${dsAlign}${dsVAlign}`;

            const annDictObj = {
              Type: 'Annot',
              Subtype: 'FreeText',
              Rect: [x1, y1, x2, y2],
              Contents: pdfTextString(ann.text || ''),
              DA: PDFString.of(da),
              DS: pdfTextString(dsStr),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            // Fill/background color in C (omit when transparent so loader reads no /C → fillColor=null)
            if (ftFillColorArr) {
              annDictObj.C = ftFillColorArr;
            }

            // Inline opmaak (deels vet/cursief): standaardconform als /RC
            // (rich content, XHTML) zodat andere lezers en wijzelf de runs
            // terugkrijgen; de AP hieronder tekent ze met eigen fonts.
            if (hasMixedRuns(ann)) {
              const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
              const escAttr = (s) => esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
              const rcBody = textboxLineRuns(ann).map(line => '<p>' + (line.map(r => {
                let h = esc(r.text);
                if (r.italic) h = `<i>${h}</i>`;
                if (r.bold) h = `<b>${h}</b>`;
                return h;
              }).join('') || '&#160;') + '</p>').join('');
              annDictObj.RC = pdfTextString(
                `<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml" xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/" xfa:APIVersion="OcuDraw" xfa:spec="2.0.2" style="${escAttr(`font:${fontSize}pt ${dsFontFamily};color:${textColorCss}`)}">${rcBody}</body>`,
              );
            }

            // Border style
            const ftBorderWidth = ann.lineWidth !== undefined ? ann.lineWidth : 1;
            annDictObj.BS = buildBorderStyle(context, ftBorderWidth, ann.borderStyle);

            // Stroke/border color in IC
            annDictObj.IC = ftStrokeColorArr;

            // Wolkrand-effect (/BE { /S /C /I intensiteit }) roundtrippen zodat
            // de ballon ook na opslaan+heropenen (en in externe viewers)
            // dezelfde wolkjes houdt.
            if (ann.borderEffect === 'cloudy') {
              annDictObj.BE = { S: 'C', I: ann.cloudIntensity !== undefined ? ann.cloudIntensity : 2 };
            }

            // Callout-specific data (set after context.obj for reliable PDF serialization)
            let calloutData = null;
            if (ann.type === 'callout' && ann.arrowX !== undefined) {
              const clArrowX = convertX(ann.arrowX);
              const clArrowY = convertY(ann.arrowY);
              const clKneeX = ann.kneeX !== undefined ? convertX(ann.kneeX) : clArrowX;
              const clKneeY = ann.kneeY !== undefined ? convertY(ann.kneeY) : clArrowY;
              const textConnectionX = ann.armOriginX !== undefined ? convertX(ann.armOriginX) : (ann.arrowX < (ann.x + ftW / 2) ? x1 : x2);
              const textConnectionY = ann.armOriginY !== undefined ? convertY(ann.armOriginY) : (y1 + y2) / 2;

              // Save original text box Rect before expanding
              const tbX1 = x1, tbY1 = y1, tbX2 = x2, tbY2 = y2;

              // Expand Rect to include all callout points (with padding for arrowhead)
              const clPad = 12;
              x1 = Math.min(x1, clArrowX - clPad, clKneeX, textConnectionX);
              y1 = Math.min(y1, clArrowY - clPad, clKneeY, textConnectionY);
              x2 = Math.max(x2, clArrowX + clPad, clKneeX, textConnectionX);
              y2 = Math.max(y2, clArrowY + clPad, clKneeY, textConnectionY);
              annDictObj.Rect = [x1, y1, x2, y2];

              calloutData = {
                cl: [clArrowX, clArrowY, clKneeX, clKneeY, textConnectionX, textConnectionY],
                rd: [tbX1 - x1, tbY1 - y1, x2 - tbX2, y2 - tbY2]
              };
            }

            // Rotation is baked into the appearance stream for EVERY angle (see
            // below), so we do NOT set the standard /Rotation key — that would make
            // spec-compliant viewers rotate the already-rotated AP a second time.
            // The exact angle round-trips via our private /OPS_Rotation key, which
            // is ALWAYS written (including 0) after annotDict is built: on pages
            // with /Rotate the AP content carries a page-compensation transform,
            // and without an explicit key the loader's matrix heuristic would
            // misread that compensation as annotation rotation.

            annotDict = context.obj(annDictObj);

            // Typemachine-tekst: /IT terug, anders breekt hij na heropenen
            // weer af (zie de lader en saver/typemachine.js).
            // ISO 32000 and the external editor spell it FreeTextTypeWriter; the external editor does not
            // know FreeTextTypewriter (the loader reads both).
            if (ann.type === 'textbox' && ann.noWrap) {
              annotDict.set(PDFName.of('IT'), PDFName.of('FreeTextTypeWriter'));
            }

            // Set callout entries explicitly using PDFName keys for reliable serialization
            if (calloutData) {
              annotDict.set(PDFName.of('CL'), context.obj(calloutData.cl));
              annotDict.set(PDFName.of('IT'), PDFName.of('FreeTextCallout'));
              annotDict.set(PDFName.of('LE'), PDFName.of('OpenArrow'));
              annotDict.set(PDFName.of('RD'), context.obj(calloutData.rd));
              // Round (curved) leader flag — private key so OPDS restores the
              // curved leader on reload. External viewers ignore it and fall back
              // to the straight /CL polyline.
              if (ann.leaderStyle === 'curved') {
                annotDict.set(PDFName.of('OPS_LeaderStyle'), PDFName.of('curved'));
              }
            }

            // Always generate AP stream so other viewers show correct colors
            {
              const isCallout = ann.type === 'callout' && ann.arrowX !== undefined;
              // Text box in absolute PDF coords
              const tbX1 = convertX(ann.x);
              const tbY1 = convertY(ann.y + ftH);
              const tbX2 = tbX1 + ftW;
              const tbY2 = tbY1 + ftH;

              let ftStreamContent = '';
              // Zonder rand (#431) blijft de aanhaallijn staan, in de kleur
              // waarin het scherm hem tekent.
              const [sr, sg, sb] = !hasStroke(ann.strokeColor) ? hexToRgb(colorWithoutStroke(ann))
                : ann.strokeColor ? hexToRgb(ann.strokeColor) : [0, 0, 0];

              // Draw callout leader line and arrowhead first (using absolute page coords)
              if (isCallout) {
                const clAX = convertX(ann.arrowX);
                const clAY = convertY(ann.arrowY);
                const clKX = ann.kneeX !== undefined ? convertX(ann.kneeX) : convertX(ann.arrowX);
                const clKY = ann.kneeY !== undefined ? convertY(ann.kneeY) : convertY(ann.arrowY);
                const clOX = ann.armOriginX !== undefined ? convertX(ann.armOriginX) : tbX1;
                const clOY = ann.armOriginY !== undefined ? convertY(ann.armOriginY) : (tbY1 + ftH / 2);

                const dashOp = ann.borderStyle === 'dashed' ? '[8 4] 0 d\n' : ann.borderStyle === 'dotted' ? '[2 2] 0 d\n' : '';
                ftStreamContent += `${sr} ${sg} ${sb} RG ${ftBorderWidth} w\n${dashOp}`;
                // Leader line. 'curved' = a smooth Catmull-Rom spline (as cubic
                // Bézier `c` operators) through [armOrigin, knee, tip] so the saved
                // appearance matches the on-screen round leader; otherwise two
                // straight segments. Points are already in PDF page coords, so the
                // affine Catmull-Rom→Bézier conversion yields the identical curve.
                const clCurved = ann.leaderStyle === 'curved';
                let aAngle;
                if (clCurved) {
                  const clPts = [
                    { x: clOX, y: clOY },
                    { x: clKX, y: clKY },
                    { x: clAX, y: clAY },
                  ];
                  const clSegs = catmullRomToBezier(clPts);
                  ftStreamContent += `${clOX} ${clOY} m `;
                  for (const s of clSegs) {
                    ftStreamContent += `${s.c1x} ${s.c1y} ${s.c2x} ${s.c2y} ${s.x1} ${s.y1} c `;
                  }
                  ftStreamContent += 'S\n';
                  aAngle = splineArrowEndTangent(clPts);
                } else {
                  // Leader line: armOrigin -> knee -> arrow tip
                  ftStreamContent += `${clOX} ${clOY} m ${clKX} ${clKY} l ${clAX} ${clAY} l S\n`;
                  aAngle = Math.atan2(clAY - clKY, clAX - clKX);
                }
                // Arrowhead at arrow tip (3-point open arrow: point1 -> tip -> point2)
                const aSize = 8;
                const ah1x = clAX - aSize * Math.cos(aAngle - Math.PI / 6);
                const ah1y = clAY - aSize * Math.sin(aAngle - Math.PI / 6);
                const ah2x = clAX - aSize * Math.cos(aAngle + Math.PI / 6);
                const ah2y = clAY - aSize * Math.sin(aAngle + Math.PI / 6);
                ftStreamContent += `${ah1x} ${ah1y} m ${clAX} ${clAY} l ${ah2x} ${ah2y} l S\n`;
              }

              // Draw text box fill + stroke (absolute coords)
              const ftDashOp = ann.borderStyle === 'dashed' ? '[8 4] 0 d\n' : ann.borderStyle === 'dotted' ? '[2 2] 0 d\n' : '';
              // A border is drawn ONLY when the textbox actually has one. Without
              // this the AP always stroked the rect — with `0 w` (hairline) and a
              // black fallback colour when strokeColor was 'none' — so other
              // viewers showed a spurious black box around every borderless label.
              const ftHasBorder = ftBorderWidth > 0 && ann.strokeColor && ann.strokeColor !== 'none' && ann.strokeColor !== 'transparent';
              const ftFill = hasFill(ann.fillColor);
              // Rect paint operator: B=fill+stroke, f=fill only, S=stroke only, n=neither.
              const ftRectOp = (ftFill && ftHasBorder) ? 'B' : ftFill ? 'f' : ftHasBorder ? 'S' : 'n';
              // The AP content lives in UNROTATED PDF page space, but the page
              // may carry /Rotate: viewers rotate the whole page — including
              // this appearance — for display. The content therefore needs the
              // page rotation compensated ON TOP of the annotation's own
              // visual rotation. Without this, text saved on a /Rotate 90/270
              // page reads sideways in every viewer after reopen.
              // Effective CCW angle in PDF space = pageRot - ftRotation (the
              // loader heuristic derives visual = -(angle - pageRot), which
              // round-trips back to ftRotation).
              const apRotation = (((ftRotation - pageRot) % 360) + 360) % 360;
              // Visual box dimensions: on 90/270-rotated pages the remapped
              // ftW/ftH are the PDF-space (swapped) dims; the drawn box and
              // the text layout must use the on-screen ones.
              const pageSwapsDims = pageRot === 90 || pageRot === 270;
              const visW = pageSwapsDims ? ftH : ftW;
              const visH = pageSwapsDims ? ftW : ftH;
              const emitFtBox = (bx, by) => {
                if (ftFill) {
                  const [fr, fg, fb] = hexToRgb(ann.fillColor);
                  ftStreamContent += `${fr} ${fg} ${fb} rg\n`;
                }
                if (ftHasBorder) {
                  ftStreamContent += `${ftBorderWidth} w\n${ftDashOp}${sr} ${sg} ${sb} RG\n`;
                }
                ftStreamContent += `${bx} ${by} ${visW} ${visH} re ${ftRectOp}\n`;
              };
              // Wrap in a transform whenever the content is rotated in PDF
              // space OR the page itself is rotated (then the visual box dims
              // differ from the PDF-space Rect even at effective angle 0,
              // e.g. visual rotation 90 on a /Rotate 90 page).
              const needsRotationInAP = apRotation !== 0 || pageRot !== 0;
              if (needsRotationInAP) {
                const rad = -apRotation * Math.PI / 180;
                // Round: right angles must serialise as exact 0/±1 — raw
                // Math.cos(±270°) yields 6.1e-17 and exponent notation is not
                // a valid number in PDF content streams.
                const cosR = Math.round(Math.cos(rad) * 1e6) / 1e6;
                const sinR = Math.round(Math.sin(rad) * 1e6) / 1e6;
                const bboxCX = tbX1 + ftW / 2;
                const bboxCY = tbY1 + ftH / 2;
                ftStreamContent += 'q\n';
                ftStreamContent += `1 0 0 1 ${bboxCX} ${bboxCY} cm\n`;
                ftStreamContent += `${cosR} ${sinR} ${-sinR} ${cosR} 0 0 cm\n`;
                ftStreamContent += `1 0 0 1 ${-visW / 2} ${-visH / 2} cm\n`;
                emitFtBox(0, 0);
                ftStreamContent += `0 0 ${visW} ${visH} re W n\n`;
              } else {
                emitFtBox(tbX1, tbY1);
                // Clip text to text box area
                ftStreamContent += `${tbX1} ${tbY1} ${ftW} ${ftH} re W n\n`;
              }

              // Render text — word-wrapped to the box width to match OPDS's own
              // on-screen layout (same font chain, wrap points, line height and
              // baseline), so other viewers break + place lines identically and
              // long labels no longer overflow the box.
              const ftUsedFonts = new Set();
              if (ann.text) {
                const ftFontSize = ann.fontSize || 14;
                const [tr, tg, tb] = ann.textColor ? hexToRgb(ann.textColor) : [0, 0, 0];
                const pdfFont = mapFontToPdfName(ann.fontFamily, ann.fontBold, ann.fontItalic);
                // Word-wrap against the on-screen (visual) box width — on
                // 90/270-rotated pages ann.width/height were remapped into
                // PDF space and would wrap against the wrong dimension.
                // Layout over de tekst die de WinAnsi-font echt toont.
                const apTekstvak = winAnsiTekstvak(ann);
                const layout = layoutTextboxForExport(
                  pageSwapsDims ? { ...apTekstvak, width: visW, height: visH } : apTekstvak);
                const pad = layout.padding;
                const lineHeight = layout.lineHeight;
                const align = ann.textAlign || 'left';
                // Frame: local 0,0 bottom-left when rotated, else absolute coords.
                const boxLeft = needsRotationInAP ? 0 : tbX1;
                const boxTop = needsRotationInAP ? visH : tbY2;
                let textY = boxTop - pad - layout.halfLeading - layout.ascent;
                textY -= verticaleTekstVerschuiving(ann.textVAlign, (needsRotationInAP ? visH : ftH) - pad * 2,
                  layout.lines.length * lineHeight);

                ftStreamContent += 'BT\n';
                ftStreamContent += `${ann.textColor ? `${tr} ${tg} ${tb}` : '0 0 0'} rg 0 Tc 0 Tw 100 Tz 0 Tr\n`;
                ftStreamContent += `/${pdfFont} ${ftFontSize} Tf\n`;
                let huidigFont = pdfFont;
                // Een typemachineregel staat met de breedte waarmee zijn vak is
                // gemaakt (saver/typemachine.js): in de vervangende font is hij
                // breder dan op het canvas en blijft hij zo toch binnen het vak.
                const typemachine = ann.type === 'textbox' && ann.noWrap;
                // Every line, also those below the box: the clip above hides
                // them, and the appearance keeps all the text, so that on
                // reopening it matches /Contents (loader/tekstvak-tekst.js) and
                // text that overflows the box is not cut to what fits.
                for (const ln of layout.lines) {
                  const lnW = typemachine ? typemachineRegelBreedte(ann, ln) : ln.width;
                  let textX = boxLeft + pad;
                  if (align === 'center') textX = boxLeft + pad + (layout.maxWidth - lnW) / 2;
                  else if (align === 'right') textX = boxLeft + visW - pad - lnW;
                  // Vak en regel zijn dan even breed op een rekenfout na; die
                  // mag geen getal als 1e-14 opleveren (geen geldig PDF-getal).
                  if (typemachine) textX = Math.round(textX * 1e6) / 1e6;
                  ftStreamContent += `${textX} ${textY} Td\n`;
                  // Per chunk zijn eigen font (vet/cursief); de pen loopt in
                  // PDF-tekstruimte vanzelf door na elke Tj.
                  const chunks = (ln.chunks && ln.chunks.length) ? ln.chunks : [{ text: ln.text, bold: !!ann.fontBold, italic: !!ann.fontItalic }];
                  for (const c of chunks) {
                    const f = mapFontToPdfName(ann.fontFamily, c.bold, c.italic);
                    ftUsedFonts.add(f);
                    if (f !== huidigFont) { ftStreamContent += `/${f} ${ftFontSize} Tf\n`; huidigFont = f; }
                    // WinAnsi-codes als octale escapes: pdf-lib zou van '€'
                    // anders de lage byte (0xAC, '¬') in de stream zetten.
                    const escaped = winAnsiLiteral(c.text);
                    ftStreamContent += `(${escaped}) Tj\n`;
                  }
                  ftStreamContent += `${-textX} ${-textY} Td\n`;
                  textY -= lineHeight;
                }
                ftStreamContent += 'ET\n';
              }

              if (needsRotationInAP) {
                ftStreamContent += 'Q\n';
              }

              // Font dicts for resources — één per gebruikte variant
              // (basisstijl plus eventuele vet/cursief-runs).
              const pdfFont = mapFontToPdfName(ann.fontFamily, ann.fontBold, ann.fontItalic);
              ftUsedFonts.add(pdfFont);
              const ftFontResources = {};
              for (const f of ftUsedFonts) {
                ftFontResources[f] = tekstvakFontDict(context, f);
              }

              // Use absolute BBox (same as Rect) with Matrix to translate origin
              const apStreamDict = {
                Type: 'XObject',
                Subtype: 'Form',
                BBox: [x1, y1, x2, y2],
                Matrix: [1, 0, 0, 1, -x1, -y1],
                Resources: context.obj({
                  Font: context.obj(ftFontResources)
                })
              };

              const ftApStream = context.stream(ftStreamContent, apStreamDict);
              const ftApRef = context.register(ftApStream);
              const ftApDict = context.obj({ N: ftApRef });
              annotDict.set(PDFName.of('AP'), ftApDict);

              // Store the exact VISUAL angle for our loader to recover.
              // ALWAYS written — including 0: on /Rotate'd pages the AP
              // content above carries a page-compensation transform, and
              // without an explicit key the loader's matrix heuristic would
              // misread that compensation as annotation rotation.
              annotDict.set(PDFName.of('OPS_Rotation'), context.obj(ftRotation));
            }

            break;
          }

          case 'comment': {
            // Text annotation (sticky note)
            const x = convertX(ann.x);
            const y = convertY(ann.y);
            // File Attachment markup (capture.js): /FileAttachment with a push pin.
            annotDict = buildFileAttachmentDict(context, ann,
              [x, y - (ann.height || 24), x + (ann.width || 24), y],
              { rgb: hexToColorArray(ann.color || '#2563EB'), opacity, author: ann.author,
                flags: computeAnnotFlags(ann), contents: ann.text || ann.comment || undefined });
            if (annotDict) break;

            // Issue pin (annotations/issue-pin.js): a /Text note with the
            // record in /OPS_IssueV1, a readable /Contents and a numbered pin
            // as its appearance (the remapped box: visual on rotated pages).
            if (isIssuePin(ann)) {
              const pin = issuePinAppearance(ann.issue, pageRot === 90 || pageRot === 270 ? (ann.height || ISSUE_PIN_SIZE) : (ann.width || ISSUE_PIN_SIZE),
                (text, size) => issuePinFont().widthOfTextAtSize(text, size), Array.isArray(ann.capturePhotos) ? ann.capturePhotos.length : 0);
              const boxW = ann.width || pin.width;
              const boxH = ann.height || pin.height;
              const { prefix: pinPrefix } = pageCompensationForAp(boxW, boxH, pageRot);
              const pinFont = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' });
              const pinAp = context.register(context.stream(`${pinPrefix}${pin.content}`, {
                Type: 'XObject', Subtype: 'Form', BBox: [0, 0, boxW, boxH],
                Resources: context.obj({ Font: context.obj({ F1: pinFont }) }),
              }));
              annotDict = context.obj({
                Type: 'Annot',
                Subtype: 'Text',
                Rect: [convertX(ann.x), convertY(ann.y + boxH), convertX(ann.x + boxW), convertY(ann.y)],
                Contents: pdfTextString(issueContents(ann.issue)),
                C: hexToColorArray(ann.issue.look === 'photo' ? PHOTO_PIN_COLOR : issueStatusColor(ann.issue.status)),
                CA: opacity,
                T: pdfTextString(ann.author || 'User'),
                M: PDFString.of(new Date().toISOString()),
                Name: 'Comment',
                Open: false,
                F: computeAnnotFlags(ann),
                AP: context.obj({ N: pinAp }),
              });
              annotDict.set(PDFName.of(ISSUE_KEY), PDFHexString.fromText(issueJson(ann.issue)));
              break;
            }

            // Map internal icon name to PDF /Name value
            const iconNameMap = {
              comment: 'Comment', note: 'Note', help: 'Help',
              insert: 'Insert', key: 'Key', newparagraph: 'NewParagraph',
              paragraph: 'Paragraph', check: 'Check', circle: 'Circle',
              cross: 'Cross', star: 'Star', flag: 'Flag'
            };
            const pdfIconName = iconNameMap[(ann.icon || 'comment').toLowerCase()] || 'Comment';

            annotDict = context.obj({
              Type: 'Annot',
              Subtype: 'Text',
              Rect: [x, y - 24, x + 24, y],
              Contents: pdfTextString(ann.text || ann.comment || ''),
              C: hexToColorArray(ann.color || '#FFFF00'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              M: PDFString.of(new Date().toISOString()),
              Name: pdfIconName,
              Open: ann.popupOpen || false,
              F: computeAnnotFlags(ann)
            });
            break;
          }

          case 'stamp': {
            // Stamp annotation — with or without embedded image
            const x1 = convertX(ann.x);
            const y1 = convertY(ann.y + ann.height);
            const x2 = convertX(ann.x + ann.width);
            const y2 = convertY(ann.y);

            // Dynamic stamp (docs/reference/editor/markup-tools.md): vector appearance from its design.
            const stampDesign = cleanStampDesign(ann.stampDesign);
            const stampRect = stampDesign ? stampDesignRect(ann, convertX, convertY) : [x1, y1, x2, y2];

            const stampDictObj = stampAnnotObject(ann, { rect: stampRect, colorArr, opacity });
            // The shared writer below keeps the model's /NM and resolves copied
            // names. The batch helper's fresh name would replace it on every save.
            delete stampDictObj.NM;

            annotDict = context.obj(stampDictObj);

            if (stampDesign) {
              annotDict.set(PDFName.of('C'), context.obj(hexToColorArray(stampDesign.color)));
              await writeStampDesignAppearance(pdfDocLib, annotDict, ann, stampDesign, { rect: stampRect, pageRot });
              break;
            }

            // Generate AP stream for text-only stamps
            if (!ann.imageData && ann.stampText) {
              const w = ann.width;
              const h = ann.height;
              // Op /Rotate-pagina's tekent de stempel in visuele afmetingen
              // binnen een compensatie-transform; bij /Rotate 0 is dit een
              // no-op (lege prefix, visW/visH == w/h).
              const { prefix: stPrefix, visW, visH } = pageCompensationForAp(w, h, pageRot);
              const [sr, sg, sb] = hexToRgb(ann.stampColor || ann.color || '#ef4444');
              const fontSize = Math.min(visH * 0.45, 22);
              // Breedte en string over dezelfde (WinAnsi-)tekst.
              const stampTekst = toWinAnsiText(ann.stampText);
              const textW = stampTekst.length * fontSize * 0.58;
              const textX = (visW - textW) / 2;
              const textY = (visH - fontSize) / 2.4;
              const escaped = winAnsiLiteral(stampTekst);
              const k = 0.5522847498;
              const r = Math.min(visW, visH) * 0.15;
              const rrect = (rx, ry, rw, rh, cr) => {
                const kr = cr * k;
                return `${rx+cr} ${ry} m ${rx+rw-cr} ${ry} l ${rx+rw-cr+kr} ${ry} ${rx+rw} ${ry+cr-kr} ${rx+rw} ${ry+cr} c ` +
                  `${rx+rw} ${ry+rh-cr} l ${rx+rw} ${ry+rh-cr+kr} ${rx+rw-cr+kr} ${ry+rh} ${rx+rw-cr} ${ry+rh} c ` +
                  `${rx+cr} ${ry+rh} l ${rx+cr-kr} ${ry+rh} ${rx} ${ry+rh-cr+kr} ${rx} ${ry+rh-cr} c ` +
                  `${rx} ${ry+cr} l ${rx} ${ry+cr-kr} ${rx+cr-kr} ${ry} ${rx+cr} ${ry} c h\n`;
              };
              let s = `q\n${stPrefix}2 w ${sr} ${sg} ${sb} RG\n${rrect(0, 0, visW, visH, r)}S\n`;
              s += `BT\n/F1 ${fontSize} Tf\n${sr} ${sg} ${sb} rg\n${textX} ${textY} Td\n(${escaped}) Tj\nET\nQ\n`;
              const fontDict = context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica-Bold', Encoding: 'WinAnsiEncoding' });
              const apStream = context.stream(s, {
                Type: 'XObject', Subtype: 'Form', BBox: [0, 0, w, h],
                Resources: context.obj({ Font: context.obj({ F1: fontDict }) })
              });
              const apStreamRef = context.register(apStream);
              annotDict.set(PDFName.of('AP'), context.obj({ N: apStreamRef }));
              // De tekst zelf, zodat de stempel als tekststempel terugkomt
              // (loader/stempel-tekst.js) en niet als uitsnede van de weergave.
              // Hex: een losse ')' in een letterlijke string breekt het bestand.
              annotDict.set(PDFName.of('OPS_StampText'), PDFHexString.fromText(ann.stampText));
              // /C is de kleur die de appearance tekent; de loader leest hem terug.
              annotDict.set(PDFName.of('C'), context.obj(hexToColorArray(ann.stampColor || ann.color || '#ef4444')));
            }

            // Embed image data if present (e.g. north arrow, custom stamps)
            if (ann.imageData) {
              try {
                const { bytes, isJpeg } = await imageBytesFromDataUrl(ann.imageData);
                const embeddedImage = isJpeg
                  ? await pdfDocLib.embedJpg(bytes)
                  : await pdfDocLib.embedPng(bytes);

                const imageRef = embeddedImage.ref;
                const w = ann.width;
                const h = ann.height;
                // Compensatie alleen voor bitmaps in SCHERMruimte (in de app
                // geplaatst of via de render-fallback geëxtraheerd). Rauwe
                // XObject-pixels (apImageSpace 'pdf') staan al in ongedraaide
                // PDF-ruimte en moeten zonder compensatie terug, anders
                // draait de inhoud dubbel.
                const { prefix: imgPrefix, visW, visH } = ann.apImageSpace === 'pdf'
                  ? { prefix: '', visW: w, visH: h }
                  : pageCompensationForAp(w, h, pageRot);
                const alpha = ann.opacity !== undefined ? ann.opacity : 1;
                let apContent;
                const resources = { XObject: context.obj({ Img: imageRef }) };

                if (alpha < 1) {
                  const gsDict = context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha });
                  const gsRef = context.register(gsDict);
                  resources.ExtGState = context.obj({ GS0: gsRef });
                  apContent = `q\n/GS0 gs\n${imgPrefix}${visW} 0 0 ${visH} 0 0 cm\n/Img Do\nQ\n`;
                } else {
                  apContent = `q\n${imgPrefix}${visW} 0 0 ${visH} 0 0 cm\n/Img Do\nQ\n`;
                }

                const apStream = context.stream(
                  apContent,
                  {
                    Type: 'XObject',
                    Subtype: 'Form',
                    BBox: [0, 0, w, h],
                    Resources: context.obj(resources)
                  }
                );
                const apStreamRef = context.register(apStream);
                const apDict = context.obj({ N: apStreamRef });
                annotDict.set(PDFName.of('AP'), apDict);
              } catch (imgErr) {
                console.warn('Failed to embed stamp image:', imgErr);
                // Zichtbaar melden: een stil verdwenen afbeelding valt pas op
                // als een ontvanger het bestand opent (#352).
                updateStatusMessage(i18next.t('saveImageEmbedFailed'));
              }
            }
            break;
          }

          case 'image':
          case 'signature': {
            // Save image/signature as Stamp annotation with embedded image AP stream
            const x1 = convertX(ann.x);
            const y1 = convertY(ann.y + ann.height);
            const x2 = convertX(ann.x + ann.width);
            const y2 = convertY(ann.y);
            const w = ann.width;
            const h = ann.height;

            const imgDictObj = {
              Type: 'Annot',
              Subtype: 'Stamp',
              Rect: [x1, y1, x2, y2],
              Name: ann.type === 'signature' ? 'Signature' : asciiPdfName(ann.stampName, 'Image'),
              Contents: pdfTextString(ann.type === 'signature' ? 'Signature' : (ann.stampText || ann.subject || '')),
              C: colorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann)
            };

            if (ann.rotation) imgDictObj.OPS_Rotation = ann.rotation;
            // Linked image: store the source path so the app refreshes the
            // bitmap from disk on reopen (the embed below stays as a
            // self-contained fallback for other viewers). Hex string: literal
            // PDFString would corrupt Windows backslashes (\r, \n... are escapes).
            if (ann.linkedPath) imgDictObj.OPS_LinkedPath = PDFHexString.fromText(ann.linkedPath);
            // Colour tint (compare-overlays): private key so the app restores
            // the editable tint on reopen; the AP stream below additionally
            // bakes a Multiply fill so other viewers show the tint too.
            const imgTint = (ann.tintColor && ann.tintColor !== 'none') ? ann.tintColor : null;
            if (imgTint) imgDictObj.OPS_TintColor = pdfTextString(imgTint);

            // Non-destructive crop (issue #212): fractions 0-1 trimmed per
            // side. Round-trip via OPS_Crop* keys; the AP below draws the
            // FULL image shifted/scaled behind a clip so other viewers show
            // the cropped result while the embedded bitmap stays complete.
            const cropL = Math.max(0, Math.min(0.95, ann.cropLeft || 0));
            const cropT = Math.max(0, Math.min(0.95, ann.cropTop || 0));
            const cropR = Math.max(0, Math.min(0.95, ann.cropRight || 0));
            const cropB = Math.max(0, Math.min(0.95, ann.cropBottom || 0));
            const hasCrop = ann.type === 'image' && (cropL || cropT || cropR || cropB) &&
              (cropL + cropR) < 1 && (cropT + cropB) < 1;
            if (hasCrop) {
              imgDictObj.OPS_CropLeft = cropL;
              imgDictObj.OPS_CropTop = cropT;
              imgDictObj.OPS_CropRight = cropR;
              imgDictObj.OPS_CropBottom = cropB;
            }

            // Word-style image adjustments (grayscale / brightness / contrast).
            // These have no direct PDF operator, so — like the editable tint —
            // the EMBEDDED bitmap stays pristine and the values round-trip via
            // private OPS_ keys; the app re-applies them at render time (canvas
            // filter). Baking into the bitmap would double-apply on reopen (the
            // loader re-reads the embedded bitmap into ann.imageData), so we
            // deliberately keep it unfiltered. Trade-off: third-party viewers
            // show the unadjusted image — acceptable for V1.
            if (ann.grayscale) imgDictObj.OPS_Grayscale = true;
            if (ann.brightness !== undefined && ann.brightness !== 1) imgDictObj.OPS_Brightness = ann.brightness;
            if (ann.contrast !== undefined && ann.contrast !== 1) imgDictObj.OPS_Contrast = ann.contrast;

            annotDict = context.obj(imgDictObj);

            // Embed the actual image data into the appearance stream
            if (ann.imageData) {
              try {
                const { bytes, isJpeg } = await imageBytesFromDataUrl(ann.imageData);
                const embeddedImage = isJpeg
                  ? await pdfDocLib.embedJpg(bytes)
                  : await pdfDocLib.embedPng(bytes);

                const imageRef = embeddedImage.ref;

                // Build AP stream content with opacity via ExtGState
                const alpha = ann.opacity !== undefined ? ann.opacity : 1;
                // Pagina-/Rotate-compensatie alleen voor schermruimte-bitmaps;
                // rauwe XObject-pixels (apImageSpace 'pdf') gaan ongedraaid
                // terug — zie het stempel-pad hierboven.
                const { prefix: imgPrefix, visW, visH } = ann.apImageSpace === 'pdf'
                  ? { prefix: '', visW: w, visH: h }
                  : pageCompensationForAp(w, h, pageRot);
                let apContent;
                const resources = { XObject: context.obj({ Img: imageRef }) };
                const extGStates = {};

                // Crop-aware image matrix: scale the full image up so the
                // visible source window maps exactly onto [0,visW]x[0,visH],
                // then clip to that rect. Image space: top row sits at v=1, so
                // cropTop trims from the v=1 side and cropBottom from v=0.
                let imgOps;
                if (hasCrop) {
                  const r4 = (n) => Number(n.toFixed(4));
                  const sw = visW / (1 - cropL - cropR);
                  const sh = visH / (1 - cropT - cropB);
                  const ox = -cropL * sw;
                  const oy = -cropB * sh;
                  imgOps = `0 0 ${r4(visW)} ${r4(visH)} re W n\n${r4(sw)} 0 0 ${r4(sh)} ${r4(ox)} ${r4(oy)} cm\n/Img Do`;
                } else {
                  imgOps = `${visW} 0 0 ${visH} 0 0 cm\n/Img Do`;
                }

                if (alpha < 1) {
                  const gsDict = context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha });
                  // Accumulator-patroon (GS0 hier, GS1 voor tint verderop);
                  // resources.ExtGState wordt na afloop uit `extGStates` gezet.
                  // Crop-bewuste `imgOps` i.p.v. de volledige-beeld-cm.
                  extGStates.GS0 = context.register(gsDict);
                  apContent = `q\n/GS0 gs\n${imgPrefix}${imgOps}\nQ\n`;
                } else {
                  apContent = `q\n${imgPrefix}${imgOps}\nQ\n`;
                }

                // Colour tint: Multiply-blend fill over the image, so other
                // viewers render the same tint while the embedded bitmap
                // itself stays unmodified (round-trips untinted).
                if (imgTint) {
                  const [tintR, tintG, tintB] = hexToRgb(imgTint);
                  const tintGs = context.obj({
                    Type: 'ExtGState', BM: PDFName.of('Multiply'), ca: alpha, CA: alpha,
                  });
                  extGStates.GS1 = context.register(tintGs);
                  apContent += `q\n/GS1 gs\n${imgPrefix}${tintR} ${tintG} ${tintB} rg\n0 0 ${visW} ${visH} re f\nQ\n`;
                }
                if (Object.keys(extGStates).length > 0) {
                  resources.ExtGState = context.obj(extGStates);
                }

                // Create Form XObject that draws the image scaled to annotation size
                const apStream = context.stream(
                  apContent,
                  {
                    Type: 'XObject',
                    Subtype: 'Form',
                    BBox: [0, 0, w, h],
                    Resources: context.obj(resources)
                  }
                );
                const apStreamRef = context.register(apStream);
                const apDict = context.obj({ N: apStreamRef });
                annotDict.set(PDFName.of('AP'), apDict);
              } catch (imgErr) {
                console.warn('Failed to embed image in annotation:', imgErr);
                // Zichtbaar melden: een stil verdwenen afbeelding/handtekening
                // valt pas op als een ontvanger het bestand opent (#352).
                updateStatusMessage(i18next.t('saveImageEmbedFailed'));
              }
            }
            break;
          }

          case 'photoCallout': {
            // A framed photo with a leader (annotations/photo-callout.js): a
            // /Stamp whose appearance draws the frame, a downscaled copy of
            // the first photo, the caption and the leader with its arrowhead,
            // so other readers show it as it looks here. /OPS_PhotoCalloutV1
            // keeps the box, anchor and look for the round trip; the full
            // photos are the embedded files in /OPS_Capture (below).
            const pb = calloutBounds(ann);
            const pcBox = calloutBox(ann);
            const pcAnchor = calloutAnchor(ann);
            const caption = calloutCaption(ann);
            annotDict = context.obj({
              Type: 'Annot',
              Subtype: 'Stamp',
              Rect: [convertX(pb.x), convertY(pb.y + pb.height), convertX(pb.x + pb.width), convertY(pb.y)],
              Name: 'PhotoCallout',
              Contents: pdfTextString(caption || ann.subject || 'Photo'),
              C: colorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              [PHOTO_CALLOUT_KEY]: pdfTextString(calloutRecord(ann,
                [convertX(pcBox.x), convertY(pcBox.y + pcBox.height), convertX(pcBox.x + pcBox.width), convertY(pcBox.y)],
                [convertX(pcAnchor.x), convertY(pcAnchor.y)])),
            });
            try {
              const resources = {
                Font: context.obj({ F1: context.obj({ Type: 'Font', Subtype: 'Type1', BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding' }) }),
              };
              let imgSize = null;
              const first = Array.isArray(ann.capturePhotos) ? ann.capturePhotos[0] : null;
              if (first?.dataUrl) {
                const shown = await calloutImageBytes(first.dataUrl, calloutLayout(ann, 0).image);
                const embedded = shown.isJpeg ? await pdfDocLib.embedJpg(shown.bytes) : await pdfDocLib.embedPng(shown.bytes);
                resources.XObject = context.obj({ Img: embedded.ref });
                imgSize = { width: shown.width || embedded.width, height: shown.height || embedded.height };
              }
              const font = IssuePinFontMetrics.for(IssuePinFonts.Helvetica);
              const body = photoCalloutAppearance(ann, pb, imgSize, (t, sz) => font.widthOfTextAtSize(t, sz));
              const { prefix, visW, visH } = pageCompensationForAp(pb.width, pb.height, pageRot);
              const fit = (visW !== pb.width || visH !== pb.height)
                ? `${visW / pb.width} 0 0 ${visH / pb.height} 0 0 cm\n` : '';
              const ap = context.stream(`q\n${prefix}${fit}${body}\nQ\n`, {
                Type: 'XObject', Subtype: 'Form', BBox: [0, 0, pb.width, pb.height], Resources: context.obj(resources),
              });
              annotDict.set(PDFName.of('AP'), context.obj({ N: context.register(ap) }));
            } catch (pcErr) {
              console.warn('Failed to draw the photo callout appearance:', pcErr);
              updateStatusMessage(i18next.t('saveImageEmbedFailed'));
            }
            break;
          }

          case 'hyperlink': {
            // PDF /Link with a /URI action or a /Dest (saver/hyperlink-dict.js).
            const rect = [convertX(ann.x), convertY(ann.y + ann.height), convertX(ann.x + ann.width), convertY(ann.y)];
            annotDict = buildHyperlinkDict(context, ann, rect, pages.map(p => p.ref), computeAnnotFlags(ann));
            break;
          }

          case 'viewport': {
            const vpx1 = convertX(ann.x);
            const vpy1 = convertY(ann.y + ann.height);
            const vpx2 = convertX(ann.x + ann.width);
            const vpy2 = convertY(ann.y);
            const vpDict = {
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [vpx1, vpy1, vpx2, vpy2],
              C: hexToColorArray(ann.color || '#0066cc'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.name || 'Viewport'),
              M: PDFString.of(new Date().toISOString()),
              OPS_Subtype: PDFString.of('viewport'),
              F: computeAnnotFlags(ann)
            };
            if (Number.isFinite(ann.pixelsPerUnit) && ann.pixelsPerUnit > 0) vpDict.OPS_PixelsPerUnit = ann.pixelsPerUnit;
            if (ann.unit) vpDict.OPS_Unit = pdfTextString(ann.unit);
            if (ann.scaleRatio) vpDict.OPS_ScaleRatio = pdfTextString(ann.scaleRatio);
            if (ann.lineWidth) vpDict.OPS_LineWidth = ann.lineWidth;
            annotDict = context.obj(vpDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, ann.lineWidth || 1.5, 'dashed'));
            break;
          }

          case 'scaleBar': {
            const sbx1 = convertX(ann.x);
            const sby1 = convertY(ann.y + ann.height);
            const sbx2 = convertX(ann.x + ann.width);
            const sby2 = convertY(ann.y);
            const sbDict = {
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [sbx1, sby1, sbx2, sby2],
              C: hexToColorArray(ann.color || '#000000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: PDFString.of('Scale Bar'),
              M: PDFString.of(new Date().toISOString()),
              OPS_Subtype: PDFString.of('scaleBar'),
              F: computeAnnotFlags(ann)
            };
            if (Number.isFinite(ann.pixelsPerUnit) && ann.pixelsPerUnit > 0) sbDict.OPS_PixelsPerUnit = ann.pixelsPerUnit;
            if (ann.unit) sbDict.OPS_Unit = pdfTextString(ann.unit);
            if (ann.divisions) sbDict.OPS_Divisions = ann.divisions;
            if (ann.totalUnits) sbDict.OPS_TotalUnits = ann.totalUnits;
            if (ann.lineWidth) sbDict.OPS_LineWidth = ann.lineWidth;
            if (ann.rotation) sbDict.OPS_Rotation = ann.rotation;
            annotDict = context.obj(sbDict);
            break;
          }

          case 'scheduleTable': {
            const stx1 = convertX(ann.x);
            const sty1 = convertY(ann.y + ann.height);
            const stx2 = convertX(ann.x + ann.width);
            const sty2 = convertY(ann.y);
            const stDict = {
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [stx1, sty1, stx2, sty2],
              C: [0, 0, 0],
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              // Its comment, so it reopens with it.
              Contents: ann.text ? pdfTextString(String(ann.text)) : PDFString.of('Schedule Table'),
              M: PDFString.of(new Date().toISOString()),
              OPS_Subtype: PDFString.of('scheduleTable'),
              F: computeAnnotFlags(ann)
            };
            if (ann.scheduleData) {
              stDict.OPS_ScheduleData = pdfTextString(JSON.stringify(ann.scheduleData));
            }
            if (ann.groupByMode) {
              stDict.OPS_GroupBy = pdfTextString(ann.groupByMode);
            }
            // The generic table (placed schedule, measurement legend): its
            // title, columns and rows, so it reopens with its content.
            if (Array.isArray(ann.columns) && Array.isArray(ann.rows)) {
              stDict.OPS_TableData = pdfTextString(JSON.stringify({
                title: ann.title || '', columns: ann.columns, rows: ann.rows,
                ...(ann.brand === 'oculith' ? { brand: 'oculith' } : {}),
                // What the table is generated from (a panel keeps it current).
                ...(ann.tableSource && typeof ann.tableSource === 'object' ? { source: ann.tableSource } : {}) }));
            }
            annotDict = context.obj(stDict);
            break;
          }

          case 'stavenreeks': {
            // ── Wapeningsstaven-reeks ──────────────────────────────────────
            // HARDE EIS: zichtbaar én als ÉÉN object verplaatsbaar in elke
            // andere PDF-editor. Daarom één /Stamp-annotatie met een eigen
            // /AP /N Form-XObject dat de HELE reeks tekent.
            //
            // Canonieke conventie (docs/reference/editor/drafting-and-signatures.md, ISO 32000-1 §12.5.5):
            //   /Rect   = AABB van het volledige element (incl. poten, punten
            //             én label)
            //   /BBox   = [0 0 w h]  (= /Rect-afmeting)
            //   /Matrix = identiteit
            //   geen top-level /Rotate
            // Zo is de getransformeerde appearance-box exact gelijk aan de
            // BBox en wordt matrix A uit stap (b) een zuivere translatie met
            // sx = sy = 1 — geen vervorming, en een editor die alleen /Rect
            // verschuift laat de tekening correct meeschuiven.
            //
            // De geometrie komt UITSLUITEND uit de gedeelde pure module, met
            // de deterministische breedte-schatter (geen canvas bij het
            // opslaan), zodat de PDF exact tekent wat de module beschrijft.
            // Schaal-bewuste puntstraal: dezelfde px-per-mm als het canvas,
            // zodat de PDF-appearance exact dezelfde staafdikte tekent.
            const srGeom = buildStavenreeks(ann, { pxPerMm: stavenreeksPxPerMm(ann) });
            const srA = srGeom.aabb;
            const srX1 = convertX(srA.x);
            const srY1 = convertY(srA.y + srA.height);
            const srX2 = convertX(srA.x + srA.width);
            const srY2 = convertY(srA.y);
            const srW = srX2 - srX1;
            const srH = srY2 - srY1;

            const srLocal = toLocalPrimitives(srGeom.primitives, srA, { flipY: true });
            const srStroke = ann.strokeColor || ann.color || '#000000';
            const srBuilt = buildStavenreeksAP({
              geom: srGeom, local: srLocal,
              strokeColorHex: srStroke,
              // Eigen waarde of geërfd uit het tekeningtype (drafting-rules).
              lineWidth: effectiveDraftingLineWidth(ann),
            });

            const srDict = {
              Type: 'Annot',
              Subtype: 'Stamp',
              Rect: [srX1, srY1, srX2, srY2],
              C: hexToColorArray(srStroke),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              // Leesbare tekst voor de annotatielijst van andere editors.
              // Hex-string zodat het ⌀-teken (U+2300) als Unicode overleeft.
              Contents: PDFHexString.fromText(labelText(ann.count, ann.diameter)),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              // Eigen parameters, zodat wij het parametrische object exact
              // kunnen herstellen. Ontbreken ze (andere editor heeft de
              // annotatie herschreven), dan valt de loader terug op de
              // appearance zonder te crashen.
              OPS_Subtype: PDFString.of('stavenreeks'),
              OPS_SRCount: srGeom.params.count,
              OPS_SRDiameter: srGeom.params.diameter,
              OPS_SRBarLengthMm: srGeom.params.barLengthMm,
              OPS_SRLegDir: pdfTextString(srGeom.params.legDir),
              OPS_SRLegLength: srGeom.params.legLength,
              OPS_SRLineTail: srGeom.params.lineTail,
              OPS_SRFontSize: srGeom.params.fontSize,
              OPS_SRLabelSide: pdfTextString(srGeom.params.labelSide),
              OPS_SRLineWidth: effectiveDraftingLineWidth(ann),
              // Reekslijn in PDF-coördinaten + de /Rect zoals WIJ hem schreven.
              // Bij heropenen vergelijken we OPS_SRRect met de actuele /Rect:
              // een verschil betekent dat een andere editor het object heeft
              // verplaatst, en die verschuiving passen we op de geometrie toe.
              OPS_SRGeom: context.obj([
                convertX(ann.startX), convertY(ann.startY),
                convertX(ann.endX), convertY(ann.endY),
              ]),
              OPS_SRRect: context.obj([srX1, srY1, srX2, srY2]),
            };

            annotDict = context.obj(srDict);

            if (srBuilt && srBuilt.content) {
              const srRes = {};
              if (srBuilt.needsFont) {
                srRes.Font = context.obj({
                  Helv: context.obj({
                    Type: 'Font', Subtype: 'Type1',
                    BaseFont: 'Helvetica', Encoding: 'WinAnsiEncoding',
                  }),
                });
              }
              const srAp = context.stream(srBuilt.content, {
                Type: 'XObject', Subtype: 'Form',
                BBox: [0, 0, srW, srH],
                Matrix: [1, 0, 0, 1, 0, 0],   // IDENTITEIT — bewust
                Resources: context.obj(srRes),
              });
              annotDict.set(PDFName.of('AP'), context.obj({ N: context.register(srAp) }));
            }
            break;
          }

          case 'betonbalk': {
            // ── Betonbalk (plattegrond) ────────────────────────────────────
            // Opslaan als /Polygon met /Vertices = de balkomtrek, zodat een
            // extern PDF-programma iets redelijks toont en het object als één
            // geheel verplaatsbaar is. De eigen appearance-stream tekent de
            // exacte lijnvoering (verstek-joins, eindkappen, hartlijn én de
            // inter-balk-trims van dit moment). Privésleutels herstellen het
            // object bij heropenen als bewerkbare betonbalk.
            //
            // Canonieke conventie (§12.5.5): BBox = /Rect-maat, Matrix zuivere
            // translatie (attachVectorAP), geen top-level rotatie — alle
            // geometrie zit in start/eind zelf.
            // Tagbreedte (centrering en AABB) over de tekst die de
            // WinAnsi-appearance toont; voor ASCII gelijk aan de schatter.
            const bbGeom = buildBetonbalk(ann, {
              ...betonbalkBuildOpts(ann, docAnnotations),
              measureText: (tekst, fs) => betonbalkApproxTextWidth(toWinAnsiText(tekst), fs),
            });
            if (!bbGeom) continue;

            const bbVertices = [];
            for (const pt of bbGeom.outline) {
              bbVertices.push(convertX(pt.x), convertY(pt.y));
            }
            // /Rect uit de VOLLEDIGE AABB (incl. tagvak en hartlijn): de
            // appearance-BBox clipt op /Rect, dus een tag boven de band zou
            // anders wegvallen in externe viewers.
            const bbA = bbGeom.aabb;
            const bbCorners = [
              [convertX(bbA.x), convertY(bbA.y)],
              [convertX(bbA.x + bbA.width), convertY(bbA.y + bbA.height)],
            ];
            const bbMinX = Math.min(bbCorners[0][0], bbCorners[1][0]);
            const bbMaxX = Math.max(bbCorners[0][0], bbCorners[1][0]);
            const bbMinY = Math.min(bbCorners[0][1], bbCorners[1][1]);
            const bbMaxY = Math.max(bbCorners[0][1], bbCorners[1][1]);
            const bbPad = borderWidth + 2;
            const bbRect = [bbMinX - bbPad, bbMinY - bbPad, bbMaxX + bbPad, bbMaxY + bbPad];
            const bbStroke = ann.strokeColor || ann.color || '#000000';

            // Lijnstuk (start→eind) in PDF-coördinaten.
            const bbGeomArr = [
              convertX(bbGeom.rawCenter[0].x), convertY(bbGeom.rawCenter[0].y),
              convertX(bbGeom.rawCenter[1].x), convertY(bbGeom.rawCenter[1].y),
            ];

            const bbDict = {
              Type: 'Annot',
              Subtype: 'Polygon',
              Rect: bbRect,
              Vertices: bbVertices,
              C: hexToColorArray(bbStroke),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              // Eigen parameters voor het herstellen als bewerkbare balk.
              // Ontbreken ze (extern PDF-programma heeft de annotatie
              // herschreven), dan laadt hij als gewone polygon — nooit crashen.
              OPS_Subtype: PDFString.of('betonbalk'),
              OPS_BreedteMm: bbGeom.params.breedteMm,
              OPS_HoogteMm: bbGeom.params.hoogteMm,
              OPS_Lijnstijl: pdfTextString(bbGeom.params.lijnstijl),
              OPS_BbLineWidth: effectiveDraftingLineWidth(ann),
              OPS_BbHartlijnTonen: bbGeom.params.toonHartlijn ? 1 : 0,
              OPS_BbTagTonen: bbGeom.params.tagTonen ? 1 : 0,
              OPS_BbTagTekst: pdfTextString(bbGeom.params.tagTekst),
              OPS_BbTagDx: bbGeom.params.tagOffsetX,
              OPS_BbTagDy: bbGeom.params.tagOffsetY,
              // Lijnstuk in PDF-coördinaten + de /Rect zoals WIJ hem
              // schreven: wijkt de actuele /Rect daarvan af, dan heeft een
              // ander programma het object verplaatst en past de loader die
              // verschuiving op start/eind toe (zelfde patroon als de
              // stavenreeks).
              OPS_BbGeom: context.obj(bbGeomArr),
              OPS_BbRect: context.obj(bbRect),
            };
            annotDict = context.obj(bbDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, 'solid'));

            attachVectorAP(context, annotDict, buildBetonbalkAP({
              geom: bbGeom, X: convertX, Y: convertY,
              strokeColorHex: bbStroke,
              // Eigen waarde of geërfd uit het tekeningtype (drafting-rules).
              lineWidth: effectiveDraftingLineWidth(ann),
            }), bbRect);
            break;
          }

          case 'systeemraster': {
            // ── Systeemraster (platenveld) ─────────────────────────────────
            // Opslaan als /Polygon met /Vertices = de contour, zodat een
            // extern PDF-programma iets redelijks toont en het object als
            // één geheel verplaatsbaar is. De appearance-stream tekent de
            // exacte lijnvoering (contour + geclipt raster + tag).
            // Privésleutels herstellen het object bij heropenen als
            // bewerkbaar systeemraster; de contour komt dan uit /Vertices
            // zelf, dus een verplaatsing in een ander programma reist mee.
            const sgGeom = buildSysteemraster(ann, systeemrasterBuildOpts(ann));
            if (!sgGeom) continue;

            // /Vertices = de contour-NODES (niet de vlakke boog-uitslag):
            // dat zijn de bewerkbare hoekpunten bij heropenen; de bogen
            // reizen mee via de parallelle arrays OPS_SgArcFlags/-Bulges.
            const sgNodes = sgGeom.nodes || sgGeom.contour;
            const sgVertices = [];
            for (const pt of sgNodes) {
              sgVertices.push(convertX(pt.x), convertY(pt.y));
            }
            // Systeem-metadata (bogen, type, randprofiel, paneel-overrides)
            // via de pure vertaalhelper — zelfde bron als de unittests.
            const sgOps = systeemToOps({ ...ann, points: sgNodes });
            const sgA = sgGeom.aabb;
            const sgCorners = [
              [convertX(sgA.x), convertY(sgA.y)],
              [convertX(sgA.x + sgA.width), convertY(sgA.y + sgA.height)],
            ];
            const sgMinX = Math.min(sgCorners[0][0], sgCorners[1][0]);
            const sgMaxX = Math.max(sgCorners[0][0], sgCorners[1][0]);
            const sgMinY = Math.min(sgCorners[0][1], sgCorners[1][1]);
            const sgMaxY = Math.max(sgCorners[0][1], sgCorners[1][1]);
            const sgPad = borderWidth + 2;
            const sgRect = [sgMinX - sgPad, sgMinY - sgPad, sgMaxX + sgPad, sgMaxY + sgPad];
            const sgStroke = ann.strokeColor || ann.color || '#000000';
            const sgP = sgGeom.params;

            const sgDict = {
              Type: 'Annot',
              Subtype: 'Polygon',
              Rect: sgRect,
              Vertices: sgVertices,
              C: hexToColorArray(sgStroke),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              // Eigen parameters voor het herstellen als bewerkbaar raster.
              // Ontbreken ze (extern herschreven), dan laadt hij als gewone
              // polygon — nooit crashen.
              OPS_Subtype: PDFString.of('systeemraster'),
              OPS_SgPlaatB: sgP.plaatBreedteMm,
              OPS_SgPlaatH: sgP.plaatHoogteMm,
              OPS_SgOrigX: sgP.originXMm,
              OPS_SgOrigY: sgP.originYMm,
              OPS_SgEqX: sgP.equalizeX ? 1 : 0,
              OPS_SgEqY: sgP.equalizeY ? 1 : 0,
              OPS_SgRand: pdfTextString(sgP.randConditie),
              OPS_SgMinRand: sgP.minRandMm,
              OPS_SgHoek: sgP.rasterHoek,
              OPS_SgTagTonen: sgP.tagTonen ? 1 : 0,
              OPS_SgFontSize: sgP.tagFontSize,
              OPS_SgLineWidth: ann.lineWidth ?? 1,
              // Systeem (v1: systeemplafond) — type, randprofiel en IFC.
              OPS_SgSysType: pdfTextString(sgOps.sysType),
              OPS_SgEdge: pdfTextString(sgOps.edgeProfiel),
              OPS_IfcCategory: pdfTextString(ann.ifcCategory || ''),
            };
            if (ann.ifcPredefinedType) {
              sgDict.OPS_IfcPredefined = pdfTextString(ann.ifcPredefinedType);
            }
            // Boogsegmenten: parallelle arrays per contour-node (vlag +
            // bulge), zelfde conventie als filledArea.
            if (sgOps.hasArcs) {
              sgDict.OPS_SgArcFlags = sgOps.arcFlags;
              sgDict.OPS_SgArcBulges = sgOps.arcBulges;
            }
            // Paneel-overrides (alleen niet-default): compacte JSON —
            // paneeltype-id's én component-in-cel-verwijzingen.
            if (sgOps.panelsJson) {
              sgDict.OPS_SgPanels = pdfTextString(sgOps.panelsJson);
            }
            // Randprofiel-overrides per contoursegment.
            if (sgOps.edgesJson) {
              sgDict.OPS_SgEdges = pdfTextString(sgOps.edgesJson);
            }
            // Sparingen (rechthoekige gaten, mm t.o.v. de raster-AABB).
            const sgSparingenJson = sparingenToJson(ann);
            if (sgSparingenJson) {
              sgDict.OPS_SgSparingen = pdfTextString(sgSparingenJson);
            }
            // SYSTEEMTYPE: verwijzing + JSON-snapshot van de definitie,
            // zodat de PDF zijn typen meebrengt naar andere machines (de
            // loader registreert onbekende typen bij in de registry).
            if (ann.systeemTypeId) {
              sgDict.OPS_SgTypeId = pdfTextString(String(ann.systeemTypeId));
              const sgTypeJson = systeemTypeToJson(sgGeom.typeDef
                || getSysteemTypeById(ann.systeemTypeId));
              if (sgTypeJson) sgDict.OPS_SgTypeDef = pdfTextString(sgTypeJson);
            }
            annotDict = context.obj(sgDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, 'solid'));

            attachVectorAP(context, annotDict, buildSysteemrasterAP({
              geom: sgGeom, X: convertX, Y: convertY,
              strokeColorHex: sgStroke,
              lineWidth: ann.lineWidth ?? 1,
            }), sgRect);
            break;
          }

          case 'measureAngle': {
            if (!ann.point1 || !ann.vertex || !ann.point2) continue;
            const ap1x = convertX(ann.point1.x), ap1y = convertY(ann.point1.y);
            const avx = convertX(ann.vertex.x), avy = convertY(ann.vertex.y);
            const ap2x = convertX(ann.point2.x), ap2y = convertY(ann.point2.y);
            const aMinX = Math.min(ap1x, avx, ap2x) - 5;
            const aMinY = Math.min(ap1y, avy, ap2y) - 5;
            const aMaxX = Math.max(ap1x, avx, ap2x) + 5;
            const aMaxY = Math.max(ap1y, avy, ap2y) + 5;
            const maDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: [aMinX, aMinY, aMaxX, aMaxY],
              Vertices: [ap1x, ap1y, avx, avy, ap2x, ap2y],
              C: hexToColorArray(ann.strokeColor || '#ff0000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.measureText || ''),
              M: PDFString.of(new Date().toISOString()),
              OPS_Subtype: PDFString.of('measureAngle'),
              F: computeAnnotFlags(ann)
            };
            if (ann.arcRadius && ann.arcRadius !== 30) maDict.OPS_ArcRadius = ann.arcRadius;
            annotDict = context.obj(maDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, ann.borderStyle));
            // Vector /AP so the angle arms AND the angle value label render in
            // other viewers (label was Contents-only) — issue #256.
            attachVectorAP(context, annotDict, buildPolylineMeasureAP({
              points: [ann.point1, ann.vertex, ann.point2], X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || '#ff0000', lineWidth: borderWidth,
              borderStyle: ann.borderStyle, text: ann.measureText,
              fontSize: ann.fontSize, pageRot,
            }), maDict.Rect);
            break;
          }

          case 'measureDistance': {
            // Maatlijn met hulplijnen, schaal en appearance: saver/maatlijn-opslaan.js.
            annotDict = maatlijnAnnotatie({
              ann, context, convertX, convertY, opacity, borderWidth, paginaRotatie: pageRot || 0,
            });
            break;
          }

          case 'measureArea': {
            // Save as Polygon annotation with measurement data
            if (!ann.points || ann.points.length < 3) continue;
            // The standard keys hold the shape the number was measured over:
            // each curved edge as its straight steps, so an earlier version
            // and other programs show the shape that has this area. The
            // curve itself goes in /OPS_CurveV1 (saver/area-arcs.js).
            const maFile = measuredAreaFile(ann);
            let maVertices = [];
            for (const pt of maFile.outer) {
              maVertices.push(convertX(pt.x), convertY(pt.y));
            }

            const maDict = {
              Type: 'Annot',
              Subtype: 'Polygon',
              // Over alle ringen, dus ook over een tweede deel naast de
              // buitenring: buiten de /Rect knipt een andere lezer het weg (#457).
              Rect: vlakRect(ann, convertX, convertY, 2),
              Vertices: maVertices,
              C: hexToColorArray(ann.strokeColor || '#ff0000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.measureText || ''),
              M: PDFString.of(new Date().toISOString()),
              IT: PDFName.of('PolygonDimension'),
              OPS_Subtype: PDFString.of('measureArea'),
              F: computeAnnotFlags(ann)
            };
            if (Number(ann.fontSize) > 0) maDict.OPS_FontSize = Number(ann.fontSize);
            if (hasFill(ann.fillColor)) {
              maDict.IC = hexToColorArray(ann.fillColor);
            }
            annotDict = context.obj(maDict);
            if (ann.measureUnit) annotDict.set(PDFName.of('OPS_MeasureUnit'), pdfTextString(ann.measureUnit));
            if (Number.isFinite(ann.measureValue)) annotDict.set(PDFName.of('OPS_MeasureValue'), context.obj(ann.measureValue));
            // The markup's own display precision, 2 as well: without it a
            // reopen leaves it unset (loader: opsPrecision).
            if (Number.isInteger(ann.measurePrecision) && ann.measurePrecision >= 0 && ann.measurePrecision <= 6) {
              annotDict.set(PDFName.of('OPS_Precision'), context.obj(ann.measurePrecision));
            }
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, ann.borderStyle));
            // Arcering: de parameters mee, niet alleen de lijnen in de
            // appearance — anders is de arcering na heropenen weg en schrijft
            // de volgende save een kaal vlak.
            schrijfHatchMeta(annotDict, ann, context);
            // Save holes as custom OPS_Holes array
            if (maFile.holes.length > 0) {
              const holesArray = maFile.holes.map(hole => {
                const holeVertices = [];
                for (const pt of hole) {
                  holeVertices.push(convertX(pt.x));
                  holeVertices.push(convertY(pt.y));
                }
                return context.obj(holeVertices);
              });
              annotDict.set(PDFName.of('OPS_Holes'), context.obj(holesArray));
            }
            // Curved edges, of the outer ring and of the holes (saver/area-arcs.js).
            writeAreaCurve(annotDict, ann, annRaw, convertX, convertY);
            // Vector /AP so the outline + fill AND the measurement value label
            // (Contents-only today) render in other viewers — issue #256.
            // Zonder rand (#431): geen omtrek; het label krijgt de kleur waarin
            // het scherm het tekent.
            const maZonderRand = !!randSleutelZonderRand(ann);
            // Verborgen label, zaadpunt en naam van een ruimte (plattegrond).
            schrijfPlattegrondMeta(annotDict, ann, context, convertX, convertY);
            attachVectorAP(context, annotDict, buildMeasureAreaAP({
              points: ann.points, holes: ann.holes, X: convertX, Y: convertY,
              fillColorHex: ann.fillColor,
              strokeColorHex: maZonderRand ? colorWithoutStroke(ann) : (ann.strokeColor || '#ff0000'),
              heeftRand: !maZonderRand,
              lineWidth: borderWidth, borderStyle: ann.borderStyle,
              hatchPattern: ann.hatchPattern, hatchColorHex: ann.hatchColor,
              hatchScale: ann.hatchScale, hatchAngle: (ann.hatchAngle || 0) - pageRot,
              text: ann.measureShowLabel === false ? '' : ann.measureText,
              labelX: ann.labelX, labelY: ann.labelY,
              fontSize: ann.fontSize,
              centroid: centroidMarker(ann),
              // Eigen vul-alfa (bv. een extern meetvlak op 30%) ook in de
              // appearance, anders tonen andere lezers het vlak na opslaan dekkend.
              fillAlpha: fillOpacity,
              pageRot,
            }), maDict.Rect);
            break;
          }

          case 'filledArea': {
            // User-drawn filled area: persisted as a /Polygon with our private
            // OPS_Subtype='filledArea' marker, fill color (IC), hatch metadata,
            // optional /OPS_Holes for cutouts, and parallel arrays
            // /OPS_ArcFlags + /OPS_ArcBulges to round-trip arc-segment metadata.
            if (!ann.points || ann.points.length < 3) continue;
            const faVertices = [];
            for (const pt of ann.points) faVertices.push(convertX(pt.x), convertY(pt.y));
            const faDict = {
              Type: 'Annot',
              Subtype: 'Polygon',
              // Zie measureArea: de omhullende loopt over alle ringen (#457).
              Rect: vlakRect(ann, convertX, convertY, 2),
              Vertices: faVertices,
              C: hexToColorArray(ann.strokeColor || ann.color || '#000000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              OPS_Subtype: PDFString.of('filledArea'),
              F: computeAnnotFlags(ann),
            };
            if (ann.fillColor && ann.fillColor !== 'none' && ann.fillColor !== 'transparent') {
              faDict.IC = hexToColorArray(ann.fillColor);
            }
            annotDict = context.obj(faDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, ann.borderStyle));
            // Arcering: parameters mee, anders is de arcering na heropenen weg.
            schrijfHatchMeta(annotDict, ann, context);
            // Holes (re-uses existing OPS_Holes loader path).
            // Also persist per-hole arc metadata as parallel arrays
            // /OPS_HoleArcFlags + /OPS_HoleArcBulges (array of sub-arrays,
            // one entry per hole, each entry one flag/bulge per hole vertex).
            // A ring of fewer than three points is no ring and is not written.
            const faHoles = fileHoles(ann.holes);
            if (faHoles.length > 0) {
              const holesArr = faHoles.map(hole => {
                const hv = [];
                for (const pt of hole) { hv.push(convertX(pt.x)); hv.push(convertY(pt.y)); }
                return context.obj(hv);
              });
              annotDict.set(PDFName.of('OPS_Holes'), context.obj(holesArr));
            }
            // Arc segment data — only emitted for a ring with a curved edge.
            writeAreaArcs(annotDict, ann, context);
            // Vector /AP so the solid fill + hatch pattern show in other viewers
            // (they render only /AP, not our OPS_Hatch* keys) — issue #256.
            // Zonder rand (#431): geen omtrek; een arcering zonder eigen kleur
            // krijgt de kleur waarin het scherm haar tekent.
            const faZonderRand = !!randSleutelZonderRand(ann);
            attachVectorAP(context, annotDict, buildFilledAreaAP({
              points: ann.points, holes: ann.holes, X: convertX, Y: convertY,
              fillColorHex: ann.fillColor,
              strokeColorHex: faZonderRand ? colorWithoutStroke(ann) : (ann.strokeColor || ann.color || '#000000'),
              heeftRand: !faZonderRand,
              lineWidth: borderWidth, borderStyle: ann.borderStyle,
              hatchPattern: ann.hatchPattern, hatchColorHex: ann.hatchColor,
              hatchScale: ann.hatchScale, hatchAngle: (ann.hatchAngle || 0) - pageRot,
            }), faDict.Rect);
            break;
          }

          case 'measurePerimeter': {
            // Save as PolyLine annotation with measurement data
            if (!ann.points || ann.points.length < 2) continue;
            let mpVertices = [];
            let mpMinX = Infinity, mpMinY = Infinity, mpMaxX = -Infinity, mpMaxY = -Infinity;

            for (const pt of ann.points) {
              const px = convertX(pt.x);
              const py = convertY(pt.y);
              mpVertices.push(px, py);
              mpMinX = Math.min(mpMinX, px); mpMaxX = Math.max(mpMaxX, px);
              mpMinY = Math.min(mpMinY, py); mpMaxY = Math.max(mpMaxY, py);
            }

            // A conduit / tray run draws rails and its label beside the
            // centre line: the appearance box grows by half the band plus the
            // label room (raceway.js; the label sits at racewayLabelPlace).
            // A branch's tee / cross / reducer, found among the page's runs
            // in the same (rotation-remapped) frame as this run.
            const mpJunction = ann.measureKind === 'raceway' && ann.raceway?.branchOf
              ? branchJunction(ann, pageAnnotations.map((a) => (a === annRaw ? ann
                : (pageRot && isRacewayRun(a) ? remapAnnotationForRotatedPage(a, pageRot, cropBox.width * userUnit, cropBox.height * userUnit) : a))))
              : null;
            const mpRaceway = ann.measureKind === 'raceway'
              ? racewayDrawing(ann.points, ann.raceway, ann.measurePxPerIn || null, mpJunction) : null;
            const mpGrow = mpRaceway ? mpRaceway.widthPx / 2 + 20 + Math.min(240, (ann.measureText || '').length * 2.5) : 2;
            const mpLabel = ann.measureShowLabel === false ? '' : ann.measureText;
            const mpDict = {
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: [mpMinX - mpGrow, mpMinY - mpGrow, mpMaxX + mpGrow, mpMaxY + mpGrow],
              Vertices: mpVertices,
              C: hexToColorArray(ann.strokeColor || '#ff0000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.measureText || ''),
              M: PDFString.of(new Date().toISOString()),
              IT: PDFName.of('PolyLineDimension'),
              OPS_Subtype: PDFString.of('measurePerimeter'),
              F: computeAnnotFlags(ann)
            };
            if (Number(ann.fontSize) > 0) mpDict.OPS_FontSize = Number(ann.fontSize);
            // Save line endings
            if (ann.startHead || ann.endHead) {
              const mapHead = (h) => {
                switch (h) {
                  case 'open': return 'OpenArrow';
                  case 'closed': return 'ClosedArrow';
                  case 'diamond': return 'Diamond';
                  case 'circle': return 'Circle';
                  case 'square': return 'Square';
                  case 'slash': return 'Slash';
                  case 'butt': return 'Butt';
                  case 'openReversed': return 'ROpenArrow';
                  case 'closedReversed': return 'RClosedArrow';
                  default: return 'None';
                }
              };
              mpDict.LE = [PDFName.of(mapHead(ann.startHead)), PDFName.of(mapHead(ann.endHead))];
            }
            if (ann.headSize && ann.headSize !== 12) mpDict.OPS_HeadSize = ann.headSize;
            // Holle punten van een omtrekmaat uit een ander programma.
            Object.assign(mpDict, kopVullingSleutels(ann));
            annotDict = context.obj(mpDict);
            // Label switched off (Properties, or an external editor polylength without a
            // caption): kept on reopen, and not drawn in the appearance.
            if (ann.measureShowLabel === false) annotDict.set(PDFName.of('OPS_NoLabel'), context.obj(true));
            if (ann.measureUnit) annotDict.set(PDFName.of('OPS_MeasureUnit'), pdfTextString(ann.measureUnit));
            if (Number.isFinite(ann.measureValue)) annotDict.set(PDFName.of('OPS_MeasureValue'), context.obj(ann.measureValue));
            // The markup's own display precision, 2 as well: without it a
            // reopen leaves it unset (loader: opsPrecision).
            if (Number.isInteger(ann.measurePrecision) && ann.measurePrecision >= 0 && ann.measurePrecision <= 6) {
              annotDict.set(PDFName.of('OPS_Precision'), context.obj(ann.measurePrecision));
            }
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, ann.borderStyle));
            // Eigen lijnstijl: de lijn uit de stijl, de labels zoals altijd.
            if (schrijfLijnstijlAppearance(context, annotDict, ann, ann.points, {
              X: convertX, Y: convertY, pageRot, strokeColorHex: ann.strokeColor || '#ff0000', rect: mpDict.Rect,
              extra: () => buildPolylineMeasureAP({
                points: ann.points, X: convertX, Y: convertY,
                strokeColorHex: ann.strokeColor || '#ff0000', lineWidth: borderWidth,
                borderStyle: ann.borderStyle, text: mpLabel,
                labelX: ann.labelX, labelY: ann.labelY,
                fontSize: ann.fontSize,
                extraLabels: segmentLabels(ann), zonderLijn: true, pageRot,
              }),
            })) break;
            // Vector /AP so the polyline AND the perimeter value label render in
            // other viewers (label was Contents-only) — issue #256.
            attachVectorAP(context, annotDict, mpRaceway ? buildRacewayAP({
              drawing: mpRaceway, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || '#ff0000', lineWidth: borderWidth,
              text: ann.measureText, label: racewayLabelPlace(ann.points, mpRaceway.widthPx / 2 + 8),
              pageRot,
            }) : buildPolylineMeasureAP({
              points: ann.points, X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor || '#ff0000', lineWidth: borderWidth,
              borderStyle: ann.borderStyle, text: mpLabel,
              labelX: ann.labelX, labelY: ann.labelY,
              fontSize: ann.fontSize,
              extraLabels: segmentLabels(ann), pageRot,
            }), mpDict.Rect);
            break;
          }

          case 'wall': {
            // Wall segment: persisted as a /Line along the centreline with
            // private OPS metadata (thickness + material hatch) so the wall
            // reconstructs fully when re-opened in this app, while other
            // viewers still show at least the centreline.
            const wx1 = convertX(ann.startX);
            const wy1 = convertY(ann.startY);
            const wx2 = convertX(ann.endX);
            const wy2 = convertY(ann.endY);
            const wPad = Math.max(borderWidth, 4);
            const wDict = {
              Type: 'Annot',
              Subtype: 'Line',
              Rect: [
                Math.min(wx1, wx2) - wPad, Math.min(wy1, wy2) - wPad,
                Math.max(wx1, wx2) + wPad, Math.max(wy1, wy2) + wPad,
              ],
              L: [wx1, wy1, wx2, wy2],
              C: hexToColorArray(ann.strokeColor || ann.color || '#000000'),
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('wall'),
              OPS_DikteMm: ann.dikteMm ?? 100,
              OPS_IfcCategory: pdfTextString(ann.ifcCategory || ifcCategoryForAnnotationType('wall')),
            };
            annotDict = context.obj(wDict);
            annotDict.set(PDFName.of('BS'), buildBorderStyle(context, borderWidth, 'solid'));
            schrijfHatchMeta(annotDict, ann, context);
            if (ann.isolatieType) {
              annotDict.set(PDFName.of('OPS_IsolatieType'), pdfTextString(ann.isolatieType));
            }
            // Join per uiteinde uit (#476): alleen als een uiteinde afwijkt.
            schrijfWandJoinMeta(annotDict, ann);
            // Vector /AP so the wall BODY (thickness band + material fill/hatch
            // + outline) shows in other viewers instead of just the thin
            // centreline — issue #256. The band + material are resolved with the
            // same helpers the on-screen renderer uses, so the look matches.
            try {
              const wallShape = computeWallShape(ann, docAnnotations);
              const band = wallShape && wallShape.poly;
              if (band && band.length >= 3) {
                let fillBg = null, wHatch = null, wHatchColor = null, wHatchScale = null, wHatchAngle = null;
                const mat = resolveWallMaterial(ann);
                if (mat) {
                  const wallAngleDeg = Math.atan2(ann.endY - ann.startY, ann.endX - ann.startX) * 180 / Math.PI;
                  if (mat.kind === 'iso') {
                    const iso = mat.iso || {};
                    fillBg = iso.bg || mat.bg || '#eeeeee';
                    wHatch = 'nen47-isolatie';
                    wHatchColor = iso.fg || '#7a7a7a';
                    wHatchScale = 100;
                    wHatchAngle = wallAngleDeg;
                  } else if (mat.kind !== 'none') {
                    fillBg = mat.bg || null;
                    wHatch = mat.pattern || mat.id;
                    wHatchColor = ann.hatchColor || mat.fg || ann.strokeColor || ann.color || '#000000';
                    wHatchScale = (ann.hatchScale != null && ann.hatchScale !== 100) ? ann.hatchScale : (mat.dens ?? 100);
                    wHatchAngle = (ann.hatchAngle ?? 0) + wallAngleDeg;
                  }
                }
                // Expand /Rect to the band bbox so the /AP BBox doesn't clip it.
                const bxs = band.map(p => convertX(p.x));
                const bys = band.map(p => convertY(p.y));
                const wRect = [Math.min(...bxs) - 2, Math.min(...bys) - 2, Math.max(...bxs) + 2, Math.max(...bys) + 2];
                annotDict.set(PDFName.of('Rect'), context.obj(wRect));
                attachVectorAP(context, annotDict, buildWallAP({
                  bandPoints: band, outlineSegments: wallShape.lijnen, X: convertX, Y: convertY,
                  strokeColorHex: ann.strokeColor || ann.color || '#000000', lineWidth: borderWidth,
                  fillBgHex: fillBg, hatchPattern: wHatch, hatchColorHex: wHatchColor,
                  hatchScale: wHatchScale, hatchAngle: wHatchAngle,
                }), wRect);
              }
            } catch (wallApErr) {
              console.warn('[saver] wall /AP embed failed:', wallApErr);
            }
            break;
          }

          case 'parametricSymbol': {
            // Persist as /Square with private OPS metadata so the bbox is
            // visible in non-supporting viewers and the symbol can be
            // reconstructed when re-opened in this app.
            let psAnn = ann;
            if ([ann.startX, ann.startY, ann.endX, ann.endY].every(Number.isFinite)) {
              psAnn = { ...ann };
              syncTwoPointGeometry(
                psAnn, ann.startX, ann.startY, ann.endX, ann.endY, annRaw.height,
              );
            }
            let psx1 = convertX(psAnn.x);
            let psy1 = convertY(psAnn.y + psAnn.height);
            let psx2 = convertX(psAnn.x + psAnn.width);
            let psy2 = convertY(psAnn.y);
            if (psAnn.rotation) {
              const rad = psAnn.rotation * Math.PI / 180;
              const cos = Math.abs(Math.cos(rad));
              const sin = Math.abs(Math.sin(rad));
              const pw = Math.abs(psx2 - psx1);
              const ph = Math.abs(psy2 - psy1);
              const newW = pw * cos + ph * sin;
              const newH = pw * sin + ph * cos;
              const cx = (psx1 + psx2) / 2;
              const cy = (psy1 + psy2) / 2;
              psx1 = cx - newW / 2;
              psx2 = cx + newW / 2;
              psy1 = cy - newH / 2;
              psy2 = cy + newH / 2;
            }
            const strokeColorArr = ann.strokeColor ? hexToColorArray(ann.strokeColor) : colorArr;
            const psDict = {
              Type: 'Annot',
              Subtype: 'Square',
              Rect: [psx1, psy1, psx2, psy2],
              C: strokeColorArr,
              CA: opacity,
              T: pdfTextString(ann.author || 'User'),
              Contents: pdfTextString(ann.subject || ''),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('parametricSymbol'),
              OPS_SymbolId: pdfTextString(ann.symbolId || ''),
              OPS_Params: pdfTextString(JSON.stringify(ann.params || {})),
              OPS_IfcCategory: pdfTextString(ann.ifcCategory || ''),
            };
            psDict.BS = buildBorderStyle(context, borderWidth, ann.borderStyle);
            if (psAnn.rotation) {
              psDict.OPS_Rotation = psAnn.rotation;
              // /Rect is hierboven de omhullende; de raster-appearance ook.
              // Zonder de echte maat groeit het symbool bij elke rondgang.
              psDict.OPS_Maat = [Math.abs(psAnn.width), Math.abs(psAnn.height)];
            }
            if ([psAnn.startX, psAnn.startY, psAnn.endX, psAnn.endY].every(Number.isFinite)) {
              psDict.OPS_TwoPoint = context.obj([
                convertX(psAnn.startX), convertY(psAnn.startY),
                convertX(psAnn.endX), convertY(psAnn.endY),
              ]);
              // The point coordinates use the page-rotation remap above; the
              // local band thickness itself must not swap with the line length.
              psDict.OPS_TwoPointBand = annRaw.height;
            }
            annotDict = context.obj(psDict);
            // Embed a raster appearance stream (/AP) of the symbol so OTHER PDF
            // viewers — which can't read the OPS_* private keys — render the
            // actual symbol geometry instead of just the empty /Square box. The
            // raster reuses the exact on-screen draw path, so it looks the same.
            try {
              const { renderParametricSymbolToPng } = await import('../annotations/rendering.js');
              const png = renderParametricSymbolToPng(psAnn, 4);
              if (png && png.dataUrl) {
                const base64 = png.dataUrl.split(',')[1];
                const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
                const embeddedImage = await pdfDocLib.embedPng(bytes);
                const rectW = Math.abs(psx2 - psx1);
                const rectH = Math.abs(psy2 - psy1);
                const alpha = opacity != null ? opacity : 1;
                const resources = { XObject: context.obj({ Img: embeddedImage.ref }) };
                let apContent;
                if (alpha < 1) {
                  const gsRef = context.register(context.obj({ Type: 'ExtGState', ca: alpha, CA: alpha }));
                  resources.ExtGState = context.obj({ GS0: gsRef });
                  apContent = `q\n/GS0 gs\n${rectW} 0 0 ${rectH} 0 0 cm\n/Img Do\nQ\n`;
                } else {
                  apContent = `q\n${rectW} 0 0 ${rectH} 0 0 cm\n/Img Do\nQ\n`;
                }
                const apStream = context.stream(apContent, {
                  Type: 'XObject', Subtype: 'Form', BBox: [0, 0, rectW, rectH],
                  Resources: context.obj(resources),
                });
                annotDict.set(PDFName.of('AP'), context.obj({ N: context.register(apStream) }));
              }
            } catch (apErr) {
              console.warn('[saver] parametricSymbol /AP embed failed:', apErr);
            }
            break;
          }

          default: {
            // Existing page-baking handlers keep their original contract.
            // Render-only handlers use a visible /Square with editable metadata.
            const pluginHandler = getAnnotationType(ann.type);
            if (pluginHandler && typeof pluginHandler.serializeToPdf === 'function') {
              try {
                await pluginHandler.serializeToPdf({
                  pdfDoc: pdfDocLib,
                  page,
                  annotation: ann,
                  convertX,
                  convertY,
                });
              } catch (err) {
                console.warn(`[saver] plugin serializeToPdf failed for type "${ann.type}":`, err);
              }
            } else if (pluginHandler?.render) {
              const rawBounds = pluginHandler.getBounds?.(annRaw) || annRaw;
              const bounds = pageRot
                ? _remapRect(rawBounds, _rotVisualMapper(pageRot, cropBox.width * userUnit, cropBox.height * userUnit))
                : rawBounds;
              const rect = [convertX(bounds.x), convertY(bounds.y + bounds.height),
                convertX(bounds.x + bounds.width), convertY(bounds.y)];
              const png = renderPluginAnnotationPng(annRaw, pluginHandler, pageRot);
              annotDict = await createPluginPdfAnnotation(pdfDocLib, annRaw, rect, png);
            }
            break;
          }
        }

        // Generate appearance stream for better compatibility with other PDF viewers
        // Skip if AP was already set (e.g. image/signature with embedded image)
        if (annotDict && !annotDict.get(PDFName.of('AP'))) {
          const apStream = generateAppearanceStream(context, ann, convertY);
          if (apStream) {
            const apStreamRef = context.register(apStream);
            const apDict = context.obj({ N: apStreamRef });
            annotDict.set(PDFName.of('AP'), apDict);
          }
        }
        // Doorzichtigheid ook in de appearance (#512): PDFium negeert
        // /CA zodra er een /AP is.
        if (annotDict && typeof annotDict.get === 'function') {
          // Een pijl als geheel, zoals het scherm (overlap van schacht en kop).
          zetDoorzichtigheidInAp(context, annotDict, opacity, { alsGroep: ann.type === 'arrow' });
        }

        // Add annotation to page
        let parentAnnotRef = null;
        let ocRef = null; // the markup's /OC; its leaders get the same
        if (annotDict) {
          const markupText = savedMarkupTextColumn
            ? customTextValue(ann.markupTextValue) : '';
          if (markupText) annotDict.set(PDFName.of('OPS_MarkupTextValue'), pdfTextString(markupText));
          const markupSecondText = savedMarkupSecondTextColumn
            ? customTextValue(ann.markupTextValue2) : '';
          if (markupSecondText) annotDict.set(PDFName.of('OPS_MarkupTextValue2V1'), pdfTextString(markupSecondText));
          const markupChoice = choiceValue(ann.markupChoiceValue, savedMarkupChoiceColumn?.options);
          if (markupChoice) annotDict.set(PDFName.of('OPS_MarkupChoiceValue'), pdfTextString(markupChoice));
          const markupSecondChoice = choiceValue(ann.markupChoiceValue2, savedMarkupSecondChoiceColumn?.options);
          if (markupSecondChoice) annotDict.set(PDFName.of('OPS_MarkupChoiceValue2V1'), pdfTextString(markupSecondChoice));
          const markupNumber = savedMarkupNumberColumn ? numberText(ann.markupNumberValue) : '';
          if (markupNumber) annotDict.set(PDFName.of('OPS_MarkupNumberValue'), pdfTextString(markupNumber));
          const markupSecondNumber = savedMarkupSecondNumberColumn ? numberText(ann.markupNumberValue2) : '';
          if (markupSecondNumber) annotDict.set(PDFName.of('OPS_MarkupNumberValue2V1'), pdfTextString(markupSecondNumber));
          const markupCheckmark = savedMarkupCheckmarkColumn ? checkmarkValue(ann.markupCheckmarkValue) : null;
          if (markupCheckmark) annotDict.set(PDFName.of('OPS_MarkupCheckmarkValue'), pdfTextString(markupCheckmark));
          // Slip sheet provenance (carried-from.js): any markup type.
          const carriedFrom = carriedFromText(ann.carriedFrom);
          if (carriedFrom) annotDict.set(PDFName.of('OPS_CarriedFromV1'), pdfTextString(carriedFrom));
          const assemblyId = assemblyIdText(ann.assemblyId);
          if (assemblyId) annotDict.set(PDFName.of('OPS_AssemblyIdV1'), pdfTextString(assemblyId));
          edition.pdf?.writeAnnotation?.(ann, annotDict, { PDFName, pdfTextString,
            sourceContext: context, sourceRefs: annotsLijst instanceof PDFArray ? annotsLijst.asArray() : [] });
          // Vul-alfa bewaren (zie fillOpacity hierboven) — één plek voor elke
          // annotatiesoort, vlak voordat de dict de pagina in gaat.
          if (fillOpacity !== undefined && fillOpacity !== null && fillOpacity !== opacity
              && typeof annotDict.set === 'function') {
            annotDict.set(PDFName.of('OPS_FillOpacity'), context.obj(fillOpacity));
          }
          // Vorm zonder rand (#431): geen randkleur, /BS /W 0 en /OPS_NoStroke —
          // ook één plek voor alle soorten. De appearance is hierboven al
          // zonder omtrek gebouwd.
          const randSleutel = randSleutelZonderRand(ann);
          if (randSleutel && typeof annotDict.set === 'function') {
            markeerZonderRand(context, annotDict, ann, randSleutel);
          }
          // Een meting, notitie, tekstvak of label heeft haar eigen tekst in
          // /Contents; het onderwerp gaat in /Subj (loader/annotatie-opmerking.js).
          if (ONDERWERP_IN_SUBJ.has(ann.type) && ann.subject && typeof annotDict.set === 'function') {
            annotDict.set(PDFName.of('Subj'), pdfTextString(String(ann.subject)));
          }
          // Annotatielaag (#468): /OC naar de OCG van de laag — ook één plek
          // Depth, slope, polylength/arc/volume values (measure-extras.js).
          schrijfMeetExtra(annotDict, ann);
          // The exact geometry and colours of the model (exact-values.js), so
          // a reopen gives the same numbers, not the page-space round trip.
          writeExactValues(annotDict, annRaw);
          // A value recalculated on open and not yet acknowledged (value-change.js).
          writeValueChange(annotDict, annRaw);
          // An area the earlier rules measured differently: its number is today's rule's.
          writeAreaRule(annotDict, annRaw);
          // A number the file showed was measured over another outline, not yet compared.
          writeOutlineNote(annotDict, annRaw);
          // The markup's id, for every type (durable-markup-id.js): photos,
          // issue links, exports and repeat imports find it after a reopen.
          if (validDurableMarkupId(annRaw.id) && typeof annotDict.set === 'function') {
            annotDict.set(PDFName.of('OPS_MarkupIdV1'), PDFString.of(annRaw.id));
          }
          // Capture photos (capture-files.js): embedded files listed in /OPS_Capture.
          writeCapturePhotos(context, annotDict, ann);
          writeCaptionTemplate(annotDict, ann);
          // voor alle soorten. Zonder lagen is laagOcgs null en komt er niets bij.
          // A group the file's /OC names that could not be placed stays the
          // markup's (annotatie-lagen.js ocVoorHerschreven).
          ocRef = ocVoorHerschreven(context, laagOcgs, ann,
            sourceOptionalContent(context, annotsLijst instanceof PDFArray ? annotsLijst.asArray() : [], annRaw));
          if (ocRef && typeof annotDict.set === 'function') annotDict.set(PDFName.of('OC'), ocRef);
          // A loaded markup may carry fields owned by an add-on that is not
          // installed in this editor. Keep those fields when editing its
          // ordinary shape, after verifying the original PDF object identity.
          carryUnmodeledAnnotationKeys(context, annotsLijst instanceof PDFArray ? annotsLijst.asArray() : [],
            annRaw, annotDict, edition.pdf?.annotationKeysToSkipCarry ?? edition.pdf?.annotationKeys);
          const extRef = extVoorRegistratie(context, annRaw, annotDict, extPlan, { fillOpacity });
          // Wat the external editor op elke markering schrijft (/P, /NM, /Subj, datums, /RC,
          // /Measure): saver/ext-natief.js.
          extNatief(context, annotDict, annRaw, {
            paginaRef: page.ref, gebruikteNm, behoudenNm, bronDict: extPlan?.inPlaats.get(annRaw.id)?.dict ?? null,
          });
          if (extRef) {
            parentAnnotRef = extRef; // al op zijn plek in /Annots
          } else {
            parentAnnotRef = context.register(annotDict);
            annotsArray.push(parentAnnotRef);
          }
          const savedName = annotDict.get(PDFName.of('NM'));
          rewrittenSources.push({ model: annRaw, ref: parentAnnotRef.toString(),
            nm: savedName instanceof PDFString || savedName instanceof PDFHexString ? savedName.decodeText() : '' });
          alleenBytes?.refs.set(annRaw, parentAnnotRef);
          if (annotDict instanceof PDFDict) groepDicts.set(annRaw.id, { ref: parentAnnotRef, dict: annotDict });
          if (annRaw.type === 'caret' || annRaw.type === 'textStrikethrough') {
            refById.set(annRaw.id, parentAnnotRef);
            dictById.set(annRaw.id, annotDict);
          }
        }

        // Review-status (issue #308): elke statuswijziging als aparte Text-
        // annotatie met /IRT + /State + /StateModel /Review (PDF-spec), zodat
        // de statusgeschiedenis ook in externe PDF-programma's zichtbaar blijft
        // en bij heropenen weer aan de doel-annotatie gekoppeld wordt.
        // Replies and leaders get /P and /NM like every the external editor annotation.
        const metPaginaEnNaam = (refs) => {
          for (const r of refs) extNatief(context, context.lookup(r), { type: 'reply' }, { paginaRef: page.ref, gebruikteNm, behoudenNm });
          return refs;
        };
        if (parentAnnotRef) {
          annotsArray.push(...metPaginaEnNaam(writeStatusReplyDicts(context, parentAnnotRef,
            annotDict.get(PDFName.of('Rect')), ann, activeDoc?.markupStatusSet)));
        }

        // Replies (Markups List threads): Text + /IRT + /RT /R per reply.
        if (parentAnnotRef && Array.isArray(ann.replies) && ann.replies.length) {
          annotsArray.push(...metPaginaEnNaam(writeReplyDicts(context, parentAnnotRef, annotDict.get(PDFName.of('Rect')), ann)));
        }

        // Textbox leaders: emit one PolyLine annotation per leader, linked
        // back to the textbox via /IRT for round-trip support.
        if (parentAnnotRef && ann.type === 'textbox' &&
            Array.isArray(ann.leaders) && ann.leaders.length > 0) {
          const _bw = ann.width || 150;
          const _bh = ann.height || 50;
          const _box = { x: ann.x, y: ann.y, width: _bw, height: _bh };
          const _lwLdr = (ann.lineWidth !== undefined ? ann.lineWidth : 1) || 1; // zoals het scherm (drawTextboxLeader)
          const _strokeArr = ann.strokeColor && hasStroke(ann.strokeColor)
            ? hexToColorArray(ann.strokeColor)
            : (ann.color ? hexToColorArray(ann.color) : [0, 0, 0]);
          for (const leader of ann.leaders) {
            // Pick anchor side (top/right/bottom/left midpoint nearest knee) — same as renderer
            const cs = [
              { x: _box.x + _bw / 2, y: _box.y },
              { x: _box.x + _bw,     y: _box.y + _bh / 2 },
              { x: _box.x + _bw / 2, y: _box.y + _bh },
              { x: _box.x,           y: _box.y + _bh / 2 },
            ];
            let aBest = cs[0], bestD = Infinity;
            for (const c of cs) {
              const d = (c.x - leader.kneeX) * (c.x - leader.kneeX) + (c.y - leader.kneeY) * (c.y - leader.kneeY);
              if (d < bestD) { bestD = d; aBest = c; }
            }
            const aPdf = [convertX(aBest.x), convertY(aBest.y)];
            const kPdf = [convertX(leader.kneeX), convertY(leader.kneeY)];
            const tPdf = [convertX(leader.tipX), convertY(leader.tipY)];
            const verts = [aPdf[0], aPdf[1], kPdf[0], kPdf[1], tPdf[0], tPdf[1]];
            const eindStijl = leader.endStyle === 'circle' ? 'circle' : 'arrow';
            // Met de kop erin: de appearance wordt op de Rect geknipt.
            const ldrRect = leiderOmhullende([aPdf, kPdf, tPdf], _lwLdr, eindStijl);
            // Het scherm tekent een gevulde (gesloten) pijlkop.
            const endStyle = eindStijl === 'circle' ? 'Circle' : 'ClosedArrow';
            const ldrDict = context.obj({
              Type: 'Annot',
              Subtype: 'PolyLine',
              Rect: ldrRect,
              Vertices: verts,
              C: _strokeArr,
              CA: ann.opacity !== undefined ? ann.opacity : 1,
              T: pdfTextString(ann.author || 'User'),
              M: PDFString.of(new Date().toISOString()),
              F: computeAnnotFlags(ann),
              OPS_Subtype: PDFString.of('textboxLeader'),
              OPS_LeaderId: pdfTextString(leader.id || ''),
            });
            ldrDict.set(PDFName.of('LE'), context.obj([PDFName.of('None'), PDFName.of(endStyle)]));
            ldrDict.set(PDFName.of('IRT'), parentAnnotRef);
            ldrDict.set(PDFName.of('BS'), buildBorderStyle(context, _lwLdr, ann.borderStyle));
            // Andere lezers tekenen een /PolyLine niet zelf (#512).
            attachVectorAP(context, ldrDict, buildLeiderAP({
              points: [aBest, { x: leader.kneeX, y: leader.kneeY }, { x: leader.tipX, y: leader.tipY }],
              X: convertX, Y: convertY,
              strokeColorHex: ann.strokeColor && hasStroke(ann.strokeColor) ? ann.strokeColor : (ann.color || '#000000'),
              lineWidth: _lwLdr, eindStijl,
            }), ldrRect);
            zetDoorzichtigheidInAp(context, ldrDict, ann.opacity !== undefined ? ann.opacity : 1, { alsGroep: true });
            // Een aanhaallijn hoort bij de laag van haar tekstvak (#468).
            if (ocRef) ldrDict.set(PDFName.of('OC'), ocRef);
            const ldrRef = context.register(ldrDict);
            annotsArray.push(...metPaginaEnNaam([ldrRef]));
          }
        }
      }

      // Vervangingen koppelen (#508): /IRT + /RT /Group naar het invoegteken.
      // Popups van herschreven correcties vallen weg; die van andere
      // annotaties blijven zoals voorheen.
      // Markup groups: /GroupNesting on the dominant, /IRT + /RT /Group on
      // the others; untouched the external editor markups stay as they are when their group did.
      if (pageAnnotsLoaded) {
        const bewaard = new Map();
        if (extPlan?.overslaan.size && annotsLijst instanceof PDFArray) {
          const perTag = new Map(annotsLijst.asArray().filter((r) => r instanceof PDFRef).map((r) => [r.toString(), r]));
          for (const a of pageAnnotations) {
            if (extPlan.overslaan.has(a.id) && perTag.has(a.extBron?.ref)) bewaard.set(a.id, perTag.get(a.extBron.ref));
          }
        }
        writeMarkupGroups(context, pageAnnotations, groepDicts, bewaard);
      }
      applyGroupLinks(context, plan, refById, dictById, annotsArray);
      // A the external editor markup the user deleted takes its popup along (its /Parent
      // would point at an annotation that is gone).
      const wegMetPopup = correctionRefKeys(context, verwijderdeRefs);
      if (activeDoc?._extBron instanceof Map && verwijderdeRefs.length) {
        const extTags = new Set([...activeDoc._extBron.values()].map(e => e?.ref).filter(Boolean));
        for (const ref of verwijderdeRefs) if (extTags.has(ref.toString())) wegMetPopup.add(ref.toString());
      }
      annotsArray = dropOrphanPopups(context, annotsArray, wegMetPopup);
      // The /Annots this page gets: the editor's own markups go to its end,
      // so a kept markup of another program may sit at another place in it.
      // The page render finds it there after the save (volgExtBronNaOpslaan).
      // Every page whose /Annots this loop writes is recorded, whatever
      // route its markups took: a page not recorded is one whose /Annots
      // the save left as the file had them, and only there does a place
      // from before the save still hold.
      extPlekken.set(pageNum, extPlekkenVanPagina(annotsArray));

      // Set the updated annotations array
      vervangenObjecten.push(...verwijderdeRefs);
      // Niets veranderd op deze pagina (bv. alleen ongewijzigde the external editor-
      // markeringen): de /Annots-array blijft hetzelfde object.
      const oudeLijst = annotsLijst instanceof PDFArray ? annotsLijst.asArray() : null;
      if (oudeLijst && oudeLijst.length === annotsArray.length && oudeLijst.every((r, i) => r === annotsArray[i])) continue;
      if (annotsRef instanceof PDFRef) vervangenObjecten.push(annotsRef);
      page.node.set(PDFName.of('Annots'), context.obj(annotsArray));
    }

    // What the file now holds per loaded page, for the next incremental save
    // (after the loop: writing may complete a model, e.g. its /NM).
    if (nieuweBasis) {
      for (let pageNum = 1; pageNum <= pages.length; pageNum++) {
        if (nieuweBasis.pages.has(pageNum)) continue;
        const loaded = activeDoc._annotationPagesReady
          ? activeDoc._annotationPagesReady.has(pageNum)
          : (activeDoc._loadedAnnotationPages ? activeDoc._loadedAnnotationPages.has(pageNum) : true);
        if (loaded) nieuweBasis.pages.set(pageNum, pageModelHash(annotationsByPage[pageNum] || []));
      }
    }

    // An extract is a standalone file. Include the selected sheets' text
    // without recording pending bake information on the original edits.
    if (extract) {
      const textEdits = (activeDoc.textEdits || []).filter(e => e && extract.selected.has(e.page)).map(e => ({ ...e }));
      await saveTextEditsToPages(pdfDocLib, pages, { textEdits });
      const ocr = Object.entries(activeDoc.ocrResults || {}).filter(([n]) => extract.selected.has(Number(n)));
      if (ocr.length) await writeOcrResults(pdfDocLib, pages, Object.fromEntries(ocr));
      await saveWatermarksToPages(pdfDocLib, pages, activeDoc);
    }

    // Burn text edits into the PDF (cover-and-replace)
    if (!alleenBytes) await saveTextEditsToPages(pdfDocLib, pages, activeDoc);

    // Write out any OCR results as an invisible searchable text layer
    if (!alleenBytes && activeDoc && activeDoc.ocrResults && Object.keys(activeDoc.ocrResults).length > 0) {
      await writeOcrResults(pdfDocLib, pages, activeDoc.ocrResults);
    }

    // Burn watermarks into the PDF
    if (!alleenBytes) await saveWatermarksToPages(pdfDocLib, pages, activeDoc);

    // Save bookmarks to PDF outline. The outline is written anew; the old
    // tree is a cleanup candidate, else every save added a copy of it.
    const oudeOutlines = pdfDocLib.catalog.get(PDFName.of('Outlines'));
    // Unchanged bookmarks read from the file: the file's outline stays.
    const bladwijzersOngewijzigd = oudeOutlines !== undefined && typeof activeDoc._bookmarksBron === 'string'
      && activeDoc._bookmarksBron === bladwijzerHandtekening(activeDoc.bookmarks);
    // The file's outline was never read (the load ended before it): it
    // stays. New bookmarks cannot be told from the file's, so a save that
    // would replace the outline with them is refused.
    const bladwijzersOngelezen = oudeOutlines !== undefined && bookmarksUnread(activeDoc);
    if (bladwijzersOngelezen && activeDoc.bookmarks?.length) throw new Error(bookmarksUnreadMessage());
    if (!bladwijzersOngewijzigd && !bladwijzersOngelezen) {
      if (oudeOutlines instanceof PDFRef) vervangenObjecten.push(oudeOutlines);
      saveBookmarksToOutline(pdfDocLib, activeDoc);
    }

    // Sheet numbers applied from the review list (sets/sheet-names-app.js)
    // become the page labels; the old label tree is a cleanup candidate.
    if (Array.isArray(activeDoc.pageLabelEdit)) {
      const oudeLabels = pdfDocLib.catalog.get(PDFName.of('PageLabels'));
      if (writePageLabelsIfChanged(pdfDocLib, activeDoc.pageLabelEdit) && oudeLabels instanceof PDFRef) vervangenObjecten.push(oudeLabels);
    }

    // Save named line-style presets into the catalog (travel with the PDF)
    // Presets the loader did not read stay in the file (unread-catalog.js).
    const presets = stylePresetsForSave(activeDoc, pdfDocLib);
    if (presets) saveStylePresetsToCatalog(pdfDocLib, presets);
    // Tool Chest sequence counters travel with the PDF (reopen continues
    // numbering). Before the loader has read them, the catalog stays as is.
    const sequences = toolSequencesForSave(activeDoc, pdfDocLib);
    if (sequences) saveToolSequencesToCatalog(pdfDocLib, sequences);
    saveMarkupTextColumn(pdfDocLib, savedMarkupTextColumn);
    saveMarkupSecondTextColumn(pdfDocLib, savedMarkupSecondTextColumn);
    saveMarkupChoiceColumn(pdfDocLib, savedMarkupChoiceColumn);
    saveMarkupSecondChoiceColumn(pdfDocLib, savedMarkupSecondChoiceColumn);
    saveMarkupNumberColumn(pdfDocLib, savedMarkupNumberColumn);
    saveMarkupSecondNumberColumn(pdfDocLib, savedMarkupSecondNumberColumn);
    saveMarkupCheckmarkColumn(pdfDocLib, savedMarkupCheckmarkColumn);
    saveMarkupStatusSet(pdfDocLib, savedMarkupStatusSet);
    if (!extract?.pagesAndMarkupsOnly) edition.pdf?.saveWorkspace?.(pdfDocLib, savedExtensionWorkspace);
    saveMarkupFormulaColumn(pdfDocLib, savedMarkupFormulaColumn);
    // Formula columns and Custom Captions (formula-captions-pdf.js).
    saveFormulaCaptions(pdfDocLib, formulaCaptionsForSave(doc, pdfDocLib));
    saveAssemblies(pdfDocLib, assembliesForSave(doc, pdfDocLib));

    if (extract) {
      // The copier writes only reachable objects. A full-file cleanup would
      // walk unrelated page resources that a range extract does not hold.
      await pdfDocLib.flush();
      const { extractPdfLibPages } = await import('./extract-pages-core.js');
      const tracker = trackMisses(context, () => true);
      const output = await extractPdfLibPages(pdfDocLib, extract.numbers, {
        pagesAndMarkupsOnly: extract.pagesAndMarkupsOnly,
      });
      if (tracker.missed.size || output.getPageCount() !== extract.numbers.length) {
        throw new Error(i18next.t('dialogs:extractPages.missing'));
      }
      const bytes = await output.save();
      if (!stillCurrent() || !editsUnchanged() || activeDoc._rangeSource !== extractSource) throw changedDuringSave();
      return { bytes, editSnapshot };
    }

    // Vectorknipsels: opruimen wat de vorige stempels en het inbedden achter-
    // lieten, anders groeit het bestand per save met de hele bronpagina. Eerst
    // flushen, zodat de ingebedde pagina's echt in het document staan. Alleen
    // als er knipsels in het spel zijn — andere saves blijven ongemoeid.
    const heeftKnipsels = oudeKnipselStempels.length > 0
      || (activeDoc?.annotations || []).some(a => a.type === 'vectorSnippet')
      || !!pdfDocLib.catalog.get(PDFName.of(KNIPSEL_CATALOGUS));
    // Their cleanup walks page content, which a save by range does not read.
    const unsupported = (reason) => {
      if (!stillCurrent() || !editsUnchanged() || activeDoc._rangeSource !== rangeSource) throw changedDuringSave();
      if (preferRange) return NEED_WHOLE_FILE;
      throw new Error(rangeSaveMessage(reason));
    };
    if (range && heeftKnipsels) return unsupported('snippets');
    if (heeftKnipsels) {
      try {
        await pdfDocLib.flush();
        const r = ruimKnipselRestenOp(pdfDocLib, oudeKnipselStempels, { nieuwVanaf: eersteNieuwObject });
        if (r.verwijderd) console.log(`[saver] knipsel-resten opgeruimd: ${r.verwijderd} objecten, bronnen weg: ${r.bronnenWeg.length}`);
      } catch (err) {
        console.warn('[saver] knipsel-resten opruimen overgeslagen:', err?.message || err);
      }
    }
    // Capture photos in /Names /EmbeddedFiles; free streams of removed ones.
    // Before the cleanup below: the sync still reads the removed File
    // Attachment dicts, and it replaces the /EmbeddedFiles tree node, so the
    // old node goes on the cleanup list (else one orphan per save).
    const oudeEmbeddedFiles = pdfDocLib.catalog.lookup(PDFName.of('Names'))?.get?.(PDFName.of('EmbeddedFiles'));
    if (oudeEmbeddedFiles instanceof PDFRef) vervangenObjecten.push(oudeEmbeddedFiles);
    syncCaptureEmbeddedFiles(pdfDocLib, removedAnnotRefs);

    // Vervangen markeringen en hun appearances, antwoorden en popups, plus wat
    // deze save aanmaakte en niet gebruikte: weg als de trailer er niet meer
    // bij kan. save() schrijft het hele bestand opnieuw (niet incrementeel),
    // dus wat hier blijft staan, staat er na elke save opnieuw in.
    try {
      await pdfDocLib.flush();
      if (range) {
        // Reachability from the trailer passes objects the small document
        // left out: a gap there is expected, and only what a page's content
        // cannot use goes (saver/range-save.js).
        const magWeg = rangeCleanupGuard(pdfDocLib.context, vervangenObjecten, eersteNieuwObject);
        range.tracker.paused(() => ruimOnbereikbaarOp(pdfDocLib, vervangenObjecten, { nieuwVanaf: eersteNieuwObject, magWeg }));
      } else {
        ruimOnbereikbaarOp(pdfDocLib, vervangenObjecten, { nieuwVanaf: eersteNieuwObject });
      }
    } catch (err) {
      console.warn('[saver] vervangen annotaties opruimen overgeslagen:', err?.message || err);
    }

    // Save the PDF
    perfRecord('save.build', performance.now() - _svBuild);
    const _svSer = performance.now();
    // Incremental save: only the changed objects, appended. Vector snippets
    // burn into and clean up page content: those saves stay full rewrites.
    let increment = null;
    let appended = null;
    if (range) {
      // The whole-file save would have seen an object this one did not read:
      // it cannot promise the same result.
      const missed = range.tracker.missed;
      if (missed.size) return unsupported(missReason(missed, range.leftOut));
      if (!await prepareForWrite(pdfDocLib)) return unsupported('structure');
      const r = buildIncrement(pdfDocLib, { length: range.length, lastByte: range.lastByte }, incr.source, incr.snap, { free: true });
      if (missed.size) return unsupported(missReason(missed, range.leftOut));
      if (r.reason) {
        console.warn(`[saver] save by range not possible: ${r.reason}`);
        return unsupported(r.reason === 'pages' ? 'structure' : 'source');
      }
      if (preferRange && (incr.source.revisions + 1 >= MAX_REVISIONS
          || compactionDue(range.length + r.bytes.length, incr.source.base))) return unsupported('structure');
      increment = r.bytes;
      appended = r;
      console.info(`[saver] save by range: ${r.objects} objects written, ${r.freed.length} freed, ${increment.length} bytes appended`);
      if (range.measures.sheets) console.info(`[saver] save by range: ${range.measures.corrected} derived scale(s) on UserUnit sheets not read corrected (${range.measures.markups} looked at on ${range.measures.sheets} sheet(s), ${range.measures.ms.toFixed(1)} ms)`);
    } else if (incr && !heeftKnipsels && await prepareForWrite(pdfDocLib)) {
      const r = buildIncrement(pdfDocLib, existingPdfBytes, incr.source, incr.snap);
      if (r.reason) {
        console.info(`[saver] incremental save not possible (${r.reason}): full rewrite`);
      } else if (incr.source.revisions + 1 >= MAX_REVISIONS
          || compactionDue(existingPdfBytes.length + r.bytes.length, incr.source.base)) {
        console.info('[saver] appended updates have grown large: compacting with a full rewrite');
      } else {
        increment = r.bytes;
        console.info(`[saver] incremental save: ${r.objects} objects, ${increment.length} bytes appended; ${incr.schoon} unchanged pages kept`);
      }
    } else if (incr && heeftKnipsels) {
      console.info('[saver] incremental save not possible (vector snippets): full rewrite');
    }
    // A save by range has no whole result in memory: the native side joins
    // the source and the appended bytes.
    const savedBytes = range ? null : increment
      ? appendBytes(existingPdfBytes, increment)
      : protection ? await saveProtectedBytes(pdfDocLib, protection) : await pdfDocLib.save();
    perfRecord(increment ? 'save.serializeIncremental' : 'save.serialize', performance.now() - _svSer);
    const outputPath = saveAsPath || activeDoc?.saveTargetPath || currentPath;
    // Structural edits replace the PDF and often move its working path. A
    // serialization started before that replacement must not write old bytes.
    if (!stillCurrent() || !editsUnchanged()) throw changedDuringSave();
    if (alleenBytes) return savedBytes;

    // The version of the path this save started from: a page whose /Annots
    // the save left as they were keeps the places that held for it.
    const plekVoorSchrijven = { pad: currentPath || null, revisie: renderRevisieVan(currentPath) };
    // Temporarily release lock so we can write, then re-lock
    rewrittenSource = isTauri() && outputPath === currentPath;
    let finishSourceWrite = null;
    try {
      if (rewrittenSource) {
        const [bitmaps, tiles, progressive, orchestrator, renderer] = await Promise.all([
          import('./page-bitmap-cache.js'), import('./tile-cache.js'),
          import('./progressive-render.js'), import('./bitmap-orchestrator.js'),
          import('./renderer.js'),
        ]);
        if (!stillCurrent() || !editsUnchanged()) throw changedDuringSave();
        rendererForRefresh = renderer;
        finishSourceWrite = beginSourceWrite(outputPath);
        // The same clears as closing a tab on this path (render-cache-invalidation.js).
        clearRenderCachesForPath(outputPath, { bitmaps, tiles, progressive, orchestrator, renderer });
        // Render workers read the source file on demand and keep it open.
        // Close those handles before the atomic replace: a volume without
        // POSIX rename semantics refuses to replace an open file.
        if (nativePathAccess()) {
          try { await invoke('release_pdf_worker_files', { path: outputPath }); }
          catch (error) { console.warn('[saver] render workers kept the file open:', error); }
        }
      }
      const houdtSlot = () => pathInUse(outputPath)
        || (becomesFile && state.documents.includes(activeDoc));
      await unlockFile(outputPath);
      try {
        if (!stillCurrent() || !editsUnchanged()) throw changedDuringSave();
        const _svWrite = performance.now();
        if (range) {
          if (activeDoc._rangeSource !== rangeSource || (preferRange && getCachedPdfBytes(currentPath))) {
            throw changedDuringSave();
          }
          // Staged source + appended bytes into a new file, checked, then the
          // document replaced with it (DocumentPlugin.appendCommit); the open
          // document then reads the new file.
          const check = {
            base: range.length, startxref: range.source.startxref, pages: pdfDocLib.getPageCount(),
            objects: appended.objects, freed: appended.freed.length,
          };
          let generation;
          try {
            generation = await mobileDocumentAppend(currentPath, range.rangeSource.token, increment, check, { overwrite: overwriteChanged });
          } catch (error) {
            // The staged copy went from under the open set since it was last
            // read: staged again (the same bytes: its size is checked), and
            // the save tried once more. Else: open the set again.
            if (!stagedCopyGone(error)) throw error;
            try {
              await range.rangeSource.stageAgain();
              generation = await mobileDocumentAppend(currentPath, range.rangeSource.token, increment, check, { overwrite: overwriteChanged });
            } catch (again) {
              if (stagedCopyGone(again)) throw new Error(setOpenAgainMessage());
              throw again;
            }
          }
          perfRecord('save.write', performance.now() - _svWrite);
          // Written over a drawing that was opened by itself, where a set
          // folder would have had it swapped in: said once, after the save.
          if (generation?.folderHint) {
            setTimeout(() => {
              import('../mobile/set-folder-hint.js').then((m) => m.offerSetFolderHint(generation))
                .catch((e) => console.warn('[saver] set folder hint failed:', e?.message ?? e));
            }, 1200);
          }
          try {
            await adoptSavedGeneration(activeDoc, range.rangeSource, generation);
            sourcePdf = activeDoc.pdfDoc;
          } catch (error) {
            // The file is saved, but this document still reads the version
            // before it: a next save by range would append to that one.
            activeDoc._rangeSaveStale = true;
            refreshFailure = error;
            console.error('[saver] PDF saved, but the document could not move to the saved file:', error);
          }
        } else {
          // What the output file held when the editor last read or wrote it
          // (disk-identity.js): the native side replaces the file only if it
          // still is that file, and refuses otherwise. Only for the
          // document's own file: Save As writes where the user said, over
          // whatever the file dialog had them confirm.
          const ownFile = outputPath === currentPath || outputPath === activeDoc?.saveTargetPath;
          const expect = overwriteChanged || !ownFile ? null : diskIdentityOf(outputPath);
          let whole = !increment;
          if (increment) {
            try {
              await appendBinaryFileAtomic(outputPath, existingPdfBytes, increment);
            } catch (appendErr) {
              if (!String(appendErr?.message || appendErr).includes('append-mismatch')) throw appendErr;
              // The file is not the bytes this append was built on. That is
              // the editor's own doing after an edit that changed the
              // document's bytes in memory only (find and replace): the file
              // is then still the one last read, and the whole result is
              // written, checked against it. Anything else means another
              // program changed the file: never written over here.
              if (!overwriteChanged && !expect) throw asChangedOnDisk(appendErr, outputPath);
              console.info('[saver] the file is not the base of the appended update: writing the whole file');
              whole = true;
            }
          }
          if (whole) await writeBinaryFileAtomic(outputPath, savedBytes, expect ? { expect } : undefined);
          // The file holds these bytes from this moment: known at once,
          // before anything else that can fail, so that the next save never
          // takes this one for another program's.
          rememberDiskIdentity(outputPath, savedBytes);
        }
        if (!range) perfRecord('save.write', performance.now() - _svWrite);
        _svAfter = performance.now();
      } catch (writeErr) {
        // Re-lock before reporting error
        if (houdtSlot()) await lockFile(outputPath);
        // Changed by another program or person since it was opened: nothing
        // was written. Told to savePDF, which asks the user what to do.
        if (isChangedOnDisk(writeErr)) throw asChangedOnDisk(writeErr, outputPath);
        const msg = writeErr?.message || String(writeErr);
        // A save by range refused before it wrote anything: too little room.
        const short = range ? spaceShortfall(msg) : null;
        if (short) {
          const mb = (n) => Math.ceil(n / 1048576);
          throw new Error(i18next.t('tabletSaveNoSpace', {
            needed: mb(short.needed), free: mb(short.free),
            defaultValue: 'There is not enough free space on this tablet to save this set: {{needed}} MB needed, {{free}} MB free. Free up space and save again. Your markups are kept in recovery.',
          }));
        }
        if (msg.includes('denied') || msg.includes('locked') || msg.includes('sharing') || msg.includes('used by another')) {
          throw new Error(i18next.t('fileLocked', { defaultValue: 'The file is being used by another application. Please close it and try again.' }));
        }
        throw writeErr;
      }
      // Lock the file again only for a tab that still has it: not for a tab
      // closed during the write, nor for a copy written elsewhere.
      if (houdtSlot()) await lockFile(outputPath);

      // De paginaschalen staan nu in de PDF: de oude localStorage-schaal van
      // dit bestand zou ze bij de volgende opening anders weer aanvullen.
      if (doc.pageScales && Object.keys(doc.pageScales).length) {
        const { vergeetLegacySchaal } = await import('../annotations/pagina-schaal.js');
        vergeetLegacySchaal(currentPath);
        if (outputPath !== currentPath) vergeetLegacySchaal(outputPath);
      }

      // Invalidate native caches before releasing the UI paint gate.
      if (nativePathAccess()) {
        // The render workers' file handles were released before the write:
        // their cache invalidation need not hold up the save.
        try { await invoke('invalidate_pdf_cache', { path: outputPath, background: true }); }
        catch (error) {
          refreshFailure = error;
          console.error('[saver] PDF saved, but native view refresh failed:', error);
        }
      }
    } finally {
      finishSourceWrite?.();
    }

    // Update cache so subsequent saves use the latest PDF as base (a save by
    // range: the document's range source is the saved file now).
    if (savedBytes) {
      // Both pdf-lib and appendBytes return a fresh Uint8Array. The writer
      // only reads it, and reloadFromBytes passes a copy to PDF.js. Keep
      // this buffer instead of allocating another copy of the entire set.
      setCachedPdfBytes(outputPath, savedBytes);
      if (activeDoc) {
        activeDoc._saveBaseline = nieuweBasis
          ? { path: outputPath, bytes: new WeakRef(savedBytes), docHash: nieuweBasis.docHash, pages: nieuweBasis.pages }
          : null;
      }
    } else if (activeDoc) {
      activeDoc._saveBaseline = null;
    }
    // A close/reload during the atomic write cannot be undone here. Keep the
    // new live document dirty, and never publish the old save as its state.
    if (!stillCurrent() || !editsUnchanged()) throw changedDuringSave();
    if (increment && savedBytes) shareOpenedPrefix(activeDoc, existingPdfBytes, savedBytes);
    // The file now carries the page scales just written (/VP). Read them back
    // as a reopen would, so the document's view of "the PDF's scale" (used
    // where a page has no entry of its own, and by Undo of a scale change)
    // matches the bytes on disk rather than the file as it was opened. Only
    // for a save that stands, and never over a viewport read still running
    // (a page change reads the new page order's viewports itself).
    if (activeDoc) {
      try {
        const vp = await import('./pdf-viewports.js');
        if (!vp.viewportLezingLoopt(activeDoc)) {
          vp.rondViewportLezingAf(activeDoc, vp.beginViewportLezing(activeDoc), vp.leesPdfViewports(pdfDocLib));
        }
      } catch (error) {
        console.warn('[saver] page scales not re-read after save:', error);
      }
    }

    if (activeDoc.pdfaCompliance) {
      activeDoc.pdfaCompliance = null;
      if (getActiveDocument() === activeDoc) hidePdfABar();
    }

    // Mark document as saved
    markDocumentSaved(activeDoc);
    // What a tablet remembers of the drawing outside the PDF (sheet names
    // kept on the tablet, "Not now") goes by the file's bytes: it follows
    // the drawing to the file just written (sets/sheet-names-app.js).
    if (activeDoc._sheetNamesLoad) {
      import('../sets/sheet-names-app.js')
        .then((m) => m.followSavedDocument(activeDoc, { bytes: savedBytes || null, saveAs: !!saveAsPath }))
        .catch((error) => console.warn('[saver] sheet names did not follow the save:', error?.message ?? error));
    }

    // Vastgezette knipsels staan nu in de pagina-inhoud van outputPath. Zie
    // alInBasis(): een volgende save op die basis tekent ze niet nogmaals.
    if (activeDoc) markeerGebakken(activeDoc.annotations, outputPath);

    // Ingebakken text-edits zijn nu deel van het bestand: markeer ze als
    // 'baked' zodat een volgende save ze niet NOGMAALS inbakt (dubbele
    // tekstlagen in het bestand, oud/nieuw dat bij zoomen door elkaar
    // glitcht). De painter blijft ze tekenen (identieke pixels bovenop de
    // ingebakken versie) en bij herbewerken vervalt de markering zodat de
    // wijziging weer meegaat in de volgende save.
    let textEditsGebakken = false;
    if (activeDoc && Array.isArray(activeDoc.textEdits)) {
      for (const te of activeDoc.textEdits) {
        te.baked = true;
        // Bake-administratie van de text-edit-saver pas na een GESLAAGDE save
        // promoveren: bakedNewText (wat er nu in het bestand staat) en
        // inplaceBaked (regels + ankers van de in-place-route, zodat een
        // her-bewerking ze bij de volgende save opnieuw kan knippen).
        if (te._pendingBakeInfo) {
          te.bakedNewText = te._pendingBakeInfo.bakedNewText;
          if (te._pendingBakeInfo.inplaceBaked) te.inplaceBaked = te._pendingBakeInfo.inplaceBaked;
          else delete te.inplaceBaked;
          delete te._pendingBakeInfo;
          textEditsGebakken = true;
        }
      }
    }

    // ── Structurele verversing na het inbakken van text-edits ──
    // Na de save staat de bewerkte tekst ÍN het bestand, maar de in-memory
    // PDF.js-doc en alle bitmap-/tegelcaches renderen nog de OUDE content
    // stream; elke zoom/scroll levert dan vers "oud" beeld dat de painter
    // moet afdekken — een blijvende glitchbron. Herlaad daarom het document
    // uit de zojuist geschreven bytes via hetzelfde beproefde pad als
    // pagina-invoegen/-verwijderen/bijsnijden (reloadFromBytes; issue-#247-
    // patroon: verse temp-werkkopie → alle path-keyed caches koud, Ctrl+S
    // blijft via saveTargetPath naar het echte bestand schrijven). De
    // gebakken text-edit-records zijn daarna overbodig — pixels én tekst
    // zitten in het bestand — en de tekstlaag toont de nieuwe tekst als
    // gewone paginatekst, direct opnieuw bewerkbaar.
    // Written: markups read meanwhile may enter the model (the refresh
    // below renders pages, which waits for their markups).
    releaseMarkupReads?.();
    // The bytes just written carry the in-app page rotations as /Rotate. When
    // they are the base of the next save (same-path save), or the reload
    // below makes them the base, the rotations are part of the file now: the
    // document reloads from them with no in-app rotation left, or the next
    // save would add each rotation a second time.
    const rotatiesInBestand = heeftAppRotatie(activeDoc) && outputPath === currentPath;
    const herladen = !saveAsPath && activeDoc && (textEditsGebakken || rotatiesInBestand);
    // A rewritten annotation has a new PDF reference in the bytes just
    // written. Its provenance follows those bytes only when they are the base
    // of the next save: written to the document's own path, the file the
    // caller makes it (Save As), or reloaded below. A save to the original
    // file of a working copy keeps saving from that copy, whose references
    // still hold.
    // The places in /Annots of the markups of another program follow too:
    // where this save put each one, for the version of `pad` the write made
    // (a tablet or desktop write moves the path to a new render revision; a
    // browser save keeps it).
    const bronnenVolgen = (pad) => {
      for (const { model, ref, nm } of rewrittenSources) model.pdfSource = { ref, modelId: model.id, nm };
      volgExtBronNaOpslaan(activeDoc, rewrittenSources.map((r) => r.model), {
        pad: pad || null, revisie: renderRevisieVan(pad), perPagina: extPlekken, eerder: plekVoorSchrijven,
      });
    };
    if (outputPath === currentPath || becomesFile) bronnenVolgen(outputPath);
    if (herladen) {
      const refreshSnapshot = saveEditSnapshot(activeDoc);
      try {
        const { reloadFromBytes } = await import('./page-manager.js');
        if (saveEditSnapshot(activeDoc) !== refreshSnapshot) {
          activeDoc.modified = true;
          activeDoc.savedUndoStackLength = -1;
          throw changedDuringSave();
        }
        // Same page under a new working copy: the sheet keeps its zoom and
        // its last frame until the copy is rendered (pdf-viewport.js). The
        // reload consumes the continuation; drop it either way, so a later
        // tab switch can never take it.
        const vervolg = activeDoc.viewMode !== 'continuous' && getActiveDocument() === activeDoc
          ? await import('./pdf-viewport.js')
          : null;
        vervolg?.continueViewOnNextLoad();
        try {
          await reloadFromBytes(
            savedBytes,
            activeDoc.annotations,
            {},
            activeDoc.currentPage,
            null,
            activeDoc,
          );
        } finally {
          vervolg?.dropViewContinuation();
        }
        if (outputPath !== currentPath && !becomesFile) bronnenVolgen(activeDoc.filePath);
        const unchangedDuringReload = saveEditSnapshot(activeDoc) === refreshSnapshot;
        // De herlaad zet het document op een verse werkkopie met deze bytes
        // als basis: daar staan de vastgezette knipsels dus ook in.
        markeerGebakken(activeDoc.annotations, activeDoc.filePath);
        // Pas NA een geslaagde herlaad zijn de records overbodig. Mislukt de
        // herlaad, dan blijven ze (als 'baked') staan: de painter tekent de
        // nieuwe tekst dan nog steeds over de oude render heen, in plaats
        // van dat de bewerking uit beeld verdwijnt terwijl ze wél in het
        // bestand staat. (#345)
        if (unchangedDuringReload) {
          if (textEditsGebakken) activeDoc.textEdits = [];
          // reloadFromBytes is voor structurele edits en markeert het document
          // als gewijzigd; deze save heeft alles net weggeschreven.
          markDocumentSaved(activeDoc);
        } else {
          activeDoc.modified = true;
          activeDoc.savedUndoStackLength = -1;
        }
      } catch (reloadErr) {
        console.warn(
          '[saver] Verversing na text-edit-save mislukt (weergave kan de oude ' +
          'render tonen tot heropenen):', reloadErr,
        );
      }
    }

    if (refreshFailure) {
      showMessage(i18next.t('savedViewRefreshFailed', {
        defaultValue: 'PDF saved, but the view could not refresh. Reopen the document to see the latest version.',
      }));
    } else if (rewrittenSource && !herladen && stillCurrent()
        && getActiveDocument() === activeDoc && rendererForRefresh) {
      refreshVisibleSource(rendererForRefresh, activeDoc);
    }
    if (_svAfter) perfRecord('save.afterWrite', performance.now() - _svAfter);
    return true;
  } catch (error) {
    if (extract) throw error;
    if (rewrittenSource && rendererForRefresh && stillCurrent() && getActiveDocument() === activeDoc) {
      refreshVisibleSource(rendererForRefresh, activeDoc);
    }
    // Only a save has someone waiting for the refusal (savePDFNow); a call
    // for the bytes alone resolves to null like any other failure.
    if (!alleenBytes && isChangedOnDisk(error)) {
      console.warn('[saver] not saved: the file changed on disk since it was opened');
      changedOnDiskRefusals.set(activeDoc, asChangedOnDisk(error, saveAsPath || activeDoc?.saveTargetPath || currentPath));
      return false;
    }
    // A large file read by range was written in place by another program:
    // the version this window opened cannot be read any more (file-range.js),
    // so no save of it can work, here or to a copy. Its own case, with its
    // own choices, not the refusal of a write.
    if (!alleenBytes && sourceChanged(error)) {
      console.warn('[saver] not saved: the opened version of the file can no longer be read');
      changedOnDiskRefusals.set(activeDoc, asChangedOnDisk(error, activeDoc?.saveTargetPath || currentPath, 'unreadable'));
      return false;
    }
    console.error('Error saving PDF:', error);
    noteFileFailure('file.save-failed', error);
    // The provider refused to write the drawing (read-only here): a copy is
    // offered instead of the raw words, once this save has ended.
    if (isMobilePlatform() && !saveAsPath) {
      const ro = await import('../mobile/read-only-document.js');
      if (ro.isReadOnlyRefusal(error)) {
        ro.markReadOnly(activeDoc);
        readOnlySaveDeps(activeDoc)
          .then(async (deps) => ro.offerCopyAfterRefusal(activeDoc, { ...deps, ask: (await import('../mobile/ask-choice.js')).askChoice }))
          .catch((e) => console.warn('[saver] read-only copy offer failed:', e));
        return false;
      }
    }
    const failure = saveFailureMessage(error);
    showMessage(i18next.t(failure.key, failure.values));
    return false;
  } finally {
    releaseMarkupReads?.();
    hideLoading();
  }
}




// Save As - prompt for new file path. `suggestedPath`: the path the file
// dialog starts with, in place of the document's own (a copy beside a file
// that changed on disk, changed-on-disk.js).
export async function savePDFAs(doc = getActiveDocument(), { suggestedPath = null } = {}) {
  if (!doc?.pdfDoc) {
    showMessage(i18next.t('noPdfLoaded'));
    return false;
  }

  // Standaard het eigen pad. Een naamloos document staat in een tijdelijk
  // bestand: stel dan de tabbladnaam met .pdf voor in een normale map.
  const currentPath = doc?.filePath;
  let map = null;
  if (doc?.isUntitled && !doc._voorgesteldeMap) {
    try { map = await window.__TAURI__?.path?.documentDir?.(); } catch { map = null; }
  }
  const { opslaanAlsStandaardPad } = await import('./handtekeningen/opslaan.js');
  const defaultPath = suggestedPath || opslaanAlsStandaardPad(doc, map);

  const savePath = await saveFileDialog(defaultPath);

  if (savePath) {
    const wasUntitled = !!doc?.isUntitled || !currentPath;
    const tempPath = (doc?.isUntitled || doc?._renderTemp) ? currentPath : null;
    const oldTarget = doc?.saveTargetPath || null;
    const success = await savePDF(savePath, { becomesFile: true }, doc);

    // If saved to a new path, update the current path and UI
    if (success && savePath !== currentPath) {
      // Clean up the in-memory original-bytes cache for untitled docs.
      if (doc && wasUntitled) {
        const memKey = `__memory__${doc.id}`;
        const { clearCachedPdfBytes } = await import('./loader.js');
        clearCachedPdfBytes(memKey);
      }

      if (doc) {
        doc.filePath = savePath;
        doc.fileName = savePath ? documentName(savePath) : 'Untitled';
        doc.isUntitled = false; // now a real, user-chosen file
        doc.saveTargetPath = null; // lives at its real path now; no separate save target
        doc._renderTemp = false;
        documentPathChanged(doc, currentPath, savePath);
        // The tab left its old file: release it unless another tab has it.
        for (const old of new Set([currentPath, oldTarget])) {
          if (old && old !== savePath) await unlockIfUnused(old);
        }
        // The new file is the base of the next save and holds the rotations.
        try { await rotationsIntoSavedBase(doc); }
        catch (e) { console.warn('[save-as] reload after rotated save failed:', e); }
      }
      updateWindowTitle();
      // Session now contains the new path (debounced persist).
      window.__OPDS_SESSION_SAVE__?.();

      // Delete the temp backing file now that the doc lives at its real path.
      if (tempPath) {
        try {
          if (window.__TAURI__?.fs?.remove) await window.__TAURI__.fs.remove(tempPath);
        } catch (e) { console.warn('[blank-pdf] temp cleanup failed:', e); }
      }
      // And every other working file the app made for this document (the PDF
      // of an imported drawing, earlier `opds-edit` copies) that it no longer
      // refers to (#400).
      if (doc) {
        try {
          const { losgelatenWerkbestanden, ruimWerkbestandenOp } = await import('./document-release.js');
          await ruimWerkbestandenOp(doc, losgelatenWerkbestanden(doc, state.documents.filter((d) => d !== doc)));
        } catch (e) { console.warn('[save-as] working files not removed:', e); }
      }
    }
    return success || false;
  }
  return false;
}
