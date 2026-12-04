// Company tablet presets: Android managed configurations
// (xml/app_restrictions.xml, FieldPlugin.restrictions). An EMM or device
// policy app sets them; each one set overrides the user's preference, is
// shown as "Set by your organisation" and cannot be changed in the app.
// Hidden tools leave the menus, toolbars and palette. Nothing is sent
// anywhere: the values come from the device's own policy.

import { createSignal } from 'solid-js';

/** Preference keys a preset may set, with their allowed values. */
const CHOICES = {
  gloveMode: { on: true, off: false },
  checkForUpdatesOnStart: { on: true, off: false },
  keepScreenAwake: { on: true, off: false },
  fingerDraw: { auto: 'auto', always: 'always', never: 'never' },
  tabletHand: { right: 'right', left: 'left' },
  measureDisplayUnit: { auto: 'auto', 'ft-in': 'ft-in', in: 'in', ft: 'ft', mm: 'mm', cm: 'cm', m: 'm' },
};
export const MANAGED_KEYS = Object.freeze(Object.keys(CHOICES));
const MAX_HIDDEN = 300;

/**
 * The presets from the raw values (strings): { prefs: { key: value },
 * hidden: ['tools.markup.pen', 'tools.raceway.'] }. Unknown keys, 'unset'
 * and invalid values are ignored. Pure (tested).
 */
export function parseManaged(raw) {
  const prefs = {};
  for (const [key, choices] of Object.entries(CHOICES)) {
    const v = String(raw?.[key] ?? '').trim().toLowerCase();
    if (v && v !== 'unset' && Object.hasOwn(choices, v)) prefs[key] = choices[v];
  }
  const hidden = [...new Set(String(raw?.hiddenTools ?? '').split(/[\s,;]+/u)
    .map((s) => s.trim()).filter((s) => /^[a-z][A-Za-z0-9.]{1,80}$/u.test(s)))].slice(0, MAX_HIDDEN);
  return { prefs, hidden };
}

/** Whether a command id is hidden by the preset list (an id ending in '.' is a prefix). */
export function isHiddenBy(hidden, id) {
  return (hidden || []).some((h) => (h.endsWith('.') ? id.startsWith(h) : id === h));
}

const [managed, setManaged] = createSignal({ prefs: {}, hidden: [] });
export { managed };

/** Whether `key` is set by the organisation. */
export const isManaged = (key) => Object.hasOwn(managed().prefs, key);

/** Writes the managed values over `prefs` (in place); returns whether anything changed. */
export function enforceManaged(prefs, m = managed()) {
  if (!prefs) return false;
  let changed = false;
  for (const [key, value] of Object.entries(m.prefs)) {
    if (prefs[key] !== value) { prefs[key] = value; changed = true; }
  }
  return changed;
}

let hiddenRemoved = [];

async function applyHidden(hidden) {
  const registry = await import('../solid/commands/registry.js');
  // Bring back commands a previous preset hid and this one does not.
  for (const cmd of hiddenRemoved) {
    if (!isHiddenBy(hidden, cmd.id) && !registry.getCommand(cmd.id)) registry.registerCommand(cmd);
  }
  hiddenRemoved = hiddenRemoved.filter((c) => isHiddenBy(hidden, c.id));
  for (const cmd of registry.listCommands()) {
    if (isHiddenBy(hidden, cmd.id)) {
      hiddenRemoved.push(cmd);
      registry.unregisterCommand(cmd.id);
    }
  }
}

/** Reads the presets and applies them. Safe to call again (a change while running). */
export async function refreshManagedConfig() {
  const { fieldOp, fieldAvailable } = await import('../mobile/field-bridge.js');
  if (!fieldAvailable()) return managed();
  let raw = {};
  try { raw = (await fieldOp('restrictions', {}))?.values || {}; } catch { raw = {}; }
  const next = parseManaged(raw);
  setManaged(next);
  const { state } = await import('./state.js');
  if (enforceManaged(state.preferences, next)) {
    const [{ applyTabletPreferences }] = await Promise.all([import('../solid/stores/tabletStore.js')]);
    applyTabletPreferences(state.preferences);
    window.dispatchEvent(new Event('ocudraw:keep-awake-changed'));
  }
  await applyHidden(next.hidden);
  return next;
}

/** At start on a tablet: apply now and follow changes the policy app makes. */
export async function installManagedConfig() {
  await refreshManagedConfig();
  window.addEventListener('ocudraw:restrictions-changed', () => { refreshManagedConfig().catch(() => {}); });
}
