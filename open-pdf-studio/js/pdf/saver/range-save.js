// Saving the markups of a large set read by range, without the whole file.
//
// On a tablet a set is read by range from its staged copy (staged-range.js):
// PDF.js, the PDFium worker and the open-time pdf-lib reads never hold the
// whole file. A whole-file save does (pdf-lib parses all of it), which a set
// of a few hundred megabytes cannot afford. For a save that only changes
// markups, the saver runs as always on a small pdf-lib document of the
// objects it reads (range-document.js: everything the trailer reaches except
// what the pages draw: their content, resources and thumbnails) and appends
// what changed as an incremental update (incremental.js). The native side
// copies the staged source and the appended bytes to a new file, checks it
// and replaces the document with it (DocumentPlugin.appendCommit).
//
// The result must be what the whole-file save would have written. Two
// guards hold that:
// - every lookup of an object the small document left out is recorded
//   (trackMisses). A save that looked at one (a page's content or
//   resources) did something this route does not cover and is refused,
//   whatever the code that made the lookup did with the missing answer.
// - the cleanup of replaced markups (vervangen-opruimen.js) cannot see what
//   the left-out objects reference. Here it only removes what a page's
//   content cannot point at: the replaced markups and their popups, the
//   old /Annots arrays and catalog entries the save replaced, and objects
//   this save made. Anything else it found unreachable stays in the file,
//   unreferenced, exactly as the incremental save leaves it.
// Removed objects get a free entry in the new cross-reference section.
//
// A stream too long to read in one piece on a tablet (an attached file, a
// scan in a markup's appearance) is left out of the small document unread
// (range-document.js). The native side copies it with the rest of the file;
// a save that looks it up is refused by the first guard, in its own words.

import { PDFParser, PDFDocument, PDFObjectParser, PDFDict, PDFRef, PDFName, PDFNumber } from 'pdf-lib';
import { readRangeSaveDocument } from '../range-document.js';
import { reserveObjectNumbers } from './incremental.js';
import { zonderPaginaInhoud } from './annotatie-lagen.js';

/** What a markup save by range does not cover, by reason (the editor's message names it). */
export const RANGE_SAVE_REASONS = Object.freeze({
  'save-as': ['tabletLargeSaveSaveAs', 'This set is too large to save as a copy on a tablet. Save it on a computer. Your markups are kept in recovery.'],
  'text-edits': ['tabletLargeSaveTextEdits', 'This set is too large to save edited page text on a tablet. Markups save; save text edits on a computer. Your changes are kept in recovery.'],
  ocr: ['tabletLargeSaveOcr', 'This set is too large to save recognized text on a tablet. Markups save; save the text on a computer. Your changes are kept in recovery.'],
  watermarks: ['tabletLargeSaveWatermarks', 'This set is too large to save watermarks on a tablet. Markups save; add watermarks on a computer. Your changes are kept in recovery.'],
  rotation: ['tabletLargeSaveRotation', 'This set is too large to save rotated pages on a tablet. Markups save; rotate pages on a computer. Your changes are kept in recovery.'],
  snippets: ['tabletLargeSaveSnippets', 'This set is too large to save vector snippets on a tablet. Other markups save; place snippets on a computer. Your changes are kept in recovery.'],
  forms: ['tabletLargeSaveForms', 'This set is too large to save filled-in form fields on a tablet. Markups save; fill the form on a computer. Your changes are kept in recovery.'],
  'large-part': ['tabletLargeSaveLargePart', 'This change needs a part of the set that is too large to read on a tablet. Save it on a computer. Your markups are kept in recovery.'],
  structure: ['tabletLargeSaveStructure', 'This set is too large for this change on a tablet: only markups save here. Save it on a computer. Your changes are kept in recovery.'],
});

/**
 * The space a save by range asked for and found, from the native refusal
 * (DocumentPlugin.appendBegin, SpaceCheck): { needed, free } in bytes, or null.
 */
