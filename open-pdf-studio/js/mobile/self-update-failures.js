// What to tell the user when the Android self-update fails (self-update.js,
// ui/chrome/updater.js). The native side reports a failure as a technical
// sentence (a URL and a network error, "HTTP 404", "os error 28", a
// checksum). Each failure gets a message in plain words that says what
// happened and what to do next; the technical sentence follows as a detail,
// never alone. Pure, for tests: this decides the wording only, the update
// itself runs as before.

/** The steps of an update. */
export const UPDATE_STAGES = Object.freeze(['check', 'download', 'install']);

// No connection, or the server could not be reached (reqwest's wording, and
// the system's).
const OFFLINE = /error sending request|error trying to connect|dns error|failed to lookup|name or service not known|no address associated|network is unreachable|connection (refused|reset|closed|aborted)|timed? ?out|unexpected eof|connection error|os error (101|103|104|110|111|113)\b/iu;
// The device has no room left.
const STORAGE = /no space left|os error 28\b|enospc|not enough (space|storage)|insufficient[ _]storage|storage[ _]full|disk full|quota exceeded/iu;
// The server answered, but not with the update.
const SERVER = /\bHTTP [1-5]\d\d\b/u;
// The signed description of the update did not check out.
const UNTRUSTED = /signature|public key|^manifest:|larger than \d+ bytes/iu;
// The downloaded file is not the one the signed description names.
const DAMAGED = /sha256 does not match|does not match the manifest|larger than the manifest says/iu;
// The download ended before the whole file had arrived.
const STOPPED = /the download stopped at|error decoding response body|body error|incomplete/iu;
// The installed version cannot jump straight to the new one.
const TOO_OLD = /too old to update directly/iu;
// What Android's installer answered once it had the update (the updater
// names its status: InstallLedger.codeOf), and 'noAnswer' for no answer at
// all while the app stayed open. A plain 'failure' is worded by its reason.
const INSTALLER = Object.freeze({
  aborted: 'cancelled',
  blocked: 'blocked',
  conflict: 'conflict',
  incompatible: 'incompatible',
  invalid: 'invalid',
  storage: 'installStorage',
  noAnswer: 'noAnswer',
});

/**
 * The message for a failed update step: `{ key, detail }`. `key` is an i18n
 * key under `selfUpdate.fail` (common.json); `detail` is the technical
 * reason, trimmed, or '' when there is none.
 * @param {{ stage?: string, state?: string, reason?: unknown, code?: string }} failure
 *   stage: 'check' | 'download' | 'install'; state 'refused' for an update
 *   the app turned down after reading its signed description; code: the
 *   installer's status for an install that Android turned down.
 */
export function updateFailure({ stage = 'check', state = 'error', reason = '', code = '' } = {}) {
  const detail = String(reason ?? '').replace(/\s+/gu, ' ').trim();
  const s = UPDATE_STAGES.includes(stage) ? stage : 'check';
  let key;
  if (state === 'refused') key = TOO_OLD.test(detail) ? 'tooOld' : 'refused';
  else if (s === 'install' && Object.hasOwn(INSTALLER, code)) key = INSTALLER[code];
  else if (STORAGE.test(detail)) key = s === 'install' ? 'installStorage' : 'storage';
  else if (s === 'install') key = DAMAGED.test(detail) ? 'damaged' : 'install';
  else if (DAMAGED.test(detail)) key = 'damaged';
  else if (s === 'download' && STOPPED.test(detail)) key = 'interrupted';
  else if (OFFLINE.test(detail)) key = s === 'download' ? 'interrupted' : 'offline';
  else if (SERVER.test(detail)) key = 'server';
  else if (s === 'check' && UNTRUSTED.test(detail)) key = 'untrusted';
  else key = s === 'download' ? 'download' : 'check';
  return { key: `selfUpdate.fail.${key}`, detail };
}

/**
 * The whole text: the plain message, then the technical detail on its own
 * line when there is one. `t(key, options)` translates in the `common`
 * namespace.
 * @param {{ stage?: string, state?: string, reason?: unknown, code?: string, version?: string }} failure
 * @param {(key: string, options?: object) => string} t
 */
export function updateFailureText(failure, t) {
  const { key, detail } = updateFailure(failure);
  const message = t(key, { version: failure?.version || '' });
  return detail ? `${message}\n\n${t('selfUpdate.fail.details', { detail })}` : message;
}

/** An error of a step, marked with the step it came from. */
export function stageError(stage, error) {
  const e = new Error(String(error?.message ?? error ?? ''));
  e.stage = stage;
  return e;
}
