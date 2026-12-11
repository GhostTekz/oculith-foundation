// A markup another program wrote that the user did not change keeps its PDF
// object on save: the same dictionary and appearance stream, at the same
// place in /Annots (docs/foundation/FILE-FORMAT.md). The external editor's
// markups have their own path (ext-behoud.js); this one covers every other
// program's.
//
// The loader remembers, per markup read from another program, a fingerprint
// of its model (rememberUntouchedSources). On save, untouchedMarkupPlan keeps
// the object of each such markup whose model still has that fingerprint and
// whose object the file still holds as it was read. Everything the user can
// change is on the model (geometry, colours, text, layer, flags, status,
// replies, group, id), so an equal fingerprint means not edited; a deleted
// markup has no model and is removed as before. Any doubt rewrites the markup
// from the model, as before.
//
// Not kept, so written from the model as before:
// - the editor's own markups (any /OPS_ key): a save brings them up to the
//   current format, e.g. a measurement's /Measure on a /UserUnit page;
// - a markup whose id was made on load (no valid /NM): the save writes the id
//   (/OPS_MarkupIdV1), so links to it hold after a reopen;
// - a markup with /IRT (a group member, a reply, half of a replacement) or in
//   a group, whose links the saver rewrites;
// - a markup whose /OC the save would change (layers made in the editor).
// Rotating a page or setting its scale in the editor changes the models of
// the markups on it (their geometry, their measured value), so those are
// written as well.

import { PDFDict, PDFName, PDFRef, PDFString, PDFHexString } from 'pdf-lib';
import { vingerafdruk, refTag } from '../ext-interop.js';
import { fileMarkupIdSource } from '../../annotations/durable-markup-id.js';
import { ocVoorHerschreven } from './annotatie-lagen.js';

const N = (s) => PDFName.of(s);
const CORRECTION_TYPES = new Set(['caret', 'textStrikethrough']);

/**
 * A short hash of the model's fingerprint text (two 32-bit FNV-1a lanes),
 * without its dates: they are the file's /CreationDate and /M, or the moment
 * of the read when the file has none, so two reads of the same markup (a
 * reopen, a crash recovery) differ there. The user cannot set them; an edit
 * changes the fields the dates go with.
 */
export function untouchedSignature(model) {
  if (!model) return '';
  const { createdAt: _c, modifiedAt: _m, ...rest } = model;
  const text = vingerafdruk(rest);
  if (!text) return '';
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995) ^ (b >>> 15);
  }
  return `${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

/**
 * Remember how each markup of another program looked when it was read.
 * Called by the loader once a page's models are final (ids, replies, groups).
 * Only markups whose id the file names by /NM qualify: the editor's own carry
 * /OPS_MarkupIdV1, the external editor's are kept by ext-behoud.js.
 * @param {object} doc
 * @param {object[]} models
 */
export function rememberUntouchedSources(doc, models) {
  if (!doc) return;
  for (const m of models || []) {
    if (!m?.id) continue;
    const source = m.pdfSource;
    const qualifies = source?.ref && source.modelId === m.id && !m.extBron && fileMarkupIdSource(m) === 'nm';
    if (!qualifies) {
      doc._untouchedSources?.delete(m.id);
      continue;
    }
    if (!(doc._untouchedSources instanceof Map)) doc._untouchedSources = new Map();
    doc._untouchedSources.set(m.id, { ref: source.ref, nm: source.nm ?? null, sig: untouchedSignature(m) });
  }
}

function text(context, raw) {
  const v = raw === undefined ? undefined : context.lookup(raw);
  return v instanceof PDFString || v instanceof PDFHexString ? v.decodeText() : undefined;
}

/** Does the dictionary carry a key this editor writes (/OPS_...)? */
function hasEditorKey(dict) {
  return dict.keys().some((k) => k.asString().startsWith('/OPS_'));
}

function sameOc(a, b) {
  if (a == null || b == null) return a == null && b == null;
  if (a instanceof PDFRef || b instanceof PDFRef) return String(a) === String(b);
  return a === b;
}

/**
 * Which loaded markups of another program on this page keep their object.
 * @param {import('pdf-lib').PDFContext} context
 * @param {object[]} pageAnnotations  the models on this page
 * @param {PDFRef[]} annotRefs  the page's /Annots references
 * @param {Map<string, object>|null|undefined} sources  doc._untouchedSources
 * @param {Map<string, PDFRef>|null} layerOcgs  the save's layer groups (schrijfAnnotatieLagen)
 * @returns {{ keep: Set<string>, skip: Set<string>, refs: Map<string, PDFRef> }}
 *   keep: /Annots ref tags written back as they are (with the replies of a
 *   kept markup); skip: model ids not written; refs: model id -> kept ref.
 */
export function untouchedMarkupPlan(context, pageAnnotations, annotRefs, sources, layerOcgs) {
  const plan = { keep: new Set(), skip: new Set(), refs: new Map() };
  if (!(sources instanceof Map) || !sources.size || !pageAnnotations?.length) return plan;
  const onPage = new Map();
  for (const ref of annotRefs || []) if (ref instanceof PDFRef) onPage.set(refTag(ref), ref);
  const claimed = new Set();
  for (const ann of pageAnnotations) {
    const entry = sources.get(ann?.id);
    if (!entry || ann.extBron || ann.groupId || CORRECTION_TYPES.has(ann.type)) continue;
    if (ann.pdfSource?.modelId !== ann.id || ann.pdfSource.ref !== entry.ref) continue;
    const ref = onPage.get(entry.ref);
    if (!ref || claimed.has(entry.ref)) continue;
    const dict = context.lookup(ref);
    if (!(dict instanceof PDFDict) || !dict.get(N('Subtype'))) continue;
    // The object is still the markup that was read, and another program's.
    if ((text(context, dict.get(N('NM'))) ?? null) !== (entry.nm ?? null)) continue;
    if (hasEditorKey(dict) || dict.get(N('IRT')) !== undefined) continue;
    if (untouchedSignature(ann) !== entry.sig) continue;
    // A rewrite would give it the same /OC (no layer change in the editor).
    const oc = dict.get(N('OC'));
    if (!sameOc(ocVoorHerschreven(context, layerOcgs ?? null, ann, oc), oc)) continue;
    claimed.add(entry.ref);
    plan.keep.add(entry.ref);
    plan.skip.add(ann.id);
    plan.refs.set(ann.id, ref);
  }
  // The replies and review states of a kept markup (folded into its model on
  // load, written from it only when it is rewritten) stay with it.
  if (plan.keep.size) {
    let grew = true;
    while (grew) {
      grew = false;
      for (const ref of annotRefs || []) {
        const tag = refTag(ref);
        if (!tag || plan.keep.has(tag)) continue;
        const d = context.lookup(ref);
        if (!(d instanceof PDFDict) || d.get(N('Subtype'))?.toString() !== '/Text') continue;
        const irt = d.get(N('IRT'));
        if (irt instanceof PDFRef && plan.keep.has(refTag(irt)) && d.get(N('RT'))?.toString() !== '/Group') {
          plan.keep.add(tag);
          grew = true;
        }
      }
    }
  }
  return plan;
}

/** Is this /Annots entry written back as it is? */
export function keepsUntouched(plan, ref) {
  const tag = refTag(ref);
  return !!(plan && tag && plan.keep.has(tag));
}
