import { createSignal, batch, untrack } from 'solid-js';
import { typedNumber, entryDecimalMark } from '../../core/typed-number.js';
import { viewportRatioCommit } from '../../annotations/legacy-viewport-scale.js';
import { isThousandsGroup } from '../../core/typed-decimal.js';
import { documentFileRows } from '../../core/document-name.js';
import { DRAFTING_RULE_TYPES, effectiveDraftingLineWidth } from '../../annotations/drafting-rules.js';
import { createStore, $RAW } from 'solid-js/store';
import { state, getActiveDocument } from '../../core/state.js';
import {
  recordPropertyChange,
  recordModify,
  recordBulkModify,
  recordBulkPropertyChange,
  recordMeasureScale,
  beginUndoTransaction,
  endUndoTransaction,
} from '../../core/undo-manager.js';
import { cloneAnnotation } from '../../annotations/factory.js';
import { STROKE_COLOR_TYPES } from '../../annotations/stroke-color-types.js';
import { ondersteuntKruis, kruisZichtbaarVoorSelectie } from '../../annotations/kruis-geometrie.js';
import { redrawAnnotations, redrawContinuous } from '../../annotations/rendering.js';
import { computeTextboxContentHeight } from '../../annotations/rendering/shapes.js';
import { formatDate, getTypeDisplayName, getAnnotationDisplayName } from '../../utils/helpers.js';
import { isTextAnchored, isFoldedChild } from '../../annotations/corrections/model.js';
import { getAnnotationType } from '../../plugins/annotation-type-registry.js';
import { getPropertyPanel } from '../../plugins/property-panel-registry.js';
import { fireSelectionChange } from '../../plugins/selection-listener-registry.js';
import i18next from '../../i18n/config.js';
import { DOC_INFO_EMPTY, formatDocPages, formatPageSizeMm, createLatestOnly } from './doc-info-format.js';
import { syncDocScale } from '../../annotations/scale-bar.js';
import { pixelsPerUnitFor } from '../../annotations/scale-region.js';
import { geldigeSchaal } from '../../annotations/schaal-op-punt.js';
import { STAVENREEKS_DEFAULTS } from '../../annotations/stavenreeks.js';
import { BETONBALK_DEFAULTS, BETONBALK_BREEDTE_RANGE, BETONBALK_HOOGTE_RANGE, BETONBALK_LIJNSTIJLEN } from '../../annotations/betonbalk.js';
import { setBetonbalkLastProfiel } from './betonbalkStore.js';
import { zetRanddikte } from '../../annotations/rendering/textbox-layout.js';
import {
  SYSTEEMRASTER_DEFAULTS, SYSTEEMRASTER_PLAAT_RANGE, SYSTEEMRASTER_RANDCONDITIES,
  resolveSysteem, paneelKey, setEdgeProfiel, setPaneelType, setPaneelComponent,
  setRandProfiel, updateSparing, addSparing, systeemSparingen, sparingRegime,
  buildSysteemraster,
} from '../../annotations/systeemraster.js';
import { systeemrasterBuildOpts } from '../../annotations/systeemraster-scale.js';
import { createDefaultPaneelTypen } from '../../annotations/systeem-typen.js';
import {
  getSysteemTypeById, getSysteemTypenData, updateSysteemType,
} from '../../annotations/systeem-typen-registry.js';
import { DISPLAY_UNITS } from '../../annotations/measure-precision.js';
import { canDisplayMeasurement, withScaleSources, setMarkupDisplayUnit, recalculateAllMeasurements, calculateArea, calculatePerimeter, calculateDistance, formatMeasurement, formatDimensionText, getMeasureScale, refreshMeasureExtras } from '../../annotations/measurement.js';
import { BASE_MEASURE_TYPES, setMeasureExtraProp, effectiveCaption, measureKindType } from '../../annotations/measure-extras.js';
import { fittingsText, runQuantitiesText } from '../../annotations/raceway.js';
import {
  isRuimteVlak, isRuimteTag, ruimteVanTag, tagWeergaveParams, tagWijziging,
} from '../../plattegrond/ruimte-koppeling.js';
import { applyTemplateRealSize } from '../../symbols/real-size.js';
import { applyStampLineWidth, applyStampColor, stampLineWidthOf } from '../../annotations/stamp-line-width.js';
import { pendingParams, setPendingParams } from './parametricSymbolStore.js';
import { klemMaat, leesMaatInvoer, toonMaat, veiligeVerhouding, RECHTHOEK_VORMEN } from '../../annotations/minimummaat.js';
import { hasFill, kanZonderRand } from '../../annotations/fill-utils.js';
import { LINE_STYLE_TYPES } from '../../annotations/line-styles.js';
import { zetLijnstijl } from '../../annotations/custom-style-prefs.js';
import { annotationsInDocument, sharedLayerId } from '../../annotations/annotatie-lagen.js';
import { herrekenExtMaat, extSchaalLabel } from '../../annotations/ext-measure.js';

// Types whose single 'color' control IS their stroke colour and which render
// via `strokeColor || color`. For these, the 'color' control must mirror onto
// strokeColor or a stale strokeColor would override the change (the reported
// "polyline colour change does nothing" bug).
const _STROKE_COLOR_DRIVEN = new Set([
  'parametricSymbol', 'polyline', 'cloudPolyline', 'spline', 'splineArrow', 'draw',
]);

// For line/shape markups the list's colour and the rendered outline are
// the same property. Text boxes/callouts keep their text colour separate.
const _OUTLINE_MARKUP_TYPES = new Set([
  ..._STROKE_COLOR_DRIVEN, 'line', 'arrow', 'box', 'circle', 'polygon', 'cloud',
  'filledArea', 'measureDistance', 'measureArea', 'measurePerimeter',
]);

function applyStrokeColour(ann, value) {
  ann.strokeColor = value;
  if (_OUTLINE_MARKUP_TYPES.has(ann.type)) ann.color = value;
}

// Panel visibility and collapsed state
const [panelVisible, setPanelVisible] = createSignal(true);
const [panelCollapsed, setPanelCollapsed] = createSignal(false);

// Panel mode: 'none' | 'annotation' | 'multi' | 'textEdit'
const [panelMode, setPanelMode] = createSignal('none');

// Telt op bij elke nieuwe selectie in het paneel, zodat velden die zelf uit
// de selectie lezen (de laag) opnieuw rekenen, ook als een tweede meervoudige
// selectie even groot is als de eerste.
const [selectionRev, setSelectionRev] = createSignal(0);
const bumpSelection = () => setSelectionRev((v) => v + 1);

// Tekstvelden die bij een meervoudige selectie leeg blijven als de waarden
// verschillen; de vlag zegt het paneel dat het "gemengd" moet tonen.
const MIXED_FLAG = { subject: 'subjectMixed', author: 'authorMixed', altText: 'altTextMixed', text: 'textMixed' };

// Collapsed sections tracking. Persisted in preferences so that once the user
// collapses a section it STAYS collapsed (default-off) across selections and
// app restarts, until they expand it again. The signal drives reactive UI;
// preferences is the durable store. Seeded lazily via hydrateCollapsedSections()
// on panel mount (preferences load after this module evaluates).
const [collapsedSections, setCollapsedSections] = createSignal({});

// Re-seed the collapsed-section state from saved preferences. Called when the
// properties panel mounts, by which point preferences have been loaded.
export function hydrateCollapsedSections() {
  const saved = state.preferences && state.preferences.collapsedPropSections;
  if (saved && typeof saved === 'object') setCollapsedSections({ ...saved });
}

// The panel holds its own copy of a markup's objects (replies, params, run
// settings), never the objects themselves. This store is read-only, and the
// first store that reads an object makes the proxy every store hands out for
// it: had the panel read a markup's replies first, adding a reply through the
// document state was dropped ("Cannot mutate a Store directly").
function panelCopy(value) {
  if (Array.isArray(value)) return value.map(panelCopy);
  if (value && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = panelCopy(value[key]);
    return copy;
  }
  return value;
}

// Annotation properties store
const [annotProps, setAnnotProps] = createStore({
  id: '',
  type: '',
  typeDisplay: '',
  subject: '',
  ifcCategory: '',
  author: '',
  created: '',
  modified: '',
  locked: false,
  printable: true,
  readOnly: false,
  marked: false,
  altText: '',
  status: 'none',
  statusBy: '',
  statusAt: '',
  color: '#000000',
  fillColor: null,
  strokeColor: '#000000',
  textColor: '#000000',
  lineWidth: 3,
  opacity: 100,
  icon: 'comment',
  borderStyle: 'solid',
  lineStyleId: '',
  cross: false,
  text: '',
  fontSize: 16,
  fontFamily: 'Arial',
  textFontSize: 14,
  fontBold: false,
  fontItalic: false,
  fontUnderline: false,
  fontStrikethrough: false,
  textAlign: 'left',
  lineSpacing: '1.5',
  rotation: 0,
  imageWidth: 0,
  imageHeight: 0,
  imageRotation: 0,
  lockAspectRatio: false,
  linkedPath: '',
  tintColor: '',
  cropLeft: 0,
  cropTop: 0,
  cropRight: 0,
  cropBottom: 0,
  startHead: 'none',
  endHead: 'open',
  headSize: 12,
  arrowLength: '',
  measureScale: 0,
  extScaleLabel: '',
  measureUnit: '',
  measureDisplayUnit: 'auto',
  allMeasurements: false,
  measurePrecision: 2,
  measureName: '',
  dimType: '',
  styleType: '',
  dimExtension: true,
  dimShowUnit: true,
  measureShowLabel: true,
  measureKindType: '',
  raceway: null,
  measureFittingsText: '',
  measureBendText: '',
  measureRunText: '',
  measureDepth: '',
  measureDepthUnit: '',
  measureSlopeMode: '',
  measureSlope: '',
  measureShowSegments: false,
  measureShowCentroid: false,
  measureCaption: [],
  measureExtraValues: '',
  isRuimte: false,
  opsRuimteNummer: '',
  ruimteOppervlakte: '',
  dimLineOvershootMm: '',
  dimExtGapMm: '',
  dimExtOvershootMm: '',
  scaleBarUnit: 'mm',
  scaleBarTotalUnits: 5000,
  scaleBarDivisions: 5,
  scaleBarHeight: 14,
  srCount: 3,
  srLineTail: STAVENREEKS_DEFAULTS.lineTail,
  srFontSize: STAVENREEKS_DEFAULTS.fontSize,
  srDiameter: 12,
  srBarLengthMm: 0,
  srLegDir: 'down-left',
  srLegLength: 24,
  srLabelSide: 'end',
  symbolId: '',
  params: {},
  // Gevelelement: het geselecteerde onderdeel (stijl/paneel) of null.
  gevelSub: null,
  replies: [],
  multiCount: 0,
  subjectMixed: false,
  authorMixed: false,
  altTextMixed: false,
  textMixed: false,
});

// Section visibility store
const [sectionVis, setSectionVis] = createStore({
  general: false,
  replies: false,
  appearance: false,
  lineEndings: false,
  dimensions: false,
  textFormat: false,
  paragraph: false,
  content: false,
  measurement: false,
  scaleBar: false,
  image: false,
  actions: false,
  customFields: false,
  // Sub-group visibility
  iconGroup: false,
  fillColorGroup: false,
  strokeColorGroup: false,
  strokeNoneAllowed: false,
  colorGroup: false,
  lineWidthGroup: false,
  borderStyleGroup: false,
  lineStyleGroup: false,
  textGroup: false,
  fontSizeGroup: false,
  opacityGroup: true,
  rotationGroup: false,
});

// Document info store
const [docInfo, setDocInfo] = createStore({
  filename: '-',
  filepath: '-',
  pages: '-',
  pageSize: '-',
  title: '-',
  author: '-',
  subject: '-',
  creator: '-',
  producer: '-',
  version: '-',
  annotCount: '0',
  annotPage: '0',
});

// Custom fields from plugin annotation types
const [customFieldsDef, setCustomFieldsDef] = createSignal([]);

// Custom plugin property-panel renderer (full DOM-based, ipv text-only fields).
// When non-null, plugin renders the entire panel-body for its annotation type.
const [customPanelRender, setCustomPanelRender] = createSignal(null);

// Plugin-driven hide of the native eigenschappen-paneel. When true, the host
// PropertiesPanel renders nothing — plugin owns all controls (e.g. inside
// its own tool-palette). Always restored to false on plugin-deactivate.
const [nativePanelHidden, setNativePanelHidden] = createSignal(false);
export { nativePanelHidden, setNativePanelHidden };

// Current annotation reference for write-back
let currentAnnotation = null;

function refreshMarkupColourList(key) {
  if (key !== 'color' && key !== 'strokeColor') return;
  import('../../ui/panels/annotations-list.js').then(m => m.updateAnnotationsList()).catch(() => {});
}

function redraw() {
  if (getActiveDocument()?.viewMode === 'continuous') {
    redrawContinuous();
  } else {
    redrawAnnotations();
  }
}

// Compute section visibility based on annotation type
function computeSectionVisibility(type) {
  const isTextbox = ['textbox', 'callout'].includes(type);
  // Een invoegteken (#508) heeft de ingevoegde tekst als inhoud.
  const isTextContent = type === 'text' || type === 'comment' || type === 'caret';
  const isImage = type === 'image';
  const isArrow = type === 'arrow';
  const isLineOrArrow = type === 'arrow' || type === 'line';
  const isTextMarkup = isTextAnchored({ type });
  const hideLineWidth = ['highlight', 'comment', 'image', 'textHighlight', 'caret'].includes(type);
  const hasFillColor = ['highlight', 'box', 'circle', 'polygon', 'cloud', 'textbox', 'callout', 'arrow', 'line', 'measureArea', 'filledArea'].includes(type);
  const hideColor = ['line', 'arrow', 'box', 'circle', 'draw', 'highlight', 'image', 'textbox', 'callout', 'polygon', 'cloud', 'measureDistance', 'measureArea', 'measurePerimeter', 'filledArea'].includes(type);
  const hasBorderStyle = ['textbox', 'callout', 'arrow', 'line', 'box', 'circle', 'polygon', 'cloud', 'draw', 'polyline', 'splineArrow', 'measureDistance', 'measureArea', 'measurePerimeter', 'filledArea'].includes(type);
  const hasHatchPattern = ['box', 'circle', 'polygon', 'cloud', 'measureArea', 'filledArea'].includes(type);
  const hasRotation = ['box', 'circle', 'polygon', 'cloud', 'highlight', 'redaction', 'comment', 'stamp', 'signature'].includes(type);
  const isMeasurement = ['measureDistance', 'measureArea', 'measurePerimeter'].includes(type);
  const isScaleBar = type === 'scaleBar';
  const typeHandler = getAnnotationType(type);
  const hasCustomFields = !!(typeHandler && typeHandler.editableFields && typeHandler.editableFields.length > 0);
  if (hasCustomFields) {
    setCustomFieldsDef(typeHandler.editableFields);
  } else {
    setCustomFieldsDef([]);
  }

  setSectionVis({
    general: true,
    replies: !isScaleBar,
    appearance: !isScaleBar,
    lineEndings: isArrow || type === 'splineArrow' || type === 'measureDistance' || type === 'measurePerimeter',
    dimensions: isLineOrArrow,
    measurement: isMeasurement,
    scaleBar: isScaleBar,
    textFormat: isTextbox,
    paragraph: isTextbox,
    content: isTextContent,
    image: isImage,
    actions: true,
    customFields: hasCustomFields,
    iconGroup: type === 'comment',
    fillColorGroup: hasFillColor,
    // A polygon and a cloud too: they were left out here (not on the toolbar),
    // so a single one had no outline colour in the pane.
    strokeColorGroup: STROKE_COLOR_TYPES.has(type),
    strokeNoneAllowed: kanZonderRand(type),
    colorGroup: !hideColor || isTextMarkup,
    lineWidthGroup: !hideLineWidth,
    borderStyleGroup: hasBorderStyle,
    lineStyleGroup: LINE_STYLE_TYPES.has(type),
    hatchPatternGroup: hasHatchPattern,
    crossGroup: ondersteuntKruis(type),
    textGroup: isTextContent,
    fontSizeGroup: type === 'text',
    opacityGroup: !isScaleBar,
    rotationGroup: hasRotation,
  });
}

