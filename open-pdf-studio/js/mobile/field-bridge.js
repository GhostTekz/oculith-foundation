// The tablet's field features on the native side (src-tauri/src/mobile_field.rs,
// FieldPlugin.kt): keep the screen on, the share sheet and the camera. Each
// call answers "unavailable" (null or false) where there is no tablet shell,
// so callers need no platform test of their own.

import { hasCapability } from '../core/capabilities.js';
import { watchNative } from '../core/native-watch.js';
import { pickFilter, acceptPicked, kindsText } from './pick-types.js';

const core = () => (typeof window !== 'undefined' ? window.__TAURI__?.core : null);

/** Whether the native field plugin can be reached here. */
export function fieldAvailable() {
  return !!core()?.invoke && hasCapability('share');
}

/** One FieldPlugin operation (see FIELD_OPS in mobile_field.rs). */
export function fieldOp(op, args = {}) {
  const c = core();
  if (!c?.invoke) return Promise.reject(new Error('this works on a tablet only'));
  // Watched like the document plugin's calls: an overdue answer gets a wake
  // call, and each call is timed (core/native-watch.js).
  return watchNative(op, () => c.invoke('mobile_field_op', { op, args }));
}

/** Encodes bytes as base64 in slices (no giant argument list). */
export function bytesToBase64(bytes) {
  let binary = '';
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + STEP));
  }
  return btoa(binary);
}

