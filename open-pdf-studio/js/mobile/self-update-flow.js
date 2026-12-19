// What the Android self-update is doing, as the page shows it
// (self-update.js draws the banner from this). Pure, for tests: no native
// call and no DOM here.
//
// A run: checking → downloading (with the bytes received) → ready →
// installing. Then Android replaces the app, or the page learns from the
// installer's status (UpdatePlugin.installStatus) that
//   - the person has to act: allow installs from this app ('permission',
//     then 'notAllowed' when they came back without allowing it), or answer
//     Android's confirmation ('confirm', 'confirmHidden' when it could not
//     be shown);
//   - the install failed ('failed', with the installer's reason);
//   - nothing was heard while the app stayed open and in front ('failed'
//     with the code 'noAnswer').
// The check at start is quiet: its banner shows once the download is done.
// A check asked for (Help ▸ Check for Updates) shows every step, and a
// second tap while it runs shows that same step.
import { readyBanner } from './self-update-policy.js';

/** How often the page asks what became of the install. */
export const STATUS_POLL_MS = 1000;
/** No answer for this long, with the app open and in front, is said as such. */
export const INSTALL_WAIT_MS = 120000;
/** Back from Android's setting within this time without having left counts as "not allowed". */
export const PERMISSION_WAIT_MS = 5000;
// One step of waiting counts for no more than this: a page whose timers
// slept behind another window must not count that time as waiting.
const MAX_STEP_MS = 2 * STATUS_POLL_MS;

const RUNNING = ['checking', 'downloading', 'installing', 'permission', 'confirm'];
const INSTALLABLE = ['ready', 'failed', 'notAllowed', 'confirmHidden'];

export function initialFlow() {
  return {
    phase: 'idle',
    manual: false, // the check was asked for: its steps show
    shown: false, // the banner is on screen
    version: '', // the update being downloaded or installed
    ready: '', // the version downloaded and checked, '' without one
    received: 0,
    total: 0,
    committed: false, // Android's installer has the update
    answered: false, // Android's confirmation was in front and is gone again
    away: false, // another window has been in front since this step began
    opened: false, // Android's confirmation was shown
    waited: 0, // ms in front without an answer
    failure: null, // { stage, code, reason }
    effect: null, // 'install': the page starts the install now
  };
}

/** A check or an install is under way, or Android waits for the person. */
export function running(flow) {
  return RUNNING.includes(flow.phase);
}

/**
 * What a call to check for updates does: 'start' a check; or, while a check
 * or an install runs, start nothing: 'join' the quiet check at start (asked
 * for by hand now: its outcome is told to this caller), or just 'show' the
 * step under way.
 */
export function checkCall(flow, manual, checking) {
  if (!running(flow)) return 'start';
  return manual && !flow.manual && checking ? 'join' : 'show';
}

/** A downloaded update that an install may start for now. */
export function canInstall(flow) {
  return !!flow.ready && INSTALLABLE.includes(flow.phase);
}

/** The page has to ask Android what became of the install. */
export function needsStatus(flow) {
  return flow.phase === 'permission' || flow.phase === 'confirm' || (flow.phase === 'installing' && flow.committed);
}

// Nothing is under way any more: the downloaded update, or nothing.
function settle(flow) {
  return flow.ready
    ? { ...flow, phase: 'ready', version: flow.ready, manual: false }
    : { ...flow, phase: 'idle', version: '', manual: false, shown: false };
}

function installFailure(flow, code, reason) {
  return { ...flow, phase: 'failed', shown: true, failure: { stage: 'install', code: String(code || ''), reason: String(reason ?? '') } };
}

// Waiting for the installer, in front: said after INSTALL_WAIT_MS.
function wait(flow, front, dt) {
  if (!front) return flow;
  const waited = flow.waited + dt;
  return waited >= INSTALL_WAIT_MS ? installFailure(flow, 'noAnswer', '') : { ...flow, waited };
}

