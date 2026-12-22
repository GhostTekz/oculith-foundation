// Saving into a protected (encrypted) PDF without taking its protection off.
//
// pdf-lib cannot write into an encrypted file. A file that opens without a
// password (an empty user password) and whose permissions allow annotations
// is saved like this:
//   1. readProtection: the file's /Encrypt dictionary and /ID, as they are.
//   2. unlockProtection: the file key from the empty user password (ISO
//      32000-2 7.6.4.3.3, algorithm 2.A), checked against /U and /Perms. Only
//      the standard handler with AES-256 (V5, R5/R6) is done here; another one
//      keeps the plain refusal (save-failure.js).
//   3. loadDecrypted: the document parsed with every string and stream
//      decrypted by that key, numbers and all other values exactly as the
//      file has them, for the saver to work on like any other file.
//   4. protectDocument, just before the bytes are written: every string and
//      stream encrypted again with the same file key (AES-256-CBC, a fresh
//      IV each, 7.6.3), and the file's own /Encrypt dictionary and /ID put
//      back unchanged. The owner password, the user password and the
//      permissions are the file's own: nothing is removed or replaced.
// The result is a full rewrite (never an appended update) without object
// streams, so every object is encrypted on its own.

import { PDFDocument, PDFParser, PDFObjectStreamParser, PDFXRefStreamParser, PDFDict, PDFName, PDFArray, PDFString, PDFHexString, PDFStream,
  PDFRawStream, PDFRef, PDFNumber, PDFBool } from 'pdf-lib';

/** Permission bit 6 (ISO 32000-2 table 22): add or modify annotations. */
const MAY_ANNOTATE = 1 << 5;

const subtle = () => globalThis.crypto?.subtle;

function bytesOf(obj) {
  if (obj instanceof PDFString || obj instanceof PDFHexString) return obj.asBytes();
  return null;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The protection of `pdfDoc` (loaded with ignoreEncryption): null when the
 * file is not encrypted, else what a save needs to put it back.
 * @param {import('pdf-lib').PDFDocument} pdfDoc
 */
export function readProtection(pdfDoc) {
  const ctx = pdfDoc.context;
  const encrypt = ctx.trailerInfo.Encrypt;
  if (!encrypt) return null;
  const dict = encrypt instanceof PDFRef ? ctx.lookup(encrypt, PDFDict) : encrypt;
  if (!(dict instanceof PDFDict)) return { dict: null, reason: 'unsupported' };
  const name = (k) => dict.lookup(PDFName.of(k))?.toString?.() ?? null;
  const num = (k) => { const v = dict.lookup(PDFName.of(k)); return v instanceof PDFNumber ? v.asNumber() : null; };
  const str = (k) => bytesOf(dict.lookup(PDFName.of(k)));
  const id = ctx.trailerInfo.ID ? ctx.lookup(ctx.trailerInfo.ID) : null;
  const ids = id instanceof PDFArray ? id.asArray().map((x) => bytesOf(ctx.lookup(x))).filter(Boolean) : [];
  const em = dict.lookup(PDFName.of('EncryptMetadata'));
  // The crypt filter of streams and of strings: AESV3 (encrypted) or Identity (not).
  const cf = dict.lookup(PDFName.of('CF'));
  const method = (k) => {
    const n = name(k) || '/Identity';
    if (n === '/Identity') return 'identity';
    const f = cf instanceof PDFDict ? cf.lookup(PDFName.of(n.slice(1))) : null;
    const cfm = f instanceof PDFDict ? f.lookup(PDFName.of('CFM'))?.toString?.() : null;
    return cfm === '/AESV3' ? 'aes' : cfm === '/None' ? 'identity' : 'unsupported';
  };
  return {
    stm: method('StmF'), str: method('StrF'),
    dict, filter: name('Filter'), v: num('V'), r: num('R'), p: num('P'),
    o: str('O'), u: str('U'), oe: str('OE'), ue: str('UE'), perms: str('Perms'),
    encryptMetadata: !(em instanceof PDFBool && em.asBoolean() === false),
    id: ids,
  };
}

// ── AES with WebCrypto ──────────────────────────────────────────────────────

async function aesKey(raw) {
  return subtle().importKey('raw', raw, { name: 'AES-CBC' }, false, ['encrypt', 'decrypt']);
}

/** AES-CBC encryption of whole blocks without padding (WebCrypto pads: the padding block is dropped). */
async function cbcEncryptNoPad(key, iv, data) {
  const out = new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, key, data));
  return out.subarray(0, data.length);
}

