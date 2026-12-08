/**
 * Pure helpers voor PDF-linkbestemmingen.
 *
 * Word-inhoudsopgaven leveren /Link-annotaties met een expliciete /Dest-array
 * (`[pageRef, /XYZ, left, top, zoom]`) of een /A /S /GoTo-actie met dezelfde
 * array. Deze module bevat alleen de rekenkundige/lexicale kant daarvan zodat
 * ze los te testen is: geen app-imports, geen DOM.
 */

/** Schema's die in een destination-array na het naamobject volgen. */
const DEST_ARGS = {
  XYZ: ['left', 'top', 'zoom'],
  Fit: [],
  FitB: [],
  FitH: ['top'],
  FitBH: ['top'],
  FitV: ['left'],
  FitBV: ['left'],
  FitR: ['left', 'bottom', 'right', 'top'],
};

/**
 * Haalt de bestemmingsnaam uit het tweede element van een destination-array.
 * PDF.js levert daar `{ name: 'XYZ' }`; rauwe pdf-lib/pypdf-achtige bronnen
 * kunnen '/XYZ' of 'XYZ' geven.
 * @param {*} entry
 * @returns {string|null}
 */
function readDestName(entry) {
  if (!entry) return null;
  const raw = typeof entry === 'string' ? entry : entry.name;
  if (typeof raw !== 'string' || !raw) return null;
  return raw.startsWith('/') ? raw.slice(1) : raw;
}

/**
 * Ontleedt een expliciete destination-array.
 * Het eerste element (de paginaverwijzing) blijft ongemoeid — dat lost de
 * aanroeper op via `pdfDoc.getPageIndex()`.
 * @param {Array} dest
 * @returns {{type: string, pageRef: *, left: number|null, top: number|null,
 *            bottom: number|null, right: number|null, zoom: number|null}|null}
 */
export function parseDestinationArray(dest) {
  if (!Array.isArray(dest) || dest.length === 0) return null;

  const type = readDestName(dest[1]) || 'Fit';
  const result = {
    type,
    pageRef: dest[0],
    left: null,
    top: null,
    bottom: null,
    right: null,
    zoom: null,
  };

  const schema = DEST_ARGS[type];
  if (!schema) return result; // onbekend type: alleen de pagina telt

  for (let i = 0; i < schema.length; i++) {
    const value = dest[2 + i];
    if (typeof value === 'number' && Number.isFinite(value)) {
      result[schema[i]] = value;
    }
  }
  return result;
}

/**
 * Rekent een bestemming om naar de afstand vanaf de BOVENkant van de pagina,
 * in PDF-punten. PDF-coördinaten hebben hun oorsprong linksonder, de
 * schermweergave linksboven.
 *
 * `null` betekent "geen verticale voorkeur" — de aanroeper toont dan gewoon de
 * bovenkant van de pagina (Fit, FitV, of een /XYZ zonder top-waarde).
 * @param {ReturnType<typeof parseDestinationArray>} destInfo
 * @param {number} pageHeightPt Paginahoogte in punten (MediaBox-hoogte)
 * @returns {number|null}
 */
export function destTopOffsetPt(destInfo, pageHeightPt) {
  if (!destInfo) return null;
  if (!Number.isFinite(pageHeightPt) || pageHeightPt <= 0) return null;

  let top = null;
  switch (destInfo.type) {
    case 'XYZ':
    case 'FitH':
    case 'FitBH':
    case 'FitR':
      top = destInfo.top;
      break;
    case 'Fit':
    case 'FitB':
      return 0;
    default:
      // FitV/FitBV en onbekende types sturen niet verticaal.
      return null;
  }

  if (typeof top !== 'number' || !Number.isFinite(top)) return null;

  const offset = pageHeightPt - top;
  if (offset <= 0) return 0;
  if (offset >= pageHeightPt) return pageHeightPt;
  return offset;
}

/** Schema's die we in de standaardbrowser mogen openen. */
const SAFE_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:', 'ftp:', 'ftps:']);

/**
 * Bewaakt welke URL's uit een PDF naar de buitenwereld mogen. Een PDF is
 * onvertrouwde invoer: `javascript:`, `data:` en `file:` mogen nooit in de
 * WebView of via de shell terechtkomen.
 * @param {*} url
 * @returns {boolean}
 */
export function isSafeLinkUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return SAFE_LINK_SCHEMES.has(parsed.protocol.toLowerCase());
}

/**
 * Hand `url` to `open` only when it is a safe address (isSafeLinkUrl).
 * Returns whether it was opened.
 */
export function openSafeLink(url, open) {
  if (!isSafeLinkUrl(url)) {
    console.warn('[links] Unsafe link address ignored:', String(url).slice(0, 80));
    return false;
  }
  open(url);
  return true;
}

/**
 * The schemes a tablet hands to another app: a web address to the browser,
 * mail to the mail app, a phone number to the dialer (Android's intents,
 * DocumentPlugin.openLink). The native side holds the same list
 * (open_target.rs openable_on_android).
 */
export const TABLET_LINK_SCHEMES = Object.freeze(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Whether a link's address may leave the app: { ok: true } or
 * { ok: false, scheme } (the scheme it has, '' when it is no address at
 * all). On a tablet only TABLET_LINK_SCHEMES, elsewhere isSafeLinkUrl's.
 * A web address needs a host. Pure, for tests.
 * @param {*} url
 * @param {{ tablet?: boolean }} [options]
 */
export function linkVerdict(url, { tablet = false } = {}) {
  if (typeof url !== 'string' || !url.trim()) return { ok: false, scheme: '' };
  let parsed;
  try {
    parsed = new URL(url.trim());
  } catch {
    return { ok: false, scheme: '' };
  }
  const scheme = parsed.protocol.toLowerCase();
  const allowed = tablet ? TABLET_LINK_SCHEMES.includes(scheme) : SAFE_LINK_SCHEMES.has(scheme);
  if (!allowed) return { ok: false, scheme };
  if ((scheme === 'http:' || scheme === 'https:') && !parsed.hostname) return { ok: false, scheme };
  return { ok: true };
}

/**
 * What a failed open was, from the native answer: 'noApp' when no app on
 * the device takes the address (open_target.rs NO_APP_FOR_LINK starts with
 * "no-app"), 'refused' when the native side refused it, else 'failed'.
 * Pure, for tests.
 * @param {*} error
 */
export function linkFailureKind(error) {
  const text = String(error?.message ?? error ?? '');
  if (/^no-app\b/.test(text)) return 'noApp';
  if (/cannot be opened from/i.test(text)) return 'refused';
  return 'failed';
}

/**
 * A link's address as the status line names it: at most 80 characters,
 * with an ellipsis. Pure, for tests.
 * @param {*} url
 */
export function shortAddress(url) {
  const text = String(url ?? '').trim().replace(/\s+/g, ' ');
  return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}
