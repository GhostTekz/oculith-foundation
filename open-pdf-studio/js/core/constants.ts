import type { Preferences } from '../types/preferences.js';
import { MCP_STANDAARD } from './mcp-standaard.js';

// Handle types for annotation selection and manipulation
export const HANDLE_SIZE = 6;

export const HANDLE_TYPES = {
  MOVE: 'move',
  TOP_LEFT: 'tl',
  TOP_RIGHT: 'tr',
  BOTTOM_LEFT: 'bl',
  BOTTOM_RIGHT: 'br',
  TOP: 't',
  BOTTOM: 'b',
  LEFT: 'l',
  RIGHT: 'r',
  LINE_START: 'line_start',
  LINE_END: 'line_end',
  RADIUS: 'radius',
  ROTATE: 'rotate',
  CALLOUT_ARROW: 'callout_arrow',
  CALLOUT_KNEE: 'callout_knee',
  CALLOUT_MOVE: 'callout_move',
  POLYLINE_NODE: 'polyline_node',
  POLYLINE_EDGE: 'polyline_edge',
  LEADER_START: 'leader_start',
  LEADER_END: 'leader_end',
  LABEL_MOVE: 'label_move',
  // Textbox multi-leader handles. <id> is appended to encode the leader.
  LEADER_ADD: 'leader_add',
  LEADER_TIP: 'leader_tip',
  LEADER_KNEE: 'leader_knee',
  LEADER_DELETE: 'leader_delete',
  // ─── Grippoints (CAD-style stretch grips) ──────────────────────────────
  // These are emitted in addition to (or in place of) the resize handles
  // above. They drive the "grip stretch" interaction in select-tool: click
  // a grip → enter stretch mode anchored at the grip's original location.
  LINE_MID: 'line_mid',           // line/arrow midpoint → move whole line
  RECT_CENTER: 'rect_center',     // box/rect/textbox center → move whole shape
  CIRCLE_CENTER: 'circle_center', // circle center → move whole circle
  POLYLINE_EDGE_MID: 'polyline_edge_mid',
} as const;

