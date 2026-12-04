// Duct runs: shapes, catalogue sizes, elbow radius, surface area and hanger
// spacing (docs/reference/editor/pipe-and-duct-runs.md).
//
// Duct is sized by its inside dimensions in inches: rectangular W × H (W is
// the width seen in plan), round Ø, flat oval major × minor. Sheet metal
// material and gauge are entered values, not looked up. Elbow radii follow
// common SMACNA practice: a radius elbow has a centre-line radius of 1 × the
// width (rectangular) or 1.5 × the diameter (round); a mitered elbow has a
// square throat with turning vanes. Pure data and arithmetic, no imports.

export const DUCT_SHAPES = Object.freeze(['rect', 'round', 'oval']);
export const DUCT_SHAPE_LABELS = Object.freeze({ rect: 'Rectangular', round: 'Round', oval: 'Flat oval' });

/** Rectangular sides offered on the bar (any size can be typed in Properties). */
export const RECT_SIDES = Object.freeze([4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 40, 42, 48, 54, 60, 72]);
/** Round diameters offered on the bar. */
export const ROUND_DIAMETERS = Object.freeze([3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30, 32, 34, 36, 40, 42, 48, 54, 60]);

/** Elbow styles: radius (smooth) or mitered with turning vanes. */
export const ELBOW_STYLES = Object.freeze(['radius', 'mitered']);

/** Liner and insulation thicknesses offered (in). */
export const DUCT_LINER_THICKNESSES = Object.freeze([0.5, 1, 1.5, 2]);

/** Default hanger spacing (ft) of duct; set the job's spacing per run. */
export const DUCT_HANGER_FT = 10;

/** Width (in) a duct shows in plan: its width, or its diameter. */
export function ductPlanWidthIn(rw) {
  return rw?.shape === 'round' ? Number(rw.diaIn) || 0 : Number(rw?.widthIn) || 0;
}

/** Perimeter (in) of the duct section: the sheet metal per unit of length. */
export function ductPerimeterIn(rw, grow = 0) {
  const g = Math.max(0, Number(grow) || 0) * 2;
  if (rw?.shape === 'round') return Math.PI * ((Number(rw.diaIn) || 0) + g);
  const a = (Number(rw?.widthIn) || 0) + g, b = (Number(rw?.heightIn) || 0) + g;
  if (rw?.shape === 'oval') {
    const major = Math.max(a, b), minor = Math.min(a, b);
    return Math.PI * minor + 2 * (major - minor);
  }
  return 2 * (a + b);
}

/** Cross-section area (in²), to compare sizes (a transition, a takeoff). */
export function ductSectionIn2(rw) {
  if (rw?.shape === 'round') return Math.PI * (Number(rw.diaIn) || 0) ** 2 / 4;
  const a = Number(rw?.widthIn) || 0, b = Number(rw?.heightIn) || 0;
  if (rw?.shape === 'oval') {
    const major = Math.max(a, b), minor = Math.min(a, b);
    return Math.PI * minor ** 2 / 4 + minor * (major - minor);
  }
  return a * b;
}

/** Centre-line radius (in) of a duct elbow: 0 for mitered. */
export function ductElbowRadiusIn(rw) {
  if (rw?.elbowStyle === 'mitered') return 0;
  return rw?.shape === 'round' ? 1.5 * (Number(rw.diaIn) || 0) : ductPlanWidthIn(rw);
}