// Show properties for a single annotation
export function storeShowProperties(annotation) {
  // De doorhaling van een vervanging (#508) wordt getekend en opgeslagen in de
  // kleur van haar invoegteken: het paneel bewerkt dus het invoegteken.
  const _corrDoc = getActiveDocument();
  if (_corrDoc && isFoldedChild(annotation, _corrDoc.annotations)) {
    annotation = _corrDoc.annotations.find(a => a.id === annotation.inReplyTo) || annotation;
  }
  if (entryRun && (entryRun.ids.length !== 1 || entryRun.ids[0] !== annotation?.id)) entryRun = null;
  currentAnnotation = annotation;
  // Fire plugin selection-listeners (separate from property-panel-registry):
  // gives plugins a direct channel to react to selection without scraping DOM.
  fireSelectionChange(annotation);
  const isLocked = annotation.locked || false;

  setAnnotProps({
    id: annotation.id || '',
    type: annotation.type,
    typeDisplay: getAnnotationDisplayName(annotation, getActiveDocument()?.annotations),
    subject: annotation.subject || '',
    author: annotation.author || state.defaultAuthor,
    created: formatDate(annotation.createdAt),
    modified: formatDate(annotation.modifiedAt),
    locked: isLocked,
    printable: annotation.printable !== false,
    readOnly: annotation.readOnly || false,
    marked: annotation.marked || false,
    altText: annotation.altText || '',
    status: annotation.status || 'none',
    statusBy: annotation.statusBy || '',
    statusAt: annotation.statusAt ? formatDate(annotation.statusAt) : '',
    ifcCategory: annotation.ifcCategory || '',
    color: annotation.color || '#000000',
    fillColor: shownProp('fillColor', annotation.fillColor),
    strokeColor: annotation.strokeColor || annotation.color || '#000000',
    textColor: annotation.textColor || annotation.color || '#000000',
    // NL-tekenwerkcomponenten zonder eigen lineWidth tonen hun GEËRFDE
    // (tekeningtype-)dikte in plaats van de generieke 3. Een stempel toont de
    // dikte die ZIJN SVG nu werkelijk oplevert, anders springt de lijn zodra
    // de gebruiker het veld voor het eerst aanraakt.
    lineWidth: annotation.lineWidth !== undefined ? annotation.lineWidth
      : (annotation.type === 'stamp' ? (stampLineWidthOf(annotation) ?? 3)
        : DRAFTING_RULE_TYPES.has(annotation.type)
          ? Math.round(effectiveDraftingLineWidth(annotation) * 100) / 100 : 3),
    opacity: annotation.opacity !== undefined ? Math.round(annotation.opacity * 100) : 100,
    icon: annotation.icon || 'comment',
    borderStyle: annotation.borderStyle || 'solid',
    lineStyleId: annotation.lineStyleId || '',
    cross: annotation.cross === true,
    hatchPattern: annotation.hatchPattern || (annotation.type === 'measureArea' ? 'diagonal-left' : 'none'),
    hatchColor: annotation.hatchColor || (annotation.type === 'measureArea' ? '#ff0000' : (annotation.strokeColor || annotation.color || '#000000')),
    hatchScale: annotation.hatchScale ?? 100,
    hatchAngle: annotation.hatchAngle ?? 45,
    text: annotation.text || '',
    fontSize: annotation.fontSize || (['measureDistance', 'measureArea', 'measurePerimeter'].includes(annotation.type) ? 11 : 16),
    fontFamily: annotation.fontFamily || 'Arial',
    textFontSize: annotation.fontSize || 14,
    fontBold: annotation.fontBold || false,
    fontItalic: annotation.fontItalic || false,
    fontUnderline: annotation.fontUnderline || false,
    fontStrikethrough: annotation.fontStrikethrough || false,
    textAlign: annotation.textAlign || 'left',
    lineSpacing: annotation.lineSpacing || '1.5',
    rotation: annotation.rotation || 0,
    // Met decimalen: een afbeelding van 0,4 pt toonde anders "0".
    imageWidth: annotation.type === 'image' ? toonMaat(annotation.width) : 0,
    imageHeight: annotation.type === 'image' ? toonMaat(annotation.height) : 0,
    imageRotation: annotation.type === 'image' ? Math.round(annotation.rotation || 0) : 0,
    lockAspectRatio: annotation.type === 'image' ? (annotation.lockAspectRatio || false) : false,
    linkedPath: annotation.linkedPath || '',
    tintColor: annotation.tintColor || '',
    cropLeft: annotation.type === 'image' ? Math.round((annotation.cropLeft || 0) * 100) : 0,
    cropTop: annotation.type === 'image' ? Math.round((annotation.cropTop || 0) * 100) : 0,
    cropRight: annotation.type === 'image' ? Math.round((annotation.cropRight || 0) * 100) : 0,
    cropBottom: annotation.type === 'image' ? Math.round((annotation.cropBottom || 0) * 100) : 0,
    startHead: annotation.startHead || (annotation.type === 'measureDistance' ? 'openCircle' : 'none'),
    endHead: annotation.endHead || (annotation.type === 'measureDistance' ? 'openCircle' : 'open'),
    headSize: annotation.headSize || 12,
    arrowLength: (annotation.type === 'arrow' || annotation.type === 'line')
      ? (() => {
          // Show the length in measured units (mm etc.), resolved at the
          // line's midpoint so a line inside a scale region (schaalgebied)
          // reports in that region's scale — never raw pixels.
          const pxLen = Math.sqrt(
            Math.pow(annotation.endX - annotation.startX, 2)
            + Math.pow(annotation.endY - annotation.startY, 2)
          );
          const midX = (annotation.startX + annotation.endX) / 2;
          const midY = (annotation.startY + annotation.endY) / 2;
          const ms = getMeasureScale(annotation.page, midX, midY);
          return `${(pxLen / (ms.pixelsPerUnit || 1)).toFixed(2)} ${ms.unit || 'mm'}`;
        })()
      : '',
    measureScale: annotation.measureScale || 0,
    extScaleLabel: extSchaalLabel(annotation),
    measureUnit: annotation.measureUnit || '',
    measureDisplayUnit: annotation.measureDisplayUnit || 'auto',
    allMeasurements: false,
    measurePrecision: annotation.measurePrecision !== undefined ? annotation.measurePrecision : 2,
    measureName: annotation.measureName || '',
    dimType: annotation.dimType || '',
    styleType: annotation.styleType || annotation.dimType || '',
    dimExtension: annotation.dimExtension !== false, // default ON
    // Eenheid achter de maat en het label van een meetvlak: standaard aan;
    // alleen een expliciete false zet ze uit (maat-label.js).
    dimShowUnit: annotation.dimShowUnit !== false,
    measureShowLabel: annotation.measureShowLabel !== false,
    // plan-review extras (measure-extras.js): depth, slope, segments, centroid, caption.
    measureKindType: measureKindType(annotation) || '',
    // Conduit / tray run settings (annotations/raceway.js), edited as a patch.
    raceway: annotation.measureKind === 'raceway' && annotation.raceway ? panelCopy(annotation.raceway) : null,
    measureFittingsText: annotation.measureKind === 'raceway' ? fittingsText(annotation.measureFittings) : '',
    measureBendText: annotation.measureKind === 'raceway' && annotation.raceway?.kind === 'conduit'
      && Number.isFinite(annotation.measureBendTotal) ? `Bends ${Math.round(annotation.measureBendTotal)}°` : '',
    measureRunText: annotation.measureKind === 'raceway' ? runQuantitiesText(annotation, formatMeasurement) : '',
    measureDepth: annotation.measureDepth ?? '',
    measureDepthUnit: annotation.measureDepthUnit || '',
    measureSlopeMode: annotation.measureSlopeMode || '',
    measureSlope: annotation.measureSlope ?? '',
    measureShowSegments: !!annotation.measureShowSegments,
    measureShowCentroid: !!annotation.measureShowCentroid,
    measureCaption: effectiveCaption(annotation),
    measureExtraValues: measureExtraValuesText(annotation),
    // Uitloop en hulplijnen in mm op papier; leeg = automatisch (oude beeld).
    dimLineOvershootMm: annotation.dimLineOvershootMm ?? '',
    dimExtGapMm: annotation.dimExtGapMm ?? '',
    dimExtOvershootMm: annotation.dimExtOvershootMm ?? '',

    scaleBarUnit: annotation.unit || '',
    scaleBarTotalUnits: annotation.totalUnits ?? '',
    scaleBarCalibrated: geldigeSchaal(annotation),
    scaleBarDivisions: annotation.divisions || 5,
    scaleBarHeight: annotation.height || 14,
    viewportName: annotation.name,
    viewportScaleRatio: geldigeSchaal(annotation) ? annotation.scaleRatio || '' : '',
    viewportCalibrated: geldigeSchaal(annotation),
    viewportUnit: geldigeSchaal(annotation) ? annotation.unit : '',
    scaleRegionScale: annotation.scaleString || '',
    scaleRegionUnits: annotation.units || '',
    scaleRegionLabel: annotation.label || '',
    scaleRegionWidth: annotation.type === 'scaleRegion' && _scaleRegionPpu(annotation)
      ? Math.round(((annotation.width || 0) / _scaleRegionPpu(annotation)) * 10) / 10 : '',
    scaleRegionHeight: annotation.type === 'scaleRegion' && _scaleRegionPpu(annotation)
      ? Math.round(((annotation.height || 0) / _scaleRegionPpu(annotation)) * 10) / 10 : '',
    annotationType: annotation.type,
    // Stavenreeks (wapeningsstaven-reeks)
    srCount: annotation.count ?? 3,
    srDiameter: annotation.diameter ?? 12,
    srBarLengthMm: annotation.barLengthMm ?? 0,
    srLegDir: annotation.legDir || 'down-left',
    srLegLength: annotation.legLength ?? STAVENREEKS_DEFAULTS.legLength,
    srLineTail: annotation.lineTail ?? STAVENREEKS_DEFAULTS.lineTail,
    srFontSize: annotation.fontSize ?? STAVENREEKS_DEFAULTS.fontSize,
    srLabelSide: annotation.labelSide || 'end',
    symbolId: annotation.symbolId || '',
    // Een ruimtetag toont naam, nummer en oppervlakte van zijn ruimte.
    params: annotation.params
      ? panelCopy(tagWeergaveParams(annotation, getActiveDocument()?.annotations) || annotation.params)
      : {},
    // Gevelelement (vliesgevel/kozijn): het met Tab of een tweede klik
    // geselecteerde onderdeel — de GevelelementSection toont dat onderdeel.
    gevelSub: annotation.type === 'parametricSymbol' && annotation.selectedSub
      ? panelCopy(annotation.selectedSub) : null,
    // Ruimte uit de plattegrond: nummer en netto oppervlakte in het paneel.
    isRuimte: isRuimteVlak(annotation),
    opsRuimteNummer: annotation.opsRuimteNummer ?? '',
    ruimteOppervlakte: isRuimteVlak(annotation) ? (annotation.measureText || '') : '',
    dikteMm: annotation.dikteMm ?? 100,
    isolatieType: annotation.isolatieType || 'steenwol',
    // Wandjoin per uiteinde (#476): true = dat uiteinde joint nooit.
    noJoinStart: annotation.noJoinStart === true,
    noJoinEnd: annotation.noJoinEnd === true,
    // Betonbalk
    breedteMm: annotation.breedteMm ?? BETONBALK_DEFAULTS.breedteMm,
    hoogteMm: annotation.hoogteMm ?? BETONBALK_DEFAULTS.hoogteMm,
    lijnstijl: annotation.lijnstijl || BETONBALK_DEFAULTS.lijnstijl,
    toonHartlijn: annotation.toonHartlijn === true,
    tagTonen: annotation.tagTonen === true,
    tagTekst: annotation.tagTekst || '',
    // Systeemraster — bij een gekoppeld systeemtype gelden de TYPE-celmaten.
    plaatBreedteMm: getSysteemTypeById(annotation.systeemTypeId)?.celXMm
      ?? annotation.plaatBreedteMm ?? SYSTEEMRASTER_DEFAULTS.plaatBreedteMm,
    plaatHoogteMm: getSysteemTypeById(annotation.systeemTypeId)?.celYMm
      ?? annotation.plaatHoogteMm ?? SYSTEEMRASTER_DEFAULTS.plaatHoogteMm,
    equalizeX: annotation.equalizeX === true,
    equalizeY: annotation.equalizeY === true,
    randConditie: annotation.randConditie || SYSTEEMRASTER_DEFAULTS.randConditie,
    minRandMm: annotation.minRandMm ?? SYSTEEMRASTER_DEFAULTS.minRandMm,
    // Contour + parameters voor de randstuk-maten in het paneel: de sectie
    // herbouwt de geometrie reactief uit deze kopie (zie SysteemrasterSection).
    sgPoints: annotation.type === 'systeemraster' && Array.isArray(annotation.points)
      ? annotation.points.map(p => (p.arc === true
        ? { x: p.x, y: p.y, arc: true, bulge: p.bulge }
        : { x: p.x, y: p.y })) : null,
    sgOriginXMm: annotation.originXMm ?? 0,
    sgOriginYMm: annotation.originYMm ?? 0,
    sgPage: annotation.page ?? 1,
    // Systeem: TYPE-verwijzing (systeemTypeId) + de type-bibliotheek voor de
    // dropdown, rasterhoek, randprofiel en het geselecteerde paneel (tweede
    // klik binnen het component) + zijn huidige paneeltype. Bij een gekoppeld
    // type tonen de celmaat-/randprofiel-velden de TYPE-waarden (bewerken
    // schrijft op het type → alle instanties veranderen mee).
    sgSysType: annotation.type === 'systeemraster'
      ? resolveSysteem(annotation).type : null,
    sgTypeId: annotation.type === 'systeemraster'
      ? (annotation.systeemTypeId || null) : null,
    sgTypeList: annotation.type === 'systeemraster'
      ? getSysteemTypenData().typen.map(t => ({ id: t.id, naam: t.naam })) : [],
    sgRasterHoek: annotation.type === 'systeemraster'
      ? (Number(annotation.rasterHoek) || 0) : 0,
    // Layout-vorm van het type ('raster'|'strook') — stuurt de labels en
    // sub-secties (strook/paneel) in de Systeem-sectie.
    sgLayout: annotation.type === 'systeemraster'
      ? (getSysteemTypeById(annotation.systeemTypeId)?.layout || 'raster') : 'raster',
    sgEdgeProfiel: annotation.type === 'systeemraster'
      ? (getSysteemTypeById(annotation.systeemTypeId)?.edgeProfiel
        || resolveSysteem(annotation).layers[0].edge.profiel) : 'geen',
    // Geselecteerd SUB-ELEMENT (tweede klik): paneel, randsegment of
    // rasterlijn — met de weergavedata voor de "Onderdeel"-sub-sectie.
    sgSelectedSub: annotation.type === 'systeemraster' && annotation.selectedSub
      ? JSON.parse(JSON.stringify(annotation.selectedSub)) : null,
    sgPaneelType: (() => {
      if (annotation.type !== 'systeemraster') return 'tegel';
      const sub = annotation.selectedSub;
      if (!sub || sub.kind !== 'paneel') return 'tegel';
      const ov = resolveSysteem(annotation).layers[0].panels[paneelKey(sub.ix, sub.iy)];
      if (!ov) return 'tegel';
      return typeof ov === 'string' ? ov : 'component';
    })(),
    sgPaneelComponent: (() => {
      if (annotation.type !== 'systeemraster' || !annotation.selectedSub
          || annotation.selectedSub.kind !== 'paneel') return null;
      const ov = resolveSysteem(annotation).layers[0]
        .panels[paneelKey(annotation.selectedSub.ix, annotation.selectedSub.iy)];
      return ov && typeof ov === 'object' ? { ...ov } : null;
    })(),
    // Paneel-assortiment van het systeemtype (dropdown in de sub-sectie).
    sgPaneelTypen: annotation.type === 'systeemraster'
      ? (getSysteemTypeById(annotation.systeemTypeId)?.paneelTypen
        || createDefaultPaneelTypen()).map(p => ({ id: p.id, naam: p.naam }))
      : [],
    // Rand-override (raw) van het geselecteerde randsegment ('' = erft).
    sgRandOverride: annotation.type === 'systeemraster' && annotation.selectedSub
      && annotation.selectedSub.kind === 'rand'
      ? (resolveSysteem(annotation).layers[0].edges[String(annotation.selectedSub.seg)] || '')
      : '',
    // IFC-pad van het component (onderdelen erven dit pad).
    sgIfcPad: annotation.type === 'systeemraster'
      ? `${annotation.ifcCategory || 'IfcCovering'}${annotation.ifcPredefinedType
        ? ` (${annotation.ifcPredefinedType})` : ''}`
      : '',
    replies: panelCopy(annotation.replies || []),
    multiCount: 0,
    subjectMixed: false,
    authorMixed: false,
    altTextMixed: false,
    textMixed: false,
  });
  bumpSelection();

  computeSectionVisibility(annotation.type);

  // Plugin custom panel: if a renderer is registered for this annotation type,
  // store it so PropertiesPanel.jsx can mount the plugin DOM.
  const customRenderer = getPropertyPanel(annotation.type);
  setCustomPanelRender(customRenderer ? () => customRenderer : null);

  setPanelMode('annotation');
  setPanelVisible(true);
}

