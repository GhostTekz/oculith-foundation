// The units a sheet writes its scales in, from the scale notes read off it
// (scale-proposals.js): 'imperial' (1/8" = 1'-0", 1" = 20'), 'metric'
// (1:100), or null when the sheet and the set say nothing either way.
// Calibrate opens Set Scale in these units on a sheet that has no scale.

/** 'imperial' or 'metric' for one proposal, null for none. */
function systemOf(p) {
  if (!p || !(Number(p.ratio) > 0)) return null;
  return p.imperial === true ? 'imperial' : 'metric';
}

function countPage(entry, tally) {
  for (const p of [entry?.pageScale, ...(entry?.views || [])]) {
    const s = systemOf(p);
    if (s) tally[s] += 1;
  }
}

function verdict(tally) {
  if (tally.imperial > tally.metric) return 'imperial';
  if (tally.metric > tally.imperial) return 'metric';
  return null;
}

/**
 * The unit system of page `pageNum` of `doc`: its own notes first, else the
 * other pages' by majority; null when nothing decides.
 * @param {{scaleProposals?: Record<number, {pageScale?: object|null, views?: object[]}>}|null|undefined} doc
 * @param {number} pageNum
 * @returns {'imperial'|'metric'|null}
 */
export function sheetUnitSystem(doc, pageNum) {
  const all = doc?.scaleProposals;
  if (!all) return null;
  const own = { imperial: 0, metric: 0 };
  countPage(all[pageNum], own);
  const fromPage = verdict(own);
  if (fromPage) return fromPage;
  const rest = { imperial: 0, metric: 0 };
  for (const [page, entry] of Object.entries(all)) if (Number(page) !== pageNum) countPage(entry, rest);
  return verdict(rest);
}
