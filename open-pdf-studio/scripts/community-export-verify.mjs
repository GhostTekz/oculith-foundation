// Verify the published Community source inventory and private-code boundary.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceRoots = ['.cargo/', '.github/', 'open-pdf-studio/', 'open-pdf-render/', 'pdfium-worker/',
  'open-pdf-cad/', 'ocg-render-copy/', 'open-pdf-geos/', 'mcp-stdio/', 'mcpb/', 'docs/',
  'scripts/rust-spdx-texts/', 'scripts/rust-upstream-notices/'];
const rootFiles = new Set(['Cargo.toml', 'Cargo.lock', 'LICENSE.md', '.gitignore', '.gitattributes',
  'README.md', 'CONTRIBUTING.md', 'CLAUDE.md', 'SOURCE-STATE.json', 'SBOM.cdx.json',
  'scripts/rust-license-inventory.py', 'scripts/rust-notice-bundle.py',
  'biome.json', 'deny.toml', 'scripts/quality/check_repo.py', 'scripts/quality/test_check_repo.py',
  'scripts/quality/quality.json', 'scripts/quality/gitleaks.toml']);
const generatedFiles = new Set(['README.md', 'CONTRIBUTING.md', 'CLAUDE.md', 'SOURCE-STATE.json', 'SBOM.cdx.json']);
const traceExempt = /(?:^|\/)(?:LICENSE[^/]*|LGPL[^/]*|[^/]*notices?[^/]*\.txt)$/i;
// The names the public tree may not contain (private paths, product and
// service names, bundle markers) are kept here as fingerprints, not as
// text, so this file names nothing it guards. A fingerprint is two 32-bit
// polynomial hashes of the term, its length and how it is bounded; a term is
// found by hashing every stretch of that length. The terms themselves live
// in the private source, which checks these tables against them.
const NOT_AFTER_LETTER = 1; // the term may not follow a letter
const WORD_END = 2; // a non-word character or the end follows the term

export function fingerprint(text) {
  let a = 0;
  let b = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = (Math.imul(a, 257) + c) >>> 0;
    b = (Math.imul(b, 65599) + c) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

// The two hashes as one exact number (32 + 21 bits) for the finder's lookups.
const key = (a, b) => a * 0x200000 + (b & 0x1fffff);
const keyOf = (print) => key(parseInt(print.slice(0, 8), 16), parseInt(print.slice(8), 16));
const power = (base, n) => { let p = 1; for (let i = 0; i < n; i++) p = Math.imul(p, base) >>> 0; return p; };

/** A finder for fingerprinted terms ([fingerprint, length, bounds]); true when `text` holds one. */
export function termFinder(table, { caseSensitive = false } = {}) {
  const byLength = new Map();
  for (const [print, length, bounds = 0] of table) {
    if (!byLength.has(length)) byLength.set(length, new Map());
    byLength.get(length).set(keyOf(print), bounds);
  }
  // A bit per low 20 bits of the first hash: most stretches are ruled out
  // without a map lookup.
  const lengths = [...byLength].map(([length, prints]) => {
    const quick = new Uint8Array(1 << 20);
    for (const print of prints.keys()) quick[Math.floor(print / 0x200000) & 0xfffff] = 1;
    return { length, prints, quick, pa: power(257, length - 1), pb: power(65599, length - 1) };
  });
  return (input) => {
    const text = caseSensitive ? String(input) : String(input).toLowerCase();
    for (const { length, prints, quick, pa, pb } of lengths) {
      if (text.length < length) continue;
      let a = 0;
      let b = 0;
      for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        if (i >= length) {
          const out = text.charCodeAt(i - length);
          a = (a - Math.imul(out, pa)) >>> 0;
          b = (b - Math.imul(out, pb)) >>> 0;
        }
        a = (Math.imul(a, 257) + c) >>> 0;
        b = (Math.imul(b, 65599) + c) >>> 0;
        if (i < length - 1 || !quick[a & 0xfffff]) continue;
        const bounds = prints.get(key(a, b));
        if (bounds === undefined) continue;
        const at = i - length + 1;
        if ((bounds & NOT_AFTER_LETTER) && at > 0 && /[a-z]/i.test(text[at - 1])) continue;
        if ((bounds & WORD_END) && i + 1 < text.length && /\w/.test(text[i + 1])) continue;
        return true;
      }
    }
    return false;
  };
}

