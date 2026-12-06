// The place each page of an open document counts with when two markups carry
// the same id (annotations/durable-markup-id.js: the better source keeps it,
// then "the lowest page").
//
// For a file as it was opened that place is the page number. Once pages of
// the open document are inserted, removed or moved, the numbers of the pages
// not read yet shift, and the rule would give another answer for them than
// it gave the pages read before the change: a markup read earlier took a
// derived id because the keeper was on "page 1", and after a move that page
// is page 2 and would lose the id to the copy, so that neither kept it.
//
// So every page keeps the place it was opened with through every page
// change, and a page that comes in later (inserted, pasted, merged in, a
// replacement) gets a place after every page there was: the answers already
// given stay the answers, and the pages still to read are settled by the
// same rule in every read order. Undo and redo put back the places of their
// moment (page-manager.js keeps them with the page data it restores).
//
// Null stands for "every page counts with its own number": a document whose
// pages never changed.

import { $RAW } from 'solid-js/store';

const orders = new WeakMap(); // raw document -> frozen number[] (index: page - 1)
const rawDoc = (doc) => doc?.[$RAW] || doc;

/** The places of the pages of `doc` (index: page - 1), or null. */
export function markupIdPageOrder(doc) {
  return (doc && orders.get(rawDoc(doc))) || null;
}

/** Sets the places of `doc` (null: every page counts with its own number). */
export function setMarkupIdPageOrder(doc, order) {
  if (!doc) return;
  if (Array.isArray(order) && order.length && order.every(Number.isFinite)) {
    orders.set(rawDoc(doc), Object.freeze(order.slice()));
  } else {
    orders.delete(rawDoc(doc));
  }
}

/**
 * The places after a page change. `pageMapping`: old page -> new page, or
 * null for a page that went, with an entry for every page there was (as the
 * page operations build it); `numPages`: the page count after the change. A
 * page that stayed keeps its place; a new page gets a place after every
 * page there was, in page order. Null when nothing moved and no place was
 * kept before.
 */
export function movedMarkupIdPageOrder(order, pageMapping, numPages) {
  const entries = Object.entries(pageMapping || {})
    .map(([from, to]) => [Number(from), to == null ? null : Number(to)])
    .filter(([from]) => Number.isInteger(from) && from >= 1);
  const placeOf = (page) => {
    const place = order ? order[page - 1] : undefined;
    return Number.isFinite(place) ? place : page;
  };
  const out = new Array(Math.max(0, numPages)).fill(null);
  let last = 0;
  for (const [from, to] of entries) {
    last = Math.max(last, placeOf(from));
    if (Number.isInteger(to) && to >= 1 && to <= out.length) out[to - 1] = placeOf(from);
  }
  for (let i = 0; i < out.length; i++) if (out[i] === null) out[i] = ++last;
  return order || out.some((place, i) => place !== i + 1) ? out : null;
}
