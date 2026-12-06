// "Name the sheets" on a tablet, step by step:
//   offer    when a set of more than five pages opens without names, one bar
//            asks; "Not now" is remembered for that drawing;
//   number   drag a box round the sheet number on the sheet shown; what the
//            box reads on this sheet is shown at once, and a new drag
//            replaces it;
//   title    the same for the title, or skip;
//   reading  every page is read with the boxes (title-block-read.js), with
//            progress and Cancel;
//   review   the list of every page (SheetNamesDialog.jsx); nothing is kept
//            before Apply there.
// A set with a second title block layout: the review list sends the
// operator to a sheet the first boxes did not fit, to mark that one too.
//
// The bar is components/tablet/SheetNamingBar.jsx; this module holds the
// steps and what was read so far (the session).

import { createSignal } from 'solid-js';
import { getActiveDocument, getPageRotation, state } from '../core/state.js';
import { yieldToMain } from '../core/yield-to-main.js';
import { modelViewport, regionFractions } from '../pdf/region-text.js';
import { createTitleBlockTemplate } from './title-block-template.js';
import { orientedRuns, readRegionText, readSheetRow, runsInAreas, stableAnchors, templateKeepArea } from './title-block-read.js';
import { stripFieldCaption } from './title-block-template.js';
import { bumpSheetNames } from './sheet-names-state.js';

const [flow, setFlow] = createSignal(null);
/**
 * The step on screen, or null:
 *   { step: 'offer', unnamed, pageCount, doc }
 *   { step: 'number' | 'title', read: null | { text, doubt }, other: boolean }
 *   { step: 'reading', done, total }
 */
export const namingFlow = flow;

let session = null; // { doc, rows, templates, pages: Map, abort }
let answer = null;  // resolves the step on screen

const app = () => import('./sheet-names-app.js');
const status = async (key, vars = {}, ms = 6000) => {
  const [{ default: i18next }, { updateStatusMessage }] = await Promise.all([import('../i18n/config.js'), import('../ui/chrome/status-bar.js')]);
  updateStatusMessage(i18next.t(`sheetNames.${key}`, { ns: 'common', ...vars }), ms);
};

/** A page as the reader takes it: `{ page, width, height, runs, hasText }` (all its runs). */
async function readPage(pdfDoc, pageNumber) {
  const page = await pdfDoc.getPage(pageNumber);
  const viewport = modelViewport(page, 0);
  const { items } = await page.getTextContent();
  return { page: pageNumber, width: viewport.width, height: viewport.height, runs: orientedRuns(items, viewport),
    hasText: items.some((item) => item.str && item.str.trim()) };
}

/**
 * Read `pageNumbers` of a PDF.js document for the templates: per page only
 * the runs near the templates' boxes are kept. Yields to the page between
 * pages; stops when `signal` is aborted (resolves to null).
 * @returns {Promise<Map<number, object>|null>}
 */
export async function readSheetPages(pdfDoc, pageNumbers, templates, { signal = null, onProgress = null } = {}) {
  const areas = templates.map(templateKeepArea);
  const out = new Map();
  let done = 0;
  for (const p of pageNumbers) {
    if (signal?.aborted) return null;
    try {
      const page = await readPage(pdfDoc, p);
      out.set(p, { ...page, runs: runsInAreas(page.runs, areas, page.width, page.height) });
    } catch (e) {
      out.set(p, { page: p, error: String(e?.message || e) });
    }
    done++;
    onProgress?.(done, pageNumbers.length);
    await yieldToMain();
  }
  return signal?.aborted ? null : out;
}

function ask(step) {
  return new Promise((resolve) => { answer = resolve; setFlow(step); });
}

/** The bar's buttons: 'use', 'skip', 'cancel', 'yes', 'no'. */
export function answerNamingFlow(value) {
  const resolve = answer;
  answer = null;
  resolve?.(value);
}