/** AES-CBC decryption of whole blocks without padding: a valid padding block is made and appended. */
async function cbcDecryptNoPad(key, iv, data) {
  const last = data.subarray(data.length - 16);
  const pad = new Uint8Array(16).fill(16);
  for (let i = 0; i < 16; i++) pad[i] ^= last[i];
  // E(K, pad XOR C_last) as one CBC block with a zero IV.
  const extra = await cbcEncryptNoPad(key, new Uint8Array(16), pad);
  return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv }, key, concat(data, extra)));
}

async function sha(name, data) {
  return new Uint8Array(await subtle().digest(name, data));
}

/** Algorithm 2.B (ISO 32000-2): the hash of a password, a salt and (for the owner) /U. */
async function hash2B(password, salt, udata) {
  let k = await sha('SHA-256', concat(password, salt, udata));
  for (let round = 0; ; round++) {
    const k1 = concat(password, k, udata);
    const block = new Uint8Array(k1.length * 64);
    for (let i = 0; i < 64; i++) block.set(k1, i * k1.length);
    const key = await subtle().importKey('raw', k.subarray(0, 16), { name: 'AES-CBC' }, false, ['encrypt']);
    const e = await cbcEncryptNoPad(key, k.subarray(16, 32), block);
    let sum = 0;
    for (let i = 0; i < 16; i++) sum += e[i];
    k = await sha(['SHA-256', 'SHA-384', 'SHA-512'][sum % 3], e);
    if (round >= 63 && e[e.length - 1] <= round + 1 - 32) break;
  }
  return k.subarray(0, 32);
}

const equalBytes = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The file key of a protection read by readProtection, from the empty user
 * password: `{ key }`, or `{ reason }` — 'unsupported' (not the standard
 * handler with AES-256), 'password' (the file needs a password to open),
 * 'annotations' (its permissions do not allow annotations), 'damaged'.
 */
export async function unlockProtection(prot) {
  if (!prot?.dict || prot.filter !== '/Standard' || prot.v !== 5 || (prot.r !== 5 && prot.r !== 6)) return { reason: 'unsupported' };
  if (prot.stm === 'unsupported' || prot.str === 'unsupported') return { reason: 'unsupported' };
  if (!subtle()) return { reason: 'unsupported' };
  const { u, ue, perms } = prot;
  if (!u || u.length < 48 || !ue || ue.length !== 32) return { reason: 'damaged' };
  const pw = new Uint8Array(0);
  const hash = prot.r === 6 ? (salt) => hash2B(pw, salt, new Uint8Array(0)) : (salt) => sha('SHA-256', concat(pw, salt));
  if (!equalBytes(await hash(u.subarray(32, 40)), u.subarray(0, 32))) return { reason: 'password' };
  const intermediate = await aesKey(await hash(u.subarray(40, 48)));
  const fileKey = await cbcDecryptNoPad(intermediate, new Uint8Array(16), ue);
  if (perms && perms.length === 16) {
    const p = await cbcDecryptNoPad(await aesKey(fileKey), new Uint8Array(16), perms);
    const stated = (p[0] | (p[1] << 8) | (p[2] << 16) | (p[3] << 24));
    if (String.fromCharCode(p[9], p[10], p[11]) !== 'adb' || stated !== (prot.p | 0)) return { reason: 'damaged' };
  }
  if (!((prot.p | 0) & MAY_ANNOTATE)) return { reason: 'annotations' };
  return { key: fileKey };
}

// ── Strings and streams ─────────────────────────────────────────────────────

/** The signature value of a signature dictionary is never encrypted (7.6.2). */
const isSignatureValue = (dict, key) => key === 'Contents' && dict.has(PDFName.of('ByteRange'));