// Hide properties (deselect annotation, show doc info)
export function storeHideProperties() {
  entryRun = null;
  currentAnnotation = null;
  bumpSelection();
  fireSelectionChange(null);
  setPanelMode('none');
  setCustomPanelRender(null);

  // Hide all annotation sections
  setSectionVis({
    general: false,
    replies: false,
    appearance: false,
    lineEndings: false,
    dimensions: false,
    measurement: false,
    scaleBar: false,
    textFormat: false,
    paragraph: false,
    content: false,
    image: false,
    actions: false,
    iconGroup: false,
    fillColorGroup: false,
    strokeColorGroup: false,
  strokeNoneAllowed: false,
    colorGroup: false,
    lineWidthGroup: false,
    borderStyleGroup: false,
    lineStyleGroup: false,
    textGroup: false,
    fontSizeGroup: false,
    opacityGroup: false,
    rotationGroup: false,
  });

  populateDocInfo();
}

// Close the panel entirely
export function storeClosePanel() {
  currentAnnotation = null;
  fireSelectionChange(null);
  setPanelVisible(false);
}

// Helper: return the shared value if all items agree, otherwise fallback
function sharedValue(selected, getter, fallback) {
  const first = getter(selected[0]);
  for (let i = 1; i < selected.length; i++) {
    if (getter(selected[i]) !== first) return fallback;
  }
  return first;
}

// Show multi-selection properties
export function storeShowMultiSelection(selected) {
  if (!selected || selected.length < 2) return;
  if (entryRun && (entryRun.ids.length !== selected.length || selected.some((a, i) => a.id !== entryRun.ids[i]))) entryRun = null;
  currentAnnotation = null;
  // Multi-selection clears single-select listeners (plugins react to single).
  fireSelectionChange(null);

  // Read this snapshot once. The fields below each scan the selection.
  // Property writes still go through the document's own store objects.
  selected = selected[$RAW] || selected;
  const sharedType = sharedValue(selected, a => a.type, '');
  const sharedAuthor = sharedValue(selected, a => a.author || state.defaultAuthor, '');
  const sharedSubject = sharedValue(selected, a => a.subject || '', '');
  const sharedStatus = sharedValue(selected, a => a.status || 'none', 'mixed');
  const sharedIfc = sharedValue(selected, a => a.ifcCategory || '', 'mixed');
  const sharedAltText = sharedValue(selected, a => a.altText || '', '');
  const MIX = Symbol('mixed');
  const isMixed = (getter) => sharedValue(selected, getter, MIX) === MIX;
  // the external editor: Comment (de inhoud) van een tekst-, opmerking- of invoegteken-
  // markering; bij een mix van waarden blijft het veld leeg.
  const textContentTypes = new Set(['text', 'comment', 'caret']);
  const allTextContent = selected.every(a => textContentTypes.has(a.type));
  const sharedText = allTextContent ? sharedValue(selected, a => a.text || '', '') : '';
  const sharedMarked = (() => {
    const allMarked = selected.every(a => a.marked);
    const noneMarked = selected.every(a => !a.marked);
    return allMarked ? true : noneMarked ? false : 'mixed';
  })();
  const sharedColor = sharedValue(selected, a => a.color || '#000000', 'mixed');
  const sharedFillColor = sharedValue(selected, a => shownProp('fillColor', a.fillColor), 'mixed');
  const sharedStrokeColor = sharedValue(selected, a => a.strokeColor || a.color || '#000000', 'mixed');
  const sharedTextColor = sharedValue(selected, a => a.textColor || a.color || '#000000', 'mixed');
  const sharedLineWidth = sharedValue(selected, a => a.lineWidth !== undefined ? a.lineWidth
    : (DRAFTING_RULE_TYPES.has(a.type)
      ? Math.round(effectiveDraftingLineWidth(a) * 100) / 100 : 3), 'mixed');
  const sharedOpacity = sharedValue(selected, a => a.opacity !== undefined ? Math.round(a.opacity * 100) : 100, 'mixed');
  const sharedBorderStyle = sharedValue(selected, a => a.borderStyle || 'solid', 'mixed');
  const sharedHatchPattern = sharedValue(selected, a => a.hatchPattern || (a.type === 'measureArea' ? 'diagonal-left' : 'none'), 'mixed');
  const sharedHatchColor = sharedValue(selected, a => a.hatchColor || (a.type === 'measureArea' ? '#ff0000' : (a.strokeColor || a.color || '#000000')), 'mixed');
  const sharedHatchScale = sharedValue(selected, a => a.hatchScale ?? 100, 'mixed');
  const sharedHatchAngle = sharedValue(selected, a => a.hatchAngle ?? 45, 'mixed');
  const sharedFontSize = sharedValue(selected, (a) => {
    const n = Number(a.fontSize);
    if (n > 0) return n;
    return ['measureDistance', 'measureArea', 'measurePerimeter'].includes(a.type) ? 11 : 16;
  }, 'mixed');
  const sharedFontFamily = sharedValue(selected, a => a.fontFamily || 'Arial', 'mixed');
  const allLocked = selected.every(a => a.locked);
  const noneLocked = selected.every(a => !a.locked);
  const sharedLocked = allLocked ? true : noneLocked ? false : 'mixed';
  const allPrintable = selected.every(a => a.printable !== false);
  const nonePrintable = selected.every(a => a.printable === false);
  const sharedPrintable = allPrintable ? true : nonePrintable ? false : 'mixed';
  const allReadOnly = selected.every(a => a.readOnly);
  const noneReadOnly = selected.every(a => !a.readOnly);
  const sharedReadOnly = allReadOnly ? true : noneReadOnly ? false : 'mixed';

  setAnnotProps({
    // Geen ID bij een meervoudige selectie (anders bleef dat van de vorige staan).
    id: '',
    type: sharedType,
    measureDisplayUnit: sharedValue(selected, a => a.measureDisplayUnit || 'auto', 'mixed'),
    allMeasurements: selected.every(a => BASE_MEASURE_TYPES.includes(a.type)),
    typeDisplay: sharedType
      ? `${getTypeDisplayName(sharedType)} (${selected.length})`
      : i18next.t('multiSelect', { count: selected.length, ns: 'properties' }),
    subject: sharedSubject,
    author: sharedAuthor,
    ifcCategory: sharedIfc,
    created: '',
    modified: '',
    locked: sharedLocked,
    printable: sharedPrintable,
    readOnly: sharedReadOnly,
    marked: sharedMarked,
    altText: sharedAltText,
    status: sharedStatus,
    color: sharedColor,
    fillColor: sharedFillColor,
    strokeColor: sharedStrokeColor,
    textColor: sharedTextColor,
    lineWidth: sharedLineWidth,
    opacity: sharedOpacity,
    icon: sharedValue(selected, a => a.icon || 'comment', 'mixed'),
    borderStyle: sharedBorderStyle,
    lineStyleId: sharedValue(selected, a => a.lineStyleId || '', 'mixed'),
    cross: sharedValue(selected, a => a.cross === true, 'mixed'),
    hatchPattern: sharedHatchPattern,
    hatchColor: sharedHatchColor,
    hatchScale: sharedHatchScale,
    hatchAngle: sharedHatchAngle,
    text: sharedText,
    fontSize: sharedFontSize,
    fontFamily: sharedFontFamily,
    textFontSize: sharedFontSize,
    fontBold: sharedValue(selected, a => a.fontBold || false, 'mixed'),
    fontItalic: sharedValue(selected, a => a.fontItalic || false, 'mixed'),
    fontUnderline: sharedValue(selected, a => a.fontUnderline || false, 'mixed'),
    fontStrikethrough: sharedValue(selected, a => a.fontStrikethrough || false, 'mixed'),
    textAlign: sharedValue(selected, a => a.textAlign || 'left', 'mixed'),
    lineSpacing: sharedValue(selected, a => a.lineSpacing || '1.5', 'mixed'),
    rotation: sharedValue(selected, a => a.rotation || 0, 'mixed'),
    imageWidth: 0,
    imageHeight: 0,
    imageRotation: 0,
    lockAspectRatio: false,
    linkedPath: '',
    cropLeft: 0,
    cropTop: 0,
    cropRight: 0,
    cropBottom: 0,
    startHead: sharedValue(selected, a => a.startHead || 'none', 'mixed'),
    endHead: sharedValue(selected, a => a.endHead || 'open', 'mixed'),
    headSize: sharedValue(selected, a => a.headSize || 12, 'mixed'),
    arrowLength: '',
    replies: [],
    multiCount: selected.length,
    subjectMixed: isMixed(a => a.subject || ''),
    authorMixed: isMixed(a => a.author || state.defaultAuthor),
    altTextMixed: isMixed(a => a.altText || ''),
    textMixed: allTextContent && isMixed(a => a.text || ''),
  });
  bumpSelection();

  // Helper: check if ALL selected annotations satisfy a predicate on their type
  const allMatch = (predicate) => selected.every(a => predicate(a.type));

  const fillColorTypes = new Set(['highlight', 'box', 'circle', 'polygon', 'cloud', 'textbox', 'callout', 'arrow', 'line']);
  const strokeColorTypes = new Set(['line', 'arrow', 'box', 'circle', 'draw', 'textbox', 'callout', 'polygon', 'cloud']);
  const hideColorTypes = new Set(['line', 'arrow', 'box', 'circle', 'draw', 'highlight', 'image', 'textbox', 'callout', 'polygon', 'cloud']);
  const hideLineWidthTypes = new Set(['highlight', 'comment', 'image', 'textHighlight', 'caret']);
  const borderStyleTypes = new Set(['textbox', 'callout', 'arrow', 'line', 'box', 'circle', 'polygon', 'cloud', 'draw', 'polyline', 'splineArrow']);
  const hatchPatternTypes = new Set(['box', 'circle', 'polygon', 'cloud', 'measureArea', 'filledArea']);
  const rotationTypes = new Set(['box', 'circle', 'polygon', 'cloud', 'highlight', 'redaction', 'comment', 'stamp', 'signature']);
  const textboxTypes = new Set(['textbox', 'callout']);

  const allSameType = sharedType !== '';

  setSectionVis({
    general: true,
    replies: false,
    appearance: true,
    lineEndings: allSameType && (sharedType === 'arrow' || sharedType === 'splineArrow'),
    dimensions: false,
    measurement: false,
    textFormat: allMatch(t => textboxTypes.has(t)),
    paragraph: allMatch(t => textboxTypes.has(t)),
    content: allTextContent,
    image: false,
    actions: true,
    iconGroup: allSameType && sharedType === 'comment',
    fillColorGroup: allMatch(t => fillColorTypes.has(t)),
    strokeColorGroup: allMatch(t => strokeColorTypes.has(t)),
    strokeNoneAllowed: allMatch(t => kanZonderRand(t)),
    colorGroup: allMatch(t => !hideColorTypes.has(t) || isTextAnchored({ type: t })),
    lineWidthGroup: allMatch(t => !hideLineWidthTypes.has(t)),
    borderStyleGroup: allMatch(t => borderStyleTypes.has(t)),
    lineStyleGroup: allMatch(t => LINE_STYLE_TYPES.has(t)),
    hatchPatternGroup: allMatch(t => hatchPatternTypes.has(t)),
    crossGroup: kruisZichtbaarVoorSelectie(selected),
    textGroup: allTextContent,
    fontSizeGroup: allSameType && sharedType === 'text',
    opacityGroup: true,
    rotationGroup: allMatch(t => rotationTypes.has(t)),
  });

  setPanelMode('multi');
  setPanelVisible(true);
}

