// Android self-update, the page's part (src-tauri/src/mobile_update.rs does
// the network and the checks; the Kotlin updater installs).
//
// - After an update: "What's new" once (a release without written notes
//   says that it has none).
// - On start, only when the update-check setting allows it: look for a
//   newer build (a signed manifest), download it in the background.
// - A downloaded update installs only with no unsaved work. Otherwise a
//   banner says it installs when you save, with Install now (which saves
//   first). With nothing unsaved the banner offers Install now.
// - Android ends the app to replace it and may not let it start again by
//   itself: the banner says before the install, and while it runs, that
//   the app closes and has to be opened again.
// - A build without an update channel (no key, a Play build) answers
//   configured: false and nothing else happens.
// - What it is doing shows on the banner (self-update-flow.js decides what):
//   a check asked for on Help ▸ Check for Updates says Checking, then
//   Downloading with the share received, then Installing; a second tap
//   while it runs shows that same step. The check at start stays quiet
//   until its download is done.
// - Once Android's installer has the update the page asks what became of
//   it: Android's confirmation or its "install unknown apps" setting is
//   explained, a refused install and no answer at all are said, each with
//   what to do and Try again.
// - A release can be withdrawn or rolled out in stages (the native side
//   decides from the signed manifest). A withdrawn version, and one that is
//   not this tablet's turn yet, read as up to date: nothing is shown. Help ▸
//   Check for Updates takes a staged version at once. An update that was
//   withdrawn or replaced while it waited for a save is dropped at the
//   install, and the next check looks again. When the release cannot be
//   read at the install although the tablet is online (the server's answer
//   is not a manifest that verifies), nothing is installed: the banner says
//   that the install failed and offers Try again; the download is kept. A
//   version downloaded on Help that was not installed is offered again at
//   the next start.
// - A step that fails says so in plain words with what to do next
//   (self-update-failures.js): the check and the download on Help ▸ Check
//   for Updates (ui/chrome/updater.js), the install on the banner, which
//   then offers Try again. The check at start stays silent when it fails:
//   being offline at start is no news, and the next start checks again.
import { invoke } from '../core/platform.js';
import { state } from '../core/state.js';
import i18next from '../i18n/config.js';
import { startupCheckAllowed, hasUnsavedWork, notesToShow, askedCheckAgain } from './self-update-policy.js';
import { WHATS_NEW } from './whats-new-notes.js';
import { updateFailureText, stageError } from './self-update-failures.js';
import { initialFlow, flowReduce, bannerView, checkCall, canInstall, needsStatus, STATUS_POLL_MS } from './self-update-flow.js';

const t = (key, opts) => i18next.t(`common:${key}`, opts);
let flow = initialFlow(); // what the update is doing (self-update-flow.js)
let run = null; // the check and download under way
let poll = null; // the timer that asks what became of the install
let askConfirmation = false; // Android's confirmation asked for on every install (the test hook only)
let banner = null;

function unsaved() {
  return hasUnsavedWork(state.documents, document.activeElement);
}

/** The banner as the state has it: its text, a progress bar, one button. */
function render() {
  const view = bannerView(flow, { unsaved: unsaved() });
  if (!view) {
    banner?.remove();
    banner = null;
    return;
  }
  if (!banner) {
    banner = document.createElement('div');
    banner.className = 'update-banner';
    banner.innerHTML = '<div class="update-banner-body"><span class="update-banner-text"></span>'
      // The text says the step and the share; the bar only draws it.
      + '<div class="update-banner-bar" aria-hidden="true"><div class="update-banner-bar-fill"></div></div></div>'
      + '<button type="button" class="update-banner-install"></button>'
      + '<button type="button" class="update-banner-close"></button>';
    banner.querySelector('.update-banner-install').addEventListener('click', () => { void act(); });
    banner.querySelector('.update-banner-close').addEventListener('click', () => step({ type: 'close' }));
    document.body.appendChild(banner);
  }
  const text = view.text.failure ? updateFailureText(view.text.failure, t) : t(view.text.key, view.text.options);
  banner.dataset.state = view.state;
  banner.setAttribute('role', view.role);
  const label = banner.querySelector('.update-banner-text');
  if (label.textContent !== text) label.textContent = text;
  const bar = banner.querySelector('.update-banner-bar');
  bar.hidden = !view.bar;
  if (view.bar) {
    const known = typeof view.bar.value === 'number';
    bar.dataset.measure = known ? 'known' : 'none';
    bar.firstElementChild.style.width = known ? `${(view.bar.value * 100).toFixed(1)}%` : '';
  }
  const button = banner.querySelector('.update-banner-install');
  button.hidden = !view.action;
  if (view.action) button.textContent = t(view.action.key);
  const close = banner.querySelector('.update-banner-close');
  close.textContent = '×';
  close.setAttribute('aria-label', t('selfUpdate.later'));
}