// Default application preferences
export const DEFAULT_PREFERENCES: Preferences = {
  // Theme
  theme: 'default',

  // Enkelpagina is de standaard-weergavemodus; opgeslagen 'continuous'
  // (de kortstondige oude default, nergens instelbaar in de UI) wordt bij
  // het laden teruggezet (zie preferences.js).
  defaultViewMode: 'single',

  // General — authorName defaults to '' (resolved to OS username at load time)
  authorName: '',

  // Zoeken: beide bronnen staan standaard aan
  searchInText: true,
  searchInAnnotations: true,
  searchListWidth: 0,
  searchListHeight: 0,

  // Snapping — 45 means Shift snaps to 0/45/90/135…: horizontaal,
  // verticaal én diagonaal.
  angleSnapDegrees: 45,
  enableAngleSnap: true,

  // Grid snapping (gridSize is in user units = mm by default — converted to
  // app pixels via getMeasureScale at draw / snap time)
  gridSize: 10,
  enableGridSnap: false,
  showGrid: false,

  // Polar tracking (CAD-style angular guide while drawing)
  polarTrackingEnabled: false,
  polarIncrement: 45,        // degrees
  polarTolerance: 3,         // degrees of tolerance to engage snap

  // Object snapping
  enableObjectSnap: true,
  snapToEndpoints: true,
  snapToMidpoints: true,
  snapToCenters: true,
  snapToEdges: false,
  snapToIntersections: true,
  snapToPerpendicular: false,
  snapToQuadrant: false,
  snapToTangent: false,
  snapToNearest: false,
  showSnapTypeLabel: true,
  showBoxSizeOverlay: false,
  objectSnapRadius: 12,
  snapToPdfContent: true,
  // Snap to existing markups (annotation endpoints, vertices, edges). Off
  // leaves PDF-content snapping on its own (status bar "Markup" toggle).
  snapToMarkup: true,
  // Alignment snapping for image annotations: while moving an image, its
  // edges/centres snap to the edges/centres of OTHER images (design-tool style
  // guide lines); while resizing, its width/height snaps to another image's
  // width/height ("equal width"). Uses objectSnapRadius as its tolerance.
  enableImageAlignSnap: true,
  // CAD behavior — keep drawing tool active after committing one annotation
  // so the user can place multiple in a row without re-selecting the tool.
  // Esc returns to select.
  keepToolActive: true,

  // Line tool 'continue' mode: after placing a line, the next line starts at
  // the previous line's endpoint (chained segments) until Esc/right-click.
  // Off by default. Toggled by a checkbox on the line tool. Reuses the same
  // chain mechanism as the wall tool.
  lineContinue: false,

  workspaceProfile: 'markup',
  workspacePanelSizes: {},
  // plan-review workspace layout (js/solid/stores/workspaceLayout.js). null
  // until first saved; while null, the two keys above are migrated on load.
  workspaceLayout: null,
  // The workflow toolbar (js/solid/components/WorkflowBar.jsx): the Quick
  // Access commands pinned at its right (null = the default set), the
  // workflow tab shown, and whether its tool row is folded away.
  quickAccess: null,
  activeWorkflow: null,
  workflowBarCollapsed: false,

  // Appearance
  defaultAnnotationColor: '#FF0000',
  defaultLineWidth: 2,
  defaultFontSize: 16,
  highlightOpacity: 50,

  // TextBox defaults — witte achtergrond, zodat een tekstvak op een drukke
  // (CAD-)ondergrond leesbaar is zonder eerst een vulling aan te zetten.
  textboxFillColor: '#FFFFFF',
  textboxFillNone: false,
  textboxStrokeColor: '#FF0000',
  textboxBorderWidth: 1,
  textboxBorderStyle: 'solid',
  textboxOpacity: 100,
  textboxFontSize: 8,

  // Callout defaults
  calloutFillColor: '#FFFBEB',
  calloutFillNone: false,
  calloutStrokeColor: '#FF0000',
  calloutBorderWidth: 1,
  calloutBorderStyle: 'solid',
  calloutOpacity: 100,
  calloutFontSize: 14,

  // Rectangle defaults
  rectFillColor: '#FFFBEB',
  rectFillNone: true,
  rectStrokeColor: '#FF0000',
  rectBorderWidth: 1,
  rectBorderStyle: 'solid',
  rectOpacity: 100,

  // Circle/Ellipse defaults
  circleFillColor: '#FFFBEB',
  circleFillNone: true,
  circleStrokeColor: '#FF0000',
  circleBorderWidth: 1,
  circleBorderStyle: 'solid',
  circleOpacity: 100,

  // Arrow defaults
  arrowFillColor: '#FF0000',
  arrowFillNone: true,
  arrowStrokeColor: '#FF0000',
  arrowLineWidth: 2,
  arrowBorderStyle: 'solid',
  arrowStartHead: 'none',
  arrowEndHead: 'open',
  arrowHeadSize: 10,
  arrowOpacity: 100,

  // Draw/Freehand defaults
  drawStrokeColor: '#FF0000',
  drawLineWidth: 2,
  drawOpacity: 100,

  // Line defaults
  lineStrokeColor: '#FF0000',
  lineLineWidth: 2,
  lineBorderStyle: 'solid',
  lineOpacity: 100,

  // Highlight defaults
  highlightColor: '#FFFF00',

  // Polygon defaults
  polygonFillColor: '#FFFBEB',
  polygonFillNone: true,
  polygonStrokeColor: '#FF0000',
  polygonLineWidth: 2,
  polygonBorderStyle: 'solid',
  polygonOpacity: 100,

  // Cloud defaults
  cloudFillColor: '#FFFBEB',
  cloudFillNone: true,
  cloudStrokeColor: '#FF0000',
  cloudLineWidth: 2,
  cloudBorderStyle: 'solid',
  cloudOpacity: 100,

  // Cloud Polyline defaults
  cloudPolylineStrokeColor: '#FF0000',
  cloudPolylineLineWidth: 2,
  cloudPolylineOpacity: 100,

  // Comment/Note defaults
  commentColor: '#FFFF00',
  commentIcon: 'comment',

  // Polyline defaults
  polylineStrokeColor: '#FF0000',
  polylineLineWidth: 2,
  polylineBorderStyle: 'solid',
  polylineOpacity: 100,

  // Redaction defaults
  redactionOverlayColor: '#000000',

  // Measurement global
  measureRounding: 'none', // 'none', '1', '5', '10'
  measureDisplayUnit: 'auto', // 'auto' (the scale's unit), 'ft-in', 'in', 'ft', 'mm', 'cm', 'm'
  measureDualUnits: false, // also show the other system: 9'-6" (2896 mm)
  measureCtrlSnap: 10,

  // Measure Distance defaults
  measureDistStrokeColor: '#FF0000',
  measureDistLineWidth: 2,
  measureDistBorderStyle: 'solid',
  measureDistOpacity: 100,
  measureDistStartHead: 'openCircle',
  measureDistEndHead: 'openCircle',
  measureDistHeadSize: 12,
  measureDistDimScale: 1,
  measureDistDimUnit: 'mm',
  measureDistDimDisplayUnit: 'auto',
  measureDistDimPrecision: 0,

  // Measure Area defaults
  measureAreaStrokeColor: '#0000FF',
  measureAreaFillColor: '#0000FF',
  measureAreaFillNone: true,
  measureAreaLineWidth: 2,
  measureAreaBorderStyle: 'solid',
  measureAreaOpacity: 100,
  measureAreaDimScale: 1,
  measureAreaDimUnit: 'mm',
  measureAreaDimDisplayUnit: 'auto',
  measureAreaDimPrecision: 2,

  // Filled Area defaults (user-drawn contour with arcs + holes, solid + hatch fill)
  filledAreaStrokeColor: '#000000',
  filledAreaFillColor: '#cccccc',
  filledAreaFillNone: false,
  filledAreaLineWidth: 1,
  filledAreaBorderStyle: 'solid',
  filledAreaOpacity: 100,
  filledAreaHatchPattern: 'none',
  filledAreaHatchColor: '#000000',
  filledAreaHatchScale: 100,
  filledAreaHatchAngle: 0,

  // Measure Perimeter defaults
  measurePerimStrokeColor: '#0000FF',
  measurePerimLineWidth: 2,
  measurePerimBorderStyle: 'solid',
  measurePerimOpacity: 100,
  measurePerimStartHead: 'none',
  measurePerimEndHead: 'none',
  measurePerimHeadSize: 12,
  measurePerimDimScale: 1,
  measurePerimDimUnit: 'mm',
  measurePerimDimDisplayUnit: 'auto',
  measurePerimDimPrecision: 2,

  // Behavior
  autoSelectAfterCreate: true,
  confirmBeforeDelete: true,
  wheelZoomWithoutCtrl: false,
  // Single-page view: does the mouse wheel turn the page at the page edge?
  // 'never' keeps the wheel on the current page; pages change through the
  // Previous / Next buttons, the page field, PageUp / PageDown, thumbnails
  // and links (js/pdf/wheel-page-turn.js). 'edge' turns at the edge.
  wheelChangesPage: 'never',
  // Pen and touch (js/input/pointer-policy.js): the pen draws; a finger
  // draws with a drawing tool or pans, as fingerDraw says: 'auto' (on a
  // tablet until the first pen is seen, then pans; penSeen remembers it),
  // 'always' or 'never'. Two fingers pan and zoom in every mode; two- and
  // three-finger taps undo and redo unless touchUndoGestures is off.
  fingerDraw: 'auto',
  penSeen: false,
  touchUndoGestures: true,
  // Tablet layout (js/core/tablet-layout.js): the writing hand puts the
  // tool strip on its side; glove mode makes every control at least 80 dp
  // (13 mm) and the tool strip 96 dp (15 mm).
  tabletHand: 'right',
  gloveMode: false,
  setFolderSaveHintShown: false,
  showLinks: false,
  // Tablet: the interface text size in per cent (100, 115, 130, 150), or 0
  // to follow the system font size (js/ui/text-scale.js). The drawing zooms
  // on its own and is never scaled by it.
  tabletTextScale: 0,
  // Tablet: keep the screen on while a drawing is open and was touched in
  // the last keepScreenAwakeMinutes minutes (0: no limit; js/mobile/keep-awake.js).
  keepScreenAwake: true,
  keepScreenAwakeMinutes: 10,
  // Photos keep the place they were taken (EXIF GPS) only when this is on.
  captureKeepLocation: false,

  // Startup
  restoreLastSession: false,
  dontAskDefaultPdf: false,
  // A signed release looks for a newer version once, 8 s after start
  // (ui/chrome/update-check-policy.js). On by default; Help ▸ Check for
  // Updates works either way.
  checkForUpdatesOnStart: true,

  // Screenshot annotate: intercept the system PrtScn key as a global hotkey
  // (opt-in; off by default because a global hotkey is intrusive).
  interceptPrintScreen: false,

  // AI-koppeling (MCP): standaard aan, zodat een AI-assistent meteen kan
  // koppelen. De koppeling luistert alleen op deze computer (127.0.0.1) en is
  // uit te zetten in Instellingen → Algemeen. Wie de koppeling eerder uitzette,
  // houdt die keuze (opgeslagen waarden winnen van de standaard).
  ...MCP_STANDAARD,

  // Display
  showHandles: true,
  handleSize: 8,

  // View
  thinLines: false,
  showScrollbars: false,
  // Zware raster-pagina's (grote content-stream, bv. CAD-tekeningen met
  // miljoenen segmenten) progressief tegel-voor-tegel invullen via de
  // multi-proces worker-pool: parallelle eerste render (sneller), geen
  // zwart scherm, hoofdthread blijft vrij. Uitzetbaar in Voorkeuren.
  progressiveRender: true,
  // Ingelezen markeringen (the external editor) tonen met hun eigen uiterlijk (/AP) tot
  // ze bewerkt worden (pdf/ap-render-state.js).
  originalMarkupAppearance: true,
  // Webversie: pagina's rasteren met PDFium (WebAssembly) i.p.v. PDF.js, zodat
  // ze eruitzien als in de bureaubladversie (pdf/pdfium-web/).
  pdfiumWebRender: true,
  // Save appends only the changed objects to the file (pdf/saver/incremental.js)
  // instead of rewriting it; anything it cannot prove safe still rewrites.
  // On by default: a save of a 590 MB set writes kilobytes instead of the
  // whole file. Profiles saved before get it turned on once
  // (core/preferences.js, incrementalSaveTurnedOn).
  incrementalSave: true,

  // Panels
  propertiesPanelVisible: true,
  toolPaletteVisible: true,
  toolPaletteMode: 'docked-left',
  toolPaletteFloatX: 200,
  toolPaletteFloatY: 150,

  paletteLeftOrder: [],
  paletteRightOrder: [],

  // Symbol palette
  symbolPaletteVisible: true,
  symbolPaletteMode: 'docked-left',
  symbolPaletteFloatX: 300,
  symbolPaletteFloatY: 150,
  customSymbolGroups: [],
  disabledSymbolGroups: [],
  parametricSymbolDefaults: {},

  // NL IFC-tekenlaag: tekeningtypen worden lazy geseed door
  // annotations/drafting-rules.js (migratieketen in js/drafting/tekeningtype.js).
  tekeningtypen: null,
  // User-edited symbol type geometry overrides, keyed by a hash of the
  // original symbol SVG. Each entry: { svg, name }. Applied whenever a stamp
  // of that type is placed or re-rendered.
  symbolTypeOverrides: {},

  // Schedule
  scheduleTemplates: [],

  // Feedback

  // Language
  language: 'en',

  // Print dialog — settings of the last print action (null = dialog defaults)
  printSettings: null,

  // CAD export/import (#400) — last used settings (null = dialog defaults)
  cadExportSettings: null,
  cadImportSettings: null,
  cadImportPresets: null,
  // The company's own code tables (solid/stores/codeTablesStore.js); null: none loaded.
  codeTables: null,
  // The files of the other sets of tables an add-on uses, by set.
  tableSets: null,
  // Code tables an add-on supplies for the company, used before the person's own; null: none.
  suppliedCodeTables: null
};
