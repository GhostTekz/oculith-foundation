import { DEFAULT_PREFERENCES } from './constants.js';
import { state } from './state.js';
import { setColorPickerValue, setLineWidthValue, setCurrentTheme, openDialog } from '../bridge.js';
import { updateStatusMessage } from '../ui/chrome/status-bar.js';
import { changeLanguage } from '../i18n/useTranslation.js';
import { isTauri, getUsername, savePreferencesFile, loadPreferencesFile } from './platform.js';
import { preferencesMirrorJson } from './preferences-mirror.js';
import { voegSamenMetStandaarden } from './preferences-merge.js';
import { migrateAiLinkDefault } from './mcp-standaard.js';
import { randkleurVoorVoorkeur, randkleurenUitVoorkeur } from '../annotations/fill-utils.js';
import { zetRanddikte } from '../annotations/rendering/textbox-layout.js';
import { refreshDefaultAuthor } from './default-author.js';
import { enforceManaged } from './managed-config.js';
import { applyTabletTextDefault, migrateOldTextboxSize } from './tablet-text-default.js';
import { isTabletLayout } from './tablet-layout.js';
import { markFreshPreferences } from './first-run.js';

// Load preferences from Rust file storage, with localStorage migration fallback
export async function loadPreferences() {
  try {
    // Try Rust-backed file storage first (survives WebView2 data clears)
    let loaded = isTauri() ? await loadPreferencesFile() : null;

    if (!loaded) {
      // Fallback: migrate from localStorage (first launch after update, or non-Tauri)
      const saved = localStorage.getItem('pdfEditorPreferences');
      if (saved) {
        loaded = JSON.parse(saved);
      }
    }

    // Nothing stored: a first start (workspaceLayout.js gives it the edition's default profile).
    markFreshPreferences(!loaded);
    if (loaded) {
      // Migrate renamed themes
      if (loaded.theme === 'deep-forge') loaded.theme = 'warm-ember';
      if (['dark', 'blue', 'amber-navy'].includes(loaded.theme)) loaded.theme = 'default';
      if (loaded.language === 'auto') loaded.language = 'en';
      // Standards migration: dimension ticks are open circles, not closed
      // arrows — rewrite stale saved defaults once.
      if (loaded.measureDistStartHead === 'closed') loaded.measureDistStartHead = 'openCircle';
      if (loaded.measureDistEndHead === 'closed') loaded.measureDistEndHead = 'openCircle';
      // Angle snap: old default 30° → 45° (Shift snapt dan ook diagonaal).
      // Only the stale default is rewritten; a custom value stays.
      if (loaded.angleSnapDegrees === 30) loaded.angleSnapDegrees = 45;
      // Draw with finger (a check box) became the three-way fingerDraw:
      // on -> Always, off -> Auto.
      if ('drawWithFinger' in loaded) {
        if (loaded.fingerDraw === undefined) loaded.fingerDraw = loaded.drawWithFinger === true ? 'always' : 'auto';
        delete loaded.drawWithFinger;
      }
      // Tekstvak: oude default was géén vulling (crèmekleur ongebruikt) —
      // nieuwe default is wit. Alleen de onaangeroerde oude default-combinatie
      // wordt herschreven; wie zelf een kleur of vulling koos, behoudt die.
      if (loaded.textboxFillNone === true && loaded.textboxFillColor === '#FFFBEB') {
        loaded.textboxFillNone = false;
        loaded.textboxFillColor = '#FFFFFF';
      }
      // Tekstvak: oude standaard-tekstgrootte 14 → 8 (alleen de onaangeroerde
      // oude default; een zelfgekozen grootte blijft staan). Not on a tablet
      // that has had its own start size: there 14 is the default or the
      // user's choice (tablet-text-default.js).
      migrateOldTextboxSize(loaded, isTabletLayout());
      // Enkelpagina is de standaard-weergavemodus. 'continuous' was korte
      // tijd de default voor nieuwe installaties; omdat deze voorkeur nergens
      // in de UI instelbaar is, is een opgeslagen 'continuous' altijd die
      // oude default en geen gebruikerskeuze — terugzetten.
      if (loaded.defaultViewMode === undefined || loaded.defaultViewMode === 'continuous') {
        loaded.defaultViewMode = 'single';
      }
      // Incremental save is on by default now. Preferences are stored whole,
      // so every profile saved before holds the old default `false`: turn it
      // on once. The marker stays, so a user who turns it off afterwards
      // keeps it off.
      if (loaded.incrementalSaveTurnedOn !== true) {
        loaded.incrementalSave = true;
        loaded.incrementalSaveTurnedOn = true;
      }
      // The AI link is off by default now; a stored "on" from the time it
      // was the default is turned off once (core/mcp-standaard.js).
      migrateAiLinkDefault(loaded);
      // Merge with defaults to ensure all keys exist
      state.preferences = voegSamenMetStandaarden(DEFAULT_PREFERENCES, loaded);
    }

    // A tablet starts new text at a size that reads beside the drawing's own
    // notes, once per install and only while the size is still the desktop
    // default (tablet-text-default.js). Never on the desktop.
    applyTabletTextDefault(state.preferences, isTabletLayout());

    // Persist to both storages so they stay in sync — bestand eerst,
    // spiegel apart en (in Tauri) alleen het thema (#353, zie savePreferences).
    if (isTauri()) {
      savePreferencesFile(state.preferences).catch(e =>
        console.error('Failed to save preferences file:', e)
      );
    }
    try {
      localStorage.setItem('pdfEditorPreferences', preferencesMirrorJson(state.preferences, isTauri()));
    } catch (e) {
      console.warn('Voorkeuren-spiegel niet bijgewerkt (localStorage):', e);
    }
  } catch (e) {
    console.error('Failed to load preferences:', e);
    state.preferences = { ...DEFAULT_PREFERENCES };
  }

  // If authorName is empty (first launch or reset), resolve to the OS user name
  if (!state.preferences.authorName) {
    try {
      const username = isTauri() ? await getUsername() : 'User';
      state.preferences.authorName = username;
    } catch (e) {
      state.preferences.authorName = 'User';
    }
  }

  await applyPreferences();
}