// Show text edit properties (PDF text editing mode)
export function storeShowTextEditProperties(info) {
  const ff = (info.fontFamily || 'Helvetica').toLowerCase();
  let displayFontFamily;
  if (ff.includes('courier') || ff.includes('consolas') || ff.includes('mono')) {
    displayFontFamily = 'Courier New';
  } else if (ff.includes('times') || ff.includes('garamond') || ff.includes('georgia')
      || ff.includes('palatino') || ff.includes('cambria') || ff.includes('bookman')) {
    displayFontFamily = 'Times New Roman';
  } else if (ff.includes('calibri')) {
    displayFontFamily = 'Calibri';
  } else if (ff.includes('verdana')) {
    displayFontFamily = 'Verdana';
  } else if (ff.includes('tahoma')) {
    displayFontFamily = 'Tahoma';
  } else if (ff.includes('trebuchet')) {
    displayFontFamily = 'Trebuchet MS';
  } else if (ff.includes('segoe')) {
    displayFontFamily = 'Segoe UI';
  } else if (ff.includes('comic')) {
    displayFontFamily = 'Comic Sans MS';
  } else if (ff.includes('impact')) {
    displayFontFamily = 'Impact';
  } else if (ff.includes('arial') || ff.includes('helvetica')) {
    displayFontFamily = 'Arial';
  } else {
    let cleaned = info.fontFamily || 'Arial';
    cleaned = cleaned.replace(/[-,](Bold|Italic|Oblique|Regular|Medium|Light|Book|Roman|PSMT|MT|PS).*$/i, '');
    cleaned = cleaned.replace(/PSMT$|MT$/i, '');
    cleaned = cleaned.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
    displayFontFamily = cleaned || 'Arial';
  }

  const pseudoAnnotation = {
    type: 'textbox',
    id: '_pdfTextEdit',
    text: info.text || '',
    fontSize: info.fontSize || 12,
    fontFamily: displayFontFamily,
    textColor: info.color || '#000000',
    color: info.color || '#000000',
    fontBold: info.isBold || false,
    fontItalic: info.isItalic || false,
    fontUnderline: info.isUnderline || false,
    fontStrikethrough: info.isStrikethrough || false,
    textAlign: 'left',
    lineSpacing: '1.5',
    lineWidth: 0,
    opacity: 1,
    fillColor: null,
    strokeColor: null,
    locked: false,
    printable: true,
    page: info.page || 1,
    subject: i18next.t('pdfText', { ns: 'properties' }),
    author: '',
    createdAt: '',
    modifiedAt: ''
  };

  currentAnnotation = pseudoAnnotation;

  // First show as textbox to get text format section
  storeShowProperties(pseudoAnnotation);

  // Override type display and hide irrelevant sections
  setAnnotProps('typeDisplay', i18next.t('pdfText', { ns: 'properties' }));
  // The size found in the page's text is shown in whole points, as before; a
  // size the user typed for this text is shown as typed (10.5).
  setAnnotProps('textFontSize', info.fontSizeTyped && info.fontSize > 0 ? info.fontSize : Math.round(info.fontSize || 12));

  setSectionVis({
    general: false,
    replies: false,
    appearance: false,
    lineEndings: false,
    dimensions: false,
    measurement: false,
    textFormat: true,
    paragraph: false,
    content: false,
    image: false,
    actions: false,
    iconGroup: false,
    fillColorGroup: false,
    strokeColorGroup: false,
  strokeNoneAllowed: false,
    colorGroup: false,
    lineWidthGroup: false,
    borderStyleGroup: false,
    lineStyleGroup: false,
    textGroup: false,
    fontSizeGroup: false,
    opacityGroup: false,
    rotationGroup: false,
  });

  setPanelMode('textEdit');
}

// Populate document info
// Wordt aangeroepen bij deselecteren/tabwissel (storeHideProperties) en door
// het reactieve effect in DocInfoView (document geladen, paginawissel door
// scrollen in de doorlopende weergave). Aanroepen kunnen overlappen; na elke
// await schrijft alleen de laatst gestarte aanroep nog weg, zodat een trage
// oudere getPage() het formaat van een nieuwere pagina niet overschrijft.
const _docInfoRefresh = createLatestOnly();

export async function populateDocInfo() {
  const token = _docInfoRefresh.begin();
  const doc = getActiveDocument();
  const filePath = doc?.filePath || '';
  if (filePath) {
    // The name on the tab, never the id a picked document's URI ends in.
    const rows = documentFileRows(doc, i18next.t('pickedDocumentLocation', { defaultValue: 'Opened from the device\'s file picker' }));
    setDocInfo('filename', rows.fileName);
    setDocInfo('filepath', rows.filePath);
  } else {
    setDocInfo('filename', i18next.t('docInfo.noFileOpen', { ns: 'properties' }));
    setDocInfo('filepath', '-');
  }

  if (doc?.pdfDoc) {
    const pdfDoc = doc.pdfDoc;
    const pageNum = doc.currentPage;
    setDocInfo('pages', formatDocPages(pageNum, pdfDoc.numPages));
    try {
      const page = await pdfDoc.getPage(pageNum);
      if (!_docInfoRefresh.isCurrent(token)) return;
      const vp = page.getViewport({ scale: 1 });
      setDocInfo('pageSize', formatPageSizeMm(vp.width, vp.height));
    } catch (e) {
      if (!_docInfoRefresh.isCurrent(token)) return;
      setDocInfo('pageSize', DOC_INFO_EMPTY);
    }

    try {
      const metadata = await pdfDoc.getMetadata();
      if (!_docInfoRefresh.isCurrent(token)) return;
      const info = metadata.info || {};
      setDocInfo('title', info.Title || '-');
      setDocInfo('author', info.Author || '-');
      setDocInfo('subject', info.Subject || '-');
      setDocInfo('creator', info.Creator || '-');
      setDocInfo('producer', info.Producer || '-');
      setDocInfo('version', info.PDFFormatVersion || '-');
    } catch (e) { /* ignore */ }
    if (!_docInfoRefresh.isCurrent(token)) return;
  } else {
    // Document (nog) niet geladen: geen gegevens van een vorig document laten staan.
    for (const key of ['pages', 'pageSize', 'title', 'author', 'subject', 'creator', 'producer', 'version']) {
      setDocInfo(key, DOC_INFO_EMPTY);
    }
  }

  const docAnnotations = doc?.annotations || [];
  const total = docAnnotations.length;
  const docPage = doc ? doc.currentPage : 1;
  const onPage = docAnnotations.filter(a => a.page === docPage).length;
  setDocInfo('annotCount', String(total));
  setDocInfo('annotPage', i18next.t('docInfo.onPageCount', { count: onPage, page: docPage, ns: 'properties' }));
}

// Apply a property change to a single annotation object
// Review-status metadata (issue #308): onthoud wie de status zette en
// wanneer, zodat de saver de status als spec-conforme status-reply
// (Text + /IRT + /State) met juiste auteur/datum kan wegschrijven.
function _stampStatusMeta(ann, value) {
  if (value === 'none') {
    delete ann.statusBy;
    delete ann.statusAt;
  } else {
    ann.statusBy = state.defaultAuthor || ann.author || 'User';
    ann.statusAt = new Date().toISOString();
  }
}

// Uitloop van de stavenreeks-aanhaallijn: 0 is geldig (lijn stopt op de
// laatste poot), bovengrens 200 zoals het paneelbereik. Ongeldige invoer valt
// terug op de standaardwaarde.
function _clampLineTail(value) {
  const n = parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(n)) return STAVENREEKS_DEFAULTS.lineTail;
  return Math.max(0, Math.min(200, n));
}

// Tekstgrootte van het stavenreeks-label: 6..72, ongeldige invoer valt terug
// op de standaardwaarde. As typed: 10.5 stays 10.5.
function _clampFontSize(value) {
  const n = parseFloat(String(value).replace(',', '.'));
  if (!Number.isFinite(n) || !(n > 0)) return STAVENREEKS_DEFAULTS.fontSize;
  return Math.max(6, Math.min(72, n));
}

// Systeem-eigenschappen (systeemraster/-plafond). TYPE-sleutels (sgType*)
// schrijven op de HERBRUIKBARE type-definitie in de registry — alle
// instanties met dat type veranderen mee; instance-sleutels (rasterhoek,
// centreren, paneeltype) muteren alleen de annotatie.
function _applySysteemProp(ann, key, value) {
  const num = (v) => parseFloat(String(v).replace(',', '.'));
  switch (key) {
    case 'sgTypeId': {
      ann.systeemTypeId = value || undefined;
      const st = getSysteemTypeById(ann.systeemTypeId);
      if (st) {
        ann.ifcCategory = st.ifcCategory;
        ann.ifcPredefinedType = st.ifcPredefinedType;
      }
      break;
    }
    case 'sgTypeCelX': case 'sgTypeCelY': {
      const n = num(value);
      if (!Number.isFinite(n) || !(n > 0)) break;
      const clamped = Math.max(SYSTEEMRASTER_PLAAT_RANGE.min,
        Math.min(SYSTEEMRASTER_PLAAT_RANGE.max, n));
      if (ann.systeemTypeId) {
        // Strook-layout: het X-veld ís de strookbreedte (celXMm loopt mee
        // zodat de tag/legacy-weergave consistent blijft).
        const strook = key === 'sgTypeCelX'
          && getSysteemTypeById(ann.systeemTypeId)?.layout === 'strook';
        updateSysteemType(ann.systeemTypeId,
          key === 'sgTypeCelX'
            ? (strook ? { celXMm: clamped, strookBreedteMm: clamped } : { celXMm: clamped })
            : { celYMm: clamped });
      } else if (key === 'sgTypeCelX') ann.plaatBreedteMm = clamped;
      else ann.plaatHoogteMm = clamped;
      break;
    }
    case 'sgTypeEdge':
      if (ann.systeemTypeId) updateSysteemType(ann.systeemTypeId, { edgeProfiel: value });
      else setEdgeProfiel(ann, value);
      break;
    case 'rasterHoek': {
      const n = num(value);
      ann.rasterHoek = Number.isFinite(n) ? ((n % 360) + 360) % 360 : 0;
      break;
    }
    case 'sgCentreer':
      ann.equalizeX = true;
      ann.equalizeY = true;
      break;
    case 'sgEdgeProfiel': setEdgeProfiel(ann, value); break;
    // Paneeltype (paneeltype-id uit het assortiment) van het geselecteerde
    // paneel-sub-element.
    case 'sgPaneelType':
      if (ann.selectedSub && ann.selectedSub.kind === 'paneel') {
        setPaneelType(ann, ann.selectedSub.ix, ann.selectedSub.iy, value);
      }
      break;
    // Paneel vervangen door een COMPONENT uit de symbolenbibliotheek:
    // value = { symbolId, naam } (uit de component-kiezer).
    case 'sgPaneelComponent':
      if (ann.selectedSub && ann.selectedSub.kind === 'paneel'
          && value && value.symbolId) {
        setPaneelComponent(ann, ann.selectedSub.ix, ann.selectedSub.iy,
          value.symbolId, value.naam);
      }
      break;
    // Randprofiel-override van het geselecteerde randsegment ('' = erven
    // van het type; 'geen' = expliciet géén rand op dit segment).
    case 'sgRandSegProfiel':
      if (ann.selectedSub && ann.selectedSub.kind === 'rand') {
        setRandProfiel(ann, ann.selectedSub.seg, value === '' ? null : value);
      }
      break;
    // Sparing-afmetingen/-positie (mm) van de geselecteerde sparing.
    case 'sgSparingB': case 'sgSparingH': case 'sgSparingX': case 'sgSparingY': {
      const sub = ann.selectedSub;
      if (!sub || sub.kind !== 'sparing') break;
      const n = parseFloat(String(value).replace(',', '.'));
      if (!Number.isFinite(n)) break;
      const veld = { sgSparingB: 'bMm', sgSparingH: 'hMm',
        sgSparingX: 'xMm', sgSparingY: 'yMm' }[key];
      if ((veld === 'bMm' || veld === 'hMm') && !(n > 0)) break;
      updateSparing(ann, sub.id, { [veld]: n });
      _syncSparingSub(ann);
      break;
    }
    // Nieuwe sparing (600×600 mm), gecentreerd in de contour; wordt meteen
    // het geselecteerde sub-element.
    case 'sgSparingToevoegen': {
      const geom = buildSysteemraster(ann, systeemrasterBuildOpts(ann));
      if (!geom || !(geom.pxPerMm > 0)) break;
      const k = geom.pxPerMm;
      const sp = addSparing(ann, {
        xMm: geom.rasterAabb.width / 2 / k - 300,
        yMm: geom.rasterAabb.height / 2 / k - 300,
        bMm: 600, hMm: 600,
      });
      if (sp) {
        ann.selectedSub = { kind: 'sparing', id: sp.id,
          xMm: sp.xMm, yMm: sp.yMm, bMm: sp.bMm, hMm: sp.hMm };
        _syncSparingSub(ann);
      }
      break;
    }
  }
}

// Houd ann.selectedSub in de pas met de actuele sparing-waarden (incl. het
// regime volgens de sparingsregels/layout van het type).
function _syncSparingSub(ann) {
  const sub = ann.selectedSub;
  if (!sub || sub.kind !== 'sparing') return;
  const sp = systeemSparingen(ann).find(s => s.id === sub.id);
  if (!sp) { ann.selectedSub = null; return; }
  const st = getSysteemTypeById(ann.systeemTypeId);
  ann.selectedSub = {
    kind: 'sparing', id: sp.id,
    xMm: sp.xMm, yMm: sp.yMm, bMm: sp.bMm, hMm: sp.hMm,
    regime: sparingRegime(sp.bMm, sp.hMm, st?.sparingRegels, st?.layout || 'raster'),
  };
}

