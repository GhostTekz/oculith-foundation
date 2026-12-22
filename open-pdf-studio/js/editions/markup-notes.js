// Notes an edition puts on the editor's own quantities for the workspace
// profile in use: a short status beside a markup (Markups List, Measurements
// panel), and a sentence with which it declines to place a quantity table on
// the page. The editor has none of its own: without the hook both answers
// are '' and nothing changes.
//
// The hook (edition.markupNotes, contract.js):
//   note(markup, { profile, doc })          → a short status, or ''
//   refuseTable(table, { profile, doc })    → why this table is not placed, or ''
// `table` names the table asked for ('runSchedule'); `profile` is the id of
// the workspace profile. Both must be cheap: `note` runs once per listed markup.
import { edition } from './active.js';

export const MARKUP_NOTE_MAX = 80;
export const TABLE_REFUSAL_MAX = 300;

/** The tables a refusal can be asked for. */
export const NOTE_TABLES = Object.freeze(['runSchedule']);

function oneLine(value, max) {
  if (typeof value !== 'string') return '';
  const text = value.replace(/[\u0000-\u001f\u007f]+/gu, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** The status `hooks.note` gives this markup, or ''. A hook that throws gives ''. */
export function markupNoteFrom(hooks, markup, context = {}) {
  if (!markup || typeof hooks?.note !== 'function') return '';
  try { return oneLine(hooks.note(markup, context), MARKUP_NOTE_MAX); }
  catch (error) { console.warn('[markup-notes] note hook failed:', error); return ''; }
}

/**
 * Why `hooks.refuseTable` declines to place `table`, or '' when it may be
 * placed. A hook that throws does not block the table.
 */
export function tableRefusalFrom(hooks, table, context = {}) {
  if (!NOTE_TABLES.includes(table) || typeof hooks?.refuseTable !== 'function') return '';
  try { return oneLine(hooks.refuseTable(table, context), TABLE_REFUSAL_MAX); }
  catch (error) { console.warn('[markup-notes] refuseTable hook failed:', error); return ''; }
}

/** The notes of `markups`, each once, in first-seen order. */
export function markupNotesOf(hooks, markups, context = {}) {
  if (typeof hooks?.note !== 'function') return [];
  const seen = new Set();
  for (const markup of markups || []) {
    const note = markupNoteFrom(hooks, markup, context);
    if (note) seen.add(note);
  }
  return [...seen];
}

/** Whether this edition notes markups at all (lets a list skip the per-row call). */
export const hasMarkupNotes = () => typeof edition.markupNotes?.note === 'function';
export const markupNote = (markup, context) => markupNoteFrom(edition.markupNotes, markup, context);
export const markupNotes = (markups, context) => markupNotesOf(edition.markupNotes, markups, context);
export const tablePlacementRefusal = (table, context) => tableRefusalFrom(edition.markupNotes, table, context);