// Save preferences to Rust file storage + localStorage mirror.
// VOLGORDE EN ISOLATIE (#353): het bestand is de echte opslag en gaat
// eerst; de localStorage-spiegel staat in een eigen try. De spiegel ging
// eerder vóór het bestand in dezelfde try — bij een QuotaExceededError
// (spiegel ~5 MB door gedownloade symboolcollecties) werden bestand én
// applyPreferences dan stil overgeslagen en gingen instellingen bij een
// herstart verloren. In Tauri spiegelen we bovendien alleen nog het thema
// (het enige dat het pre-boot-themascript leest) zodat het quotum niet
// eens in beeld komt.
export function savePreferences() {
  // A company tablet preset wins over the dialog (core/managed-config.js).
  enforceManaged(state.preferences);
  if (isTauri()) {
    savePreferencesFile(state.preferences).catch(e =>
      console.error('Failed to save preferences file:', e)
    );
  }
  applyPreferences();
  try {
    localStorage.setItem('pdfEditorPreferences', preferencesMirrorJson(state.preferences, isTauri()));
  } catch (e) {
    // Alleen de pre-boot-themaflits staat op het spel — niet de instellingen.
    console.warn('Voorkeuren-spiegel niet bijgewerkt (localStorage):', e);
  }
}

// Cached system theme from Tauri API (updated by onThemeChanged listener)
let cachedSystemTheme = null;

