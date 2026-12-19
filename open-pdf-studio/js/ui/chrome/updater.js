/**
 * Auto-Update Module
 * Uses Tauri Plugin Updater to check for and install updates.
 */

import { isTauri } from '../../core/platform.js';
import { check } from '@tauri-apps/plugin-updater';
import { openDialog } from '../../bridge.js';
import { edition } from '../../editions/active.js';
import { updaterConfigured } from './update-check-policy.js';
import { askReleaseGate } from './update-gate.js';

let checking = false;

/**
 * Check for updates using the Tauri updater plugin.
 * Used quietly once after start (main.js, when the user has not turned it off
 * in Preferences) and on demand from Help ▸ Check for Updates.
 * @param {boolean} silent - If true, don't show "no update" or error messages
 */
export async function checkForUpdates(silent = true) {
  // Android updates itself from the Foundation releases (mobile/self-update.js).
  if (window.__TAURI__?.os?.type?.() === 'android') {
    const { checkForAndroidUpdate } = await import('../../mobile/self-update.js');
    const r = await checkForAndroidUpdate({ manual: !silent })
      .catch((e) => ({ state: 'error', stage: e?.stage || 'check', reason: String(e?.message || e) }));
    // An update that is there shows on the banner, and so does a check or
    // an install that was running already (a second tap shows its step).
    if (!silent && r?.state !== 'available' && r?.state !== 'running') {
      const [{ showMessage }, { updateFailureText }, { default: i18next }] = await Promise.all([
        import('../../solid/stores/dialogStore.js'), import('../../mobile/self-update-failures.js'), import('../../i18n/config.js'),
      ]);
      const t = (key, options) => i18next.t(`common:${key}`, options);
      // Up to date, a store build, or what went wrong in plain words with
      // what to do next (the technical reason follows, never alone).
      const text = r?.state === 'upToDate' ? t('selfUpdate.upToDate', { product: edition.productName, version: r.current })
        : r?.configured === false ? t('selfUpdate.storeBuild', { product: edition.productName })
        : updateFailureText(r, t);
      showMessage(text, t('selfUpdate.title'));
    }
    return;
  }
  // Only a signed release build (scripts/build-community.mjs, with the update
  // signing key) has a release endpoint and the key to verify its updates.
  // Other builds never consult an updater.
  if (!updaterConfigured()) {
    if (!silent && window.__TAURI__?.dialog?.message) {
      window.__TAURI__.dialog.message(
        `Updates are not configured for this ${edition.productName} build.`,
        { title: 'Software Update', kind: 'info' }
      );
    }
    return;
  }
  if (!isTauri() || checking) return;
  checking = true;

  try {
    const update = await check();

    if (update) {
      // A release can be withdrawn, or rolled out to a share of installs
      // first (a signed file beside the updater's; checked natively). A
      // check asked for here is not held back by the share.
      const { gate, offer } = await askReleaseGate(update, !silent);
      if (offer !== 'offer') {
        // The reason is for the log; the person is told what to do.
        console.log(`[update] ${update.version} not offered: ${gate?.state || 'unknown'} ${gate?.reason || ''}`);
        if (!silent && offer === 'none') showNoUpdateMessage();
        if (!silent && offer === 'later') showNotConfirmedMessage();
        return;
      }
      const skipVersion = localStorage.getItem('oculithdraw-skip-version');
      if (silent && skipVersion === update.version) {
        return;
      }
      openDialog('update', { update });
    } else {
      if (!silent) showNoUpdateMessage();
    }
  } catch (e) {
    console.warn('Update check failed:', e);
    if (!silent) showUpdateError(e);
  } finally {
    checking = false;
  }
}

function showNoUpdateMessage() {
  if (window.__TAURI__?.dialog?.message) {
    window.__TAURI__.dialog.message(
      `You are running the latest version of ${edition.productName}.`,
      { title: 'Software Update', kind: 'info' }
    );
  }
}

function showNotConfirmedMessage() {
  if (window.__TAURI__?.dialog?.message) {
    window.__TAURI__.dialog.message(
      'A newer version was found, but it could not be confirmed with the release just now. Please try again later.',
      { title: 'Software Update', kind: 'info' }
    );
  }
}

function showUpdateError(error) {
  if (window.__TAURI__?.dialog?.message) {
    window.__TAURI__.dialog.message(
      'Could not check for updates. Please try again later.\n\n' + (error.message || error),
      { title: 'Update Error', kind: 'error' }
    );
  }
}
