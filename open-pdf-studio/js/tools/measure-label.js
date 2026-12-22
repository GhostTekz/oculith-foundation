import { DISPLAY_UNITS } from '../annotations/measure-precision.js';

// A tool override applies only to this preview or to the next markup.
// 'auto' follows the status bar, so keep it out of the stored annotation.
export function withDisplayUnit(measurement, unit) {
  return unit && unit !== 'auto' && DISPLAY_UNITS.includes(unit)
    ? { ...measurement, displayUnit: unit }
    : measurement;
}

export function measureLabel(measurement, unit, format) {
  const shown = withDisplayUnit(measurement, unit);
  return {
    measureText: format(shown),
    ...(shown.displayUnit ? { measureDisplayUnit: shown.displayUnit } : {}),
  };
}