function applyPropToAnnotation(ann, key, value) {
  ann.modifiedAt = new Date().toISOString();
  switch (key) {
    case 'subject': ann.subject = value; break;
    case 'author': ann.author = value; break;
    case 'locked': ann.locked = value; break;
    case 'printable': ann.printable = value; break;
    case 'readOnly': ann.readOnly = value; break;
    case 'marked': ann.marked = value; break;
    case 'altText': ann.altText = value; break;
    case 'status':
      ann.status = value === 'none' ? undefined : value;
      _stampStatusMeta(ann, value);
      break;
    case 'ifcCategory': ann.ifcCategory = value || undefined; break;
    case 'color':
      ann.color = value;
      if (_STROKE_COLOR_DRIVEN.has(ann.type)) ann.strokeColor = value;
      // Een stempel wordt als raster getekend; de kleur moet de SVG in en
      // opnieuw gerasterd worden (#341) — zelfde pad als de lijndikte.
      if (ann.type === 'stamp') applyStampColor(ann);
      break;
    case 'fillColor': ann.fillColor = editedFill(ann, value); break;
    case 'strokeColor': applyStrokeColour(ann, value); break;
    // Head size for several arrows and for a tool's defaults: a number, as
    // for one markup. (The default branch below stored whatever it was
    // handed: a number from the size field as it is, a text as text.)
    case 'headSize': ann.headSize = typedNumber(value); break;
    case 'lineWidth':
      zetRanddikte(ann, parseFloat(value));
      // Een stempel wordt als raster getekend en kent geen ctx.lineWidth; de
      // dikte moet in de SVG worden gezet. Synchroon, zodat undo de gewijzigde
      // stampSvg meekrijgt.
      if (ann.type === 'stamp') applyStampLineWidth(ann);
      break;
    case 'opacity': ann.opacity = parseInt(value) / 100; break;
    case 'icon': ann.icon = value; break;
    case 'borderStyle': ann.borderStyle = value; break;
    case 'lineStyleId': zetLijnstijl(ann, value); break;
    case 'cross': ann.cross = value === true || undefined; break;
    case 'hatchPattern': ann.hatchPattern = value; break;
    case 'hatchColor': ann.hatchColor = value; break;
    case 'hatchScale': ann.hatchScale = typedNumber(value); break;
    case 'hatchAngle': ann.hatchAngle = typedNumber(value); break;
    case 'text': ann.text = value; break;
    // A size as typed: 10.5 stays 10.5 (core/typed-number.js).
    case 'fontSize': ann.fontSize = typedNumber(value); break;
    case 'textColor':
      ann.textColor = value;
      ann.color = value;
      break;
    case 'fontFamily': ann.fontFamily = value; break;
    case 'textFontSize': ann.fontSize = typedNumber(value); break;
    case 'fontBold': ann.fontBold = value; zetRunsStijl(ann, 'bold', value); break;
    case 'fontItalic': ann.fontItalic = value; zetRunsStijl(ann, 'italic', value); break;
    case 'fontUnderline': ann.fontUnderline = value; break;
    case 'fontStrikethrough': ann.fontStrikethrough = value; break;
    case 'textAlign': ann.textAlign = value; break;
    case 'lineSpacing': {
      ann.lineSpacing = parseFloat(value);
      if (['textbox', 'callout'].includes(ann.type) && ann.text) {
        ann.height = computeTextboxContentHeight(ann);
      }
      break;
    }
    case 'rotation': ann.rotation = Math.max(-360, Math.min(360, typedNumber(value) || 0)); break;
    case 'measureScale': ann.measureScale = parseFloat(value) || 0; recomputeMeasureText(ann); break;
    case 'measureDisplayUnit': setMarkupDisplayUnit(ann, value); break;
    case 'measureUnit': ann.measureUnit = value; recomputeMeasureText(ann); break;
    case 'measurePrecision': ann.measurePrecision = parseInt(value); recomputeMeasureText(ann); break;
    case 'measureDepth': case 'measureDepthUnit': case 'measureSlopeMode': case 'measureSlope':
    case 'measureShowSegments': case 'measureShowCentroid': case 'measureCaption': case 'raceway':
      applyMeasureExtraProp(ann, key, value);
      break;
    case 'measureName':
      ann.measureName = value;
      if (isRuimteVlak(ann)) ann.opsRuimteNaam = value;
      break;
    case 'scaleBarUnit': ann.unit = value; break;
    case 'scaleBarTotalUnits': ann.totalUnits = parseFloat(value) || 1; break;
    case 'scaleBarDivisions': ann.divisions = Math.max(1, Math.min(20, parseInt(value) || 5)); break;
    case 'scaleBarHeight': ann.height = Math.max(4, typedNumber(value) || 14); break;
    // Stavenreeks — parameters; de geometrie wordt bij het renderen afgeleid
    // uit start/eind + deze waarden (geen coördinaten herberekenen hier).
    case 'srCount': ann.count = Math.max(1, Math.min(999, parseInt(value) || 1)); break;
    case 'srDiameter': ann.diameter = parseFloat(value) || 12; break;
    case 'srBarLengthMm': ann.barLengthMm = Math.max(0, parseFloat(value) || 0); break;
    case 'srLegDir': ann.legDir = value; break;
    case 'srLegLength': ann.legLength = Math.max(1, parseFloat(value) || STAVENREEKS_DEFAULTS.legLength); break;
    case 'srLineTail': ann.lineTail = _clampLineTail(value); break;
    case 'srFontSize': ann.fontSize = _clampFontSize(value); break;
    case 'srLabelSide': ann.labelSide = value; break;
    // Betonbalk — parameters; de band wordt bij het renderen opnieuw uit de
    // hartlijn + breedte afgeleid (geen coördinaten herberekenen hier).
    case 'breedteMm': {
      const bw = parseFloat(String(value).replace(',', '.'));
      ann.breedteMm = Number.isFinite(bw) && bw > 0
        ? Math.max(BETONBALK_BREEDTE_RANGE.min, Math.min(BETONBALK_BREEDTE_RANGE.max, bw))
        : BETONBALK_DEFAULTS.breedteMm;
      setBetonbalkLastProfiel(ann.breedteMm, ann.hoogteMm);
      break;
    }
    case 'hoogteMm': {
      const bh = parseFloat(String(value).replace(',', '.'));
      ann.hoogteMm = Number.isFinite(bh) && bh > 0
        ? Math.max(BETONBALK_HOOGTE_RANGE.min, Math.min(BETONBALK_HOOGTE_RANGE.max, bh))
        : BETONBALK_DEFAULTS.hoogteMm;
      setBetonbalkLastProfiel(ann.breedteMm, ann.hoogteMm);
      break;
    }
    case 'lijnstijl':
      ann.lijnstijl = BETONBALK_LIJNSTIJLEN.includes(value) ? value : BETONBALK_DEFAULTS.lijnstijl;
      break;
    case 'toonHartlijn': ann.toonHartlijn = value === true || value === 'true'; break;
    case 'tagTonen': ann.tagTonen = value === true || value === 'true'; break;
    case 'tagTekst': ann.tagTekst = String(value ?? ''); break;
    // Systeemraster — parameters; het raster wordt bij het renderen opnieuw
    // uit de contour + deze waarden afgeleid (geen coördinaten herrekenen).
    case 'plaatBreedteMm': {
      const spb = parseFloat(String(value).replace(',', '.'));
      ann.plaatBreedteMm = Number.isFinite(spb) && spb > 0
        ? Math.max(SYSTEEMRASTER_PLAAT_RANGE.min, Math.min(SYSTEEMRASTER_PLAAT_RANGE.max, spb))
        : SYSTEEMRASTER_DEFAULTS.plaatBreedteMm;
      break;
    }
    case 'plaatHoogteMm': {
      const sph = parseFloat(String(value).replace(',', '.'));
      ann.plaatHoogteMm = Number.isFinite(sph) && sph > 0
        ? Math.max(SYSTEEMRASTER_PLAAT_RANGE.min, Math.min(SYSTEEMRASTER_PLAAT_RANGE.max, sph))
        : SYSTEEMRASTER_DEFAULTS.plaatHoogteMm;
      break;
    }
    case 'equalizeX': ann.equalizeX = value === true || value === 'true'; break;
    case 'equalizeY': ann.equalizeY = value === true || value === 'true'; break;
    case 'randConditie':
      ann.randConditie = SYSTEEMRASTER_RANDCONDITIES.includes(value)
        ? value : SYSTEEMRASTER_DEFAULTS.randConditie;
      break;
    case 'minRandMm': {
      const smr = parseFloat(String(value).replace(',', '.'));
      ann.minRandMm = Number.isFinite(smr) && smr >= 0 ? smr : SYSTEEMRASTER_DEFAULTS.minRandMm;
      break;
    }
    // Systeem — type-verwijzing, type-bewerking, rasterhoek, centreren,
    // randprofiel en sub-element-eigenschappen (zie _applySysteemProp).
    case 'sgTypeId': case 'sgTypeCelX': case 'sgTypeCelY': case 'sgTypeEdge':
    case 'rasterHoek': case 'sgCentreer': case 'sgEdgeProfiel': case 'sgPaneelType':
    case 'sgPaneelComponent': case 'sgRandSegProfiel':
    case 'sgSparingB': case 'sgSparingH': case 'sgSparingX': case 'sgSparingY':
    case 'sgSparingToevoegen':
      _applySysteemProp(ann, key, value);
      break;
    case 'viewportName': ann.name = value; break;
    case 'viewportScaleRatio': {
      // Read whole, in the viewport's own unit (legacy-viewport-scale.js).
      const ratio = viewportRatioCommit(ann, value);
      if (ratio.kind === 'store') {
        ann.scaleRatio = ratio.scaleRatio;
        ann.pixelsPerUnit = ratio.pixelsPerUnit;
        ann.unit = ratio.unit;
      }
      break;
    }
    case 'viewportUnit': {
      const vuToMm = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
      const oldU = ann.unit || 'mm';
      const newU = value;
      if (oldU !== newU) {
        ann.pixelsPerUnit = ann.pixelsPerUnit * (vuToMm[newU] || 1) / (vuToMm[oldU] || 1);
      }
      ann.unit = newU;
      break;
    }
    case 'scaleRegionScale': ann.scaleString = String(value || ''); break;
    case 'scaleRegionUnits': ann.units = String(value || ''); break;
    case 'scaleRegionLabel': ann.label = String(value || ''); break;
    case 'tintColor': ann.tintColor = value || undefined; break;
    default:
      ann[key] = ((key === 'width' || key === 'height') && RECHTHOEK_VORMEN.has(ann.type))
        ? klemMaat(value) : value;
      break;
  }
}

// Read-only line in the panel: the wall area / volume an extras measurement adds.
function measureExtraValuesText(ann) {
  const parts = [];
  if (Number.isFinite(ann.measureWallAreaValue)) {
    parts.push(`${formatMeasurement({ value: ann.measureWallAreaValue, unit: ann.measureWallAreaUnit, calibrated: ann.measureCalibrated !== false })}`);
  }
  if (Number.isFinite(ann.measureVolumeValue)) {
    parts.push(`${formatMeasurement({ value: ann.measureVolumeValue, unit: ann.measureVolumeUnit, calibrated: ann.measureCalibrated !== false })}`);
  }
  return parts.join(' \u00B7 ');
}

// Depth / slope / caption edits: write, recompute the base value and the
// extras, and remember a Volume depth for the next Volume.
function applyMeasureExtraProp(ann, key, value) {
  setMeasureExtraProp(ann, key, value);
  recomputeMeasureText(ann);
  if (ann.measureKind === 'volume' && (key === 'measureDepth' || key === 'measureDepthUnit') && state.preferences) {
    state.preferences.measureVolumeDepth = ann.measureDepth;
    state.preferences.measureVolumeDepthUnit = ann.measureDepthUnit;
  }
}

// Recompute measurement text for a measurement annotation
function recomputeMeasureText(ann) {
  if (!ann || !ann.type?.startsWith('measure')) return;
  if (herrekenExtMaat(ann, state.preferences?.measureDisplayUnit)) return; // bestandsmeting: the file's eigen schaal
  if (ann.type === 'measureDistance' && ann.measureScale) {
    const prec = ann.measurePrecision !== undefined ? ann.measurePrecision : 2;
    const unit = ann.measureUnit || 'mm';
    const dx = ann.endX - ann.startX;
    const dy = ann.endY - ann.startY;
    const pixelDist = Math.sqrt(dx * dx + dy * dy);
    const scaledVal = pixelDist * ann.measureScale;
    ann.measurePixels = pixelDist;
    ann.measureValue = scaledVal;
    // mm is the implied drawing unit on dimensions — no suffix.
    ann.measureText = unit === 'mm' ? scaledVal.toFixed(prec) : `${scaledVal.toFixed(prec)} ${unit}`;
  } else if (ann.type === 'measureDistance') {
    // No per-annotation scale override (cleared or never set): fall back to
    // the document/region scale so clearing the override actually reverts
    // the shown value instead of leaving the old text.
    const dist = calculateDistance(ann.startX, ann.startY, ann.endX, ann.endY, ann.page, ann.measureScaleChoice);
    ann.measureText = formatDimensionText(dist);
    ann.measureValue = dist.value;
    ann.measureUnit = dist.unit;
    ann.measurePixels = dist.pixels;
  } else if (ann.type === 'measureArea' && ann.points && ann.points.length >= 3) {
    const area = calculateArea(ann.points, ann.holes, ann.page, ann.measureScaleChoice);
    ann.measureText = formatMeasurement(area);
    ann.measureValue = area.value;
    ann.measureUnit = area.unit;
  } else if (ann.type === 'measurePerimeter' && ann.points && ann.points.length >= 2) {
    const perim = calculatePerimeter(ann.points, ann.page, ann.measureScaleChoice);
    ann.measureText = formatMeasurement(perim);
    ann.measureValue = perim.value;
    ann.measureUnit = perim.unit;
  }
  refreshMeasureExtras(ann);
  if (ann.type === 'measureArea') {
    void import('../../annotations/geos-area.js').then((mod) => mod.scheduleAreaRefine(ann));
  }
}

/**
 * Update a single annotation property (write to store + annotation + undo + redraw).
 *
 * Plugin dot-path support: keys containing `.` (e.g. `data.address.email`) walk
 * the annotation object, creating intermediate objects as needed. This means
 * plugin annotation-keys MUST NOT contain a literal `.` character — a key like
 * `version1.0` would be interpreted as `version1` -> `0`. Use snake_case or
 * camelCase for plugin field names. Dot-path writes do NOT mirror into the
 * flat Solid `annotProps` store — plugin panels are expected to read from
 * their own form-state, not from `annotProps`.
 *
 * @param {string} key   Property name. May be a dot-path for nested writes.
 * @param {*}      value New value.
 */
// Page-pixels per real-world unit for a scaleRegion's OWN scale + units
// (e.g. '1:50' + 'mm' → 72/25.4/50 pt per mm). Used to show/edit the
// region's physical width/height.
function _scaleRegionPpu(ann) {
  return pixelsPerUnitFor(ann?.scaleString, ann?.units);
}

// Vlak-brede vet/cursief vanuit het paneel (niet in bewerking): ook de
// inline runs meenemen, anders blijft een deels-vet vlak zijn oude runs tonen.
function zetRunsStijl(ann, veld, waarde) {
  if (!Array.isArray(ann?.textRuns)) return;
  ann.textRuns = ann.textRuns.map(line => (line || []).map(r => ({ ...r, [veld]: !!waarde })));
}

// An imported shape can be painted by its PDF appearance alone, without
// an interior colour in the dictionary. Recording an explicit 'none' keeps
// Undo and the saver from treating removal of that fill as a null-to-null edit.
function editedFill(ann, value) {
  if (value == null && (ann.type === 'box' || ann.type === 'circle') &&
      getActiveDocument()?._extBron?.get(ann.id)?.eigenAp) return 'none';
  return value;
}

// What a field shows after a value was given: the value as stored. Opacity is
// stored in whole percent (12.5 typed stores 0.12), so it shows 12.
function shownProp(key, value) {
  if (key === 'fillColor' && !hasFill(value)) return null;
  if (key === 'opacity') { const n = parseInt(value); return Number.isNaN(n) ? value : n; }
  return value;
}

// One field change is one reactive update: the change writes the field, the
// modification time and sometimes more, and every write on its own reran
// everything that watches the annotation (#491).
// ── Exact entry ─────────────────────────────────────────────────────────────
// A number field may show less than is stored (an image 123.456789 pt wide
// shows 123.46, an opacity of 0.333 shows 33). What is shown must never
// become what is stored unless the user changed it:
//  - text that is what the field shows NOW writes nothing;
//  - a typed value is always the typed value, read in the context in force
//    now (the scale, the unit). Nothing stored earlier is ever put back
//    because the same text was shown before;
//  - only the - and + of the tablet pane may go back to where they began:
//    a run of steps (stepperWrite) remembers what each step wrote over, and
//    the step back to zero puts exactly that back, field for field, also a
//    value that was not set at all.
// A run belongs to one field of one selection in one context. It ends when
// another markup is selected (also the same one again), when the field is
// left, when a value is typed, when anything else changes what the field
// wrote, and when the scale, unit or mode the field's text is read in changes.
const EXACT_ENTRY_KEYS = new Set([
  'opacity', 'lineWidth', 'fontSize', 'textFontSize', 'headSize', 'hatchScale', 'hatchAngle', 'rotation',
  'lineSpacing', 'imageWidth', 'imageHeight', 'imageRotation', 'cropLeft', 'cropTop', 'cropRight', 'cropBottom',
  'measureScale', 'measureDepth', 'measureSlope', 'scaleBarTotalUnits', 'scaleBarDivisions', 'scaleBarHeight',
  'scaleRegionWidth', 'scaleRegionHeight', 'srCount', 'srDiameter', 'srBarLengthMm', 'srLegLength', 'srLineTail',
  'srFontSize', 'dikteMm',
]);
const ENTRY_SKIP_FIELDS = new Set(['modifiedAt', 'modifiedBy']);
let entryRun = null; // { ids, key, context, fields: Map<id, Map<field, {base, last}>> }
let entryMode = null; // 'step' | 'return' while a - or + writes, else null (typed)
let entryReturned = false;

const entryText = (value) => (typeof value === 'number' || typeof value === 'string' ? String(value).trim() : null);
const fieldJson = (v) => (v === undefined ? undefined : JSON.stringify(v));