export const TRACE_TERMS = [
  ['cc912041929c36e1', 10],
  ['629569aed8a0fa22', 4, 1],
  ['b547840ed27dd136', 15],
  ['4c846321df7ec0bf', 5],
  ['21363f214ea37cb7', 5, 1],
  ['70b8849f608cf7b9', 4, 1],
  ['8399617fe66bd9c5', 6],
  ['919d5f88c0b46742', 6, 3],
  ['2ec06ab5b616c635', 7, 3],
  ['2eb350a8afaffca8', 7, 3],
  ['f63e737172401129', 9, 3],
  ['23403619074dee69', 5, 3],
  ['632cb839969f3f41', 6, 3],
  ['5c93db6983c69101', 8],
  ['dd6f279d971b3d17', 11],
  ['248cf30548f6b9ff', 15],
  ['79f95cf9630f73af', 10],
  ['35a34e7d301f0ad3', 14],
  ['1461c776f130941a', 14],
  ['d7d9473775dd35cb', 18],
  ['e266d05408a2793e', 8],
  ['956e7e22e75d6452', 15],
  ['494e55cac0345e5e', 15],
  ['6917c19dadbd0d8b', 17],
  ['1678df21e8057ea1', 18],
];
export const PATH_SEGMENTS = [
  ['cc912041929c36e1'],
  ['629569aed8a0fa22'],
  ['d0c3d0f5dffbfb25'],
  ['4ab66645c311eddb'],
  ['6c0632c38a663065'],
  ['6fbf9abd36f7c34f'],
];
export const PRODUCT_DIRS = [
  ['629569aed8a0fa22'],
];
export const PATH_TERMS = [
  ['4c846321df7ec0bf', 5],
];
export const PRIVATE_PATHS = [
  ['8983ee5afa26676c'],
  ['8fe2540eb140425a'],
  ['90ce3352514b27f6'],
  ['041d208a2126d5a8'],
  ['1ee5aefed30aea3c'],
  ['0267486c5ea12756'],
  ['b9f87ef74824f893'],
  ['19a5e7ccc2fa9436'],
  ['04e3b85f5a736c67'],
  ['0ca29756e4a7102e'],
  ['6f18d8087a280ab4'],
  ['d11175861752f718'],
  ['1ed1d199370011d1'],
  ['a0f405f22a982126'],
  ['388caf939dd28ce3'],
  ['a17212729936740a'],
  ['4c9d87239cc592fd'],
  ['28df9324694daffe'],
  ['f34c3d76025cc6b2'],
  ['067aa5867c04934e'],
  ['c11bdf022ff7ea82'],
  ['04dd9c829f02a334'],
  ['3d383b408587ddea'],
  ['65e8390f2873f8b1'],
  ['13af858e6f4f281e'],
  ['c13322f1823904a1'],
  ['4078f97757499649'],
  ['413f20546743d9a0'],
  ['56ae73d7babf6cff'],
  ['56b181e2bc419d7a'],
  ['40eba20ad5894830'],
];
export const BUNDLE_MARKERS = [
  ['1e2228027bd67024', 14],
  ['f01a31577b21c2f5', 12],
  ['ca95537dceb1f12f', 16],
  ['e215a511b476016d', 13],
  ['fb4aa54364da67f1', 20],
  ['edd900d62fc91ac6', 12],
  ['8fcc1d4056c6ae6a', 17],
  ['ce2f8c71374a31ab', 20],
  ['271e10d9d9f928cf', 22],
  ['2652996f90d92e47', 11],
  ['00f19d7d1c7ef511', 19],
];
export const MACHINE_NAMES = [
  ['0ce95ce091a637be', 9],
  ['bc29b436167a5e0a', 10],
  ['3da0104abba7c2fe', 10],
  ['0c3510d254d908b8', 9],
  ['e272f7800e9a370c', 8],
  ['947d075e987ae600', 6, 3],
  ['5988e1fec0e99128', 7, 3],
];

const productTrace = termFinder(TRACE_TERMS);
const pathTrace = termFinder(PATH_TERMS);
const segments = new Set(PATH_SEGMENTS.map(([print]) => print));
const productDirs = new Set(PRODUCT_DIRS.map(([print]) => print));

/** Whether a package path part (its name before the first dot) is a private product folder. */
export const productDirectory = (part) => productDirs.has(fingerprint(String(part).toLowerCase().split('.')[0]));
const privatePaths = new Set(PRIVATE_PATHS.map(([print]) => print));
const bundleMarker = termFinder(BUNDLE_MARKERS, { caseSensitive: true });

// The Android app's Kotlin sources sit under its package name, which every
// published APK already carries; only what lies below it is checked.
const ANDROID_PACKAGE_DIR = /^(open-pdf-studio\/src-tauri\/gen\/android\/[\w-]+\/src\/\w+\/(?:java|kotlin)\/)com\/ghosttekz\/ocudraw\/community\//;

/** Whether a source path is outside what Foundation may publish. */
export function unapprovedPath(relative) {
  if (ANDROID_PACKAGE_DIR.test(relative)) return unapprovedPath(relative.replace(ANDROID_PACKAGE_DIR, '$1'));
  if (pathTrace(relative)) return true;
  return relative.toLowerCase().split('/').some((part) => segments.has(fingerprint(part.split('.')[0])) && part.split('.')[0].length > 0);
}

/** Whether `text` holds a string only private code contains (case-sensitive). */
export const hasBundleMarker = (text) => bundleMarker(text);

/** Whether `text` (a line or a file name) holds a private product trace. */
export const hasProductTrace = (text) => productTrace(text);

