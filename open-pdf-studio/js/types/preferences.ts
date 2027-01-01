export interface Preferences {
  // Theme
  theme: string;

  // Weergavemodus waarmee een document opent: 'continuous' (doorlopend,
  // de standaard voor nieuwe installaties) of 'single' (één pagina).
  defaultViewMode: 'continuous' | 'single';

  // General
  authorName: string;

  // Snapping
  angleSnapDegrees: number;
  enableAngleSnap: boolean;

  // Grid snapping
  gridSize: number;
  enableGridSnap: boolean;
  showGrid: boolean;

  // Polar tracking
  polarTrackingEnabled: boolean;
  polarIncrement: number;
  polarTolerance: number;

  // Object snapping
  enableObjectSnap: boolean;
  snapToEndpoints: boolean;
  snapToMidpoints: boolean;
  snapToCenters: boolean;
  snapToEdges: boolean;
  snapToIntersections: boolean;
  snapToPerpendicular: boolean;
  snapToQuadrant: boolean;
  snapToTangent: boolean;
  snapToNearest: boolean;
  showSnapTypeLabel: boolean;
  showBoxSizeOverlay: boolean;
  objectSnapRadius: number;
  snapToPdfContent: boolean;
  snapToMarkup: boolean;
  enableImageAlignSnap: boolean;
  keepToolActive: boolean;
  lineContinue: boolean;
  workspaceProfile: 'review' | 'markup' | 'takeoff';
  workspacePanelSizes: Partial<Record<'review' | 'markup' | 'takeoff', Partial<Record<'left' | 'properties' | 'markups', number>>>>;
  /** WorkspaceLayout (js/solid/stores/workspaceLayout.js); null until first saved. */
  workspaceLayout: Record<string, unknown> | null;
  /** Quick Access command ids (WorkflowBar.jsx); null = the default set. */
  quickAccess: string[] | null;
  /** The workflow tab shown in the workflow toolbar; null = the profile's. */
  activeWorkflow: string | null;
  workflowBarCollapsed: boolean;

  // Appearance
  defaultAnnotationColor: string;
  defaultLineWidth: number;
  defaultFontSize: number;
  highlightOpacity: number;

  // TextBox defaults
  textboxFillColor: string;
  textboxFillNone: boolean;
  textboxStrokeColor: string;
  textboxBorderWidth: number;
  textboxBorderStyle: string;
  textboxOpacity: number;
  textboxFontSize: number;

  // Callout defaults
  calloutFillColor: string;
  calloutFillNone: boolean;
  calloutStrokeColor: string;
  calloutBorderWidth: number;
  calloutBorderStyle: string;
  calloutOpacity: number;
  calloutFontSize: number;

  // Rectangle defaults
  rectFillColor: string;
  rectFillNone: boolean;
  rectStrokeColor: string;
  rectBorderWidth: number;
  rectBorderStyle: string;
  rectOpacity: number;

  // Circle/Ellipse defaults
  circleFillColor: string;
  circleFillNone: boolean;
  circleStrokeColor: string;
  circleBorderWidth: number;
  circleBorderStyle: string;
  circleOpacity: number;

  // Arrow defaults
  arrowFillColor: string;
  arrowFillNone: boolean;
  arrowStrokeColor: string;
  arrowLineWidth: number;
  arrowBorderStyle: string;
  arrowStartHead: string;
  arrowEndHead: string;
  arrowHeadSize: number;
  arrowOpacity: number;

  // Draw/Freehand defaults
  drawStrokeColor: string;
  drawLineWidth: number;
  drawOpacity: number;

  // Line defaults
  lineStrokeColor: string;
  lineLineWidth: number;
  lineBorderStyle: string;
  lineOpacity: number;

  // Highlight defaults
  highlightColor: string;

  // Polygon defaults
  polygonFillColor: string;
  polygonFillNone: boolean;
  polygonStrokeColor: string;
  polygonLineWidth: number;
  polygonBorderStyle: string;
  polygonOpacity: number;

  // Cloud defaults
  cloudFillColor: string;
  cloudFillNone: boolean;
  cloudStrokeColor: string;
  cloudLineWidth: number;
  cloudBorderStyle: string;
  cloudOpacity: number;

  // Cloud Polyline defaults
  cloudPolylineStrokeColor: string;
  cloudPolylineLineWidth: number;
  cloudPolylineOpacity: number;

  // Comment/Note defaults
  commentColor: string;
  commentIcon: string;

  // Polyline defaults
  polylineStrokeColor: string;
  polylineLineWidth: number;
  polylineBorderStyle: string;
  polylineOpacity: number;

  // Filled Area defaults
  filledAreaStrokeColor: string;
  filledAreaFillColor: string;
  filledAreaFillNone: boolean;
  filledAreaLineWidth: number;
  filledAreaBorderStyle: string;
  filledAreaOpacity: number;
  filledAreaHatchPattern: string;
  filledAreaHatchColor: string;
  filledAreaHatchScale: number;
  filledAreaHatchAngle: number;

  // Symbol customisation
  symbolTypeOverrides: Record<string, { svg: string; name: string }>;

  // Redaction defaults
  redactionOverlayColor: string;

  // Measurement global
  measureRounding: string;
  /** Show measurements in this unit: auto (the scale unit), ft-in, in, ft, mm, cm or m. */
  measureDisplayUnit: string;
  /** Also show the other system beside each measurement. */
  measureDualUnits: boolean;
  measureCtrlSnap: number;

  // Measure Distance defaults
  measureDistStrokeColor: string;
  measureDistLineWidth: number;
  measureDistBorderStyle: string;
  measureDistOpacity: number;
  measureDistStartHead: string;
  measureDistEndHead: string;
  measureDistHeadSize: number;
  measureDistDimScale: number;
  measureDistDimUnit: string;
  measureDistDimDisplayUnit: string;
  measureDistDimPrecision: number;

  // Measure Area defaults
  measureAreaStrokeColor: string;
  measureAreaFillColor: string;
  measureAreaFillNone: boolean;
  measureAreaLineWidth: number;
  measureAreaBorderStyle: string;
  measureAreaOpacity: number;
  measureAreaDimScale: number;
  measureAreaDimUnit: string;
  measureAreaDimDisplayUnit: string;
  measureAreaDimPrecision: number;

  // Measure Perimeter defaults
  measurePerimStrokeColor: string;
  measurePerimLineWidth: number;
  measurePerimBorderStyle: string;
  measurePerimOpacity: number;
  measurePerimStartHead: string;
  measurePerimEndHead: string;
  measurePerimHeadSize: number;
  measurePerimDimScale: number;
  measurePerimDimUnit: string;
  measurePerimDimDisplayUnit: string;
  measurePerimDimPrecision: number;

  // Behavior
  autoSelectAfterCreate: boolean;
  confirmBeforeDelete: boolean;
  wheelZoomWithoutCtrl: boolean;
  wheelChangesPage: 'never' | 'edge';
  fingerDraw: 'auto' | 'always' | 'never';
  penSeen: boolean;
  touchUndoGestures: boolean;
  tabletHand: 'right' | 'left';
  gloveMode: boolean;
  /** Tablet: the hint about saving from a set folder was shown (mobile/set-folder-hint.js). */
  setFolderSaveHintShown: boolean;
  /** Tablet: the links of the sheet on screen are outlined (View > Show Links, pdf/link-tap.js). */
  showLinks: boolean;
  /** Tablet interface text size in per cent (100, 115, 130, 150); 0 follows the system font size. */
  tabletTextScale: number;
  /** Tablet: keep the screen on while a drawing is open (js/mobile/keep-awake.js). */
  keepScreenAwake: boolean;
  /** Minutes without a touch before the screen may sleep; 0 = no limit. */
  keepScreenAwakeMinutes: number;
  /** Photos keep their EXIF GPS location (off: it is removed when the photo is added). */
  captureKeepLocation: boolean;

  // Startup
  restoreLastSession: boolean;
  dontAskDefaultPdf: boolean;
  checkForUpdatesOnStart: boolean;

  // Zoeken: doorzoek de PDF-tekst en/of de tekst in annotaties
  searchInText: boolean;
  searchInAnnotations: boolean;
  /** Size of the find bar's result list in CSS px; 0 = the standard size. */
  searchListWidth: number;
  searchListHeight: number;

  // Screenshot annotate: intercept the system PrtScn key as a global hotkey
  interceptPrintScreen: boolean;

  // AI-koppeling: lokale MCP-server voor AI-assistenten (Claude Desktop e.d.)
  mcpEnabled: boolean;
  mcpPort: number;
  /** Saved since the AI link became off by default (core/mcp-standaard.js). */
  mcpOffByDefault: boolean;

  // Display
  showHandles: boolean;
  handleSize: number;

  // View
  thinLines: boolean;
  showScrollbars: boolean;
  progressiveRender: boolean;
  originalMarkupAppearance: boolean;
  pdfiumWebRender: boolean;
  incrementalSave: boolean;

  // Panels
  propertiesPanelVisible: boolean;
  toolPaletteVisible: boolean;
  toolPaletteMode: string;
  toolPaletteFloatX: number;
  toolPaletteFloatY: number;

  paletteLeftOrder: string[];
  paletteRightOrder: string[];

  // Symbol palette
  symbolPaletteVisible: boolean;
  symbolPaletteMode: string;
  symbolPaletteFloatX: number;
  symbolPaletteFloatY: number;
  customSymbolGroups: Array<{ id: string; name: string; symbols: Array<{ id: string; name: string; svg: string }> }>;
  disabledSymbolGroups: string[];
  parametricSymbolDefaults: Record<string, Record<string, string | number | boolean>>;

  // NL IFC-tekenlaag: tekeningtypen (geversioneerde regelsets, zie
  // js/drafting/tekeningtype.js). null = nog niet geseed (lazy default).
  tekeningtypen: {
    version: number;
    defaultId: string;
    regelsets: Array<{
      id: string;
      name: string;
      textHeightsMm: Record<string, number>;
      lineWidthsMm: Record<string, Record<string, number>>;
      hatchByCategory?: Record<string, unknown>;
    }>;
  } | null;

  // Schedule
  scheduleTemplates: Array<{ name: string; groupBy: string; filterType: string; filterPage: number; created: number }>;

  // Feedback

  // Language
  language: string;

  // Print dialog — settings of the last print action (null = dialog defaults)
  printSettings: PrintSettings | null;

  // CAD export/import (#400) — last used settings (null = dialog defaults);
  // validated on read by cad-export-instellingen.js / cad-import-instellingen.js
  cadExportSettings: Record<string, unknown> | null;
  cadImportSettings: Record<string, unknown> | null;
  cadImportPresets: Array<{ name: string; settings: Record<string, unknown> }> | null;
  codeTables: { pack: Record<string, unknown>; loadedAt: string; confirmedAt: string; by?: string } | null;
  tableSets: Record<string, { pack: Record<string, unknown>; loadedAt: string; confirmedAt: string; by?: string }> | null;
  /** Tables an add-on supplies for the company, with whose they are and their version. */
  suppliedCodeTables: { holder: string; id: string; loadedAt: string; pack: unknown } | null;
  // User stamps from the stamp editor (annotations/user-stamps.js)
  userStamps?: Array<Record<string, unknown>>;
}

export interface PrintSettings {
  printer: string;
  copies: number;
  collate: boolean;
  range: 'all' | 'current' | 'custom';
  customPages: string;
  subset: 'all' | 'odd' | 'even';
  reverseOrder: boolean;
  scaling: 'fit' | 'actual' | 'shrink' | 'custom-scale';
  zoom: number;
  autoRotate: boolean;
  autoCenter: boolean;
  content: 'doc-and-markups' | 'doc-only';
  asImage: boolean;
}
