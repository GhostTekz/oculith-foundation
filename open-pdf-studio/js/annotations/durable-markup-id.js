// A markup's id inside the PDF (/OPS_MarkupIdV1). Every markup the editor
// writes carries its app id there, so photos, issue links, exports and repeat
// imports that refer to a markup by id still find it after a reopen. Keep the
// wire value short and inert: PDF bytes are untrusted.
//
// Where a loaded markup's id comes from, first match wins:
//   1. its /OPS_MarkupIdV1 (written by this editor);
//   2. an id its own data names (a run's id in /OPS_MeasureExtra);
//   3. its /NM, when that is a valid id: a markup another program made, or one
//      this editor saved before every markup carried the key;
//   4. a new id, made once on load and kept from the next save on.
// /NM stays the markup's PDF name for other programs and for the links that
// use it (/IRT replies and groups, the native renderer's lookup); the saver
// keeps it as read. The two are separate keys: a markup made in this editor
// has its own /NM beside its id.
//
// Within one document an id is unique. When two markups in a file carry the
// same id (a page pasted in another program, merged files), one keeps it by
// rule and the others get an id made from it: the keeper is the one with the
// better source (the key, then the markup's own data, then a /NM), then the
// one on the lowest page, then the first in its page's list. The rule is
// asked of the whole file's claims (pdf/loader/markup-id-claims.js), so the
// answer does not depend on which page is read first: the same on every open
// of the same file, on every device. A copy made in the editor (paste,
// duplicate, offset, slip sheet) always gets a new id.
//
// "The lowest page" is the page's place in the file as it was opened. Pages
// inserted, removed or moved in the open document keep the rule's answer:
// each page carries its place along (pdf/markup-id-page-order.js), and a
// page that came in later counts after every page of the file.

export function validDurableMarkupId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

const randomId = () => globalThis.crypto?.randomUUID?.()
  || Date.now().toString(36) + Math.random().toString(36).slice(2, 11);

export function uniqueDurableMarkupId(candidate, used, makeId = randomId) {
  if (validDurableMarkupId(candidate) && !used.has(candidate)) {
    used.add(candidate);
    return candidate;
  }
  let fresh;
  do { fresh = makeId(); } while (!validDurableMarkupId(fresh) || used.has(fresh));
  used.add(fresh);
  return fresh;
}

/**
 * The id for a second markup that carries `base` in the file: `base`, the page
 * and a counter, so the same file gives the same id on every open.
 */
export function derivedDurableMarkupId(base, page, used, reserved = null) {
  const stem = `${String(base).slice(0, 40)}-p${Number.isSafeInteger(page) && page > 0 ? page : 0}`;
  for (let n = 1; ; n++) {
    const id = `${stem}-${n}`;
    // `reserved`: ids other markups of the file carry (on pages read or not):
    // a derived id never takes one of those.
    if (validDurableMarkupId(id) && !used.has(id) && !reserved?.has(id)) {
      used.add(id);
      return id;
    }
  }
}

/**
 * Who keeps each id of a file, from the claims of all its pages
 * (pdf/loader/markup-id-claims.js: per page a list of [rank, id]). The
 * keeper of an id is its claim with the best source, then on the lowest
 * page; `keeper.get(id)` is { rank, page } (pages count from 1), `ids` every
 * id claimed anywhere in the file.
 *
 * `order` (pdf/markup-id-page-order.js): after pages of the open document
 * were inserted, removed or moved, `order[page - 1]` is the place page
 * `page` counts with, instead of its number. The plan keeps it (`order`)
 * for the page reads that ask it.
 * @param {Array<Array<[number, string]>>} claims
 * @param {ReadonlyArray<number>|null} [order]
 */
export function markupIdPlan(claims, order = null) {
  const keeper = new Map();
  const ids = new Set();
  const places = Array.isArray(order) ? order : null;
  const place = (page) => placeOfPage(places, page);
  (claims || []).forEach((list, index) => {
    const page = index + 1;
    for (const [rank, id] of list || []) {
      ids.add(id);
      const best = keeper.get(id);
      if (!best || rank < best.rank || (rank === best.rank && place(page) < place(best.page))) keeper.set(id, { rank, page });
    }
  });
  return { keeper, ids, order: places };
}

// The place a page counts with in the lowest-page rule: its own number,
// unless the plan carries the places of a document whose pages changed.
function placeOfPage(order, page) {
  const place = order ? order[page - 1] : undefined;
  return Number.isFinite(place) ? place : page;
}

// Where each loaded model's id came from (see the list at the top). Kept
// beside the model, never on it: a model is saved and cloned as it is.
const ID_SOURCE = new WeakMap();
const PRIORITY = { key: 0, data: 1, nm: 2 };

/** Notes that `model.id` was read from the file (`from`: 'key', 'data' or 'nm'). */
export function noteFileMarkupId(model, from) {
  if (model && typeof model === 'object' && from in PRIORITY) ID_SOURCE.set(model, from);
}

/** 'key', 'data', 'nm' or undefined (an id made on load). */
export function fileMarkupIdSource(model) {
  return model && typeof model === 'object' ? ID_SOURCE.get(model) : undefined;
}

/**
 * Makes the ids of the models read from one page unique against `used` (the
 * ids already in the document, extended in place). Ids read from the file are
 * claimed first, in the order above and then in file order; a duplicate gets a
 * derived id. A model whose id was made on load keeps it unless it collides.
 *
 * `plan` (markupIdPlan, of the whole file): which markup keeps an id that
 * several pages carry is then the plan's answer, not the order the pages are
 * read in. A markup that is not its id's keeper takes its derived id at once,
 * also when the keeper's page has not been read yet; the keeper finds its id
 * free whenever its page is read. No id of a markup already made ever
 * changes. Without a plan, and for an id the plan lists no claim for, the
 * first one read keeps the id, as before.
 */
export function assignLoadedMarkupIds(models, used, page, plan = null) {
  const order = models.map((model, index) => ({ model, index, rank: PRIORITY[fileMarkupIdSource(model)] ?? 3 }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  const at = page ?? models[0]?.page;
  // Whether a model of this page with this source is the file's keeper of
  // `id`: no claim of the file has a better source, or the same source on a
  // page that counts lower. An id the plan has no claim for is settled as
  // without a plan.
  const keeps = (id, rank) => {
    const best = plan?.keeper.get(id);
    if (!best) return true;
    return rank < best.rank
      || (rank === best.rank && placeOfPage(plan.order, at) <= placeOfPage(plan.order, best.page));
  };
  // Every id read from the file that is still free first, so a derived id
  // never takes one that a later markup in the file carries.
  const rest = [];
  for (const entry of order) {
    const { model, rank } = entry;
    if (rank < 3 && validDurableMarkupId(model.id) && !used.has(model.id) && keeps(model.id, rank)) used.add(model.id);
    else rest.push(entry);
  }
  for (const { model, rank } of rest) {
    model.id = rank < 3 && validDurableMarkupId(model.id)
      ? derivedDurableMarkupId(model.id, at, used, plan?.ids)
      : uniqueDurableMarkupId(model.id, used);
  }
  return models;
}