// A path into somebody's home folder says who built the tree and on what
// machine. Paths in tests use one of these stand-in names instead.
const STAND_IN_USERS = new Set(['a', 'u', 'x', 'ik', 'me', 'o', 'sam', 'user', 'iemand', 'person', 'reviewer']);
const HOME_FOLDER = /\/(?:home|Users)\/([A-Za-z0-9_-]+)|[A-Za-z]:[\\/]+[Uu]sers[\\/]+([A-Za-z0-9_-]+)/g;
const machineName = termFinder(MACHINE_NAMES);

/** What `text` (a line or a file name) gives away about the machine it was written on, or ''. */
export function personalTrace(text) {
  const line = String(text);
  for (const match of line.matchAll(HOME_FOLDER)) {
    if (!STAND_IN_USERS.has((match[1] || match[2]).toLowerCase())) return 'home folder path';
  }
  return machineName(line) ? 'machine name' : '';
}

// ----- What a line-by-line read of the raw text does not see -----

// Characters that show nothing, or only change the direction of the text.
// biome-ignore lint/suspicious/noMisleadingCharacterClass: each character is meant on its own
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g;
// Cyrillic and Greek letters drawn like Latin ones.
const LOOKALIKES = new Map([...'аaвbеeкkмmнhоoрpсcтtуyхxіiјjѕsһhԁdӏlԛqԝwαaβbεeιiκkνvοoρpτtυuχxΑaΒbΕeΖzΗhΙiΚkΜmΝnΟoΡpΤtΥyΧxАaВbЕeКkМmНhОoРpСcТtХxІiЈjЅs']
  .reduce((pairs, c, i, all) => (i % 2 ? pairs : [...pairs, [c, all[i + 1]]]), []));
const NON_ASCII = /[^\x00-\x7f]/;

function foldLookalikes(text) {
  if (!NON_ASCII.test(text)) return text;
  return text.normalize('NFKC').replace(INVISIBLE, '').replace(/[Ͱ-ԯ]/g, (c) => LOOKALIKES.get(c) ?? c);
}

const fromCode = (code) => (code <= 0x10ffff ? String.fromCodePoint(code) : '');
const ESCAPED = /\\u\{[0-9a-f]{1,6}\}|\\u[0-9a-f]{4}|\\x[0-9a-f]{2}|\\[0-7]{3}|&#x[0-9a-f]{1,6};?|&#[0-9]{1,7};?|%[0-9a-f]{2}|fromCharCode/i;

