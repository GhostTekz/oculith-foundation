// Reading the sheet number and title out of a title block, for the review
// list of "name the sheets" (sheet-names.js). The operator marks a box round
// the number (and one round the title) on one sheet; the boxes become a
// title block template (title-block-template.js), which tells by the page
// size and the fixed words around the boxes which pages have that layout,
// and the same boxes are read on those pages.
//
// A read is exact or it is empty, and a read that may be wrong says so:
// - only selectable text is read (no OCR): a page without text gives
//   nothing ('noText');
// - a page no template fits gives nothing ('layout');
// - a text run counts when its centre is in the box, as a whole, in the
//   order it is read on the sheet (along the direction the text runs, so a
//   title block set on its side reads in its own order);
// - runs that follow each other without a gap are joined without a space
//   ("E-" + "201" is E-201), runs a space apart with one;
// - when a run crosses the edge of the box along its reading direction
//   (a quarter of it or more on the wrong side), or the box holds text in
//   more than one direction, the row is doubtful ('edge', 'mixed').
// Nothing here guesses a character.
//
// Pure: PDF.js text items and a viewport in, plain data out.

import { regionOnPage, textItemBox } from '../pdf/region-text.js';
import { chooseTitleBlockTemplate, matchTitleBlockTemplate, sameSheetSize, stripFieldCaption } from './title-block-template.js';

/** Two runs on a line closer than this share of the text height are one word. */
export const JOIN_GAP = 0.15;
/** A run with less than this share of its length in the box is cut by the box. */
export const INSIDE_SHARE = 0.75;
/** A run outside the box with more than this share of its length in it is cut too. */
export const OUTSIDE_SHARE = 0.25;

const tidy = (value) => String(value ?? '').replace(/\s+/gu, ' ').trim();

/**
 * The non-blank text items of a page as runs in model space (the viewport
 * at scale 1): `{ str, box, start, end, dir, h }`. `start` and `end` are the
 * ends of the baseline, `dir` the direction the text runs in degrees on the
 * sheet as shown (0 left to right, 90 downwards, 270 upwards; to the nearest
 * 5), `h` the text height.
 */
export function orientedRuns(items, viewport) {
  const runs = [];
  for (const item of items || []) {
    if (!item?.str || !item.str.trim()) continue;
    const box = textItemBox(item, viewport);
    if (!box) continue;
    const t = item.transform;
    const len = Math.hypot(t[0], t[1]);
    if (!(len > 0)) continue;
    const ax = t[0] / len;
    const ay = t[1] / len;
    const width = Number(item.width) || 0;
    const start = viewport.convertToViewportPoint(t[4], t[5]);
    const end = viewport.convertToViewportPoint(t[4] + ax * width, t[5] + ay * width);
    // The direction also for a run of no width (a font without widths).
    const ahead = viewport.convertToViewportPoint(t[4] + ax, t[5] + ay);
    const angle = Math.atan2(ahead[1] - start[1], ahead[0] - start[0]) * 180 / Math.PI;
    const dir = ((Math.round(angle / 5) * 5) % 360 + 360) % 360;
    const h = Number(item.height) || Math.hypot(t[2], t[3]) || Math.min(box.width, box.height);
    runs.push({ str: item.str, box, start: [start[0], start[1]], end: [end[0], end[1]], dir, h });
  }
  return runs;
}

const centre = (box) => [box.x + box.width / 2, box.y + box.height / 2];
const inRect = (p, rect) => p[0] >= rect.x && p[0] <= rect.x + rect.width && p[1] >= rect.y && p[1] <= rect.y + rect.height;

// The share of a run's length that lies in the box, along the axis the run
// follows most (a run of no length counts by its centre), and whether the
// run is level with the box across that axis.
function along(run, rect) {
  const rad = run.dir * Math.PI / 180;
  const horizontal = Math.abs(Math.cos(rad)) >= Math.abs(Math.sin(rad));
  const c = centre(run.box);
  const [lo, size, rlo, rsize, across, alo, asize] = horizontal
    ? [run.box.x, run.box.width, rect.x, rect.width, c[1], rect.y, rect.height]
    : [run.box.y, run.box.height, rect.y, rect.height, c[0], rect.x, rect.width];
  const level = across >= alo && across <= alo + asize;
  if (!(size > 0)) return { share: inRect(c, rect) ? 1 : 0, level };
  const overlap = Math.max(0, Math.min(lo + size, rlo + rsize) - Math.max(lo, rlo));
  return { share: overlap / size, level };
}

/**
 * The text in `rect` (model space) of a page's runs: `{ text, doubt }`.
 * `doubt` is null, 'edge' or 'mixed' (see the top of this file). An empty
 * text with doubt 'edge' means the box cut the only text there was.
 */
