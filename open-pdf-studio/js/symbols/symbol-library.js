// The symbol library in the app: the electrical starter set and your own
// imported symbols as count symbols, shown in the Tool Chest as built-in
// sets of count tools (one set per group, plus "My symbols"). Imported
// symbols are kept in the app's local storage; a placed symbol is saved in
// the drawing as a vector appearance, so the PDF shows it anywhere.

import { createSignal } from 'solid-js';
import i18next from '../i18n/config.js';
import { registerCountSymbol, getCountSymbol } from './count-symbols.js';
import { registerStarterSymbols, starterToolSets, STARTER_SYMBOLS } from './electrical-starter.js';
import { validSymbolDef, drawSymbolDef, makeSymbolDef, svgPaths, traceInk, inkOfRgba, MAX_IMPORTED_SYMBOLS } from './symbol-import.js';

const STORAGE_KEY = 'oculithDraw.importedSymbols.v1';
// Removed symbols stay drawable (counts already placed keep them) but leave the list.
const RETIRED_KEY = 'oculithDraw.retiredSymbols.v1';
const TRACE_EDGE = 160; // px on the longest side of a traced picture
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const tr = (key, options = {}) => i18next.t(`symbolLibrary.${key}`, { ns: 'common', ...options });

const [libraryRev, setLibraryRev] = createSignal(0);
export { libraryRev };

function readStored(key = STORAGE_KEY) {
  try {
    const list = JSON.parse(globalThis.localStorage?.getItem(key) || '[]');
    return Array.isArray(list) ? list.map(validSymbolDef).filter(Boolean).slice(0, MAX_IMPORTED_SYMBOLS) : [];
  } catch {
    return [];
  }
}

function writeStored(defs, key = STORAGE_KEY) {
  globalThis.localStorage?.setItem(key, JSON.stringify(defs));
}

let imported = [];

/** The imported symbol definitions. */
export const importedSymbols = () => { libraryRev(); return imported.slice(); };

function registerDef(def) {
  return registerCountSymbol({ id: def.id, label: def.name, labelEn: def.name, group: 'mine', imported: true, def, draw: drawSymbolDef(def) });
}

const isNl = () => String(i18next.language || '').startsWith('nl');
export const symbolName = (s) => (isNl() ? s.nl || s.label || s.en : s.en || s.labelEn || s.label);

/** Shows the starter sets and My symbols in the Tool Chest. */
export async function installSymbolToolSets() {
  const { installBundledToolSets } = await import('../tools/tool-chest-presets.js');
  const sets = starterToolSets({
    groupName: (g) => tr(`groups.${g}`), symbolName, prefix: tr('electrical'),
  });
  const mine = imported.filter((d) => getCountSymbol(d.id)).map((d) => ({
    tool: 'count', name: d.name, subject: d.name,
    style: { markerStyle: 'symbol', symbolId: d.id, symbolSize: 22, showNumber: false, countCategory: d.name, color: '#334155', strokeColor: '#334155' },
  }));
  if (mine.length) sets.push({ name: tr('mySymbols'), tools: mine });
  return installBundledToolSets(sets);
}

/** At start: register the starter set and the imported symbols, fill the Tool Chest. */
export async function initSymbolLibrary() {
  registerStarterSymbols();
  imported = readStored();
  for (const def of [...readStored(RETIRED_KEY), ...imported]) registerDef(def);
  setLibraryRev((v) => v + 1);
  await installSymbolToolSets();
  // The built-in sets' names and tools follow the interface language.
  if (!languageHooked) {
    languageHooked = true;
    i18next.on?.('languageChanged', () => { installSymbolToolSets().catch(() => {}); });
  }
}
let languageHooked = false;

// ── Import ──────────────────────────────────────────────────────────────────
function kindOf(bytes, name) {
  const head = new TextDecoder().decode(bytes.subarray(0, Math.min(bytes.length, 1024))).trimStart();
  if (head.startsWith('%PDF')) return 'pdf';
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpeg';
  if (/<svg[\s>]/iu.test(head) || /\.svg$/iu.test(name)) return 'svg';
  return null;
}

/** Ink outlines of an RGBA picture, cropped to its ink. */
function traceRgba(data, width, height) {
  const ink = inkOfRgba(data, width);
  let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (ink(x, y)) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    }
  }
  if (maxX < 0) throw new Error(tr('empty'));
  const w = maxX - minX + 1; const h = maxY - minY + 1;
  return traceInk(w, h, (x, y) => ink(x + minX, y + minY));
}

function canvasOf(width, height) {
  return typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height)
    : Object.assign(document.createElement('canvas'), { width, height });
}

