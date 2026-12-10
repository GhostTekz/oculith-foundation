// A markup gets its writable store proxy as it enters a document.
//
// Solid keeps a store's proxy for an object on the object itself, under a key
// that every store shares, and the first store to read the object makes it.
// The document state is writable (createMutable); other stores, such as the
// Properties panel's, are read-only (createStore). If a read-only store read a
// markup first, every store, the document state included, handed out its
// read-only proxy from then on, and each write through it was dropped with a
// "Cannot mutate a Store directly" warning. Taking the writable proxy as the
// markup is added (drawn, pasted, loaded or restored by undo) makes the order
// of later reads irrelevant: a read-only store that holds the markup then gets
// the writable proxy, and so do the markup's own objects read through it.

import { untrack } from 'solid-js';
import { createMutable, $RAW } from 'solid-js/store';

const holder = createMutable({ markup: null });
// Without proxies (Solid's server build, in some tests) this does nothing.
const holderRaw = holder[$RAW] || holder;

/** Give each markup (or one markup) its writable store proxy now. */
export function holdInDocumentState(markups) {
  if (!markups) return;
  const list = Array.isArray(markups) ? markups : [markups];
  untrack(() => {
    for (let i = 0; i < list.length; i++) {
      const markup = list[i];
      if (!markup || typeof markup !== 'object') continue;
      holderRaw.markup = markup[$RAW] || markup;
      void holder.markup;
    }
    holderRaw.markup = null;
  });
}
