// The interface text size on a tablet (Preferences ▸ Behavior ▸ Text size):
// 100, 115, 130 or 150 %, by default from the system font size. It scales
// the text of the interface (menus, the tool strip, panes, dialogs, lists),
// never the drawing: the drawing zooms on its own, and the text laid over
// it (the PDF text layer, form fields, the text editors on a markup) must
// stay the size of the page under it.
//
// The WebView keeps its own text zoom at 100 % (MainActivity.kt), which
// would scale every text on the page, the drawing's too. Instead the app
// reads the system font scale (window.OcuSystemText.fontScale(), from the
// activity) and writes a stylesheet that multiplies each interface rule's
// font size, plus the type tokens (--ox-fs-*). Same selectors in the same
// order as the originals, so the cascade between them is unchanged.

/** The offered sizes, in per cent. */
export const TEXT_SCALES = Object.freeze([100, 115, 130, 150]);
/** The stored preference for "follow the system font size". */
export const TEXT_SCALE_SYSTEM = 0;

// Text over the drawing that must keep the page's size.
const DRAWING_TEXT = /\.textLayer\b|\.annotationLayer\b|\.pdf-text-editor\b|\.inline-text-editor\b|\.pdf-tab-spacer\b/u;
const TOKENS = Object.freeze(['--ox-fs-2xs', '--ox-fs-xs', '--ox-fs-sm', '--ox-fs-md', '--ox-fs-lg', '--ox-fs-xl',
  '--ox-fs-2xl', '--ox-fs-3xl', '--ox-fs-4xl']);
const STYLE_ID = 'ui-text-scale';

/**
 * The size for a system font scale (Android: 0.85, 1, 1.15, 1.3, 1.5, 1.8,
 * 2): the largest offered size not above it, at least 100 and at most 150.
 * @param {number} fontScale
 */
export function textScaleFromFontScale(fontScale) {
  const pct = Number(fontScale) * 100;
  if (!Number.isFinite(pct)) return 100;
  let best = TEXT_SCALES[0];
  for (const s of TEXT_SCALES) if (s <= pct + 0.5) best = s;
  return best;
}

/** The size in use: the chosen one, else the system's. */
export function effectiveTextScale(pref, fontScale = 1) {
  const n = Number(pref);
  return TEXT_SCALES.includes(n) ? n : textScaleFromFontScale(fontScale);
}

/** The system font scale the activity reports, 1 when it reports none. */
export function systemFontScale(win = typeof window !== 'undefined' ? window : undefined) {
  try {
    const n = Number(win?.OcuSystemText?.fontScale?.());
    return Number.isFinite(n) && n > 0 ? n : 1;
  } catch {
    return 1;
  }
}

/**
 * A font-size value scaled by `factor`, or null when it is not an absolute
 * length this scales (px, rem; em and % follow their parent already).
 * @param {string} value
 * @param {number} factor
 */
export function scaledFontSize(value, factor) {
  const m = String(value ?? '').trim().match(/^(\d*\.?\d+)(px|rem)$/u);
  if (!m) return null;
  return `calc(${m[1]}${m[2]} * ${factor})`;
}

/**
 * The CSS text of the override rules for `rules` (a CSSRuleList-like list):
 * every style rule with an absolute font size gets the same selector with
 * the size times `factor`, inside the same @media/@supports/@layer blocks.
 * Rules for text over the drawing are left out.
 * @param {ArrayLike<any>} rules
 * @param {number} factor
 * @returns {string[]}
 */
export function overrideRules(rules, factor) {
  const out = [];
  for (const rule of Array.from(rules || [])) {
    if (rule?.selectorText != null && rule.style) {
      if (DRAWING_TEXT.test(rule.selectorText)) continue;
      const scaled = scaledFontSize(rule.style.getPropertyValue('font-size'), factor);
      if (!scaled) continue;
      const important = rule.style.getPropertyPriority?.('font-size') === 'important' ? ' !important' : '';
      out.push(`${rule.selectorText} { font-size: ${scaled}${important}; }`);
    } else if (rule?.cssRules) {
      const inner = overrideRules(rule.cssRules, factor);
      if (!inner.length) continue;
      const head = rule.media?.mediaText != null ? `@media ${rule.media.mediaText}`
        : rule.conditionText != null ? `@supports ${rule.conditionText}`
          : rule.name != null ? `@layer ${rule.name}` : null;
      if (head) out.push(`${head} { ${inner.join(' ')} }`);
    }
  }
  return out;
}

/**
 * Apply `percent` to the interface text of `doc` (100 removes it). The
 * root carries --ui-text-scale and data-text-scale for the stylesheet and
 * the acceptance checks.
 * @param {number} percent
 * @param {Document} [doc]
 */
export function applyTextScale(percent, doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc?.documentElement) return;
  const root = doc.documentElement;
  const pct = TEXT_SCALES.includes(Number(percent)) ? Number(percent) : 100;
  const factor = pct / 100;
  doc.getElementById(STYLE_ID)?.remove();
  for (const token of TOKENS) root.style.removeProperty(token);
  root.dataset.textScale = String(pct);
  root.style.setProperty('--ui-text-scale', String(factor));
  if (pct === 100) return;
  // The type tokens, from their own values (inline on the root: above every theme).
  const computed = doc.defaultView?.getComputedStyle?.(root);
  for (const token of TOKENS) {
    const scaled = scaledFontSize(computed?.getPropertyValue(token), factor);
    if (scaled) root.style.setProperty(token, scaled);
  }
  const css = [];
  for (const sheet of Array.from(doc.styleSheets || [])) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; } // another origin's sheet
    css.push(...overrideRules(rules, factor));
  }
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = css.join('\n');
  doc.head.appendChild(style);
}

let watching = null;

/**
 * Apply `percent` now and again whenever a stylesheet is added later (a
 * lazily loaded part of the interface brings its own), until called with
 * another size.
 * @param {number} percent
 */
export function keepTextScale(percent, doc = typeof document !== 'undefined' ? document : undefined) {
  if (!doc?.head) return;
  applyTextScale(percent, doc);
  if (watching) { watching.percent = percent; return; }
  if (typeof MutationObserver !== 'function') return;
  watching = { percent, timer: 0 };
  new MutationObserver((records) => {
    if (watching.percent === 100) return;
    const added = records.some((r) => Array.from(r.addedNodes).some((n) => (n.nodeName === 'STYLE' && n.id !== STYLE_ID) || n.nodeName === 'LINK'));
    if (!added || watching.timer) return;
    watching.timer = setTimeout(() => { watching.timer = 0; applyTextScale(watching.percent, doc); }, 50);
  }).observe(doc.head, { childList: true });
}