export function spaceShortfall(message) {
  const m = /not-enough-space (\d+) (\d+)/u.exec(String(message || ''));
  return m ? { needed: Number(m[1]), free: Number(m[2]) } : null;
}

/**
 * The space an open asked for and found, from the native refusal
 * (DocumentPlugin.readBegin, SpaceCheck.openRefusal): { needed, free } in
 * bytes (needed 0 when the provider gave no size), or null.
 */
export function openSpaceShortfall(message) {
  const m = /not-enough-space-to-open (\d+) (\d+)/u.exec(String(message || ''));
  return m ? { needed: Number(m[1]), free: Number(m[2]) } : null;
}

/** The plain words for an open refused for room (i18n `t` of common). */
export function openSpaceMessage(short, t) {
  const mb = (bytes) => Math.ceil(bytes / (1024 * 1024));
  return short.needed > 0
    ? t('openNoSpace', { needed: mb(short.needed), free: mb(short.free) })
    : t('openNoSpaceUnknown', { free: mb(short.free) });
}

/**
 * Why the save of `doc` cannot go by range, or null when it can. Only
 * markups, calibration and the catalog entries that travel with them;
 * anything that rewrites page content, page structure or form fields keeps
 * the whole-file save and its limit.
 * @param {object} doc
 * @param {{ saveAsPath?: string|null, formValues?: boolean }} [o]
 */
export function rangeSaveBlocker(doc, { saveAsPath = null, formValues = false } = {}) {
  if (saveAsPath) return 'save-as';
  const source = doc?._rangeSource;
  if (!source || typeof source.token !== 'string') return 'source';
  if (doc._rangeSaveStale) return 'source';
  if (doc.isUntitled || doc._renderTemp) return 'source';
  if (doc.saveTargetPath && doc.saveTargetPath !== doc.filePath) return 'structure';
  if ((doc.textEdits || []).some((te) => !te.baked)) return 'text-edits';
  if (doc.ocrResults && Object.keys(doc.ocrResults).length) return 'ocr';
  if (Array.isArray(doc.watermarks) ? doc.watermarks.length : !!doc.watermarks) return 'watermarks';
  if (Object.values(doc.pageRotations || {}).some((r) => (((Number(r) || 0) % 360) + 360) % 360 !== 0)) return 'rotation';
  if ((doc.annotations || []).some((a) => a?.type === 'vectorSnippet')) return 'snippets';
  if (formValues) return 'forms';
  return null;
}

/**
 * The reason a save by range that looked past its small document is refused:
 * 'large-part' when it looked up a stream left out for its length, else
 * 'structure'.
 * @param {Set<number>} missed  object numbers looked up (trackMisses)
 * @param {Map<number, number>} [leftOut]  streams left out (openRangeSave)
 */
export function missReason(missed, leftOut) {
  return [...missed].some((n) => leftOut?.has(n)) ? 'large-part' : 'structure';
}

/**
 * Records every lookup of an object the file has but `context` does not
 * hold. pdf-lib resolves every reference through context.indirectObjects.
 * @param {import('pdf-lib').PDFContext} context
 * @param {(n: number, g: number) => boolean} inFile
 */
export function trackMisses(context, inFile) {
  const missed = new Set();
  let paused = 0;
  class Tracked extends Map {
    get(ref) {
      const value = super.get(ref);
      if (value === undefined && !paused && ref instanceof PDFRef && inFile(ref.objectNumber, ref.generationNumber)) {
        missed.add(ref.objectNumber);
      }
      return value;
    }
  }
  context.indirectObjects = new Tracked(context.indirectObjects);
  return {
    missed,
    /** Runs `fn` without recording (a reachability walk expects the gaps). */
    paused(fn) {
      paused++;
      try { return fn(); } finally { paused--; }
    },
  };
}

/**
 * The small pdf-lib document of `source` (a range source: length,
 * read(begin, end)) and what the appended update needs. Resolves to
 * { pdfDoc, source, tracker, length, lastByte, stats } (source: the
 * inspectSource() shape of incremental.js) or { reason }.
 */