async function rasterPaths(bytes, mime) {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const s = TRACE_EDGE / Math.max(bitmap.width, bitmap.height);
    const w = Math.max(1, Math.round(bitmap.width * s)); const h = Math.max(1, Math.round(bitmap.height * s));
    const canvas = canvasOf(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, w, h);
    return traceRgba(ctx.getImageData(0, 0, w, h).data, w, h);
  } finally {
    bitmap.close?.();
  }
}

async function pdfPaths(bytes) {
  const pdfjs = await import('pdfjs-dist');
  const { pdfjsWorkerSrc } = await import('../pdf/pdfjs-worker-src.js');
  if (!pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = pdfjsWorkerSrc;
  const task = pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, verbosity: 0 });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // Render big enough that a small symbol on a page still traces cleanly.
    const scale = Math.min(8, 1200 / Math.max(base.width, base.height));
    const vp = page.getViewport({ scale });
    const canvas = canvasOf(Math.ceil(vp.width), Math.ceil(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    // Crop to the ink first, then trace at TRACE_EDGE.
    const full = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const ink = inkOfRgba(full.data, canvas.width);
    let minX = canvas.width; let minY = canvas.height; let maxX = -1; let maxY = -1;
    for (let y = 0; y < canvas.height; y += 1) {
      for (let x = 0; x < canvas.width; x += 1) {
        if (ink(x, y)) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      }
    }
    if (maxX < 0) throw new Error(tr('empty'));
    const cw = maxX - minX + 1; const ch = maxY - minY + 1;
    const s = Math.min(1, TRACE_EDGE / Math.max(cw, ch));
    const out = canvasOf(Math.max(1, Math.round(cw * s)), Math.max(1, Math.round(ch * s)));
    const octx = out.getContext('2d', { willReadFrequently: true });
    octx.drawImage(canvas, minX, minY, cw, ch, 0, 0, out.width, out.height);
    canvas.width = 0; canvas.height = 0;
    return traceRgba(octx.getImageData(0, 0, out.width, out.height).data, out.width, out.height);
  } finally {
    await task.destroy();
  }
}

/** A definition from a file's bytes (throws with a message for the user). */
export async function symbolFromFile(bytes, name) {
  if (bytes.length > MAX_FILE_BYTES) throw new Error(tr('tooLarge', { name }));
  const kind = kindOf(bytes, name);
  let paths;
  if (kind === 'svg') paths = svgPaths(new TextDecoder().decode(bytes));
  else if (kind === 'png' || kind === 'jpeg') paths = await rasterPaths(bytes, kind === 'png' ? 'image/png' : 'image/jpeg');
  else if (kind === 'pdf') paths = await pdfPaths(bytes);
  else throw new Error(tr('unknownType', { name }));
  const def = makeSymbolDef(name, paths);
  if (!validSymbolDef(def)) throw new Error(tr('tooDetailed', { name }));
  return def;
}

/** Adds definitions to the library. Returns the ones added. */
export async function addImportedSymbols(defs) {
  const room = MAX_IMPORTED_SYMBOLS - imported.length;
  const added = defs.slice(0, Math.max(0, room)).filter((d) => registerDef(d));
  imported = [...imported, ...added];
  writeStored(imported);
  setLibraryRev((v) => v + 1);
  await installSymbolToolSets();
  return added;
}

/** Import symbols from files the user picks (SVG, PDF, PNG, JPEG). */
export async function importSymbolFiles() {
  const { pickFiles } = await import('../annotations/capture-actions.js');
  const files = await pickFiles({ extensions: ['svg', 'pdf', 'png', 'jpg', 'jpeg'], multiple: true });
  const defs = [];
  const problems = [];
  for (const file of files) {
    try {
      defs.push(await symbolFromFile(await file.read(), file.name));
    } catch (e) {
      problems.push(e?.message || String(e));
    }
  }
  const added = defs.length ? await addImportedSymbols(defs) : [];
  return { added, problems };
}

/** Removes an imported symbol (placed counts keep their saved appearance). */
export async function removeImportedSymbol(id) {
  const before = imported.length;
  const gone = imported.find((d) => d.id === id);
  imported = imported.filter((d) => d.id !== id);
  if (imported.length === before) return false;
  writeStored(imported);
  if (gone) writeStored([...readStored(RETIRED_KEY).filter((d) => d.id !== id), gone].slice(-MAX_IMPORTED_SYMBOLS), RETIRED_KEY);
  setLibraryRev((v) => v + 1);
  await installSymbolToolSets();
  return true;
}

export const starterSymbols = () => STARTER_SYMBOLS;