function onStatus(flow, status, step) {
  const s = status || {};
  // Unknown counts as in front: a status that cannot be read never stops the clock.
  const front = s.front !== false;
  const dt = Math.min(MAX_STEP_MS, Math.max(0, Number(step) || 0));
  if (flow.phase === 'permission') {
    if (!front) return { ...flow, away: true, waited: 0 };
    if (s.allowed === true) return { ...flow, phase: 'ready', effect: 'install' };
    const waited = flow.waited + dt;
    return flow.away || waited >= PERMISSION_WAIT_MS ? { ...flow, phase: 'notAllowed', shown: true, waited: 0 } : { ...flow, waited };
  }
  if (!needsStatus(flow)) return flow;
  if (s.state === 'failed') return installFailure(flow, s.code, s.message);
  // Installed: Android is about to replace the app. Nothing more to wait for.
  if (s.state === 'success') return flow.phase === 'installing' ? flow : { ...flow, phase: 'installing' };
  if (s.state === 'confirm' && !flow.answered) {
    if (s.openError || s.canOpen === false) return { ...flow, phase: 'confirmHidden', shown: true };
    if (flow.phase !== 'confirm') return { ...flow, phase: 'confirm', shown: true, opened: !!s.opened, away: !!s.opened && !front, waited: 0 };
    const opened = flow.opened || !!s.opened;
    if (!front) {
      // Another window is in front: Android's question, once it was shown.
      const away = flow.away || opened;
      return away === flow.away && opened === flow.opened ? flow : { ...flow, away, opened };
    }
    // In front again after Android's question was: it was answered. The
    // install runs; a refusal arrives as a failure.
    if (flow.away) return { ...flow, phase: 'installing', answered: true, waited: 0 };
    return opened === flow.opened ? flow : { ...flow, opened };
  }
  if (flow.phase === 'confirm') return flow;
  return wait(flow, front, dt);
}

/**
 * The next state.
 * Events: { type: 'check', manual } · { type: 'checked', result } ·
 * { type: 'progress', received, total } · { type: 'downloaded', version } ·
 * { type: 'failed' } (the check or the download) · { type: 'install' } ·
 * { type: 'installResult', result } · { type: 'installFailed', reason } ·
 * { type: 'withdrawn' } (the update was withdrawn or replaced before the install) ·
 * { type: 'status', status, dt } · { type: 'confirmOpened', result } ·
 * { type: 'show' } · { type: 'close' }.
 */
export function flowReduce(before, event) {
  const flow = before.effect ? { ...before, effect: null } : before;
  switch (event?.type) {
    case 'check': {
      const manual = !!event.manual;
      // A second tap: the step under way shows.
      if (running(flow)) return manual ? { ...flow, manual: true, shown: true } : flow;
      return { ...flow, phase: 'checking', manual, shown: manual, version: '', received: 0, total: 0, failure: null };
    }
    case 'checked': {
      if (flow.phase !== 'checking') return flow;
      const r = event.result;
      // Only the update just checked can be installed: an older download is dropped.
      if (!r?.configured || r.state !== 'available') return settle({ ...flow, ready: '' });
      const version = String(r.version || '');
      return { ...flow, phase: 'downloading', version, ready: flow.ready === version ? version : '', received: 0, total: Math.max(0, Number(r.size) || 0) };
    }
    case 'progress': {
      if (flow.phase !== 'downloading') return flow;
      const total = Number(event.total) > 0 ? Number(event.total) : flow.total;
      const got = Math.max(0, Number(event.received) || 0);
      const received = Math.max(flow.received, total > 0 ? Math.min(got, total) : got);
      return received === flow.received && total === flow.total ? flow : { ...flow, received, total };
    }
    case 'downloaded': {
      if (flow.phase !== 'downloading') return flow;
      const version = String(event.version || flow.version);
      return { ...flow, phase: 'ready', version, ready: version, received: flow.total, shown: true };
    }
    case 'failed':
      return flow.phase === 'checking' || flow.phase === 'downloading' ? settle(flow) : flow;
    case 'install':
      if (!canInstall(flow)) return flow;
      return { ...flow, phase: 'installing', version: flow.ready, shown: true, committed: false, answered: false, away: false, opened: false, waited: 0, failure: null };
    case 'installResult':
      if (flow.phase !== 'installing' || flow.committed) return flow;
      if (event.result?.state === 'permission') return { ...flow, phase: 'permission', away: false, waited: 0 };
      return { ...flow, committed: true, waited: 0 };
    case 'withdrawn':
      // Nothing to install any more, and nothing to say: the banner goes.
      if (flow.phase !== 'installing' || flow.committed) return flow;
      return { ...flow, phase: 'idle', manual: false, shown: false, version: '', ready: '', received: 0, total: 0, failure: null };
    case 'installFailed':
      return flow.phase === 'installing' ? installFailure(flow, '', event.reason) : flow;
    case 'status':
      return onStatus(flow, event.status, event.dt);
    case 'confirmOpened':
      if (flow.phase !== 'confirm') return flow;
      return event.result?.opened ? { ...flow, opened: true } : { ...flow, phase: 'confirmHidden', shown: true };
    case 'show':
      return flow.phase === 'idle' || flow.shown ? flow : { ...flow, shown: true };
    case 'close':
      return flow.shown ? { ...flow, shown: false } : flow;
    default:
      return flow;
  }
}