export async function openRangeSave(source, { maxBytes } = {}) {
  const read = await readRangeSaveDocument(source, { maxBytes });
  if (read.reason) return { reason: read.reason };
  const { xref } = read;
  const leftOut = read.leftOut || new Map();
  let context;
  try {
    context = await PDFParser.forBytesWithOptions(read.bytes).parseDocument();
  } catch (e) {
    return { reason: `unreadable: ${e?.message || e}` };
  }
  // The pages' content and resources are not in this document: the layer
  // writer does not look for them, and leaves a group it cannot place alone.
  zonderPaginaInhoud(context);
  // Nothing the save makes may take a number the file already uses, the
  // info dictionary pdf-lib adds below included: past the largest /Size of
  // the cross-reference chain, and past every stream left out (the small
  // document does not show their numbers to pdf-lib).
  reserveObjectNumbers(context, Math.max(xref.size, ...[...leftOut.keys()].map((n) => n + 1)));
  // Which objects the file has, compactly (the entries themselves can go).
  const inUse = new Uint8Array(xref.size + 1);
  const otherGeneration = new Map();
  for (const [n, e] of xref.entries) {
    if (e.free || n > xref.size) continue;
    if ((e.g ?? 0) === 0) inUse[n] = 1;
    else otherGeneration.set(n, e.g);
  }
  const inFile = (n, g) => (g === 0 ? inUse[n] === 1 : otherGeneration.get(n) === g)
    || (leftOut.has(n) && xref.entries.get(n)?.g === g);
  const tracker = trackMisses(context, inFile);
  let trailer;
  try {
    trailer = PDFObjectParser.forBytes(xref.trailerBytes, context).parseObject();
  } catch {
    trailer = null;
  }
  if (!(trailer instanceof PDFDict) || !(trailer.get(PDFName.of('Root')) instanceof PDFRef)) return { reason: 'no-root' };
  if (trailer.get(PDFName.of('ID'))) context.trailerInfo.ID = trailer.get(PDFName.of('ID'));
  let pdfDoc;
  try {
    // What PDFDocument.load does after parsing, the info dictionary left as
    // the file has it (saver.js).
    pdfDoc = new PDFDocument(context, false, false);
  } catch (e) {
    return { reason: `unreadable: ${e?.message || e}` };
  }
  const baseEntry = trailer.get(PDFName.of('OPS_IncrementalBase'));
  const base = baseEntry instanceof PDFNumber ? baseEntry.asNumber() : null;
  return {
    pdfDoc,
    tracker,
    leftOut,
    length: read.length,
    lastByte: xref.lastByte,
    source: {
      ok: true, startxref: xref.startxref, kind: xref.kind, trailer, size: xref.size,
      revisions: xref.revisions, base: base !== null && base > 0 && base <= read.length ? base : read.length,
    },
    stats: { objects: read.objects, bytes: read.bytes.length, bytesRead: read.bytesRead, reads: read.reads, leftOut: leftOut.size },
  };
}

const isAnnotationDict = (obj) => obj instanceof PDFDict
  && (obj.get(PDFName.of('Type')) === PDFName.of('Annot')
    || (obj.get(PDFName.of('Subtype')) instanceof PDFName && obj.get(PDFName.of('Rect')) !== undefined));

/**
 * What the cleanup after a save by range may remove (vervangen-opruimen.js,
 * `magWeg`): an object this save made, one it took out itself (a replaced
 * markup, an old /Annots array, a replaced catalog entry), or a markup or
 * popup dictionary reached from those. Not a stream, font, image or other
 * resource: a page's content, which this save did not read, may use it.
 * @param {import('pdf-lib').PDFContext} context
 * @param {Array} candidates  the refs the save took out
 * @param {number} firstNew  the largest object number before the save
 */
export function rangeCleanupGuard(context, candidates, firstNew) {
  const direct = new Set(candidates.filter((r) => r instanceof PDFRef).map((r) => r.tag));
  return (ref) => ref.objectNumber > firstNew || direct.has(ref.tag)
    || isAnnotationDict(context.indirectObjects.get(ref));
}