/** When a drawing has opened (pdf/loader.js): offer naming once, on a tablet. */
export async function offerNamingOnOpen(doc) {
  try {
    const { sheetNamesOnScreen, namingOfferFor, dismissNaming } = await app();
    if (!sheetNamesOnScreen()) return false;
    // The drawing's bookmarks are read now: the lists on screen that asked
    // for its names before (the page field asks as soon as the PDF is open)
    // ask again, and the panes that list by sheet get them.
    bumpSheetNames(doc);
    if (flow() || session || doc?._namingOffered || getActiveDocument() !== doc) return false;
    const offer = await namingOfferFor(doc);
    if (!offer.offer || flow() || getActiveDocument() !== doc) return false;
    // Once per opened drawing: a save or a tab switch does not ask again.
    doc._namingOffered = true;
    const reply = await ask({ step: 'offer', unnamed: offer.unnamed, pageCount: offer.pageCount, doc });
    setFlow(null);
    if (reply === 'no') void dismissNaming(doc);
    if (reply === 'yes' && getActiveDocument() === doc) void nameFromTitleBlock();
    return true;
  } catch (e) {
    console.warn('[sheet names] offer failed:', e?.message ?? e);
    setFlow(null);
    return false;
  }
}

/** The rows of the review list from the names the drawing has now. */
async function currentRows(doc) {
  const { documentSheetNames } = await app();
  const names = await documentSheetNames(doc);
  return names.numbers.map((number, i) => ({
    page: i + 1, number, title: names.titles[i] || '', reason: null, doubt: null, edited: false,
    was: { number, title: names.titles[i] || '' },
  }));
}

/** Open the review list with the names as they are (typing by hand). */
export async function openSheetNames() {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc || flow()) return;
  session = { doc, rows: await currentRows(doc), templates: [], pages: new Map(), abort: null };
  showReview();
}

async function showReview() {
  const { openDialog } = await import('../solid/stores/dialogStore.js');
  openDialog('sheet-names', { session });
}

/** The session behind the review list (rows, layouts), or null. */
export const namingSession = () => session;

/** The review list was closed without Apply, or applied. */
export function endNamingSession() {
  session?.abort?.abort();
  session = null;
}

// One box step ('number' or 'title'): the box layer is on until the bar
// answers. Resolves to { box, read } | 'skip' | 'cancel'.
async function boxStep(step, sourcePage, other) {
  const { startBoxPicking } = await import('../tools/sheet-box-pick.js');
  let last = null;
  const field = step === 'number' ? 'label' : 'title';
  const stop = startBoxPicking((box) => {
    // Another sheet came on screen meanwhile: its box is not this layout's.
    if (box.page !== sourcePage.page) { void status('otherSheet', { page: sourcePage.page }); return; }
    const found = readRegionText(sourcePage.runs, box.rect);
    last = { box, read: { text: stripFieldCaption(field, found.text).replace(/\s+/gu, ' ').trim(), doubt: found.doubt } };
    setFlow({ step, read: last.read, other });
  });
  try {
    const reply = await ask({ step, read: null, other });
    if (reply === 'use' && last?.read.text) return last;
    return reply === 'skip' ? 'skip' : 'cancel';
  } finally {
    stop();
  }
}

/**
 * Mark the title block on the sheet shown and read every page that still
 * needs it; then the review list. Started from the offer, the command and
 * the review list's "read from the title block".
 * @param {{ rows?: object[], other?: boolean }} [from]  the review list's
 *   rows as they stand; `other`: mark a further layout for the pages no
 *   marked layout fits (else the title block is marked anew for every page)
 */