// Detect OS theme using Tauri Window API (reliable), with matchMedia fallback
function getSystemTheme() {
  if (cachedSystemTheme) return cachedSystemTheme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

// Resolve the effective theme (handles "system" by detecting OS preference)
function resolveTheme(themeName) {
  if (['dark', 'blue', 'amber-navy'].includes(themeName)) return 'default';
  if (themeName === 'system') {
    // Follow the OS with the two Oculith palettes, as the Oculith desktop app
    // theme.ts does: Oculith dark ('default') or Oculith light.
    return getSystemTheme() === 'light' ? 'light' : 'default';
  }
  return themeName;
}

// Apply theme to the document
export function applyTheme(themeName) {
  const effectiveTheme = resolveTheme(themeName);
  document.documentElement.setAttribute('data-theme', effectiveTheme);
  setCurrentTheme(themeName);
}

// Initialize theme change listener using Tauri API (more reliable than matchMedia)
async function initThemeListener() {
  if (isTauri() && window.__TAURI__?.window) {
    try {
      const appWindow = window.__TAURI__.window.getCurrentWindow();
      cachedSystemTheme = await appWindow.theme();
      appWindow.onThemeChanged(({ payload: theme }) => {
        cachedSystemTheme = theme;
        if (state.preferences.theme === 'system') {
          applyTheme('system');
        }
      });
    } catch (e) {
      console.warn('Tauri theme API unavailable, using matchMedia fallback');
    }
  }

  // Fallback listener for non-Tauri or if Tauri API fails
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (!cachedSystemTheme && state.preferences.theme === 'system') {
      applyTheme('system');
    }
  });
}

initThemeListener();

// Apply preferences to the application
export function applyPreferences() {
  // Apply theme
  if (state.preferences.theme) {
    applyTheme(state.preferences.theme);
  }

  // Show the local preference immediately; the optional provider may read
  // local state asynchronously. Existing annotations keep their own authors.
  state.defaultAuthor = state.preferences.authorName || 'User';

  // Update color picker default
  setColorPickerValue(state.preferences.defaultAnnotationColor);

  // Update line width default
  setLineWidthValue(state.preferences.defaultLineWidth);

  // Apply language
  changeLanguage(state.preferences.language || 'auto');

  // Apply the opt-in PrtScn global hotkey for screenshot-annotate mode
  // (lazy import to avoid a static import cycle with the loader/tools layer).
  import('../tools/screenshot-annotate.js')
    .then((m) => m.applyPrintScreenHotkeyPref())
    .catch(() => {});
  return refreshDefaultAuthor();
}

// Show preferences dialog (bridges to Solid.js dialog)
export function showPreferencesDialog(tabName = 'general') {
  openDialog('preferences', { tab: tabName });
}

