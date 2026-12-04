// Run drawing session: the settings the next run gets (per kind: conduit type
// and size, tray style and dimensions, wireway size ...), corner snapping and
// the run being drawn. Read by the canvas tool (tools/raceway-tool.js) and the
// options bar (RacewayBar.jsx). Settings are remembered in preferences
// (racewayKind, racewayConduit, racewayTray, racewayWireway, ...).

import { createSignal } from 'solid-js';
import { state } from '../../core/state.js';
import {
  normalizeRaceway, DEFAULT_CONDUIT, DEFAULT_TRAY, DEFAULT_WIREWAY, DEFAULT_PIPE, DEFAULT_DUCT, ALL_BEND_ANGLES, MAX_TAG_LENGTH,
  RACEWAY_KINDS,
} from '../../annotations/raceway.js';
import { VERTICAL_ANGLES, VALVES, DAMPERS } from '../../annotations/runs/fittings.js';

const prefs = () => state.preferences || {};

/** Per kind: the default run and the preference key that remembers it. */
export const KIND_DEFAULTS = Object.freeze({
  conduit: { def: DEFAULT_CONDUIT, pref: 'racewayConduit' },
  tray: { def: DEFAULT_TRAY, pref: 'racewayTray' },
  wireway: { def: DEFAULT_WIREWAY, pref: 'racewayWireway' },
  pipe: { def: DEFAULT_PIPE, pref: 'racewayPipe' },
  duct: { def: DEFAULT_DUCT, pref: 'racewayDuct' },
});

// Elbow toggles: every angle of every kind. Settings saved before the pipe
// angles existed get 22-1/2° and 11-1/4° switched on.
function initialAngles(p) {
  const saved = Array.isArray(p.racewayAngles) ? p.racewayAngles.filter((a) => ALL_BEND_ANGLES.includes(a)) : [];
  if (!saved.length) return [...ALL_BEND_ANGLES];
  return p.racewayAnglesV === 2 ? saved : [...new Set([...saved, 22.5, 11.25])];
}

function initial() {
  const p = prefs();
  const out = {
    kind: RACEWAY_KINDS.includes(p.racewayKind) ? p.racewayKind : 'conduit',
    // Corner snapping to standard elbows, relative to the previous leg.
    snapBends: p.racewaySnapBends !== false,
    angles: initialAngles(p),
    // Valve the bar's Valve button marks.
    valve: VALVES.includes(p.racewayValve) ? p.racewayValve : 'v-ball',
    // Damper the bar's Damper button marks.
    damper: DAMPERS.includes(p.racewayDamper) ? p.racewayDamper : 'd-vd',
    // Angle the Up / Down marks get (90 = a riser or drop elbow).
    vertical: VERTICAL_ANGLES.includes(p.racewayVertical) ? p.racewayVertical : 90,
    // Run ID for the next runs (circuit, feeder); not remembered.
    tag: '',
  };
  for (const [kind, { def, pref }] of Object.entries(KIND_DEFAULTS)) {
    out[kind] = normalizeRaceway({ ...def, ...(p[pref] || {}), kind });
  }
  return out;
}

const [settings, setSettingsSignal] = createSignal(initial());
// The run being drawn: point count and its live label, for the bar.
const [drawing, setDrawing] = createSignal({ points: 0, text: '', marks: {} });
export { settings, drawing, setDrawing };

/** The raceway object the next run gets. */
export function activeRaceway() {
  const s = settings();
  return s[s.kind] || s.conduit;
}

/**
 * Change settings: `kind`, per-kind patches (`conduit`, `tray`, `wireway`),
 * `snapBends`, `angles`, `vertical`, `tag`. Values are normalised
 * (raceway.js) and remembered.
 */
export function setSettings(patch) {
  const cur = settings();
  const next = { ...cur };
  if (RACEWAY_KINDS.includes(patch.kind)) next.kind = patch.kind;
  for (const kind of Object.keys(KIND_DEFAULTS)) {
    if (patch[kind]) next[kind] = normalizeRaceway({ ...cur[kind], ...patch[kind], kind });
  }
  if (typeof patch.snapBends === 'boolean') next.snapBends = patch.snapBends;
  if (typeof patch.tag === 'string') next.tag = patch.tag.slice(0, MAX_TAG_LENGTH);
  if (VERTICAL_ANGLES.includes(Number(patch.vertical))) next.vertical = Number(patch.vertical);
  if (VALVES.includes(patch.valve)) next.valve = patch.valve;
  if (DAMPERS.includes(patch.damper)) next.damper = patch.damper;
  if (Array.isArray(patch.angles)) {
    const a = ALL_BEND_ANGLES.filter((x) => patch.angles.includes(x));
    next.angles = a.length ? a : cur.angles;
  }
  setSettingsSignal(next);
  const p = prefs();
  p.racewayKind = next.kind;
  for (const [kind, { pref }] of Object.entries(KIND_DEFAULTS)) p[pref] = { ...next[kind] };
  p.racewaySnapBends = next.snapBends;
  p.racewayAngles = [...next.angles];
  p.racewayAnglesV = 2;
  p.racewayValve = next.valve;
  p.racewayDamper = next.damper;
  p.racewayVertical = next.vertical;
  import('../../core/preferences.js').then((m) => m.savePreferences?.()).catch(() => {});
}
