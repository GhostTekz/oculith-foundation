// The tool dispatcher reaches dialogs and panels (Solid components) through
// imports the pointer-gesture test never calls: under node each loads as a
// module whose exports are empty functions. The renderer stub of the app
// test hooks runs the per-frame move handler it is given, and its grid snap
// leaves a value as it is.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function load(url, context, nextLoad) {
  if (url.startsWith('file:') && /\.(jsx|tsx)$/u.test(url)) {
    const source = readFileSync(fileURLToPath(url), 'utf8');
    const names = new Set();
    let m;
    const decl = /^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
    while ((m = decl.exec(source))) names.add(m[1]);
    const list = /^\s*export\s*\{([^}]*)\}/gm;
    while ((m = list.exec(source))) {
      for (const part of m[1].split(',')) {
        const bits = part.trim().split(/\s+as\s+/);
        const name = (bits[1] || bits[0] || '').trim();
        if (name && name !== 'default') names.add(name);
      }
    }
    const lines = [...names].map((n) => `export function ${n}() { return undefined; }`);
    if (/^\s*export\s+default\b/m.test(source)) lines.push('export default function Stub() { return null; }');
    return { format: 'module', shortCircuit: true, source: lines.join('\n') };
  }
  if (url.startsWith('file:') && url.endsWith('.css')) return { format: 'module', shortCircuit: true, source: '' };
  const loaded = await nextLoad(url, context);
  // The stubbed renderer swallows the per-frame move handler: here it runs it.
  if (url.endsWith('/js/annotations/rendering.js') && loaded.source) {
    const source = String(loaded.source)
      .replace('export function alsPointerBeweging() {', 'export function alsPointerBeweging(fn) {\n  if (typeof fn === "function") return fn();')
      .replace('export function snapToGrid() {', 'export function snapToGrid(v) {\n  if (arguments.length) return v;');
    return { ...loaded, source };
  }
  return loaded;
}