export function readRegionText(runs, rect) {
  const taken = [];
  let edge = false;
  for (const run of runs || []) {
    if (!run?.box || !String(run.str ?? '').trim()) continue;
    const a = along(run, rect);
    if (inRect(centre(run.box), rect)) {
      taken.push(run);
      if (a.share < INSIDE_SHARE) edge = true;
    } else if (a.level && a.share > OUTSIDE_SHARE) edge = true;
  }
  if (!taken.length) return { text: '', doubt: edge ? 'edge' : null };
  // The direction most of the text has; the rest is read in it too, flagged.
  const count = new Map();
  for (const run of taken) count.set(run.dir, (count.get(run.dir) || 0) + String(run.str).trim().length);
  const dir = [...count].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
  const mixed = count.size > 1;
  const rad = dir * Math.PI / 180;
  const u = [Math.cos(rad), Math.sin(rad)];   // along the text
  const v = [-u[1], u[0]];                    // to the next line
  const dot = (p, d) => p[0] * d[0] + p[1] * d[1];
  const placed = taken.map((run) => {
    const a0 = dot(run.start, u);
    const a1 = dot(run.end, u);
    return { run, line: dot(centre(run.box), v), from: Math.min(a0, a1), to: Math.max(a0, a1) };
  }).sort((x, y) => x.line - y.line);
  const lines = [];
  for (const p of placed) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(p.line - last.at) <= Math.max(last.h, p.run.h) / 2) last.items.push(p);
    else lines.push({ at: p.line, h: p.run.h, items: [p] });
  }
  const text = lines.map((line) => {
    const items = line.items.sort((x, y) => x.from - y.from);
    let out = '';
    items.forEach((p, i) => {
      const str = String(p.run.str);
      if (i > 0) {
        const prev = items[i - 1];
        const gap = p.from - prev.to;
        const spaced = /\s$/u.test(out) || /^\s/u.test(str) || gap > JOIN_GAP * Math.max(prev.run.h, p.run.h);
        if (spaced) out += ' ';
      }
      out += str;
    });
    return out;
  }).join(' ');
  return { text: tidy(text), doubt: mixed ? 'mixed' : edge ? 'edge' : null };
}

/**
 * The part of the page a template looks at, as fractions of the page: its
 * boxes and the surroundings its fixed words come from, with room for the
 * tolerance of the match. Runs elsewhere on a page need not be kept.
 */
export function templateKeepArea(template) {
  const boxes = Object.values(template?.fields || {});
  if (!boxes.length) return null;
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  const padX = Math.max((right - left) * 0.5, 0.05) + 0.05;
  const padY = Math.max((bottom - top) * 0.5, 0.05) + 0.05;
  return { x: left - padX, y: top - padY, width: right - left + 2 * padX, height: bottom - top + 2 * padY };
}

/** The runs whose box touches one of `areas` (fractions) on a page of `width` x `height`. */
export function runsInAreas(runs, areas, width, height) {
  const rects = (areas || []).filter(Boolean).map((a) => regionOnPage(a, width, height));
  if (!rects.length) return [];
  return (runs || []).filter((run) => run?.box && rects.some((r) => run.box.x <= r.x + r.width && run.box.x + run.box.width >= r.x
    && run.box.y <= r.y + r.height && run.box.y + run.box.height >= r.y));
}

/**
 * `template` with only the fixed words that are fixed in this set. A
 * template takes the words around its boxes on the sheet it was marked on;
 * some of them belong to that sheet only (its title when no title box was
 * marked, a name, a note). A word counts as fixed when it stands at its
 * place on at least 60 % of the pages the most common word stands on; when
 * no word is on any other page of that size, all are kept, and the template
 * then fits the sheet it was marked on and no other.
 * @param {object} template
 * @param {Array<{width:number,height:number,runs:object[]}>} pages
 */
export function stableAnchors(template, pages) {
  const anchors = template?.anchors || [];
  if (anchors.length < 2) return template;
  const same = (pages || []).filter((page) => page && !page.error && sameSheetSize(template.size, page));
  const counts = anchors.map((anchor) => same.filter((page) => matchTitleBlockTemplate({ ...template, anchors: [anchor] }, page).matches).length);
  const most = Math.max(0, ...counts);
  if (most < 2) return template;
  const kept = anchors.filter((_, i) => counts[i] >= 0.6 * most);
  return kept.length === anchors.length ? template : { ...template, anchors: kept };
}

/**
 * One page's row for the review list from the templates:
 * `{ page, number, title, reason, doubt, templateId }`. `page` is
 * `{ page, width, height, runs, hasText }` or `{ page, error }`.
 */
export function readSheetRow(page, templates) {
  const row = { page: page.page, number: '', title: '', reason: null, doubt: null, templateId: null };
  if (page.error) return { ...row, reason: 'unread' };
  if (!page.hasText) return { ...row, reason: 'noText' };
  const { template } = chooseTitleBlockTemplate(templates, page);
  if (!template) return { ...row, reason: 'layout' };
  row.templateId = template.id;
  const read = (field) => {
    if (!template.fields[field]) return { text: '', doubt: null };
    const found = readRegionText(page.runs, regionOnPage(template.fields[field], page.width, page.height));
    return { text: tidy(stripFieldCaption(field, found.text)), doubt: found.doubt };
  };
  const number = read('label');
  const title = read('title');
  row.number = number.text;
  row.title = title.text;
  row.doubt = number.doubt || title.doubt;
  return row;
}

/** The rows of every page (`pages` in page order), see readSheetRow. */
export function readSheetRows(pages, templates) {
  return (pages || []).map((page) => readSheetRow(page, templates));
}
