// /OPS_MeasureExtra (or /OPS_RunV1 for a newer run): the plan-review measurement extras (kind, depth, slope,
// segments, centroid, caption and the computed values) as one private JSON
// text key on the measurement's own PDF annotation. See
// annotations/measure-extras.js; the loader reads it in loader/meet-extra.js.

import { PDFName } from 'pdf-lib';
import { pdfTextString } from './pdf-text.js';
import { measureExtrasKey, measureExtrasToJson } from '../../annotations/measure-extras.js';

/**
 * Writes the key when `ann` uses an extra; returns true when written. A run
 * that editors from before the MEP runs would coerce goes under /OPS_RunV1
 * instead (measure-extras.js RUN_KEY), which they carry through a save.
 */
export function schrijfMeetExtra(annotDict, ann) {
  if (!annotDict || typeof annotDict.set !== 'function') return false;
  const json = measureExtrasToJson(ann);
  if (!json) return false;
  annotDict.set(PDFName.of(measureExtrasKey(ann)), pdfTextString(json));
  return true;
}