/** Apply `fn` (bytes → bytes) to every string in `obj`, depth first. */
async function mapStrings(obj, fn) {
  if (obj instanceof PDFDict) {
    for (const [k, v] of obj.entries()) {
      const b = bytesOf(v);
      if (b) { if (!isSignatureValue(obj, k.decodeText())) obj.set(k, PDFHexString.of(hex(await fn(b)))); }
      else if (v instanceof PDFDict || v instanceof PDFArray) await mapStrings(v, fn);
    }
  } else if (obj instanceof PDFArray) {
    for (let i = 0; i < obj.size(); i++) {
      const v = obj.get(i);
      const b = bytesOf(v);
      if (b) obj.set(i, PDFHexString.of(hex(await fn(b))));
      else if (v instanceof PDFDict || v instanceof PDFArray) await mapStrings(v, fn);
    }
  }
}

const typeOf = (dict) => dict.lookup(PDFName.of('Type'))?.toString?.() ?? '';

/** Whether a stream's own contents are left unencrypted: an Identity crypt filter, or metadata the file keeps plain. */
function streamStaysPlain(dict, prot) {
  if (prot.stm === 'identity') return true;
  if (typeOf(dict) === '/Metadata' && !prot.encryptMetadata) return true;
  const f = dict.lookup(PDFName.of('Filter'));
  const names = f instanceof PDFArray ? f.asArray().map(String) : f ? [String(f)] : [];
  return names.includes('/Crypt');
}

async function encryptBytes(key, data) {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return concat(iv, new Uint8Array(await subtle().encrypt({ name: 'AES-CBC', iv }, key, data)));
}

/** AES-256-CBC with the IV in front and PKCS#7 padding; a malformed value is kept as it is. */
async function decryptBytes(key, data) {
  if (data.length < 32 || data.length % 16 !== 0) return data.length < 16 ? new Uint8Array(0) : data;
  try {
    return new Uint8Array(await subtle().decrypt({ name: 'AES-CBC', iv: data.subarray(0, 16) }, key, data.subarray(16)));
  } catch {
    return data;
  }
}

// ── Reading the document decrypted ─────────────────────────────────────────

/**
 * The document of `bytes` with its strings and streams decrypted by
 * `fileKey`, every other value exactly as the file has it, and no /Encrypt:
 * the saver works on it as on any other file.
 */
export async function loadDecrypted(bytes, prot, fileKey) {
  const key = await aesKey(fileKey);
  const parser = PDFParser.forBytesWithOptions(bytes, Infinity, false, false);
  const ctx = parser.context;
  const topLevel = [];
  // pdf-lib's own step, except that an object stream is decrypted before its
  // objects are read; they are plain inside it (7.6.2), the others are not.
  parser.parseIndirectObject = async function parseIndirectObject() {
    const ref = this.parseIndirectObjectHeader();
    this.skipWhitespaceAndComments();
    const object = this.parseObject();
    this.skipWhitespaceAndComments();
    this.matchKeyword([0x65, 0x6e, 0x64, 0x6f, 0x62, 0x6a]); // endobj
    const type = object instanceof PDFRawStream ? typeOf(object.dict) : '';
    if (type === '/ObjStm') {
      const plain = prot.stm === 'identity' ? object : PDFRawStream.of(object.dict, await decryptBytes(key, object.contents));
      await PDFObjectStreamParser.forStream(plain).parseIntoContext();
    } else if (type === '/XRef') {
      // A cross-reference stream is never encrypted; pdf-lib reads the trailer from it.
      PDFXRefStreamParser.forStream(object).parseIntoContext();
    } else {
      ctx.assign(ref, object);
      topLevel.push(ref);
    }
    return ref;
  };
  await parser.parseDocument();
  const encryptRef = ctx.trailerInfo.Encrypt instanceof PDFRef ? ctx.trailerInfo.Encrypt : null;
  for (const ref of topLevel) {
    if (encryptRef && ref.objectNumber === encryptRef.objectNumber && ref.generationNumber === encryptRef.generationNumber) continue;
    const obj = ctx.lookup(ref);
    if (obj instanceof PDFRawStream) {
      if (prot.str === 'aes') await mapStrings(obj.dict, (b) => decryptBytes(key, b));
      if (!streamStaysPlain(obj.dict, prot)) ctx.assign(ref, PDFRawStream.of(obj.dict, await decryptBytes(key, obj.contents)));
    } else if (prot.str !== 'aes') {
      continue;
    } else if (obj instanceof PDFDict || obj instanceof PDFArray) {
      await mapStrings(obj, (b) => decryptBytes(key, b));
    } else if (bytesOf(obj)) {
      ctx.assign(ref, PDFHexString.of(hex(await decryptBytes(key, bytesOf(obj)))));
    }
  }
  if (encryptRef) ctx.delete(encryptRef);
  delete ctx.trailerInfo.Encrypt;
  // What PDFDocument.load does with its parsed context (its constructor is not public API).
  return Reflect.construct(PDFDocument, [ctx, false, false]);
}