export async function nameFromTitleBlock(from = {}) {
  const doc = getActiveDocument();
  if (!doc?.pdfDoc || flow()) return;
  if (!session || session.doc !== doc) session = { doc, rows: await currentRows(doc), templates: [], pages: new Map(), abort: null };
  if (from.rows) session.rows = from.rows;
  const marked = session.templates.length;
  if (!from.other) { session.templates = []; session.pages = new Map(); }
  const back = async (key = null, vars = {}) => {
    setFlow(null);
    if (key) await status(key, vars);
    // The review list had rows already (a second layout, or typing): back to it.
    if (session && (marked || from.rows)) showReview(); else endNamingSession();
  };
  try {
    const pageNumber = doc.currentPage || 1;
    if ((getPageRotation(pageNumber) || 0) % 360 !== 0) return back('turned');
    const other = session.templates.length > 0;
    const source = await readPage(doc.pdfDoc, pageNumber);
    if (!source.hasText) return back('noTextHere');

    const number = await boxStep('number', source, other);
    if (number === 'cancel' || number === 'skip' || getActiveDocument() !== doc) return back('cancelled');
    const title = await boxStep('title', source, other);
    if (title === 'cancel' || getActiveDocument() !== doc) return back('cancelled');

    const fields = { label: number.box.rect };
    if (title !== 'skip') fields.title = title.box.rect;
    if (!regionFractions(fields.label, source.width, source.height)) return back('cancelled');
    let template = createTitleBlockTemplate({
      name: `Layout ${session.templates.length + 1}`, width: source.width, height: source.height, fields,
      runs: source.runs,
    });

    // Every page on the first layout; on a later one, the pages no layout fits yet.
    const numPages = doc.pdfDoc.numPages;
    const wanted = other
      ? session.rows.filter((row) => row.reason === 'layout' && !row.edited).map((row) => row.page)
      : Array.from({ length: numPages }, (_, i) => i + 1);
    if (!wanted.includes(pageNumber)) wanted.unshift(pageNumber);
    const abort = new AbortController();
    session.abort = abort;
    setFlow({ step: 'reading', done: 0, total: wanted.length });
    answer = (value) => { if (value === 'cancel') abort.abort(); };
    const started = performance.now();
    const pages = await readSheetPages(doc.pdfDoc, wanted, [template], {
      signal: abort.signal,
      onProgress: (done, total) => setFlow({ step: 'reading', done, total }),
    });
    answer = null;
    session.abort = null;
    if (!pages || getActiveDocument() !== doc || !state.documents.includes(doc)) return back('cancelled');
    session.lastRead = { pages: wanted.length, ms: Math.round(performance.now() - started) };

    template = stableAnchors(template, [...pages.values()]);
    session.templates.push(template);
    for (const [p, page] of pages) session.pages.set(p, page);
    const byPage = new Map(session.rows.map((row) => [row.page, row]));
    for (const p of wanted) {
      const row = byPage.get(p);
      if (!row || row.edited) continue;
      const read = readSheetRow(pages.get(p), other ? [template] : session.templates);
      if (read.number || read.title) Object.assign(row, { number: read.number, title: read.title, reason: read.reason, doubt: read.doubt });
      // Nothing read: the name the page had before any read stays, with the
      // reason shown when it has none.
      else Object.assign(row, { number: row.was?.number || '', title: row.was?.title || '', reason: read.reason, doubt: read.doubt });
    }
    setFlow(null);
    showReview();
  } catch (e) {
    console.warn('[sheet names] reading failed:', e?.message ?? e);
    answer = null;
    return back('failed');
  }
}

/** Go to the first sheet no marked layout fits, to mark its title block. */
export async function markOtherLayout(rows) {
  const doc = getActiveDocument();
  if (!session || session.doc !== doc) return;
  session.rows = rows;
  const target = rows.find((row) => row.reason === 'layout' && !row.edited);
  if (target && target.page !== doc.currentPage) {
    const { goToPage } = await import('../pdf/renderer.js');
    await goToPage(target.page);
  }
  await nameFromTitleBlock({ rows, other: true });
}

/**
 * Apply the review list (sheet-names-app.js applySheetNames) and say what
 * happened, with Undo. Resolves to whether the names were kept.
 */
export async function applyReview(rows, where) {
  const doc = session?.doc;
  if (!doc) return false;
  const [{ applySheetNames }, { reviewCounts }, { default: i18next }, { showSnackbar }] = await Promise.all([
    app(), import('./sheet-names.js'), import('../i18n/config.js'), import('../ui/chrome/snackbar.js'),
  ]);
  const result = await applySheetNames(doc, rows, { where });
  const t = (key, vars = {}) => i18next.t(`sheetNames.${key}`, { ns: 'common', ...vars });
  if (!result.ok) {
    showSnackbar({ text: t('notKept') });
    return false;
  }
  const counts = reviewCounts(rows);
  const said = counts.need ? t('result', counts) : t('resultAll', counts);
  showSnackbar({
    text: where === 'device' ? `${said} ${t('deviceNote')}` : said,
    actions: [{ id: 'undo', label: i18next.t('undo', { ns: 'common' }), run: async () => { if (await result.undo()) await status('undone'); } }],
    ms: 12000,
  });
  endNamingSession();
  return true;
}