/** Take an event into the state, draw it, and do what it asks for. */
function step(event) {
  flow = flowReduce(flow, event);
  const { effect } = flow;
  if (effect) flow = { ...flow, effect: null };
  render();
  watchInstall();
  // Allowed in Android's setting: the install goes on by itself.
  if (effect === 'install') void installNow();
}

// The page went out of sight (Android's setting covers it): timers may sleep
// from here on, so say now that another window is in front.
function onHidden() {
  if (document.visibilityState === 'hidden' && needsStatus(flow)) step({ type: 'status', status: { front: false }, dt: 0 });
}

// While Android's installer has the update, or one of its windows is in
// front: ask what became of it (mobile_update_status).
function watchInstall() {
  if (!needsStatus(flow)) {
    if (poll) clearInterval(poll);
    poll = null;
    document.removeEventListener('visibilitychange', onHidden);
    return;
  }
  if (poll) return;
  document.addEventListener('visibilitychange', onHidden);
  let last = Date.now();
  let asking = false;
  poll = setInterval(async () => {
    if (asking) return;
    asking = true;
    const status = await invoke('mobile_update_status').catch((e) => ({ unread: String(e?.message ?? e) }));
    asking = false;
    const now = Date.now();
    const dt = now - last;
    last = now;
    if (needsStatus(flow)) step({ type: 'status', status, dt });
  }, STATUS_POLL_MS);
}

async function saveAll() {
  const { savePDF } = await import('../pdf/saver.js');
  for (const doc of state.documents.filter((d) => d?.modified)) {
    try { await savePDF(null, {}, doc); } catch (e) { console.warn('[update] save before install failed:', e); }
  }
}

async function install() {
  if (!canInstall(flow) || unsaved()) return false;
  step({ type: 'install' });
  try {
    // Answers { state: 'permission' } with Android's "install unknown apps"
    // setting opened for this app, or { state: 'committed' } once the
    // installer has the update.
    const r = await invoke('mobile_update_install', { confirm: askConfirmation });
    // Withdrawn or replaced since it was checked: dropped, and looked for
    // again (quietly; a held release then reads as up to date).
    if (r?.state === 'withdrawn') {
      console.log('[update] the downloaded update is no longer the release; dropped');
      step({ type: 'withdrawn' });
      setTimeout(() => { checkForAndroidUpdate().catch((e) => console.warn('[update] check failed:', e?.message || e)); }, 0);
      return false;
    }
    step({ type: 'installResult', result: r });
    return r?.state !== 'permission';
  } catch (e) {
    console.warn('[update] install failed:', e);
    step({ type: 'installFailed', reason: e?.message ?? e });
    return false;
  }
}

async function installNow() {
  if (unsaved()) await saveAll();
  if (unsaved()) { step({ type: 'show' }); return; }
  await install();
}

// Android's confirmation, shown again from the app's own screen.
async function showConfirmation() {
  const r = await invoke('mobile_update_confirm').catch((e) => ({ opened: false, error: String(e?.message ?? e) }));
  if (!r?.opened) console.warn('[update] the confirmation could not be shown:', r?.error || '');
  step({ type: 'confirmOpened', result: r });
}

// The banner's button: Install now, Try again, or Show the question.
function act() {
  const action = bannerView(flow, { unsaved: unsaved() })?.action;
  if (action?.run === 'confirm') return showConfirmation();
  return installNow();
}

// The download's progress ({ received, total } from the native side), until stopped.
async function onDownloadProgress(cb) {
  const ev = window.__TAURI__?.event;
  if (!ev?.listen) return () => {};
  try {
    const stop = await ev.listen('mobile-update-progress', (e) => cb(e.payload || {}));
    return () => { try { stop(); } catch { /* stopped already */ } };
  } catch {
    return () => {};
  }
}

