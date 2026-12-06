// Android self-update, the page's part (src-tauri/src/mobile_update.rs does
// the network and the checks; the Kotlin updater installs).
//
// - After an update: "What's new" once.
// - On start, only when the update-check setting allows it: look for a
//   newer build (a signed manifest), download it in the background.
// - A downloaded update installs only with no unsaved work. Otherwise a
//   banner says it installs when you save, with Install now (which saves
//   first). With nothing unsaved the banner offers Install now.
// - A build without an update channel (no key, a Play build) answers
//   configured: false and nothing else happens.
// - A step that fails says so in plain words with what to do next
//   (self-update-failures.js): the check and the download on Help ▸ Check
//   for Updates (ui/chrome/updater.js), the install on the banner, which
//   then offers Try again. The check at start stays silent when it fails:
//   being offline at start is no news, and the next start checks again.
import { invoke } from '../core/platform.js';
import { state } from '../core/state.js';
import i18next from '../i18n/config.js';
import { startupCheckAllowed, hasUnsavedWork, readyBanner } from './self-update-policy.js';
import { updateFailureText, stageError } from './self-update-failures.js';

const t = (key, opts) => i18next.t(`common:${key}`, opts);
let ready = null; // { version } once the APK is downloaded and checked
let installing = false;
let banner = null;

function unsaved() {
  return hasUnsavedWork(state.documents, document.activeElement);
}

function closeBanner() {
  banner?.remove();
  banner = null;
}

/**
 * The banner of a downloaded update. `note` replaces its usual text:
 * { failure: { stage, reason } } after a step failed (the button then reads
 * Try again), { hint: key } for something the user has to do first.
 */
function showBanner(note = null) {
  if (!ready) return;
  const { key } = readyBanner(ready.version, unsaved());
  if (!banner) {
    banner = document.createElement('div');
    banner.className = 'update-banner';
    banner.setAttribute('role', 'status');
    banner.innerHTML = '<span class="update-banner-text"></span>'
      + '<button type="button" class="update-banner-install"></button>'
      + '<button type="button" class="update-banner-close"></button>';
    banner.querySelector('.update-banner-install').addEventListener('click', () => { void installNow(); });
    banner.querySelector('.update-banner-close').addEventListener('click', closeBanner);
    document.body.appendChild(banner);
  }
  const text = note?.failure ? updateFailureText({ ...note.failure, version: ready.version }, t)
    : note?.hint ? t(note.hint, { version: ready.version })
      : t(key, { version: ready.version });
  banner.dataset.state = note?.failure ? 'failed' : note?.hint ? 'hint' : 'ready';
  banner.setAttribute('role', note?.failure ? 'alert' : 'status');
  banner.querySelector('.update-banner-text').textContent = text;
  banner.querySelector('.update-banner-install').textContent = t(note?.failure ? 'selfUpdate.tryAgain' : 'selfUpdate.installNow');
  const close = banner.querySelector('.update-banner-close');
  close.textContent = '×';
  close.setAttribute('aria-label', t('selfUpdate.later'));
}

async function saveAll() {
  const { savePDF } = await import('../pdf/saver.js');
  for (const doc of state.documents.filter((d) => d?.modified)) {
    try { await savePDF(null, {}, doc); } catch (e) { console.warn('[update] save before install failed:', e); }
  }
}

async function install() {
  if (!ready || installing || unsaved()) return false;
  installing = true;
  try {
    const r = await invoke('mobile_update_install');
    if (r?.state === 'permission') {
      // Android's "install unknown apps" for this app; try again on return.
      const again = () => {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', again);
        installing = false;
        void install();
      };
      document.addEventListener('visibilitychange', again);
      // Android's setting is on top now: say what it is for.
      showBanner({ hint: 'selfUpdate.allowInstall' });
      return false;
    }
    closeBanner();
    return true;
  } catch (e) {
    console.warn('[update] install failed:', e);
    installing = false;
    showBanner({ failure: { stage: 'install', reason: e?.message ?? e } });
    return false;
  } finally {
    if (installing) setTimeout(() => { installing = false; }, 30000);
  }
}

async function installNow() {
  if (unsaved()) await saveAll();
  if (unsaved()) { showBanner(); return; }
  await install();
}

async function whatsNew() {
  try {
    const n = await invoke('mobile_update_whats_new');
    if (n?.version) {
      const { showMessage } = await import('../solid/stores/dialogStore.js');
      showMessage(n.notes || t('selfUpdate.noNotes'), t('selfUpdate.whatsNew', { version: n.version }));
    }
  } catch { /* none */ }
}

/** Check, and download a newer build in the background. `manual` from Help. */
export async function checkForAndroidUpdate({ manual = false } = {}) {
  const r = await invoke('mobile_update_check');
  console.log(`[update] check: ${r?.state} ${r?.version || ''} (installed ${r?.current || '?'})`);
  if (!r?.configured || r.state !== 'available') return r;
  // A failure here is the download's, not the check's (the message says which).
  const d = await invoke('mobile_update_download').catch((e) => { throw stageError('download', e); });
  ready = { version: d.version };
  console.log(`[update] downloaded ${d.version} (${d.bytes} bytes), checked`);
  showBanner();
  if (manual && !unsaved()) await install();
  return r;
}

/** Start: "What's new" after an update, then the check if the setting allows it. */
export function startAndroidSelfUpdate() {
  void whatsNew();
  // A save that leaves nothing unsaved installs a ready update.
  window.addEventListener('ocudraw:document-saved', () => {
    if (!ready) return;
    setTimeout(() => { if (!unsaved()) void install(); else showBanner(); }, 300);
  });
  if (!startupCheckAllowed(state.preferences)) {
    console.log('[update] startup check off (preference)');
    return;
  }
  setTimeout(() => { checkForAndroidUpdate().catch((e) => console.warn('[update] check failed:', e?.message || e)); }, 5000);
}
