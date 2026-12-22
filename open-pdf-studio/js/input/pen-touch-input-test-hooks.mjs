// Loader hooks for pen-touch-input.test.mjs: every module pen-touch-input.js
// imports, except the pure pointer rules (pointer-policy.js), becomes a stub
// whose exports read from globalThis.__penTouchStubs at load time. A function
// export calls the stub of that name (or does nothing); a value export is the
// stub's value. The test sets the stubs before it imports the module.

import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const UNDER_TEST = '/js/input/pen-touch-input.js';
const REAL = new Set(['./pointer-policy.js', '../core/document-lifecycle.js']);

function exportNames(source) {
  const names = new Set();
  const decl = /^\s*export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;
  let m;
  while ((m = decl.exec(source))) names.add(m[1]);
  const list = /^\s*export\s*\{([^}]*)\}/gm;
  while ((m = list.exec(source))) {
    for (const part of m[1].split(',')) {
      const bits = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
      const name = (bits[1] || bits[0] || '').trim();
      if (name && name !== 'default') names.add(name);
    }
  }
  return [...names];
}

function stubSource(names) {
  const lines = ['const s = (globalThis.__penTouchStubs ??= {});'];
  for (const n of names) {
    const k = JSON.stringify(n);
    lines.push(`export const ${n} = (s[${k}] !== undefined && typeof s[${k}] !== 'function') ? s[${k}]`
      + ` : (...a) => (typeof s[${k}] === 'function' ? s[${k}](...a) : undefined);`);
  }
  return lines.join('\n');
}

export async function resolve(specifier, context, nextResolve) {
  const parent = context.parentURL ? fileURLToPath(context.parentURL).split('\\').join('/') : '';
  if (!parent.endsWith(UNDER_TEST) || !specifier.startsWith('.') || REAL.has(specifier)) {
    return nextResolve(specifier, context);
  }
  let file = fileURLToPath(new URL(specifier, context.parentURL));
  if (!existsSync(file) && file.endsWith('.js')) file = `${file.slice(0, -3)}.ts`;
  const source = stubSource(exportNames(readFileSync(file, 'utf8')));
  return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
}