/** What a field's text is read in: when this changes, the same text means another value. */
function entryContext(targets, key) {
  return JSON.stringify(targets.map((a) => {
    switch (key) {
      case 'scaleRegionWidth': case 'scaleRegionHeight': return [a.scaleString, a.units, _scaleRegionPpu(a)];
      case 'scaleBarTotalUnits': return [a.unit];
      case 'measureScale': return [a.measureUnit];
      case 'measureDepth': return [a.measureDepthUnit, a.measureUnit, a.measureScale];
      case 'measureSlope': return [a.measureSlopeMode];
      case 'imageWidth': case 'imageHeight': return [a.lockAspectRatio === true];
      default: return [];
    }
  }));
}

/** The run of steps for this field of these markups, when nothing else has touched it. */
function liveEntryRun(targets, key) {
  const run = entryRun;
  if (!run || run.key !== key || run.ids.length !== targets.length) return null;
  if (run.context !== entryContext(targets, key)) return null;
  for (let i = 0; i < targets.length; i++) {
    if (targets[i].id !== run.ids[i]) return null;
    for (const [field, was] of run.fields.get(targets[i].id) || []) {
      if (fieldJson(targets[i][field]) !== was.last) return null;
    }
  }
  return run;
}

/** Is this write the step that takes a live run back to where it began? */
function isStepBack(targets, key) {
  if (entryMode !== 'return' || !EXACT_ENTRY_KEYS.has(key)) return false;
  return !!liveEntryRun(targets, key);
}

/** Is this text what the field shows now (nothing edited)? */
function isShownUnchanged(key, value) {
  const text = entryText(value);
  if (text == null || !EXACT_ENTRY_KEYS.has(key)) return false;
  const shown = entryText(annotProps[key]);
  return shown != null && shown !== 'mixed' && shown === text;
}

/** Put back what the run's field wrote over, exactly. */
function restoreEntryRun(targets) {
  const run = entryRun;
  for (const ann of targets) {
    for (const [field, was] of run.fields.get(ann.id) || []) {
      if (was.base === undefined) delete ann[field];
      else ann[field] = JSON.parse(was.base);
    }
  }
  entryRun = null;
  entryReturned = true;
}

/**
 * After a write: a step is added to its run (what it changed, kept so the
 * run can be put back); a typed value ends any run.
 */
function noteEntryRun(targets, originals, key) {
  if (entryMode !== 'step' || !EXACT_ENTRY_KEYS.has(key)) { entryRun = null; return; }
  const context = entryContext(targets, key);
  // The run this step continues: live before the write, in the same context after it.
  const live = entryRun && entryRun.key === key && entryRun.context === context
    && entryRun.ids.length === targets.length && targets.every((a, i) => {
      if (a.id !== entryRun.ids[i]) return false;
      for (const [field, was] of entryRun.fields.get(a.id) || []) if (fieldJson(originals[i]?.[field]) !== was.last) return false;
      return true;
    });
  const run = live ? entryRun : { ids: targets.map(a => a.id), key, context, fields: new Map() };
  targets.forEach((ann, i) => {
    const before = originals[i] || {};
    const fields = run.fields.get(ann.id) || new Map();
    for (const field of new Set([...Object.keys(before), ...Object.keys(ann)])) {
      if (ENTRY_SKIP_FIELDS.has(field)) continue;
      const now = fieldJson(ann[field]);
      const known = fields.get(field);
      if (known) known.last = now;
      else if (before[field] !== ann[field] && fieldJson(before[field]) !== now) {
        fields.set(field, { base: fieldJson(before[field]), last: now });
      }
    }
    run.fields.set(ann.id, fields);
  });
  entryRun = run;
}

/** The markups the pane edits now, as the run of steps sees them. */
function entryTargetsNow() {
  if (annotProps.multiCount > 0) return getActiveDocument()?.selectedAnnotations || [];
  return currentAnnotation ? [currentAnnotation] : [];
}

/**
 * A write made by a - or + button, as distinct from a typed value. `kind`
 * 'step': the write is one step of a run; 'return': the write takes the run
 * back to where it began, and what was stored then is put back exactly.
 * Answers { returned }: whether a 'return' did put the stored value back
 * (false: there was no live run, and the write was an ordinary typed value).
 */
export function stepperWrite(kind, write) {
  const before = entryMode;
  entryMode = kind;
  entryReturned = false;
  try { write(); } finally { entryMode = before; }
  return { returned: entryReturned };
}

/** Can the step back to zero put the stored value back for this field now? */
export function stepRunLive() {
  return !!entryRun && !!liveEntryRun(entryTargetsNow(), entryRun.key);
}

/** End the run of steps (the field was left). */
export function endStepRun() {
  entryRun = null;
}

/**
 * The stored value behind a number field that shows a rounded one, in the
 * field's own unit, for the - and + of the tablet pane to count from. null:
 * the field shows what is stored (or nothing is selected).
 */
export function exactShown(key) {
  const a = currentAnnotation;
  if (!a || annotProps.multiCount > 0 || PSEUDO_ENTRY_IDS.has(a.id)) return null;
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  // Hundredths of a stored fraction, without the dust of the multiplication.
  const percent = (v) => (num(v) == null ? null : Number((v * 100).toPrecision(15)));
  switch (key) {
    case 'imageWidth': return a.type === 'image' ? num(a.width) : null;
    case 'imageHeight': return a.type === 'image' ? num(a.height) : null;
    case 'cropLeft': case 'cropTop': case 'cropRight': case 'cropBottom':
      return a.type === 'image' ? percent(a[key] || 0) : null;
    case 'scaleRegionWidth': case 'scaleRegionHeight': {
      const ppu = a.type === 'scaleRegion' ? _scaleRegionPpu(a) : 0;
      const side = num(key === 'scaleRegionWidth' ? a.width : a.height);
      return ppu && side != null ? side / ppu : null;
    }
    default: return null;
  }
}
const PSEUDO_ENTRY_IDS = new Set(['__tool-defaults__', '_pdfTextEdit']);

// Text typed into a number field is a whole number text or it is nothing:
// 12abc, 1e3 and 12' 6" are refused, never read in part. A decimal comma is
// a point; a thousands group (1,234 where the region's mark is a point) is
// refused, never read as 1.234. A point is always a decimal mark here: a
// number field hands its text over with a point in every region.
// An empty field means "automatic" (or no rotation) where the field has
// that, else nothing.
const TYPED_NUMBER = /^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/;
const EMPTY_IS_AUTOMATIC = new Set(['measureScale', 'measureDepth', 'measureSlope', 'rotation']);
// What a value must be to be stored at all, whoever sends it: an opacity of
// 500 % or a line -3 pt wide is refused, not stored. (Opacity is kept in
// whole percent: a typed 12.5 is stored as 12 % and its field then shows 12,
// combo-shown.js.)
const ENTRY_RANGE = {
  opacity: { min: 0, max: 100 },
  lineWidth: { min: 0 },
  fontSize: { above: 0 }, textFontSize: { above: 0 }, srFontSize: { above: 0 },
  headSize: { above: 0 }, hatchScale: { above: 0 }, lineSpacing: { above: 0 },
  imageRotation: { min: -360, max: 360 },
};

/** The text of a number field as a plain number text, or null when it is none. */
function typedNumberText(key, value) {
  const text = value.trim();
  if (text === '') return EMPTY_IS_AUTOMATIC.has(key) ? '' : null;
  if (!TYPED_NUMBER.test(text)) return null;
  if (entryDecimalMark() === '.' && isThousandsGroup(text, '.')) return null;
  return text.replace(',', '.');
}

/** Is this number one the property can hold? */
function inEntryRange(key, n) {
  if (!Number.isFinite(n)) return false;
  const r = ENTRY_RANGE[key];
  if (!r) return true;
  if (r.min != null && n < r.min) return false;
  if (r.max != null && n > r.max) return false;
  return !(r.above != null && !(n > r.above));
}

// The toolbar and Properties must agree. A bulk unit change has to be
// possible for every selected reading, including those on another page.
export function canShowMeasurementUnits() {
  selectionRev();
  const doc = getActiveDocument();
  if (annotProps.multiCount > 0) {
    const selected = doc?.selectedAnnotations;
    return !!selected?.length && withScaleSources(() => selected.every(ann => canDisplayMeasurement(ann, doc)));
  }
  void [annotProps.measureScale, annotProps.measureUnit, annotProps.page];
  return canDisplayMeasurement(currentAnnotation, doc);
}

/**
 * Write a property of the selection from the pane.
 * @returns {boolean} false when the value was refused: text in a number
 *   field that is no number, or a number the property cannot hold. Nothing
 *   is stored then.
 */
export function updateAnnotProp(key, value) {
  if (key === 'measureDisplayUnit' && (!DISPLAY_UNITS.includes(value) || !canShowMeasurementUnits())) return false;
  if (EXACT_ENTRY_KEYS.has(key) && (typeof value === 'string' || typeof value === 'number')) {
    if (typeof value === 'string') {
      const text = typedNumberText(key, value);
      if (text == null) return false;
      value = text;
    }
    if (value !== '' && !inEntryRange(key, Number(value))) return false;
  }
  batch(() => applyAnnotProp(key, value));
  return true;
}