async function whatsNew() {
  try {
    const n = await invoke('mobile_update_whats_new');
    if (n?.version) {
      const { showMessage } = await import('../solid/stores/dialogStore.js');
      // Notes that are only the release's generated build line are no notes;
      // then this version's own (whats-new-notes.js).
      const notes = notesToShow(n.notes, WHATS_NEW, i18next.language);
      showMessage(notes || t('selfUpdate.noNotes'), t('selfUpdate.whatsNew', { version: n.version }));
    }
  } catch { /* none */ }
}

async function download() {
  const stop = await onDownloadProgress((p) => step({ type: 'progress', received: p.received, total: p.total }));
  try {
    // A failure here is the download's, not the check's (the message says which).
    const d = await invoke('mobile_update_download').catch((e) => { throw stageError('download', e); });
    return d;
  } finally {
    stop();
  }
}

async function checkAndDownload(manual) {
  step({ type: 'check', manual });
  try {
    // Asked for by hand: the rollout share does not hold the update back.
    const r = await invoke('mobile_update_check', { manual: !!manual });
    console.log(`[update] check: ${r?.state} ${r?.version || ''} (installed ${r?.current || '?'})${r?.withheld ? `, not offered: ${r.withheld}` : ''}`);
    step({ type: 'checked', result: r });
    if (!r?.configured || r.state !== 'available') return r;
    const d = await download();
    step({ type: 'downloaded', version: d.version });
    console.log(`[update] downloaded ${d.version} (${d.bytes} bytes), checked`);
    // Asked for by hand (also by a tap while the check at start ran): install.
    if (flow.manual && !unsaved()) await install();
    return r;
  } catch (e) {
    step({ type: 'failed' });
    throw e;
  }
}

/**
 * Check, and download a newer build in the background. `manual` from Help:
 * every step shows. While a check or an install runs, a second call starts
 * nothing: asked for by hand it shows the step under way and answers
 * { state: 'running' } (or, when it was the quiet check at start that ran,
 * that check's own outcome, to be told).
 */
export async function checkForAndroidUpdate({ manual = false } = {}) {
  const call = checkCall(flow, manual, !!run);
  if (call !== 'start') {
    if (manual) step({ type: 'check', manual: true });
    if (call !== 'join') return { state: 'running' };
    const r = await run;
    // The quiet check left a staged version for later; this one was asked for.
    return askedCheckAgain(r) ? checkForAndroidUpdate({ manual: true }) : r;
  }
  run = checkAndDownload(manual).finally(() => { run = null; });
  return run;
}

/** What the update is doing, as the banner shows it (the acceptance suites read it). */
export function androidUpdateState() {
  const view = bannerView(flow, { unsaved: unsaved() });
  return { phase: flow.phase, manual: flow.manual, shown: flow.shown, version: flow.version, ready: flow.ready,
    received: flow.received, total: flow.total, committed: flow.committed, waited: flow.waited,
    failure: flow.failure ? { ...flow.failure } : null, banner: view ? { state: view.state, action: view.action?.run || null } : null };
}

/**
 * Ask for Android's confirmation on every install from now on, also where
 * Android would install without asking. For the acceptance suites
 * (core/test-hooks.js); nothing in the app turns it on. It can only make an
 * install stricter.
 */
export function requireInstallConfirmation(on = true) {
  askConfirmation = !!on;
  return askConfirmation;
}

/** Start: "What's new" after an update, then the check if the setting allows it. */
export function startAndroidSelfUpdate() {
  void whatsNew();
  // A save that leaves nothing unsaved installs a ready update.
  window.addEventListener('ocudraw:document-saved', () => {
    if (!canInstall(flow)) return;
    setTimeout(() => { if (!unsaved()) void install(); else step({ type: 'show' }); }, 300);
  });
  if (!startupCheckAllowed(state.preferences)) {
    console.log('[update] startup check off (preference)');
    return;
  }
  setTimeout(() => { checkForAndroidUpdate().catch((e) => console.warn('[update] check failed:', e?.message || e)); }, 5000);
}