/** The download so far, 0 to 100 in whole steps. */
export function downloadPercent(flow) {
  return flow.total > 0 ? Math.min(100, Math.floor((flow.received / flow.total) * 100)) : 0;
}

/**
 * The banner for a state, or null for none:
 * { state, role, text: { key, options } | { failure }, bar, action }.
 * `bar` is null (none), { value: null } (working, no measure) or
 * { value: 0…1 }; `action` is null or { key, run: 'install' | 'confirm' }.
 */
export function bannerView(flow, { unsaved = false } = {}) {
  if (!flow.shown) return null;
  const version = flow.version || flow.ready;
  const retry = { key: 'selfUpdate.tryAgain', run: 'install' };
  switch (flow.phase) {
    case 'checking':
      return { state: 'checking', role: 'status', text: { key: 'selfUpdate.checking', options: {} }, bar: { value: null }, action: null };
    case 'downloading':
      return { state: 'downloading', role: 'status', text: { key: 'selfUpdate.downloading', options: { version, percent: downloadPercent(flow) } },
        bar: { value: flow.total > 0 ? Math.min(1, flow.received / flow.total) : 0 }, action: null };
    case 'ready':
      return { state: 'ready', role: 'status', text: { key: readyBanner(version, unsaved).key, options: { version } }, bar: null,
        action: { key: 'selfUpdate.installNow', run: 'install' } };
    case 'installing':
      return { state: 'installing', role: 'status', text: { key: 'selfUpdate.installing', options: { version } }, bar: { value: null }, action: null };
    case 'permission':
      return { state: 'hint', role: 'status', text: { key: 'selfUpdate.allowInstall', options: { version } }, bar: null, action: null };
    case 'notAllowed':
      return { state: 'action', role: 'alert', text: { key: 'selfUpdate.notAllowed', options: { version } }, bar: null, action: retry };
    case 'confirm':
      return { state: 'action', role: 'alert', text: { key: 'selfUpdate.confirm', options: { version } }, bar: null,
        action: { key: 'selfUpdate.confirmShow', run: 'confirm' } };
    case 'confirmHidden':
      return { state: 'action', role: 'alert', text: { key: 'selfUpdate.confirmHidden', options: { version } }, bar: null, action: retry };
    case 'failed':
      return { state: 'failed', role: 'alert', text: { failure: { ...(flow.failure || { stage: 'install' }), version } }, bar: null, action: retry };
    default:
      return null;
  }
}