function applyAnnotProp(key, value) {
  // Multi-selection mode: apply to all selected annotations
  if (annotProps.multiCount > 0) {
    const _doc = getActiveDocument();
    const selected = _doc ? _doc.selectedAnnotations : [];
    if (!selected || selected.length === 0) return;

    // Block all edits except lock toggle when any annotation is locked
    if (annotProps.locked !== false && key !== 'locked') return;

    const backToBase = isStepBack(selected, key);
    // A step back without a live run has nothing exact to put back: the
    // text it carries is only what the field showed, so nothing is written.
    if (!backToBase && ((entryMode === 'return' && EXACT_ENTRY_KEYS.has(key)) || isShownUnchanged(key, value))) return;
    const originals = selected.map(annotation => cloneAnnotation(annotation));
    if (backToBase) restoreEntryRun(selected);
    else if (key === 'measureDisplayUnit') {
      withScaleSources(() => { for (const ann of selected) applyPropToAnnotation(ann, key, value); });
    } else for (const ann of selected) applyPropToAnnotation(ann, key, value);
    recordBulkPropertyChange(selected, originals, key);
    if (!backToBase) noteEntryRun(selected, originals, key);
    setAnnotProps(key, shownProp(key, value));
    if (MIXED_FLAG[key]) setAnnotProps(MIXED_FLAG[key], false);

    // After toggling lock, refresh the panel to update locked state
    if (key === 'locked') {
      storeShowMultiSelection(selected);
    }

    redraw();
    refreshMarkupColourList(key);
    return;
  }

  if (!currentAnnotation) return;

  if (currentAnnotation.id === '__tool-defaults__'
      && currentAnnotation.type === 'parametricSymbol'
      && key === 'params') {
    setPendingParams(value);
    currentAnnotation.params = pendingParams();
    setAnnotProps('params', panelCopy(currentAnnotation.params));
    return;
  }

  // Tool-defaults mode: user is editing the synthetic annotation that
  // showToolDefaults() created. Route writes to state.preferences via
  // setAsDefaultStyle so the NEXT annotation drawn picks up the changes,
  // AND mirror the value on the synthetic so the panel updates visually.
  if (currentAnnotation.id === '__tool-defaults__') {
    // Apply to synthetic for immediate panel feedback.
    const defaults = currentAnnotation;
    applyPropToAnnotation(defaults, key, value);
    setAnnotProps(key, shownProp(key, value));
    // Persist to state.preferences so annotation-creators picks it up.
    (async () => {
      try {
        const prefMod = await import('../../core/preferences.js');
        if (prefMod && typeof prefMod.setAsDefaultStyle === 'function') {
          prefMod.setAsDefaultStyle(defaults);
        }
      } catch (_) { /* preferences module not ready — synthetic still visually updated */ }
    })();
    return;
  }

  // Tekstvlak in bewerking: vet/cursief/onderstrepen gaat naar de selectie
  // in de open editor (deels vet), niet naar het hele vlak.
  if ((key === 'fontBold' || key === 'fontItalic' || key === 'fontUnderline')
      && state.isEditingText && state.editingAnnotation === currentAnnotation) {
    setAnnotProps(key, value === true);
    import('./textEditOverlayStore.js')
      .then(m => m.applyEditorFormat && m.applyEditorFormat(key, value))
      .catch(() => {});
    return;
  }

  // PDF text-edit mode: the panel drives the text edit currently open in the
  // inline editor (a throwaway pseudo-annotation is shown for the controls).
  // Route formatting changes to the active edit instead of mutating the pseudo
  // (issue #264 — formatting changes previously did nothing).
  if (currentAnnotation.id === '_pdfTextEdit') {
    setAnnotProps(key, shownProp(key, value)); // panel feedback
    import('../../tools/text-edit-tool.js')
      .then(m => m.applyActiveTextEditStyle && m.applyActiveTextEditStyle(key, value))
      .catch(() => {});
    return;
  }

  // Special handling for locked toggle
  if (key === 'locked' && currentAnnotation.locked && value === false) {
    recordPropertyChange(currentAnnotation);
    currentAnnotation.locked = false;
    currentAnnotation.modifiedAt = new Date().toISOString();
    storeShowProperties(currentAnnotation);
    redraw();
    return;
  }

  if (currentAnnotation.locked) return;

  // Ruimtetag: naam en nummer horen bij de RUIMTE (ruimte-koppeling.js). Een
  // wijziging in de tag gaat naar de ruimte - een ongedaan-stap op de ruimte -
  // en elke tag van die ruimte toont hem meteen.
  if (key === 'params' && isRuimteTag(currentAnnotation)) {
    const doc = getActiveDocument();
    const ruimte = ruimteVanTag(currentAnnotation, doc?.annotations);
    const { ruimtePatch } = tagWijziging(currentAnnotation, ruimte, value);
    if (ruimte && ruimtePatch) {
      recordPropertyChange(ruimte);
      Object.assign(ruimte, ruimtePatch);
      ruimte.modifiedAt = new Date().toISOString();
      setAnnotProps('params', panelCopy(tagWeergaveParams(currentAnnotation, doc?.annotations)));
      redraw();
      return;
    }
  }

  // Exact entry (above): the text the field shows now writes nothing; the
  // step that takes a run of - and + back to zero puts back what was stored.
  const entryTargets = [currentAnnotation];
  const backToBase = isStepBack(entryTargets, key);
  if (!backToBase && ((entryMode === 'return' && EXACT_ENTRY_KEYS.has(key)) || isShownUnchanged(key, value))) return;
  const entryBefore = entryMode === 'step' && EXACT_ENTRY_KEYS.has(key) ? cloneAnnotation(currentAnnotation) : null;

  const scaleDependentKeys = new Set([
    'scaleBarUnit', 'scaleBarTotalUnits', 'scaleBarPixelsPerUnit',
    'viewportScaleRatio', 'viewportUnit',
    'scaleRegionScale', 'scaleRegionUnits', 'scaleRegionWidth', 'scaleRegionHeight',
  ]);
  let scaleUndo = null;
  if (scaleDependentKeys.has(key)) {
    const doc = getActiveDocument();
    const affected = [
      currentAnnotation,
      ...(doc?.annotations || []).filter(annotation =>
        annotation !== currentAnnotation &&
        ['measureDistance', 'measureArea', 'measurePerimeter', 'measureAngle'].includes(annotation.type)
      ),
    ];
    scaleUndo = {
      affected,
      originals: affected.map(annotation => cloneAnnotation(annotation)),
      oldMeasureScale: doc?.measureScale == null
        ? doc?.measureScale
        : JSON.parse(JSON.stringify(doc.measureScale)),
      tracksDocumentScale: key.startsWith('scaleBar'),
    };
  } else {
    recordPropertyChange(currentAnnotation);
  }
  currentAnnotation.modifiedAt = new Date().toISOString();

  // Write to annotation object
  if (backToBase) {
    restoreEntryRun(entryTargets);
    if (scaleDependentKeys.has(key)) {
      if (key.startsWith('scaleBar') && geldigeSchaal(currentAnnotation)) syncDocScale(currentAnnotation);
      import('../../annotations/scale-region.js').then(m => m.invalidateScaleRegionCache());
      recalculateAllMeasurements();
    }
  } else switch (key) {
    case 'subject': currentAnnotation.subject = value; break;
    case 'author': currentAnnotation.author = value; break;
    case 'locked': currentAnnotation.locked = value; break;
    case 'printable': currentAnnotation.printable = value; break;
    case 'readOnly': currentAnnotation.readOnly = value; break;
    case 'marked': currentAnnotation.marked = value; break;
    case 'altText': currentAnnotation.altText = value; break;
    case 'status':
      currentAnnotation.status = value === 'none' ? undefined : value;
      _stampStatusMeta(currentAnnotation, value);
      setAnnotProps({
        statusBy: currentAnnotation.statusBy || '',
        statusAt: currentAnnotation.statusAt ? formatDate(currentAnnotation.statusAt) : '',
      });
      break;
    case 'ifcCategory': currentAnnotation.ifcCategory = value || undefined; break;
    case 'color':
      currentAnnotation.color = value;
      // Stroke-rendered types resolve their colour as `strokeColor || color`
      // (rendering.js). If such an annotation already carries a strokeColor
      // (set by its creator), changing only `color` has NO visible effect —
      // the stale strokeColor wins. So when the 'color' control IS the colour
      // for these types, mirror it onto strokeColor too.
      if (_STROKE_COLOR_DRIVEN.has(currentAnnotation.type)) currentAnnotation.strokeColor = value;
      // Zie applyPropToAnnotation: bij een stempel moet de kleur de SVG in (#341).
      if (currentAnnotation.type === 'stamp') applyStampColor(currentAnnotation);
      break;
    case 'fillColor': currentAnnotation.fillColor = editedFill(currentAnnotation, value); break;
    case 'strokeColor':
      applyStrokeColour(currentAnnotation, value);
      break;
    case 'lineWidth':
      zetRanddikte(currentAnnotation, parseFloat(value));
      // Zie applyPropToAnnotation: bij een stempel moet de dikte de SVG in.
      if (currentAnnotation.type === 'stamp') applyStampLineWidth(currentAnnotation);
      break;
    case 'opacity':
      currentAnnotation.opacity = parseInt(value) / 100;
      break;
    case 'icon': currentAnnotation.icon = value; break;
    case 'borderStyle': currentAnnotation.borderStyle = value; break;
    case 'lineStyleId': zetLijnstijl(currentAnnotation, value); break;
    case 'cross': currentAnnotation.cross = value === true || undefined; break;
    case 'hatchPattern': currentAnnotation.hatchPattern = value; break;
    case 'hatchColor': currentAnnotation.hatchColor = value; break;
    case 'hatchScale': currentAnnotation.hatchScale = typedNumber(value); break;
    case 'hatchAngle': currentAnnotation.hatchAngle = typedNumber(value); break;
    case 'text': currentAnnotation.text = value; break;
    // A size as typed: 10.5 stays 10.5 (core/typed-number.js).
    case 'fontSize': currentAnnotation.fontSize = typedNumber(value); break;
    case 'textColor':
      currentAnnotation.textColor = value;
      currentAnnotation.color = value;
      break;
    case 'fontFamily': currentAnnotation.fontFamily = value; break;
    case 'textFontSize': currentAnnotation.fontSize = typedNumber(value); break;
    case 'fontBold': currentAnnotation.fontBold = value; zetRunsStijl(currentAnnotation, 'bold', value); break;
    case 'fontItalic': currentAnnotation.fontItalic = value; zetRunsStijl(currentAnnotation, 'italic', value); break;
    case 'fontUnderline': currentAnnotation.fontUnderline = value; break;
    case 'fontStrikethrough': currentAnnotation.fontStrikethrough = value; break;
    case 'textAlign': currentAnnotation.textAlign = value; break;
    case 'lineSpacing': {
      currentAnnotation.lineSpacing = parseFloat(value);
      // Resize textbox height to fit content with new line spacing
      if (['textbox', 'callout'].includes(currentAnnotation.type) && currentAnnotation.text) {
        currentAnnotation.height = computeTextboxContentHeight(currentAnnotation);
      }
      break;
    }
    case 'rotation': currentAnnotation.rotation = Math.max(-360, Math.min(360, typedNumber(value) || 0)); break;
    // Breedte/hoogte van een afbeelding: ELKE positieve waarde mag, met
    // decimalen. Was geheeltallig met "leeg of 0 -> 20 pt" en een vloer van
    // 1 pt (35 mm op 1:100) op de partner-as. Een tussenstand tijdens het
    // typen ("", "0", "0.") laat het model met rust. De partner-as volgt de
    // verhouding exact (#315) en is alleen technisch begrensd.
    case 'imageWidth': {
      const newW = leesMaatInvoer(value);
      if (newW == null) break;
      currentAnnotation.width = newW;
      const ratio = currentAnnotation.lockAspectRatio
        ? veiligeVerhouding(currentAnnotation.originalWidth, currentAnnotation.originalHeight) : 0;
      if (ratio) {
        currentAnnotation.height = klemMaat(newW / ratio);
        setAnnotProps('imageHeight', toonMaat(currentAnnotation.height));
      }
      break;
    }
    case 'imageHeight': {
      const newH = leesMaatInvoer(value);
      if (newH == null) break;
      currentAnnotation.height = newH;
      const ratio = currentAnnotation.lockAspectRatio
        ? veiligeVerhouding(currentAnnotation.originalWidth, currentAnnotation.originalHeight) : 0;
      if (ratio) {
        currentAnnotation.width = klemMaat(newH * ratio);
        setAnnotProps('imageWidth', toonMaat(currentAnnotation.width));
      }
      break;
    }
    case 'imageRotation': currentAnnotation.rotation = typedNumber(value) || 0; break;
    case 'linkedPath': currentAnnotation.linkedPath = value || undefined; break;
    case 'tintColor': currentAnnotation.tintColor = value || undefined; break;
    case 'lockAspectRatio': {
      currentAnnotation.lockAspectRatio = value;
      const lockRatio = (value && currentAnnotation.type === 'image')
        ? veiligeVerhouding(currentAnnotation.originalWidth, currentAnnotation.originalHeight) : 0;
      if (lockRatio) {
        currentAnnotation.height = klemMaat(currentAnnotation.width / lockRatio);
        setAnnotProps('imageHeight', toonMaat(currentAnnotation.height));
      }
      break;
    }
    case 'cropLeft':
    case 'cropTop':
    case 'cropRight':
    case 'cropBottom': {
      // Non-destructive crop (issue #212): store as fraction 0-1 per side.
      // Clamp so each side stays within 0-90% AND the pair (left+right /
      // top+bottom) leaves at least 10% of the source visible.
      const pct = Math.max(0, Math.min(90, parseFloat(value) || 0));
      const opposite = key === 'cropLeft' ? 'cropRight'
        : key === 'cropRight' ? 'cropLeft'
        : key === 'cropTop' ? 'cropBottom' : 'cropTop';
      const oppVal = currentAnnotation[opposite] || 0;
      currentAnnotation[key] = Math.max(0, Math.min(pct / 100, 0.9 - oppVal));
      setAnnotProps(key, Math.round(currentAnnotation[key] * 100));
      break;
    }
    case 'startHead': currentAnnotation.startHead = value; break;
    case 'endHead': currentAnnotation.endHead = value; break;
    case 'headSize': currentAnnotation.headSize = typedNumber(value); break;
    case 'measureScale': currentAnnotation.measureScale = parseFloat(value) || 0; recomputeMeasureText(currentAnnotation); break;
    case 'measureDisplayUnit':
      setMarkupDisplayUnit(currentAnnotation, value);
      if (isRuimteVlak(currentAnnotation)) setAnnotProps('ruimteOppervlakte', currentAnnotation.measureText || '');
      break;
    case 'measureUnit': currentAnnotation.measureUnit = value; recomputeMeasureText(currentAnnotation); break;
    case 'measurePrecision': currentAnnotation.measurePrecision = parseInt(value); recomputeMeasureText(currentAnnotation); break;
    case 'measureDepth': case 'measureDepthUnit': case 'measureSlopeMode': case 'measureSlope':
    case 'measureShowSegments': case 'measureShowCentroid': case 'measureCaption': case 'raceway':
      applyMeasureExtraProp(currentAnnotation, key, value);
      // Wall area / volume and the caption list follow the edit.
      storeShowProperties(currentAnnotation);
      break;
    case 'measureName':
      currentAnnotation.measureName = value;
      if (isRuimteVlak(currentAnnotation)) currentAnnotation.opsRuimteNaam = value;
      break;
    case 'scaleBarUnit': {
      // Unit conversion factors relative to mm
      const unitToMm = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
      const wasCalibrated = geldigeSchaal(currentAnnotation);
      const oldUnit = currentAnnotation.unit || '';
      const newUnit = value;
      if (!unitToMm[newUnit]) {
        value = oldUnit;
        break;
      }
      if (!wasCalibrated) {
        if (Number.isFinite(currentAnnotation.totalUnits) && currentAnnotation.totalUnits > 0
            && unitToMm[oldUnit] && unitToMm[newUnit]) {
          currentAnnotation.totalUnits *= unitToMm[oldUnit] / unitToMm[newUnit];
          setAnnotProps('scaleBarTotalUnits', currentAnnotation.totalUnits);
        }
        currentAnnotation.unit = newUnit;
        currentAnnotation.pixelsPerUnit = null;
        setAnnotProps('scaleBarCalibrated', false);
        break;
      }
      // A PDF may carry an explicit pixels-per-unit calibration without a
      // stored bar length. Use the actual drawn width to derive that length.
      const oldTotal = Number.isFinite(currentAnnotation.totalUnits) && currentAnnotation.totalUnits > 0
        ? currentAnnotation.totalUnits : currentAnnotation.width / currentAnnotation.pixelsPerUnit;
      const newTotal = oldTotal * unitToMm[oldUnit] / unitToMm[newUnit];
      currentAnnotation.unit = newUnit;
      currentAnnotation.totalUnits = newTotal;
      currentAnnotation.pixelsPerUnit *= unitToMm[newUnit] / unitToMm[oldUnit];
      setAnnotProps('scaleBarTotalUnits', newTotal);
      setAnnotProps('scaleBarCalibrated', geldigeSchaal(currentAnnotation));
      // Sync doc scale and recalculate all measurements
      syncDocScale(currentAnnotation);
      recalculateAllMeasurements();
      break;
    }
    case 'scaleBarTotalUnits': {
      const newTotal = parseFloat(value);
      if (!Number.isFinite(newTotal) || newTotal <= 0) {
        value = currentAnnotation.totalUnits ?? '';
        break;
      }
      currentAnnotation.totalUnits = newTotal;
      // pixelsPerUnit needs recalc: width stays the same, pixelsPerUnit = width / totalUnits
      currentAnnotation.pixelsPerUnit = ['mm', 'cm', 'm', 'in', 'ft'].includes(currentAnnotation.unit)
        ? currentAnnotation.width / newTotal : null;
      // Sync doc scale and recalculate all measurements
      if (geldigeSchaal(currentAnnotation)) {
        setAnnotProps('scaleBarCalibrated', true);
        syncDocScale(currentAnnotation);
        recalculateAllMeasurements();
      }
      break;
    }
    case 'scaleBarDivisions': {
      currentAnnotation.divisions = Math.max(1, Math.min(20, parseInt(value) || 5));
      break;
    }
    case 'scaleBarHeight': {
      const newH = Math.max(4, typedNumber(value) || 14);
      currentAnnotation.height = newH;
      break;
    }
    // ── Stavenreeks ────────────────────────────────────────────────────
    // Alleen parameters; de reekslijn (start/eind) blijft ongemoeid. De
    // poten, punten en het label worden bij het renderen afgeleid.
    case 'srCount': {
      currentAnnotation.count = Math.max(1, Math.min(999, parseInt(value) || 1));
      break;
    }
    case 'srDiameter': {
      currentAnnotation.diameter = parseFloat(value) || 12;
      break;
    }
    case 'srBarLengthMm': {
      currentAnnotation.barLengthMm = Math.max(0, parseFloat(String(value).replace(',', '.')) || 0);
      break;
    }
    case 'srLegDir': {
      currentAnnotation.legDir = String(value || 'down-left');
      break;
    }
    case 'srLegLength': {
      currentAnnotation.legLength = Math.max(1, parseFloat(value) || STAVENREEKS_DEFAULTS.legLength);
      break;
    }
    case 'srLineTail': {
      currentAnnotation.lineTail = _clampLineTail(value);
      break;
    }
    case 'srFontSize': {
      currentAnnotation.fontSize = _clampFontSize(value);
      break;
    }
    case 'srLabelSide': {
      currentAnnotation.labelSide = value === 'start' ? 'start' : 'end';
      break;
    }
    case 'scaleBarPixelsPerUnit': {
      const ppu = parseFloat(value);
      if (ppu > 0) {
        currentAnnotation.pixelsPerUnit = ppu;
        currentAnnotation.width = currentAnnotation.totalUnits * ppu;
        syncDocScale(currentAnnotation);
        recalculateAllMeasurements();
      }
      break;
    }
    case 'viewportName': currentAnnotation.name = value; break;
    case 'viewportScaleRatio': {
      // Read whole, in the viewport's own unit; the ratio it has already
      // is no change (legacy-viewport-scale.js).
      const vpRatio = viewportRatioCommit(currentAnnotation, value);
      if (vpRatio.kind === 'store') {
        currentAnnotation.scaleRatio = vpRatio.scaleRatio;
        currentAnnotation.pixelsPerUnit = vpRatio.pixelsPerUnit;
        currentAnnotation.unit = vpRatio.unit;
        currentAnnotation.name = currentAnnotation.name || vpRatio.scaleRatio;
        setAnnotProps('viewportScaleRatio', vpRatio.scaleRatio);
        setAnnotProps('viewportUnit', vpRatio.unit);
        setAnnotProps('viewportCalibrated', true);
        recalculateAllMeasurements();
      }
      break;
    }
    case 'viewportUnit': {
      const vpUnitToMm = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
      const vpOldUnit = currentAnnotation.unit || 'mm';
      const vpNewUnit = value;
      if (vpOldUnit !== vpNewUnit) {
        currentAnnotation.pixelsPerUnit = currentAnnotation.pixelsPerUnit * (vpUnitToMm[vpNewUnit] || 1) / (vpUnitToMm[vpOldUnit] || 1);
      }
      currentAnnotation.unit = vpNewUnit;
      currentAnnotation.scaleRatio = '';
      recalculateAllMeasurements();
      break;
    }
    case 'scaleRegionScale': {
      currentAnnotation.scaleString = String(value || '');
      setAnnotProps('scaleRegionScale', currentAnnotation.scaleString);
      const ppu = _scaleRegionPpu(currentAnnotation);
      setAnnotProps('scaleRegionWidth', ppu ? toonMaat(currentAnnotation.width / ppu) : '');
      setAnnotProps('scaleRegionHeight', ppu ? toonMaat(currentAnnotation.height / ppu) : '');
      import('../../annotations/scale-region.js').then(m => m.invalidateScaleRegionCache());
      recalculateAllMeasurements();
      break;
    }
    case 'scaleRegionUnits': {
      currentAnnotation.units = String(value || '');
      setAnnotProps('scaleRegionUnits', currentAnnotation.units);
      const ppu = _scaleRegionPpu(currentAnnotation);
      setAnnotProps('scaleRegionWidth', ppu ? toonMaat(currentAnnotation.width / ppu) : '');
      setAnnotProps('scaleRegionHeight', ppu ? toonMaat(currentAnnotation.height / ppu) : '');
      import('../../annotations/scale-region.js').then(m => m.invalidateScaleRegionCache());
      recalculateAllMeasurements();
      break;
    }
    case 'scaleRegionLabel': {
      currentAnnotation.label = String(value || '');
      setAnnotProps('scaleRegionLabel', currentAnnotation.label);
      break;
    }
    case 'scaleRegionWidth':
    case 'scaleRegionHeight': {
      // Real-world size of the region itself (in its own scale + units) →
      // page-pixel bbox, top-left anchored.
      const real = parseFloat(String(value).replace(',', '.'));
      if (!(real > 0)) break;
      const ppu = _scaleRegionPpu(currentAnnotation);
      if (!ppu) break;
      // Elke positieve waarde mag (ook kleiner dan de schermpixel-grens bij
      // slepen: die duwt een al kleiner gebied niet omhoog); alleen technisch
      // begrensd.
      const px = klemMaat(real * ppu);
      if (key === 'scaleRegionWidth') currentAnnotation.width = px;
      else currentAnnotation.height = px;
      setAnnotProps(key, toonMaat(real));
      import('../../annotations/scale-region.js').then(m => m.invalidateScaleRegionCache());
      recalculateAllMeasurements();
      break;
    }
    case 'params': {
      // Parametric symbol params (from ParametricSymbolSection). Dynamic-block
      // behaviour: templates with a real-world size (steel profiles) resize
      // their bbox around the centre when a size-driving param changes.
      currentAnnotation.params = value;
      if (currentAnnotation.type === 'parametricSymbol') {
        // Keep geometry synchronous: recordPropertyChange captures newState in
        // a microtask, so endpoints/bbox must be final before this stack ends.
        applyTemplateRealSize(currentAnnotation, 'center');
      }
      break;
    }
    // Systeem: dezelfde helper als in applyPropToAnnotation — de default-tak
    // zou anders losse velden op de annotatie zetten i.p.v. type/registry of
    // ann.system te muteren. Na een TYPE-bewerking het paneel verversen zodat
    // de afgeleide waarden (celmaat, randprofiel, randstukken) meedraaien.
    case 'sgTypeId': case 'sgTypeCelX': case 'sgTypeCelY': case 'sgTypeEdge':
    case 'rasterHoek': case 'sgCentreer': case 'sgEdgeProfiel': case 'sgPaneelType':
    case 'sgPaneelComponent': case 'sgRandSegProfiel':
    case 'sgSparingB': case 'sgSparingH': case 'sgSparingX': case 'sgSparingY':
    case 'sgSparingToevoegen':
      _applySysteemProp(currentAnnotation, key, value);
      storeShowProperties(currentAnnotation);
      break;
    default: {
      // Dot-path support for plugin nested writes (e.g., 'data.address.email').
      // Walks the chain creating intermediate objects when missing.
      if (key.includes('.')) {
        const parts = key.split('.');
        let target = currentAnnotation;
        for (let i = 0; i < parts.length - 1; i++) {
          const seg = parts[i];
          if (target[seg] == null || typeof target[seg] !== 'object') {
            target[seg] = {};
          }
          target = target[seg];
        }
        target[parts[parts.length - 1]] = value;
      } else if ((key === 'width' || key === 'height') && RECHTHOEK_VORMEN.has(currentAnnotation.type)) {
        // Technische wacht op het schrijfpad van de zwevende B/H-invoer: nooit
        // nul, negatief of NaN in het model (elke positieve waarde mag wel).
        currentAnnotation[key] = klemMaat(value);
      } else {
        currentAnnotation[key] = value;
      }
      break;
    }
  }

  if (!backToBase) noteEntryRun(entryTargets, [entryBefore], key);

  // Update store (skip custom fields — they read directly from annotation)
  // Skip dot-paths too: plugin-nested writes don't need to mirror into the
  // flat Solid store; plugin panels read from their own form-state.
  if (scaleUndo) {
    const doc = getActiveDocument();
    beginUndoTransaction();
    recordBulkModify(scaleUndo.affected, scaleUndo.originals);
    if (scaleUndo.tracksDocumentScale) {
      recordMeasureScale(scaleUndo.oldMeasureScale, doc?.measureScale);
    }
    endUndoTransaction();
  }

  if (!key.startsWith('tb') && !key.includes('.')) {
    setAnnotProps(key, shownProp(key, value));
  }

  redraw();
  refreshMarkupColourList(key);
}

