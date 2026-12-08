// A link's web, mail or phone address leaving the app, from a tap on it
// (link-layer.js), the Links panel or About: with words on the status line
// when it does not. On a tablet the address goes to the app Android picks
// for it (open_url -> DocumentPlugin.openLink: the browser, the mail app,
// the dialer); elsewhere to the system's opener, as before. Only ever
// called from a person's tap or click, never on its own.

import i18next from '../i18n/config.js';
import { openExternal, isMobile } from '../core/platform.js';
import { linkVerdict, linkFailureKind, shortAddress } from './link-destination.js';

async function say(kind, url) {
  const { updateStatusMessage } = await import('../ui/chrome/status-bar.js');
  updateStatusMessage(i18next.t(`linkOpen.${kind}`, { ns: 'common', address: shortAddress(url) }), 5000);
}

/**
 * Open `url` if its address may leave the app (linkVerdict); else, or when
 * no app takes it or the open fails, say so. Resolves 'opened', 'refused',
 * 'noApp' or 'failed'; never rejects.
 * @param {string} url
 * @param {{ open?: (url: string) => Promise<void>|void, tablet?: boolean }} [options]
 */
export async function followWebLink(url, { open = openExternal, tablet = isMobile() } = {}) {
  if (!linkVerdict(url, { tablet }).ok) {
    console.warn('[links] Link address not opened:', String(url).slice(0, 80));
    await say('refused', url).catch(() => {});
    return 'refused';
  }
  try {
    await open(String(url).trim());
    return 'opened';
  } catch (e) {
    const kind = linkFailureKind(e);
    console.warn('[links] Link not opened:', kind, String(e?.message ?? e).slice(0, 120));
    await say(kind, url).catch(() => {});
    return kind;
  }
}

/** Say that a link of the drawing has an address that is not opened (no tap target is lost for it). */
export function sayLinkRefused(url) {
  return say('refused', url).catch(() => {});
}