// Map annotation type to preference key prefix and property mappings
export function getStyleMapping(type) {
  const hasHatch = ['box', 'circle', 'polygon', 'cloud'].includes(type);
  switch (type) {
    case 'draw':
      return { prefix: 'draw', stroke: 'StrokeColor', width: 'LineWidth', opacity: 'Opacity' };
    case 'highlight':
      return { prefix: 'highlight', color: 'Color', opacity: 'Opacity' };
    case 'line':
      return { prefix: 'line', stroke: 'StrokeColor', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity' };
    case 'arrow':
      return { prefix: 'arrow', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', startHead: 'StartHead', endHead: 'EndHead', headSize: 'HeadSize' };
    case 'box':
      return { prefix: 'rect', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'BorderWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', hatch: hasHatch };
    case 'circle':
      return { prefix: 'circle', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'BorderWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', hatch: hasHatch };
    case 'textbox':
      return { prefix: 'textbox', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'BorderWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', fontSize: 'FontSize' };
    case 'callout':
      return { prefix: 'callout', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'BorderWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', fontSize: 'FontSize' };
    case 'polygon':
      return { prefix: 'polygon', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', hatch: hasHatch };
    case 'cloud':
      return { prefix: 'cloud', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', hatch: hasHatch };
    case 'comment':
      return { prefix: 'comment', color: 'Color', icon: 'Icon' };
    case 'polyline':
      return { prefix: 'polyline', stroke: 'StrokeColor', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity' };
    case 'filledArea':
      // Keys match what filled-area-tool.js reads at draw time
      // (filledAreaStrokeColor, filledAreaHatchPattern, …).
      return { prefix: 'filledArea', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', hatch: true };
    case 'redaction':
      return { prefix: 'redaction', overlayColor: 'OverlayColor' };
    case 'measureDistance':
      return { prefix: 'measureDist', stroke: 'StrokeColor', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', startHead: 'StartHead', endHead: 'EndHead', headSize: 'HeadSize', fontSize: 'FontSize', dimension: true };
    case 'measureArea':
      return { prefix: 'measureArea', stroke: 'StrokeColor', fill: 'FillColor', fillNone: 'FillNone', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', fontSize: 'FontSize', dimension: true };
    case 'measurePerimeter':
      return { prefix: 'measurePerim', stroke: 'StrokeColor', width: 'LineWidth', borderStyle: 'BorderStyle', opacity: 'Opacity', startHead: 'StartHead', endHead: 'EndHead', headSize: 'HeadSize', fontSize: 'FontSize', dimension: true };
    default:
      return null;
  }
}

// Set the current annotation's style as default for its type
export function setAsDefaultStyle(annotation) {
  if (!annotation) return;
  const prefs = state.preferences;
  const m = getStyleMapping(annotation.type);
  if (!m) return;

  const p = m.prefix;

  // "Geen rand" blijft alleen staan voor soorten waarvan de omtrek weg kan;
  // voor de rest zou de voorkeur op 'none' een onzichtbare lijn geven (#433).
  if (m.stroke) prefs[p + m.stroke] = randkleurVoorVoorkeur(annotation) || prefs[p + m.stroke];
  if (m.color) prefs[p + m.color] = annotation.color || annotation.fillColor || prefs[p + m.color];
  if (m.fill) {
    prefs[p + m.fill] = annotation.fillColor || prefs[p + m.fill];
    if (m.fillNone) prefs[p + m.fillNone] = !annotation.fillColor || annotation.fillColor === 'transparent' || annotation.fillColor === 'none' || annotation.fillColor === null;
  }
  if (m.width) prefs[p + m.width] = annotation.lineWidth ?? prefs[p + m.width];
  if (m.borderStyle && annotation.borderStyle) prefs[p + m.borderStyle] = annotation.borderStyle;
  if (m.opacity && annotation.opacity !== undefined) prefs[p + m.opacity] = Math.round(annotation.opacity * 100);
  if (m.startHead && annotation.startHead) prefs[p + m.startHead] = annotation.startHead;
  if (m.endHead && annotation.endHead) prefs[p + m.endHead] = annotation.endHead;
  if (m.headSize && annotation.headSize) prefs[p + m.headSize] = annotation.headSize;
  if (m.fontSize && annotation.fontSize) prefs[p + m.fontSize] = annotation.fontSize;
  if (m.icon && annotation.icon) prefs[p + m.icon] = annotation.icon;
  if (m.overlayColor) prefs[p + m.overlayColor] = annotation.overlayColor || prefs[p + m.overlayColor];

  // Hatch properties
  if (m.hatch) {
    if (annotation.hatchPattern) prefs[p + 'HatchPattern'] = annotation.hatchPattern;
    if (annotation.hatchColor) prefs[p + 'HatchColor'] = annotation.hatchColor;
    if (annotation.hatchScale != null) prefs[p + 'HatchScale'] = annotation.hatchScale;
  }

  // Generic style-type preset id (see annotations/style-types.js) — '' = custom.
  prefs[p + 'StyleType'] = annotation.styleType || '';

  // Dimension measurement properties (use 'Dim' prefix to avoid clash with global measureScale object)
  if (m.dimension) {
    if (annotation.measureScale != null) prefs[p + 'DimScale'] = annotation.measureScale;
    if (annotation.measureUnit) prefs[p + 'DimUnit'] = annotation.measureUnit;
    prefs[p + 'DimDisplayUnit'] = annotation.measureDisplayUnit || 'auto';
    if (annotation.measurePrecision != null) prefs[p + 'DimPrecision'] = annotation.measurePrecision;
    // Dimension type preset (1.8/2.5/3.5/5.0 mm) — '' means custom.
    prefs[p + 'DimType'] = annotation.dimType || '';
    prefs[p + 'DimExtension'] = !!annotation.dimExtension;
  }

  savePreferences();
  updateStatusMessage('Style set as default');
}

// Apply saved default style to an annotation
export function applyDefaultStyle(annotation) {
  if (!annotation) return;
  const prefs = state.preferences;
  const m = getStyleMapping(annotation.type);
  if (!m) return;

  const p = m.prefix;

  // Een voorkeur op 'none' geldt alleen voor soorten die zonder rand kunnen;
  // een andere soort krijgt hier een zichtbare kleur (#433).
  if (m.stroke && prefs[p + m.stroke]) {
    annotation.strokeColor = randkleurenUitVoorkeur(prefs, p, annotation.type, annotation.color).strokeColor;
  }
  if (m.color && prefs[p + m.color]) annotation.color = prefs[p + m.color];
  if (m.fill) {
    if (prefs[p + m.fillNone]) {
      annotation.fillColor = null;
    } else if (prefs[p + m.fill]) {
      annotation.fillColor = prefs[p + m.fill];
    }
  }
  if (m.width && prefs[p + m.width] != null) zetRanddikte(annotation, prefs[p + m.width]);
  if (m.borderStyle && prefs[p + m.borderStyle]) annotation.borderStyle = prefs[p + m.borderStyle];
  if (m.opacity && prefs[p + m.opacity] !== undefined) annotation.opacity = prefs[p + m.opacity] / 100;
  if (m.startHead && prefs[p + m.startHead]) annotation.startHead = prefs[p + m.startHead];
  if (m.endHead && prefs[p + m.endHead]) annotation.endHead = prefs[p + m.endHead];
  if (m.headSize && prefs[p + m.headSize]) annotation.headSize = prefs[p + m.headSize];
  if (m.fontSize && prefs[p + m.fontSize]) annotation.fontSize = prefs[p + m.fontSize];
  if (m.icon && prefs[p + m.icon]) annotation.icon = prefs[p + m.icon];
  if (m.overlayColor && prefs[p + m.overlayColor]) annotation.overlayColor = prefs[p + m.overlayColor];

  // Hatch properties
  if (m.hatch) {
    if (prefs[p + 'HatchPattern']) annotation.hatchPattern = prefs[p + 'HatchPattern'];
    if (prefs[p + 'HatchColor']) annotation.hatchColor = prefs[p + 'HatchColor'];
    if (prefs[p + 'HatchScale'] != null) annotation.hatchScale = prefs[p + 'HatchScale'];
  }

  // Generic style-type preset id round-trip.
  if (prefs[p + 'StyleType']) annotation.styleType = prefs[p + 'StyleType'];

  // Dimension measurement properties (use 'Dim' prefix to avoid clash with global measureScale object)
  if (m.dimension) {
    // A style reset on an existing takeoff must never replace its
    // calibration, physical unit or chosen reading with the tool's defaults.
    if (annotation.id === '__tool-defaults__') {
      if (prefs[p + 'DimScale'] != null) annotation.measureScale = prefs[p + 'DimScale'];
      if (prefs[p + 'DimUnit']) annotation.measureUnit = prefs[p + 'DimUnit'];
      const display = prefs[p + 'DimDisplayUnit'];
      if (display && display !== 'auto') annotation.measureDisplayUnit = display;
      else delete annotation.measureDisplayUnit;
    }
    if (prefs[p + 'DimPrecision'] != null) annotation.measurePrecision = prefs[p + 'DimPrecision'];
    if (prefs[p + 'DimType']) annotation.dimType = prefs[p + 'DimType'];
    if (prefs[p + 'DimExtension'] != null) annotation.dimExtension = !!prefs[p + 'DimExtension'];
  }

  annotation.modifiedAt = new Date().toISOString();
}

// Reset preferences to defaults
export async function resetPreferencesToDefaults() {
  // The code tables are a company's data, not a setting: they stay.
  const { codeTables = null, tableSets = null, suppliedCodeTables = null } = state.preferences;
  state.preferences = { ...DEFAULT_PREFERENCES, codeTables, tableSets, suppliedCodeTables };
  applyTabletTextDefault(state.preferences, isTabletLayout());
  // Restore OS username as default author
  try {
    const username = isTauri() ? await getUsername() : 'User';
    state.preferences.authorName = username;
  } catch (e) {
    state.preferences.authorName = 'User';
  }
  savePreferences();
}
