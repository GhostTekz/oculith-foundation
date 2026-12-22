// The snap a tool asks for. A tool that measures takes the points a
// dimension is drawn between: ends, corners and crossings come before a
// nearer midpoint, with any pointer (snap-intersections.js pickSnapCandidate,
// `aimAtEnds`). With the mouse the nearest point would win, and a few pixels
// off a dimension end that is often the midpoint of its 2-3 pt terminator
// tick: a length 1 % off that looks right. A midpoint still snaps when it is
// the only point in reach, and turning a snap kind off in the preferences
// still takes it out. Ends first is for the drawing's ticks: a point that is
// not the drawing's (a markup's end, a placed vertex, the 2D cursor) takes
// part only when it is as near as the drawing's nearest point in reach, so a
// markup drawn beside a line does not pull the pick off the line's own point
// under the pointer, and a markup end the pointer is nearest to still wins.
// Drawing and markup tools, the raceway run tool, and a count (which lands
// on a symbol), keep the nearest point.

export const AIM_AT_ENDS = Object.freeze({ aimAtEnds: true });

// Calibrate and the scale check set the scale from the drawing: the
// drawing's points come before the points of markups drawn on it (a markup
// end a fraction of a point off a grid line would set the scale off by that
// much), ends first among them. A markup point still snaps when no point of
// the drawing is in reach. Only these two picks: every other tool snaps to
// markups as before.
export const CALIBRATION_PICK = Object.freeze({ aimAtEnds: true, drawingFirst: true });

const MEASURING_TOOLS = new Set([
  'measureDistance', 'measurePolylength', 'measurePerimeter', 'measureArea', 'measureVolume', 'addHole',
  'measureAngle', 'measureArc', 'measureRadius3', 'radius', 'diameter', 'scaleMeasure', 'dimChainAdd',
  'calibrationPick',
]);

/** The snap options for tool `tool`: the ones it passes itself, else its default. */
export function snapOptionsForTool(tool, options) {
  if (options !== undefined && options !== null) return options;
  return MEASURING_TOOLS.has(tool) ? AIM_AT_ENDS : undefined;
}

// A grip of a measurement that moves a measured point (the ends of a Length,
// a vertex of a polylength, perimeter, area, angle or arc) snaps as the tool
// that made it: dragging a Length's end a few pixels off a dimension end took
// the nearest point, often its tick's midpoint, and the stored length came out
// off by the tick's half-length. Its other grips (a Length's offset and
// label), every other markup's grips, and a run's (raceway) keep the
// nearest point, as the run tool does.
const MEASUREMENT_TYPES = new Set(['measureDistance', 'measurePerimeter', 'measureArea', 'measureAngle']);

/** The snap options for dragging grip `handle` of markup `ann`. */
export function snapOptionsForGrip(ann, handle) {
  if (!ann || typeof handle !== 'string' || !MEASUREMENT_TYPES.has(ann.type) || ann.measureKind === 'raceway') return undefined;
  if (ann.type === 'measureDistance') {
    // With extension lines the leader tips are the measured points
    // (grip-lengte.js); without them the line's own ends.
    const measured = ann.leaderStartX !== undefined ? ['leader_start', 'leader_end'] : ['line_start', 'line_end'];
    return measured.includes(handle) ? AIM_AT_ENDS : undefined;
  }
  return handle.startsWith('polyline_node_') ? AIM_AT_ENDS : undefined;
}