export function base64ToBytes(text) {
  const binary = atob(text || '');
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

// ── Keep the screen on ──────────────────────────────────────────────────────
let awake = null;

/** Turns FLAG_KEEP_SCREEN_ON on or off (only when it changes). */
export async function setKeepAwake(on) {
  const want = !!on;
  if (awake === want || !fieldAvailable()) return awake === want;
  awake = want;
  try {
    await fieldOp('keepAwake', { on: want });
    return true;
  } catch (e) {
    awake = null;
    console.warn('[field] keep-awake', e);
    return false;
  }
}

// ── Haptic tick ─────────────────────────────────────────────────────────────
/** A short confirmation tick (a placed count); nothing where there is no plugin. */
export function haptic() {
  if (!fieldAvailable()) return;
  fieldOp('haptic', {}).catch(() => {});
}

// ── Share sheet ─────────────────────────────────────────────────────────────
const SHARE_CHUNK = 0x200000;

/**
 * Hands files to the system share sheet: [{ name, mime, bytes }]. One file
 * goes as ACTION_SEND, several as ACTION_SEND_MULTIPLE, each through the
 * app's FileProvider with an explicit read grant. Resolves to true when the
 * sheet opened, false where there is no share sheet.
 */
export async function shareFiles(files, { title = '', subject = '' } = {}) {
  if (!fieldAvailable() || !files?.length) return false;
  const tokens = [];
  const sizes = [];
  try {
    for (const file of files) {
      const bytes = file.bytes instanceof Uint8Array ? file.bytes : new Uint8Array(file.bytes);
      const begun = await fieldOp('shareBegin', { name: file.name, mime: file.mime || 'application/octet-stream' });
      tokens.push(begun.token);
      sizes.push(bytes.length);
      const step = Math.min(begun.chunk || SHARE_CHUNK, SHARE_CHUNK);
      for (let offset = 0; offset < bytes.length; offset += step) {
        await fieldOp('shareChunk', { token: begun.token, data: bytesToBase64(bytes.subarray(offset, offset + step)) });
      }
    }
  } catch (e) {
    for (const token of tokens) await fieldOp('shareAbort', { token, data: '' }).catch(() => {});
    throw e;
  }
  await fieldOp('shareCommit', { tokens, sizes, title, subject });
  return true;
}

/** Sends a PDF to the system print dialog (PrintManager). */
export async function printPdf(name, bytes) {
  if (!fieldAvailable()) return false;
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const begun = await fieldOp('shareBegin', { name, mime: 'application/pdf' });
  try {
    const step = Math.min(begun.chunk || SHARE_CHUNK, SHARE_CHUNK);
    for (let offset = 0; offset < data.length; offset += step) {
      await fieldOp('shareChunk', { token: begun.token, data: bytesToBase64(data.subarray(offset, offset + step)) });
    }
  } catch (e) {
    await fieldOp('shareAbort', { token: begun.token, data: '' }).catch(() => {});
    throw e;
  }
  await fieldOp('printPdf', { token: begun.token, size: data.length, name });
  return true;
}

// ── Any file from the system picker ─────────────────────────────────────────
// The filter and the check after the pick: mobile/pick-types.js.

/** Media types for file extensions ('*\/*' unless every kind has one fixed type). */
export function mimesFor(extensions) {
  return pickFilter(extensions).mimes;
}

/**
 * A picker call, raced against the answer the plugin kept: after a slow
 * start the call's own answer was sometimes lost on its way back to the page
 * once the picker closed. When the page is visible again, the kept answer
 * is asked for a few times. Shared shape with mobileDocumentPick.
 */
export function withLostAnswerFallback(call, askKept, { doc = globalThis.document, firstMs = 3000, everyMs = 1500, tries = 6 } = {}) {
  let settled = false;
  let onVisible = null;
  const kept = new Promise((resolve) => {
    onVisible = () => {
      if (doc?.visibilityState !== 'visible') return;
      const ask = async (left) => {
        if (settled) return;
        try {
          const res = await askKept();
          if (settled) return;
          if (res && !res.pending) { console.warn('[field] the picker\'s answer came by the second way'); resolve(res); return; }
        } catch { /* not available */ }
        if (left > 0) setTimeout(() => ask(left - 1), everyMs);
      };
      setTimeout(() => ask(tries), firstMs);
    };
    doc?.addEventListener?.('visibilitychange', onVisible);
  });
  return Promise.race([call(), kept]).finally(() => {
    settled = true;
    doc?.removeEventListener?.('visibilitychange', onVisible);
  });
}

/** Says on the status line that picked files were not used (wrong kind by name). */
async function sayRefused(refused, extensions) {
  const names = refused.map((f) => `“${f.name}”`).join(', ');
  try {
    const { default: i18next } = await import('../i18n/config.js');
    const t = (key, opts) => i18next.t(`common:${key}`, opts);
    const kinds = kindsText(extensions, t('pickKindsOr', { defaultValue: 'or' }));
    // Filled here too: before the translations are loaded t() gives the
    // default text as it stands.
    const text = t('pickWrongKind', { names, kinds, defaultValue: '{{names}} was not used: pick a {{kinds}} file.' })
      .replace('{{names}}', names).replace('{{kinds}}', kinds);
    const { updateStatusMessage } = await import('../ui/chrome/status-bar.js');
    updateStatusMessage(text, 6000);
  } catch (e) {
    console.warn('[field] wrong kind picked', names, e);
  }
}

/**
 * The system picker for files of these extensions: [{ uri, name, size }]
 * (empty on cancel). Kinds without one fixed media type are picked from all
 * files; a picked file whose name carries another extension is then refused
 * on the status line and left out (pick-types.js).
 */
export async function pickDeviceFiles(extensions, { multiple = false, onRefused = sayRefused } = {}) {
  if (!fieldAvailable()) return [];
  const filter = pickFilter(extensions);
  const res = await withLostAnswerFallback(
    () => fieldOp('pickFile', { mimes: filter.mimes, multiple }),
    () => fieldOp('lastPickedFiles', {}),
  );
  const { rememberDocumentName } = await import('../core/document-name.js');
  let files = Array.isArray(res?.files) ? res.files.filter((f) => f?.uri?.startsWith('content://')) : [];
  if (filter.checkNames) {
    const { accepted, refused } = acceptPicked(files, extensions);
    if (refused.length) await onRefused(refused, extensions);
    files = accepted;
  }
  for (const f of files) if (f.name) rememberDocumentName(f.uri, f.name);
  return files;
}

// ── Camera ──────────────────────────────────────────────────────────────────
function photoFromNative(photo) {
  if (!photo?.data) return null;
  return {
    bytes: base64ToBytes(photo.data),
    name: photo.name || 'photo.jpg',
    mime: photo.mime || 'image/jpeg',
    width: photo.width || 0,
    height: photo.height || 0,
    exifDate: photo.date || null,
  };
}

/**
 * A photo from the system camera, downscaled on the tablet to `maxEdge`
 * px on its longest side and turned upright: { bytes, name, mime, width,
 * height, exifDate } or null when the user cancelled.
 */
export async function takePhoto({ maxEdge = 2048 } = {}) {
  if (!fieldAvailable()) return null;
  const res = await fieldOp('cameraCapture', { maxEdge });
  return photoFromNative(res?.photo);
}

/**
 * A photo taken while Android ended the app (low memory with the camera
 * open), once; null otherwise.
 */
export async function recoverPhoto() {
  if (!fieldAvailable()) return null;
  try {
    return photoFromNative((await fieldOp('cameraRecover', {}))?.photo);
  } catch {
    return null;
  }
}

export const _forTests = { resetAwake: () => { awake = null; } };