/** Escaped characters as the characters they stand for. */
function unescapeText(text) {
  if (!ESCAPED.test(text)) return text;
  return text
    .replace(/\\u\{([0-9a-f]{1,6})\}/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/\\x([0-9a-f]{2})/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/\\([0-7]{3})/g, (_, o) => fromCode(parseInt(o, 8)))
    .replace(/&#x([0-9a-f]{1,6});?/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/&#([0-9]{1,7});?/g, (_, d) => fromCode(Number(d)))
    .replace(/%([0-9a-f]{2})/gi, (_, h) => fromCode(parseInt(h, 16)))
    .replace(/fromCharCode\(\s*((?:0x[0-9a-f]+|\d+)(?:\s*,\s*(?:0x[0-9a-f]+|\d+))*)\s*\)/gi,
      (_, list) => `'${list.split(',').map((n) => fromCode(Number(n.trim()))).join('')}'`);
}

const QUOTED = /(['"`])([^'"`\n]*)\1/g;
/**
 * The text as one line: line breaks (with a comment marker that continues
 * the comment) and runs of spaces read as one space, and string pieces
 * joined with `+` or `[...].join('')` read as the string they make.
 */
function joinPieces(text) {
  return text
    .replace(/[ \t]*\r?\n[ \t]*(?:(?:\/\/+|#+|\*+|--|;+|>+|<!--)[ \t]?)?[ \t]*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/(['"`])\s*\+\s*\1/g, '')
    .replace(/(['"`])\s*\+\s*(['"`])/g, '')
    .replace(/\[((?:\s*(['"`])[^'"`]*\2\s*,)*\s*(['"`])[^'"`]*\3\s*,?\s*)\]\s*\.join\(\s*(?:(['"`])\4)?\s*\)/g,
      (_, body) => `'${[...body.matchAll(QUOTED)].map((m) => m[2]).join('')}'`);
}

const BASE64_RUN = /[A-Za-z0-9+/_-]{6,}={0,2}/g;
const HEX_RUN = /(?:[0-9a-fA-F]{2}){4,}/g;
/** Text that base64 or hex runs in `text` decode to. */
function decodedRuns(text) {
  const out = [];
  for (const [run] of text.matchAll(BASE64_RUN)) {
    const bytes = Buffer.from(run, 'base64');
    if (bytes.length >= 4) out.push(bytes.toString('latin1'));
  }
  for (const [run] of text.matchAll(HEX_RUN)) out.push(Buffer.from(run, 'hex').toString('latin1'));
  return out.length ? out.join('\n') : '';
}

const PRINTABLE_RUN = /[\t\x20-\x7e]{4,}/g;
const WIDE_RUN = /(?:[\t\x20-\x7e]\0){4,}|(?:\0[\t\x20-\x7e]){4,}/g;
const MAX_NESTED_BYTES = 256 * 1024 * 1024;

/** The members of a zip archive (zip, jar, apk, aar, docx...): [name, bytes]. */
export function zipMembers(bytes) {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0 || end + 22 > bytes.length) return [];
  const count = bytes.readUInt16LE(end + 10);
  let at = bytes.readUInt32LE(end + 16);
  const members = [];
  let total = 0;
  for (let i = 0; i < count && at + 46 <= bytes.length && bytes.readUInt32LE(at) === 0x02014b50; i++) {
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const skip = nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    at += 46 + skip;
    if (local + 30 > bytes.length) { members.push([name, Buffer.alloc(0)]); continue; }
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    const raw = bytes.subarray(start, start + size);
    let data = Buffer.alloc(0);
    try {
      if (method === 0) data = raw;
      else if (method === 8) data = inflateRawSync(raw, { maxOutputLength: MAX_NESTED_BYTES });
    } catch { /* an unreadable member: its name is still checked */ }
    total += data.length;
    if (total > MAX_NESTED_BYTES) throw new Error('Archive expands past the scan limit.');
    members.push([name, data]);
  }
  return members;
}

/** The byte streams packed inside a file: PDF streams, gzip, brotli, zip members. */
function packedParts(relative, bytes, depth) {
  const parts = [];
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-' || /\.pdf$/i.test(relative)) {
    const text = bytes.toString('latin1');
    for (let at = text.indexOf('stream'), n = 0; at >= 0; at = text.indexOf('stream', at + 6), n++) {
      let start = at + 6;
      if (text[start] === '\r') start++;
      if (text[start] === '\n') start++;
      const end = text.indexOf('endstream', start);
      if (end < 0) break;
      try { parts.push([`${relative}#stream${n}`, inflateSync(bytes.subarray(start, end), { maxOutputLength: MAX_NESTED_BYTES })]); } catch { /* not deflated */ }
      at = end;
    }
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try { parts.push([`${relative}#gunzip`, gunzipSync(bytes, { maxOutputLength: MAX_NESTED_BYTES })]); } catch { /* not gzip */ }
  }
  if (/\.br$/i.test(relative)) {
    try { parts.push([`${relative}#brotli`, brotliDecompressSync(bytes, { maxOutputLength: MAX_NESTED_BYTES })]); } catch { /* not brotli */ }
  }
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && depth < 3) {
    for (const [name, data] of zipMembers(bytes)) parts.push([`${relative}!${name}`, data]);
  }
  return parts;
}

// Build paths that third-party binaries carry: hosted CI runners and the
// virtual home folder of compiled-to-web libraries.
const BUILD_USERS = new Set(['runner', 'runneradmin', 'web_user']);
const personalInBinary = (text, homeFolders = true) => {
  if (homeFolders) {
    for (const match of text.matchAll(HOME_FOLDER)) {
      const user = (match[1] || match[2]).toLowerCase();
      if (STAND_IN_USERS.has(user) || BUILD_USERS.has(user)) continue;
      return 'home folder path';
    }
  }
  return machineName(text) ? 'machine name' : '';
};

// Credentials, keys and key stores: never in a public tree, license or not.
const SECRETS = [
  // A key, not the header a key parser looks for: the header and its body.
  [/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,240}?[A-Za-z0-9+/]{60}/, 'private key'],
  // (Spaces as [ ] so that this line is not itself a match.)
  [/untrusted comment:[ ][^\n]*secret[ ]key/i, 'update signing secret key'],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}|\bgithub_pat_[A-Za-z0-9_]{40,}/, 'GitHub token'],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/, 'service API key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'cloud access key'],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/, 'chat token'],
  [/\bAIza[0-9A-Za-z_-]{35}/, 'API key'],
  [/\bnpm_[A-Za-z0-9]{36}\b|_authToken\s*=\s*[^\s$]/, 'package registry token'],
  [/\btskey-(?:auth|client|api)-[A-Za-z0-9-]{10,}/, 'private network key'],
];
const SECRET_FILE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|[^/]+\.(?:jks|keystore)|key\.properties|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^/]*)?|\.npmrc|\.netrc|\.git-credentials)$/i;
// Test certificates live with the tests; a key store anywhere else is a real one.
const KEY_STORE = /\.(?:p12|pfx)$/i;
const TEST_FIXTURE = /(?:^|\/)(?:tests?\/)?fixtures\//;

/** The credential `text` holds, or ''. */
export function secretTrace(text) {
  for (const [pattern, what] of SECRETS) if (pattern.test(text)) return what;
  return '';
}

/** Whether `relative` names a credential or key store file. */
export const secretFile = (relative) => SECRET_FILE.test(relative) || (KEY_STORE.test(relative) && !TEST_FIXTURE.test(relative));

// The fixed word list every Brotli decoder carries (RFC 7932, appendix A),
// also inside the PDF engine. It is ordinary web text with some of the guarded
// words, and it is known by its bytes: one changed byte and it is read again.
const BROTLI_WORDS = {
  start: Buffer.from('timedownlifeleftback'),
  length: 122784,
  sha256: '20e42eb1b511c21806d4d227d07e5dd06877d8ce7b3a817f378f313653f35c70',
};

/** `bytes` with each exact copy of the Brotli word list blanked; the same buffer when it holds none. */
export function withoutBrotliWords(bytes) {
  const { start, length, sha256 } = BROTLI_WORDS;
  let out = bytes;
  let at = bytes.indexOf(start);
  while (at >= 0 && at + length <= bytes.length) {
    const exact = createHash('sha256').update(bytes.subarray(at, at + length)).digest('hex') === sha256;
    if (exact) {
      if (out === bytes) out = Buffer.from(bytes);
      out.fill(0, at, at + length);
    }
    at = bytes.indexOf(start, at + (exact ? length : 1));
  }
  return out;
}

/**
 * Every private trace in one file, in any form it can take: lines, the text
 * as one line, lookalike letters, escapes, base64 and hex runs, and binary
 * files with what they pack (PDF streams, gzip, brotli, zip members).
 * Returns { product, personal, secret } lists of places.
 */
export function fileTraces(relative, bytes, { exempt = false, depth = 0, builtCode = false, homeFolders = true, secrets = true } = {}) {
  const found = { product: [], personal: [], secret: [] };
  const add = (kind, where) => { if (!found[kind].includes(where)) found[kind].push(where); };
  const check = (text, where, binary, productText = text) => {
    if (!exempt && productTrace(productText)) add('product', where);
    const personal = binary || builtCode || !homeFolders ? personalInBinary(text, homeFolders) : personalTrace(text);
    if (personal) add('personal', `${where}: ${personal}`);
    const secret = secrets ? secretTrace(text) : '';
    if (secret) add('secret', `${where}: ${secret}`);
  };
  if (depth > 0) {
    if (!exempt && productTrace(relative)) add('product', `${relative}: file name`);
    if (secrets && secretFile(relative)) add('secret', `${relative}: credential file`);
  }
  if (bytes.includes(0)) {
    // The strings a binary holds: runs of readable bytes, as single-byte
    // text and as UTF-16 (either byte order).
    const latin = bytes.toString('latin1');
    const readable = (text) => (text.match(PRINTABLE_RUN) || []).join('\n');
    const text = readable(latin);
    // Only the product words skip the Brotli list; names and credentials are looked for in every byte.
    const rest = withoutBrotliWords(bytes);
    check(text, `${relative} (binary)`, true, rest === bytes ? text : readable(rest.toString('latin1')));
    const wide = (latin.match(WIDE_RUN) || []).map((run) => run.replaceAll('\0', '')).join('\n');
    if (wide) check(wide, `${relative} (binary, UTF-16)`, true);
  } else {
    const text = bytes.toString('utf8');
    // Packed text has no line-by-line read of its own; a credential spans lines.
    if (depth > 0) check(text, relative, false);
    else if (secrets && secretTrace(text)) add('secret', `${relative}: ${secretTrace(text)}`);
    const folded = foldLookalikes(unescapeText(text));
    if (folded !== text) check(folded, `${relative} (escaped or lookalike letters)`, false);
    const joined = joinPieces(folded);
    check(joined, `${relative} (text read as one line)`, false);
    const decoded = decodedRuns(text);
    if (decoded) check(decoded, `${relative} (base64 or hex)`, true);
  }
  for (const [name, data] of packedParts(relative, bytes, depth)) {
    const inner = fileTraces(name, data, { exempt, depth: depth + 1, builtCode, homeFolders, secrets });
    for (const kind of Object.keys(found)) for (const where of inner[kind]) add(kind, where);
  }
  return found;
}

const generatedDirs = new Set([
  'open-pdf-studio/node_modules',
  'open-pdf-studio/dist',
  // Generated by every native build; the Android project beside it is
  // published and checked like the rest of the tree.
  'open-pdf-studio/src-tauri/gen/schemas',
  'open-pdf-studio/src-tauri/target',
  'open-pdf-studio/src-tauri/resources/tessdata',
  'open-pdf-studio/src-tauri/resources/fonts',
  'target',
]);

// What an Android build writes into the published Android project (its
// .gitignore files). A signing configuration is not among them: none may
// sit in the tree.
const ANDROID_BUILD_OUTPUT = /^open-pdf-studio\/src-tauri\/gen\/android\/(?:(?:[^/]+\/)*(?:build|\.gradle|\.cxx|\.externalNativeBuild|\.idea|captures|\.tauri|[^/]+\.iml)|local\.properties|tauri\.settings\.gradle|app\/(?:src\/main\/(?:assets|jniLibs)|tauri\.build\.gradle\.kts|proguard-tauri\.pro|tauri\.properties|src\/main\/java\/com\/ghosttekz\/ocudraw\/community\/generated))$/;
const generated = (relative) => generatedDirs.has(relative) || ANDROID_BUILD_OUTPUT.test(relative);

// No private file or folder may be present (generated folders and .git aside).
async function checkPrivatePaths(dir) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, item.name);
    const relative = path.relative(root, name).replaceAll(path.sep, '/');
    if (relative === '.git' || generated(relative)) continue;
    if (privatePaths.has(fingerprint(relative))) throw new Error(`Private source present: ${relative}`);
    if (item.isDirectory()) await checkPrivatePaths(name);
  }
}

async function exists(name) {
  return access(path.isAbsolute(name) ? name : path.join(root, name)).then(() => true, () => false);
}

// A file the bundler copies from an installed package unchanged (the PDF.js
// worker) carries that library's own words (a typeface name, an error
// message). It is known by its bytes: identical to the package's file.
let installedNames;
async function installedCopy(relative, bytes) {
  const named = /^(.+)-[A-Za-z0-9_-]{8}(\.[A-Za-z0-9]+)$/.exec(path.basename(relative));
  if (!named) return false;
  const modules = path.join(root, 'open-pdf-studio', 'node_modules');
  installedNames ??= await readdir(modules, { recursive: true }).catch(() => []);
  for (const name of installedNames) {
    const base = path.basename(name);
    // The bundler may give the copy another extension (.mjs as .js).
    if (!base.startsWith(`${named[1]}.`)) continue;
    const candidate = await readFile(path.join(modules, name)).catch(() => null);
    if (candidate && candidate.equals(bytes)) return true;
  }
  return false;
}

/** Every reason the built bundle in `dir` is not publishable, as text lines. */
export async function bundleProblems(dir) {
  const problems = [];
  const walk = async (folder) => {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      const name = path.join(folder, item.name);
      const relative = path.relative(dir, name).replaceAll(path.sep, '/');
      if (item.isDirectory()) { await walk(name); continue; }
      if (!item.isFile()) { problems.push(`${relative}: not a regular file`); continue; }
      // A source map gives away the source paths and text of what was built.
      if (/\.map$/i.test(item.name)) problems.push(`${relative}: source map`);
      const bytes = await readFile(name);
      const text = bytes.toString('latin1');
      if (bundleMarker(text)) problems.push(`${relative}: private marker`);
      if (/sourceMappingURL=data:/.test(text)) problems.push(`${relative}: inline source map`);
      const deep = fileTraces(relative, bytes, { builtCode: true });
      for (const where of [...deep.personal, ...deep.secret]) problems.push(where);
      if ((productTrace(text) || deep.product.length) && !await installedCopy(relative, bytes)) {
        problems.push(`${relative}: private product trace`);
      }
    }
  };
  await walk(dir);
  return problems;
}

async function scanBundle(dir) {
  const problems = await bundleProblems(dir);
  if (problems.length) throw new Error(`Private code or traces in the built bundle:\n${problems.slice(0, 100).join('\n')}`);
}

/**
 * The tracked entries of `git ls-files -s -z` output that are not regular
 * files: a symbolic link reads another file (perhaps outside the tree) and
 * a submodule brings in a repository the tree does not hold.
 */
export function linkedEntries(stage) {
  return stage.split('\0').filter(Boolean).flatMap((entry) => {
    const [mode] = entry.split(' ');
    const name = entry.slice(entry.indexOf('\t') + 1);
    if (mode === '120000') return [`${name}: symbolic link`];
    if (mode === '160000') return [`${name}: submodule`];
    if (!/^100(?:644|755)$/.test(mode)) return [`${name}: mode ${mode}`];
    return name === '.gitmodules' || name.endsWith('/.gitmodules') ? [`${name}: submodule list`] : [];
  });
}

/**
 * What a public workflow may not do: run on a machine of the owner's
 * (self-hosted, or a runner picked by a variable), run fork code with the
 * repository's secrets and write token (pull_request_target), or leave the
 * token's rights to the repository setting (no top-level permissions).
 */
export function workflowProblems(relative, text) {
  const problems = [];
  if (/self-hosted/i.test(text)) problems.push(`${relative}: self-hosted runner`);
  for (const [, value] of text.matchAll(/^\s*runs-on:\s*(.+?)\s*$/gm)) {
    if (value.includes('${{') && !/^\$\{\{\s*matrix\.[\w-]+\s*\}\}$/.test(value)) {
      problems.push(`${relative}: runner chosen by an expression (${value})`);
    }
  }
  if (/^\s*pull_request_target\s*:|^\s*-\s*pull_request_target\b|\[[^\]]*\bpull_request_target\b/m.test(text)) {
    problems.push(`${relative}: pull_request_target trigger`);
  }
  if (!/^permissions:/m.test(text)) problems.push(`${relative}: no top-level permissions`);
  return problems;
}

async function verifyWorkflows(expected) {
  const problems = [];
  for (const relative of expected) {
    if (!/^\.github\/workflows\/[^/]+\.ya?ml$/.test(relative)) continue;
    problems.push(...workflowProblems(relative, await readFile(path.join(root, relative), 'utf8')));
  }
  if (problems.length) throw new Error(`Public workflows that expose the owner's machines or secrets:\n${problems.join('\n')}`);
}

async function verifyPublicTree(expected) {
  const hits = [];
  const personal = [];
  const secrets = [];
  for (const relative of expected) {
    const exempt = traceExempt.test(relative);
    // A license's text is its own; its file name is checked like any other.
    if (productTrace(relative)) hits.push(`${relative}: file name`);
    if (personalTrace(relative)) personal.push(`${relative}: ${personalTrace(relative)} in the file name`);
    if (secretFile(relative)) secrets.push(`${relative}: credential file`);
    const bytes = await readFile(path.join(root, relative));
    if (!bytes.includes(0)) {
      for (const [index, line] of bytes.toString('utf8').split('\n').entries()) {
        if (!exempt && productTrace(line)) hits.push(`${relative}:${index + 1}`);
        const found = personalTrace(line);
        if (found) personal.push(`${relative}:${index + 1}: ${found}`);
      }
    }
    const deep = fileTraces(relative, bytes, { exempt });
    hits.push(...deep.product);
    personal.push(...deep.personal);
    secrets.push(...deep.secret);
  }
  const problems = [];
  if (hits.length) problems.push(`Private product traces in public source:\n${hits.slice(0, 100).join('\n')}`);
  if (personal.length) problems.push(`Home folder paths or machine names in public source:\n${personal.slice(0, 100).join('\n')}`);
  if (secrets.length) problems.push(`Credentials in public source:\n${secrets.slice(0, 100).join('\n')}`);
  if (problems.length) throw new Error(problems.join('\n'));
}

async function verifyPublicSbom(state, pkg) {
  const sbom = JSON.parse(await readFile(path.join(root, 'SBOM.cdx.json'), 'utf8'));
  if (sbom.bomFormat !== 'CycloneDX' || sbom.metadata?.component?.name !== 'Oculith Draw Foundation'
    || sbom.metadata.component.version !== pkg.version || !Array.isArray(sbom.components)) {
    throw new Error('Invalid Foundation SBOM.');
  }
  const properties = Object.fromEntries((sbom.metadata.properties || []).map((item) => [item.name, item.value]));
  const hash = async (relative) => createHash('sha256').update(await readFile(path.join(root, relative))).digest('hex');
  if ((state && properties['ocudraw:sourceCommit'] !== state.commit)
    || (!state && properties['ocudraw:sourceCommit'])
    || properties['ocudraw:cargoLockSha256'] !== await hash('Cargo.lock')
    || properties['ocudraw:npmLockSha256'] !== await hash('open-pdf-studio/package-lock.json')) {
    throw new Error('Foundation SBOM does not match its source and lockfiles.');
  }
  const app = path.join(root, 'open-pdf-studio');
  const notices = path.join(app, 'src-tauri', 'package-notices');
  const [lock, npmInventory, rustInventory, rustNotices] = await Promise.all([
    readFile(path.join(app, 'package-lock.json'), 'utf8'),
    readFile(path.join(notices, 'npm-inventory.json'), 'utf8'),
    readFile(path.join(notices, 'rust-inventory.json'), 'utf8'),
    readFile(path.join(notices, 'rust-notice-manifest.json'), 'utf8'),
  ]).then((items) => items.map((item) => JSON.parse(item)));
  const npmLocked = Object.entries(lock.packages)
    .filter(([name, item]) => name && !item.dev)
    .map(([name, item]) => [name.slice('node_modules/'.length), item.version, item.license ?? null]);
  if (JSON.stringify(npmInventory.packages.map((item) =>
    [item.name, item.version, item.licenseFromLockfile])) !== JSON.stringify(npmLocked)) {
    throw new Error('Foundation npm inventory differs from the lockfile.');
  }
  const rustExternal = rustInventory.packages.filter((item) => !item.workspace);
  if (rustInventory.cargoLockSha256 !== properties['ocudraw:cargoLockSha256']
    || rustNotices.cargoLockSha256 !== properties['ocudraw:cargoLockSha256']
    || rustNotices.externalPackageCount !== rustExternal.length
    || JSON.stringify(rustNotices.packages.map((item) => [item.name, item.version, item.source]))
      !== JSON.stringify(rustExternal.map((item) => [item.name, item.version, item.source]))) {
    throw new Error('Foundation Rust inventory differs from the lockfile or notices.');
  }
  if (sbom.components.length !== npmInventory.packages.length + rustExternal.length) {
    throw new Error('Foundation SBOM component count differs from the inventories.');
  }
  const refs = sbom.components.map((item) => item['bom-ref']);
  if (new Set(refs).size !== refs.length) throw new Error('Duplicate Foundation SBOM component.');
}

async function checkSourceTree(dir, expected) {
  for (const item of await readdir(dir, { withFileTypes: true })) {
    const name = path.join(dir, item.name);
    const relative = path.relative(root, name).replaceAll(path.sep, '/');
    if (generated(relative)) continue;
    if (item.isDirectory()) { await checkSourceTree(name, expected); continue; }
    if (relative === 'SOURCE-MANIFEST.json') continue;
    if (/^open-pdf-studio\/src-tauri\/binaries\/(?:pdfium-worker|ocudraw-community-pdfium-worker)-[a-zA-Z0-9_-]+$/.test(relative)) continue;
    if (!item.isFile() || !expected.has(relative)) {
      throw new Error(`Unlisted or non-regular source entry: ${relative}`);
    }
  }
}

export async function verifyCommunityExport({ bundle = false, published = false } = {}) {
  if (published) {
    if (await exists('SOURCE-STATE.json') || await exists('SOURCE-MANIFEST.json')) {
      throw new Error('Published Foundation source retains private source provenance.');
    }
    const files = execFileSync('git', ['ls-files', '-z'], { cwd: root })
      .toString('utf8').split('\0').filter(Boolean);
    const links = linkedEntries(execFileSync('git', ['ls-files', '-s', '-z'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString('utf8'));
    if (links.length) throw new Error(`Links in public source (only regular files are published):\n${links.join('\n')}`);
    const expected = new Set(files);
    for (const relative of expected) {
      if ((!rootFiles.has(relative) && !sourceRoots.some((dir) => relative.startsWith(dir)))
        || unapprovedPath(relative)) throw new Error(`Unapproved public source path: ${relative}`);
    }
    const pkg = JSON.parse(await readFile(path.join(root, 'open-pdf-studio/package.json'), 'utf8'));
    await verifyPublicSbom(null, pkg);
    await verifyWorkflows(expected);
    await verifyPublicTree(expected);
    await checkPrivatePaths(root);
    if (bundle) await scanBundle(path.join(root, 'open-pdf-studio/dist'));
    return expected.size;
  }
  const manifest = JSON.parse(await readFile(path.join(root, 'SOURCE-MANIFEST.json'), 'utf8'));
  if (manifest.edition !== 'community' || !Array.isArray(manifest.files)) {
    throw new Error('Invalid Community source manifest.');
  }
  const state = JSON.parse(await readFile(path.join(root, 'SOURCE-STATE.json'), 'utf8'));
  const pkg = JSON.parse(await readFile(path.join(root, 'open-pdf-studio/package.json'), 'utf8'));
  const tauri = JSON.parse(await readFile(path.join(root, 'open-pdf-studio/src-tauri/tauri.conf.json'), 'utf8'));
  const linux = JSON.parse(await readFile(path.join(root, 'open-pdf-studio/src-tauri/tauri.linux.conf.json'), 'utf8'));
  const cargo = await readFile(path.join(root, 'open-pdf-studio/src-tauri/Cargo.toml'), 'utf8');
  if (state.edition !== 'community' || state.commit !== manifest.commit
    || state.version !== pkg.version || manifest.version !== pkg.version
    || state.files !== manifest.files.filter((item) =>
      !item.path.startsWith('docs/') && !['.github/workflows/ci.yml',
        '.github/workflows/installers.yml', '.github/workflows/quality.yml',
        '.github/workflows/update-rollout.yml'].includes(item.path)
      && !generatedFiles.has(item.path)).length) {
    throw new Error('Invalid Community source identity.');
  }
  if (!cargo.includes('description = "Oculith Draw Foundation, an open source PDF workspace"')
    || cargo.includes('description = "Oculith Draw,')) {
    throw new Error('Community native package description is not neutral.');
  }
  if (tauri.mainBinaryName !== 'ocudraw-community'
    || tauri.bundle?.externalBin?.[0] !== 'binaries/ocudraw-community-pdfium-worker'
    || linux.bundle?.externalBin?.[0] !== 'binaries/ocudraw-community-pdfium-worker') {
    throw new Error('Community native package binary names collide with the edition package.');
  }
  let previous = '';
  const expected = new Set();
  for (const item of manifest.files) {
    if (item.path <= previous) throw new Error(`Unsorted or duplicate source path: ${item.path}`);
    previous = item.path;
    expected.add(item.path);
    if (path.isAbsolute(item.path) || item.path.split('/').includes('..')) {
      throw new Error(`Unsafe source path: ${item.path}`);
    }
    if ((!rootFiles.has(item.path) && !sourceRoots.some((dir) => item.path.startsWith(dir)))
      || unapprovedPath(item.path)) {
      throw new Error(`Unapproved source path: ${item.path}`);
    }
    const digest = createHash('sha256').update(await readFile(path.join(root, item.path))).digest('hex');
    if (digest !== item.sha256) throw new Error(`Source hash mismatch: ${item.path}`);
  }
  await checkSourceTree(root, expected);
  if (!expected.has('SBOM.cdx.json')) throw new Error('Community SBOM is missing.');
  await verifyPublicSbom(state, pkg);
  await verifyWorkflows(expected);
  await verifyPublicTree(expected);
  await checkPrivatePaths(root);
  if (bundle) {
    const dist = path.join(root, 'open-pdf-studio', 'dist');
    if (!await exists(path.join(dist, 'index.html'))) throw new Error('Community bundle is missing.');
    await scanBundle(dist);
  }
  return manifest.files.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.some((arg) => !['--bundle', '--published'].includes(arg))) throw new Error('Usage: node scripts/community-export-verify.mjs [--bundle] [--published]');
  const count = await verifyCommunityExport({ bundle: args.includes('--bundle'), published: args.includes('--published') });
  process.stdout.write(`Verified ${count} Foundation source files${args.includes('--bundle') ? ' and bundle' : ''}.\n`);
}
