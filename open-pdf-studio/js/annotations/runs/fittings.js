// Fittings and point marks of a run (docs/reference/editor/raceways.md):
// one registry for the label, the schedule and the CSV.
//
// A run's fittings (measureFittings) are [{ angle, count }]: `angle` is a
// number for a horizontal elbow (90, 45, ...) or a key string for everything
// else: a vertical elbow ('up', 'down45'), a mark on a point ('pull', 'jbox',
// 'cap'), or a fitting derived from a branch ('tee', 'cross', 'reducer').
// Marks are stored on the run by point index (raceway.marks); the others are
// derived from the geometry and never stored.
//
// Pure, no imports.

/** Vertical elbow angles a riser or drop can take; 'up' / 'down' are 90°. */
export const VERTICAL_ANGLES = Object.freeze([90, 60, 45, 30]);

/** The mark key of a vertical elbow: ('up', 90) → 'up', ('down', 45) → 'down45'. */
export function verticalMark(dir, angle = 90) {
  const a = VERTICAL_ANGLES.includes(Number(angle)) ? Number(angle) : 90;
  return a === 90 ? dir : `${dir}${a}`;
}

/** { dir: 'up' | 'down', angle } of a vertical mark key, or null. */
export function verticalOf(key) {
  const m = /^(up|down)(30|45|60)?$/.exec(String(key));
  return m ? { dir: m[1], angle: m[2] ? Number(m[2]) : 90 } : null;
}

const VERTICAL_KEYS = Object.freeze(VERTICAL_ANGLES.flatMap((a) => [verticalMark('up', a), verticalMark('down', a)]));

/** In-line valves a pipe run can carry, counted as marks (no symbol library). */
export const VALVES = Object.freeze(['v-gate', 'v-ball', 'v-check', 'v-prv', 'v-bfp', 'v-bfly']);
/** Dampers a duct run can carry: volume, fire, fire/smoke. */
export const DAMPERS = Object.freeze(['d-vd', 'd-fd', 'd-fsd']);

/**
 * The marks a point of each run kind can carry. 'pull' and 'jbox' end a
 * conduit pull section (the NEC bend count restarts); a vertical mark adds
 * its angle to the bends.
 */
export const MARKS_BY_KIND = Object.freeze({
  conduit: Object.freeze(['pull', 'jbox', ...VERTICAL_KEYS]),
  tray: Object.freeze([...VERTICAL_KEYS, 'cap']),
  wireway: Object.freeze([...VERTICAL_KEYS, 'cap']),
  pipe: Object.freeze([...VERTICAL_KEYS, ...VALVES, 'cleanout', 'cap']),
  duct: Object.freeze([...VERTICAL_KEYS, ...DAMPERS, 'cap']),
});

/** Every mark key any kind knows (a file may carry marks of another kind). */
export const ALL_MARKS = Object.freeze([...new Set(Object.values(MARKS_BY_KIND).flat())]);

/** Marks that start a new pull section. */
export const SECTION_MARKS = Object.freeze(['pull', 'jbox']);

/** Point marks a bar offers per kind, in button order (vertical marks take the chosen angle). */
export const BAR_MARKS = Object.freeze({
  conduit: Object.freeze(['pull', 'jbox', 'up', 'down']),
  tray: Object.freeze(['up', 'down', 'cap']),
  wireway: Object.freeze(['up', 'down', 'cap']),
  // 'valve' takes the valve chosen on the bar.
  pipe: Object.freeze(['up', 'down', 'valve', 'cleanout', 'cap']),
  // 'damper' takes the damper chosen on the bar.
  duct: Object.freeze(['up', 'down', 'damper', 'cap']),
});

/**
 * Fitting kinds in schedule order: horizontal elbows by angle, custom bends,
 * vertical elbows, boxes and caps, then the branch fittings.
 */
export const FITTING_ORDER = Object.freeze([
  90, 60, 45, 30, 22.5, 11.25, 'm90', 'm60', 'm45', 'm30', 'offset', 'custom',
  ...VERTICAL_KEYS,
  'pull', 'jbox', ...VALVES, ...DAMPERS, 'cleanout', 'cap',
  'tee', 'wye', 'combo', 'takeoff', 'cross', 'reducer', 'transition',
]);

const VERTICAL_NAMES = Object.fromEntries(VERTICAL_KEYS.map((k) => {
  const v = verticalOf(k);
  return [k, `${v.angle}° ${v.dir}`];
}));

/** Short English names (label and schedule columns). */
export const FITTING_NAMES = Object.freeze({
  custom: 'custom', ...VERTICAL_NAMES,
  pull: 'pull box', jbox: 'junction box', cap: 'end cap',
  'v-gate': 'gate valve', 'v-ball': 'ball valve', 'v-check': 'check valve', 'v-prv': 'PRV',
  'v-bfp': 'backflow preventer', 'v-bfly': 'butterfly valve', cleanout: 'cleanout',
  m90: '90° mitered', m60: '60° mitered', m45: '45° mitered', m30: '30° mitered', offset: 'offset',
  'd-vd': 'volume damper', 'd-fd': 'fire damper', 'd-fsd': 'fire/smoke damper',
  tee: 'tee', wye: 'wye', combo: 'combo wye', takeoff: 'takeoff', cross: 'cross', reducer: 'reducer',
  transition: 'transition',
});

/** Schedule column titles (capitalised). */
export const FITTING_TITLES = Object.freeze({
  custom: 'Custom', ...VERTICAL_NAMES,
  pull: 'Pull box', jbox: 'Junction box', cap: 'End cap',
  'v-gate': 'Gate valve', 'v-ball': 'Ball valve', 'v-check': 'Check valve', 'v-prv': 'PRV',
  'v-bfp': 'Backflow preventer', 'v-bfly': 'Butterfly valve', cleanout: 'Cleanout',
  m90: '90° mitered', m60: '60° mitered', m45: '45° mitered', m30: '30° mitered', offset: 'Offset',
  'd-vd': 'Volume damper', 'd-fd': 'Fire damper', 'd-fsd': 'Fire/smoke damper',
  tee: 'Tee', wye: 'Wye', combo: 'Combo wye', takeoff: 'Takeoff', cross: 'Cross', reducer: 'Reducer',
  transition: 'Transition',
});

/** A fitting key as stored: a number for an elbow angle, else the key string. */
export function fittingKey(angle) {
  if (typeof angle === 'number') return angle;
  const s = String(angle ?? '');
  return /^\d+(?:\.\d+)?$/u.test(s) ? Number(s) : s;
}

/** True for a fitting key a file may carry: an angle or a short known-shaped key. */
export function validFittingKey(angle) {
  const k = fittingKey(angle);
  if (typeof k === 'number') return Number.isFinite(k) && k > 0 && k <= 180;
  return /^[a-z][a-z0-9-]{0,23}$/iu.test(k);
}

/** The name of a fitting key in a label: '90°', '45° up', 'pull box'. */
export function fittingName(angle) {
  const k = fittingKey(angle);
  return FITTING_NAMES[k] || (typeof k === 'number' ? `${k}°` : String(k));
}

/** The schedule column title of a fitting key. */
export function fittingTitle(angle) {
  const k = fittingKey(angle);
  return FITTING_TITLES[k] || (typeof k === 'number' ? `${k}°` : String(k));
}

/** Sort rank of a fitting key (unknown keys last, in insertion order). */
export function fittingRank(angle) {
  const i = FITTING_ORDER.indexOf(fittingKey(angle));
  return i === -1 ? FITTING_ORDER.length : i;
}