// Apply a STYLE TYPE preset (generic concept — see annotations/style-types.js)
// to the current selection or the tool defaults. Works for every annotation
// kind with a preset list (maatlijnen, lijnen/pijlen, arceringen, …): one
// pick sets all the preset's props in a single action (one undo record per
// annotation) and persists them as the default for newly drawn ones.
export async function applyStyleType(typeId) {
  const annType = annotProps.type;
  const { styleTypeProps } = await import('../../annotations/style-types.js');
  const props = styleTypeProps(annType, typeId);
  if (!props) return;

  const applyAll = (ann) => {
    for (const [k, v] of Object.entries(props)) applyPropToAnnotation(ann, k, v);
  };
  const mirrorAll = () => {
    for (const [k, v] of Object.entries(props)) {
      setAnnotProps(k, k === 'opacity' ? Math.round(v * 100) : v);
    }
  };

  // Multi-selection: apply to every selected annotation of this kind.
  if (annotProps.multiCount > 0) {
    const _doc = getActiveDocument();
    const selected = (_doc ? _doc.selectedAnnotations : []).filter(a => a.type === annType && !a.locked);
    const originals = selected.map(annotation => cloneAnnotation(annotation));
    for (const ann of selected) {
      applyAll(ann);
      if (annType === 'measureDistance') recomputeMeasureText(ann); // unit may change with type
    }
    recordBulkModify(selected, originals);
    mirrorAll();
    redraw();
    return;
  }

  if (!currentAnnotation) return;

  // Tool-defaults synthetic: update panel + persist as the type's defaults.
  if (currentAnnotation.id === '__tool-defaults__') {
    applyAll(currentAnnotation);
    mirrorAll();
    try {
      const prefMod = await import('../../core/preferences.js');
      prefMod.setAsDefaultStyle?.(currentAnnotation);
    } catch (_) { /* panel still shows the change */ }
    return;
  }

  if (currentAnnotation.locked) return;
  recordPropertyChange(currentAnnotation);
  applyAll(currentAnnotation);
  if (annType === 'measureDistance') recomputeMeasureText(currentAnnotation);
  mirrorAll();

  // New annotations drawn after this pick should match too — persist default.
  try {
    const prefMod = await import('../../core/preferences.js');
    prefMod.setAsDefaultStyle?.(currentAnnotation);
  } catch (_) { /* non-fatal */ }

  redraw();
}

// Toggle section collapse. Persists the new state so the choice is remembered
// across selections and restarts (the section stays collapsed by default until
// the user expands it again).
export function toggleSection(name) {
  const next = { ...collapsedSections(), [name]: !collapsedSections()[name] };
  setCollapsedSections(next);
  if (state.preferences) state.preferences.collapsedPropSections = next;
  import('../../core/preferences.js').then(m => m.savePreferences && m.savePreferences()).catch(() => {});
}

// Add a reply to current annotation
export function addReply(text) {
  if (!currentAnnotation || !text.trim()) return;
  const before = cloneAnnotation(currentAnnotation);
  if (!currentAnnotation.replies) currentAnnotation.replies = [];
  currentAnnotation.replies.push({
    id: Date.now().toString(36) + Math.random().toString(36).substr(2, 5),
    author: state.defaultAuthor || 'User',
    text: text.trim(),
    createdAt: new Date().toISOString()
  });
  currentAnnotation.modifiedAt = new Date().toISOString();
  recordModify(currentAnnotation.id, before, currentAnnotation);
  setAnnotProps('replies', panelCopy(currentAnnotation.replies));
  setAnnotProps('modified', formatDate(currentAnnotation.modifiedAt));
}

// Delete a reply
export function deleteReply(index) {
  if (!currentAnnotation || !currentAnnotation.replies) return;
  const before = cloneAnnotation(currentAnnotation);
  currentAnnotation.replies.splice(index, 1);
  currentAnnotation.modifiedAt = new Date().toISOString();
  recordModify(currentAnnotation.id, before, currentAnnotation);
  setAnnotProps('replies', panelCopy(currentAnnotation.replies));
  setAnnotProps('modified', formatDate(currentAnnotation.modifiedAt));
}

// Cycle a <select> to the next option on double-click
export function cycleSelectNext(e) {
  const sel = e.currentTarget;
  const nextIdx = (sel.selectedIndex + 1) % sel.options.length;
  sel.selectedIndex = nextIdx;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

// Reset image to original size
export function resetImageSize() {
  if (!currentAnnotation || currentAnnotation.type !== 'image') return;
  recordPropertyChange(currentAnnotation);
  currentAnnotation.width = currentAnnotation.originalWidth;
  currentAnnotation.height = currentAnnotation.originalHeight;
  currentAnnotation.rotation = 0;
  currentAnnotation.modifiedAt = new Date().toISOString();
  storeShowProperties(currentAnnotation);
  redraw();
}

// Update opacity with Ctrl-snap support
export function updateOpacity(value, ctrlKey) {
  let finalValue = parseInt(value);
  if (ctrlKey) {
    finalValue = Math.round(finalValue / 10) * 10;
  }
  updateAnnotProp('opacity', finalValue);
}

// Get line width label based on type
export function getLineWidthLabel() {
  const type = annotProps.type;
  return ['textbox', 'callout', 'box', 'circle', 'polygon', 'cloud'].includes(type)
    ? i18next.t('appearance.borderWidth', { ns: 'properties' })
    : i18next.t('appearance.lineWidth', { ns: 'properties' });
}

// Markeringen die het paneel nu bewerkt: de meervoudige selectie, of de ene
// annotatie (niet de schijnannotatie van gereedschapsstandaarden of de
// PDF-tekstbewerking). Altijd de objecten van het document zelf.
const PSEUDO_IDS = new Set(['__tool-defaults__', '_pdfTextEdit']);
export function panelTargets() {
  const doc = getActiveDocument();
  if (!doc) return [];
  // Untracked: finding the document's own objects reads every annotation,
  // and a field that tracked that re-subscribed to all of them on each
  // selection (#491). Callers follow selectionRev and layersVersion.
  if (panelMode() === 'multi') return untrack(() => annotationsInDocument(doc, doc.selectedAnnotations || []));
  if (panelMode() === 'annotation' && currentAnnotation && !PSEUDO_IDS.has(currentAnnotation.id)) {
    return untrack(() => annotationsInDocument(doc, [currentAnnotation]));
  }
  return [];
}

/**
 * De markeringslaag van wat het paneel bewerkt: het laag-id als alles op
 * dezelfde laag staat, '' bij een mix of zonder selectie (het veld blijft
 * dan leeg). Leest `selectionRev` en `layersVersion` mee via de aanroeper.
 */
export function panelLayerId() {
  selectionRev();
  const doc = getActiveDocument();
  return sharedLayerId(doc, panelTargets()) || '';
}

/** Waarde van de keuzelijst Laag voor "Nieuwe laag…". */
export const NEW_LAYER_VALUE = '__new-layer__';

/**
 * De laag kiezen in het paneel of de eigenschappenbalk: alle markeringen die
 * het paneel bewerkt naar die laag, als één undo-stap. NEW_LAYER_VALUE maakt
 * eerst een nieuwe laag en opent het paneel Lagen met de naam in bewerking.
 * @returns {Promise<number|string|null>} aantal verplaatst, of het nieuwe laag-id
 */
export async function setPanelLayer(value) {
  const targets = panelTargets();
  if (targets.length === 0 || !value) return 0;
  // Vergrendelde markeringen bewerk je niet (zelfde regel als de andere velden).
  if (targets.some(a => a.locked)) return 0;
  const lagen = await import('./annotationLayersStore.js');
  const uit = value === NEW_LAYER_VALUE
    ? await lagen.moveAnnotationsToNewAnnotationLayer(targets)
    : await lagen.moveAnnotationsToAnnotationLayer(targets, value);
  bumpSelection();
  return uit;
}

// Get the current annotation reference
export function getCurrentAnnotation() {
  return currentAnnotation;
}

export function isShowingToolDefaults() {
  return currentAnnotation?.id === '__tool-defaults__';
}

export function hideToolDefaults() {
  if (!isShowingToolDefaults()) return false;
  storeHideProperties();
  return true;
}

// Show the properties panel populated with the current style defaults for
// the active drawing tool. Builds a SYNTHETIC annotation tagged with id
// '__tool-defaults__' so the rest of the panel pipeline treats it like a
// normal selection — but no real annotation is created or modified.
// Edits made by the user via panel inputs update the synthetic object for
// visual feedback; persistent default changes still flow through the
// Format ribbon's `setAsDefaultStyle` path.
export async function showToolDefaults(toolName, overrides = {}, shouldShow = null) {
  if (!toolName) return;
  // Map tool name → annotation type. Most are 1:1; exceptions go here.
  const TOOL_TO_TYPE = {
    rectangle: 'box',
    rect: 'box',
  };
  const annType = TOOL_TO_TYPE[toolName] || toolName;

  // Reasonable default annotation shape — applyDefaultStyle() will overlay
  // any saved preferences on top of this.
  const synthetic = {
    id: '__tool-defaults__',
    type: annType,
    locked: false,
    printable: true,
    readOnly: false,
    marked: false,
    page: 1,
    x: 0, y: 0, width: 100, height: 50,
    color: '#000000',
    strokeColor: '#000000',
    fillColor: null,
    lineWidth: 1,
    opacity: 1.0,
    borderStyle: 'solid',
    fontSize: 14,
    fontFamily: 'Arial',
    textColor: '#000000',
    fontBold: false,
    fontItalic: false,
    fontUnderline: false,
    fontStrikethrough: false,
    textAlign: 'left',
    lineSpacing: 1.2,
    rotation: 0,
    author: '',
    subject: '',
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    replies: [],
  };

  try {
    // Lazy-import to avoid load-order cycles (preferences ↔ propertiesStore).
    const prefMod = await import('../../core/preferences.js');
    if (prefMod && typeof prefMod.applyDefaultStyle === 'function') {
      prefMod.applyDefaultStyle(synthetic);
    }
  } catch (e) {
    // Non-fatal — synthetic will just show the bare defaults above.
  }

  if (typeof shouldShow === 'function' && !shouldShow()) return false;
  Object.assign(synthetic, overrides);
  storeShowProperties(synthetic);
  return true;
}

export {
  panelVisible, setPanelVisible,
  panelCollapsed, setPanelCollapsed,
  panelMode, setPanelMode,
  selectionRev,
  collapsedSections,
  annotProps, setAnnotProps,
  sectionVis, setSectionVis,
  docInfo,
  customFieldsDef,
  customPanelRender,
};
