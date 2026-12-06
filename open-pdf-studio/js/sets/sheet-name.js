// The name of a sheet as the Sheets panel and Go to Sheet show it: the
// drawing set's sheet number and title ("E-101 Lighting Plan Level 1"),
// else the PDF page label ("E-101"), else "Page N". Used by the punch
// report, the Issues list and, on a tablet, the sheet chip, the sheet index
// and the Markups pane's sheet headers.
//
// On a tablet what is shown on screen (the Issues list, the chip, the index,
// the pane's headers) also shows what was found for pages the PDF does not
// label, with a title (sheet-names-app.js). A report that leaves the app (the
// punch report) names a page by the drawing set and the PDF's own labels
// only: `written: true`.

const key = (v) => String(v ?? '').trim().replaceAll('\\', '/').toLocaleLowerCase();
const clean = (v) => String(v ?? '').trim();

/**
 * One page's sheet number and title, apart ('' when not known): the drawing
 * set's, else the PDF page label as the number and the drawing's own title
 * for the sheet (`titles`, one per page). Every name shown comes from here,
 * so a new source of names belongs here too.
 */
export function sheetPartsOf({ register = [], filePath = '', labels = null, titles = null, page }) {
  const sheet = filePath ? register.find((s) => key(s.filePath) === key(filePath) && Number(s.page) === page) : null;
  const number = clean(sheet?.label);
  const title = clean(sheet?.title);
  if (number || title) return { number, title };
  const label = clean(labels?.[page - 1]);
  return { number: label && label !== String(page) ? label : '', title: clean(titles?.[page - 1]) };
}

/**
 * One page's name. register: the drawing set's sheets ([{ label, title,
 * filePath, page }]); labels: the PDF page labels; titles: the drawing's own
 * sheet titles (one per page); pageN(page) the fallback.
 */
export function sheetNameOf({ register = [], filePath = '', labels = null, titles = null, page, pageN = (p) => `Page ${p}` }) {
  const { number, title } = sheetPartsOf({ register, filePath, labels, titles, page });
  return [number, title].filter(Boolean).join(' ') || pageN(page);
}

/**
 * A namer for one document (page -> name). `namer.parts(page)` gives the
 * sheet number and title apart ({ number, title }, '' when not known), for a
 * list that shows them in two places (the sheet index, the sheet chip).
 */
export function makeSheetNamer({ register = [], filePath = '', labels = null, titles = null, pageN }) {
  // The set's sheets of this file, by page (the first entry of a page wins,
  // as a search through the whole set would): naming every page of a long
  // set does not walk the whole set once per page.
  const own = new Map();
  if (filePath) {
    const file = key(filePath);
    for (const s of register) {
      const page = Number(s?.page);
      if (!own.has(page) && key(s?.filePath) === file) own.set(page, s);
    }
  }
  const of = (page) => (own.has(page) ? [own.get(page)] : []);
  const cache = new Map();
  const parts = new Map();
  const namer = (page) => {
    if (!cache.has(page)) cache.set(page, sheetNameOf({ register: of(page), filePath, labels, titles, page, pageN }));
    return cache.get(page);
  };
  namer.parts = (page) => {
    if (!parts.has(page)) parts.set(page, sheetPartsOf({ register: of(page), filePath, labels, titles, page }));
    return parts.get(page);
  };
  return namer;
}

/**
 * The namer for an open document: its page labels and the drawing set.
 * `written`: for something written or exported (the PDF's labels only).
 */
export async function sheetNamerForDocument(doc, pageN, { written = false } = {}) {
  let labels = null;
  let titles = null;
  try {
    if (written) labels = await (await import('../pdf/file-page-labels.js')).filePageLabels(doc);
    else {
      const names = await import('./sheet-names-app.js');
      labels = await names.shownPageLabels(doc);
      titles = await names.sheetTitlesOfDocument(doc);
    }
  } catch { labels = null; titles = null; }
  let register = [];
  try {
    const { sheetRegister } = await import('../solid/stores/sheetRegisterStore.js');
    register = sheetRegister()?.sheets || [];
  } catch { register = []; }
  return makeSheetNamer({ register, filePath: doc?.filePath || '', labels, titles, pageN });
}