// ── Encrypting the document again ──────────────────────────────────────────

/**
 * Encrypt every string and stream of `pdfDoc` with the file key of `prot`
 * and put the file's own /Encrypt and /ID back. Call it after the saver's
 * last change and save with `{ useObjectStreams: false }`.
 * @param {import('pdf-lib').PDFDocument} pdfDoc  the decrypted document as the saver left it
 * @param {ReturnType<typeof readProtection>} prot
 * @param {Uint8Array} fileKey  unlockProtection's key
 */
export async function protectDocument(pdfDoc, prot, fileKey) {
  await pdfDoc.flush();
  const ctx = pdfDoc.context;
  const key = await aesKey(fileKey);
  const enc = (b) => encryptBytes(key, b);
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (obj instanceof PDFStream) {
      const type = typeOf(obj.dict);
      // Cross-reference and object streams of the source: this save writes
      // neither (a table, objects on their own).
      if (type === '/XRef' || type === '/ObjStm') { ctx.delete(ref); continue; }
      if (prot.str === 'aes') await mapStrings(obj.dict, enc);
      if (streamStaysPlain(obj.dict, prot)) continue;
      ctx.assign(ref, PDFRawStream.of(obj.dict, await enc(obj.getContents())));
    } else if (prot.str !== 'aes') {
      continue;
    } else if (obj instanceof PDFDict || obj instanceof PDFArray) {
      await mapStrings(obj, enc);
    } else if (bytesOf(obj)) {
      ctx.assign(ref, PDFHexString.of(hex(await enc(bytesOf(obj)))));
    }
  }
  // The file's own security: its /Encrypt dictionary as it was (never
  // encrypted itself) and its /ID.
  ctx.trailerInfo.Encrypt = ctx.register(prot.dict.clone(ctx));
  if (prot.id.length === 2) ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(hex(prot.id[0])), PDFHexString.of(hex(prot.id[1]))]);
}

// ── Reading a protected file's own markups ──────────────────────────────────

/**
 * pdf-lib's document of `bytes` for reading: as PDFDocument.load with
 * ignoreEncryption, except that a protected file this module can unlock
 * (unlockProtection) is read decrypted, so its strings (markup values,
 * units, scales) read as they were saved. Another protected file reads as
 * before.
 */
export async function loadReadable(bytes, options = {}) {
  const doc = await PDFDocument.load(bytes, { ...options, ignoreEncryption: true });
  if (!doc.isEncrypted) return doc;
  const prot = readProtection(doc);
  const { key } = await unlockProtection(prot);
  return key ? loadDecrypted(bytes, prot, key) : doc;
}

// ── Signatures ──────────────────────────────────────────────────────────────

const isSigValue = (d) => d instanceof PDFDict && (typeOf(d) === '/Sig' || typeOf(d) === '/DocTimeStamp'
  || (d.has(PDFName.of('ByteRange')) && d.has(PDFName.of('Contents'))));

/**
 * Whether `pdfDoc` holds a digital signature: a signature value (/Sig with
 * /ByteRange and /Contents), a signature field with a value, or a
 * certification (/Perms with DocMDP or UR3 in the catalog). A save into a
 * protected file rewrites every byte, so such a file is not saved into.
 */
export function signatureIn(pdfDoc) {
  const perms = pdfDoc.catalog.lookup(PDFName.of('Perms'));
  if (perms instanceof PDFDict && perms.entries().length) return true;
  for (const [, obj] of pdfDoc.context.enumerateIndirectObjects()) {
    const d = obj instanceof PDFDict ? obj : null;
    if (!d) continue;
    if (isSigValue(d)) return true;
    if (d.lookup(PDFName.of('FT'))?.toString?.() === '/Sig' && d.lookup(PDFName.of('V')) instanceof PDFDict) return true;
  }
  return false;
}
