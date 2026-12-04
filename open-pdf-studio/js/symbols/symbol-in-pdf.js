// An imported symbol saved with the drawing: a count that uses one carries
// the symbol's definition in /OPS_SymbolDefV1 (symbol-import.js format), so
// the drawing shows and saves the same symbol on a device that never
// imported it. Definitions read from a PDF are checked like stored ones.

import { getCountSymbol, registerCountSymbol } from './count-symbols.js';
import { validSymbolDef, drawSymbolDef } from './symbol-import.js';

export const SYMBOL_DEF_KEY = 'OPS_SymbolDefV1';

/** The JSON to save for a count symbol id, or '' (built-in symbols need none). */
export function symbolDefJson(symbolId) {
  const def = getCountSymbol(symbolId)?.def;
  return def && validSymbolDef(def) ? JSON.stringify(def) : '';
}

/** Registers a definition read from a PDF (once; a known id is kept). */
export function registerSymbolFromPdf(text) {
  if (typeof text !== 'string' || text.length > 1_000_000) return false;
  let def;
  try { def = validSymbolDef(JSON.parse(text)); } catch { return false; }
  if (!def) return false;
  if (getCountSymbol(def.id)) return true;
  return registerCountSymbol({ id: def.id, label: def.name, labelEn: def.name, group: 'fromDrawing', def, draw: drawSymbolDef(def) });
}
