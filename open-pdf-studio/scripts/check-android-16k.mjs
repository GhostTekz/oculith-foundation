// Android 16 KB page size: every native library in the APK must have its
// LOAD segments aligned to at least 16 KB, be stored uncompressed, and start
// on a 16 KB boundary in the zip (zipalign -P 16). Devices with 16 KB pages
// refuse to load a library that is not (Play requires it for app updates
// from 2027-02-01). The end of GNU_RELRO must be on a 16 KB boundary too.
//
// Usage: node scripts/check-android-16k.mjs <app.apk> [--json]
// Needs the NDK (llvm-readelf) and build-tools (zipalign): NDK_HOME /
// ANDROID_NDK_HOME and ANDROID_HOME / ANDROID_SDK_ROOT, else /opt/android-sdk.
// Exits 1 when anything is misaligned.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const PAGE = 16384;

/** The LOAD alignments (bytes) in `llvm-readelf -lW` output. */
export function loadAlignments(readelfOutput) {
  return String(readelfOutput).split('\n')
    .filter((line) => /^\s*LOAD\s/.test(line))
    .map((line) => parseInt(line.trim().split(/\s+/).pop(), 16));
}

/**
 * The RELRO rule: the end of GNU_RELRO (VirtAddr + MemSiz) on a 16 KB
 * boundary, so the read-only-after-relocation range can be protected with
 * 16 KB pages. null when the library has no GNU_RELRO.
 */
export function relroEnd(readelfOutput) {
  const line = String(readelfOutput).split('\n').find((l) => /^\s*GNU_RELRO\s/.test(l));
  if (!line) return null;
  const f = line.trim().split(/\s+/);
  return parseInt(f[2], 16) + parseInt(f[5], 16);
}

/** Per library from `zipalign -c -v` output: { path, ok, compressed }. */
export function zipEntries(zipalignOutput) {
  return String(zipalignOutput).split('\n')
    .map((line) => line.match(/^\s*\d+\s+(lib\/\S+\.so)\s+\((.*)\)\s*$/))
    .filter(Boolean)
    .map(([, path, state]) => ({ path, ok: /^OK/.test(state), compressed: /compressed/.test(state) }));
}

function tool(kind) {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || '/opt/android-sdk';
  if (kind === 'readelf') {
    const ndk = process.env.NDK_HOME || process.env.ANDROID_NDK_HOME
      || (existsSync(join(sdk, 'ndk')) ? join(sdk, 'ndk', readdirSync(join(sdk, 'ndk')).sort().pop()) : '');
    return join(ndk, 'toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-readelf');
  }
  const bt = join(sdk, 'build-tools');
  const versions = existsSync(bt) ? readdirSync(bt).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })) : [];
  return join(bt, versions.pop() || '', 'zipalign');
}

export function checkApk(apk) {
  const readelf = tool('readelf');
  const zipalign = tool('zipalign');
  for (const t of [readelf, zipalign]) if (!existsSync(t)) throw new Error(`missing ${t}`);
  const dir = mkdtempSync(join(tmpdir(), 'apk16k-'));
  try {
    const unzip = spawnSync('unzip', ['-q', '-o', apk, 'lib/*', '-d', dir], { encoding: 'utf8' });
    if (unzip.status !== 0 && unzip.status !== 11) throw new Error(`unzip: ${unzip.stderr}`);
    const libs = [];
    const walk = (d, rel) => {
      if (!existsSync(d)) return;
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) walk(join(d, e.name), `${rel}${e.name}/`);
        else if (e.name.endsWith('.so')) libs.push(`${rel}${e.name}`);
      }
    };
    walk(join(dir, 'lib'), 'lib/');
    const za = spawnSync(zipalign, ['-c', '-P', '16', '-v', '4', apk], { encoding: 'utf8' });
    const inZip = new Map(zipEntries(za.stdout).map((e) => [e.path, e]));
    const result = libs.map((path) => {
      const out = spawnSync(readelf, ['-lW', join(dir, path)], { encoding: 'utf8' }).stdout;
      const aligns = loadAlignments(out);
      const z = inZip.get(path) || { ok: false, compressed: false };
      const relro = relroEnd(out);
      const relroOk = relro == null || relro % PAGE === 0;
      const elfOk = aligns.length > 0 && aligns.every((a) => a >= PAGE) && relroOk;
      return { path, loadAlign: [...new Set(aligns)].map((a) => `0x${a.toString(16)}`), relroEnd: relro == null ? null : `0x${relro.toString(16)}`, relroOk, elfOk, zipOk: z.ok && !z.compressed, compressed: z.compressed };
    });
    return { apk, zipalign: za.status === 0, libs: result, ok: za.status === 0 && result.length > 0 && result.every((r) => r.elfOk && r.zipOk) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && process.argv[1].endsWith('check-android-16k.mjs')) {
  const apk = process.argv[2];
  if (!apk) { console.error('usage: check-android-16k.mjs <app.apk> [--json]'); process.exit(2); }
  const r = checkApk(apk);
  if (process.argv.includes('--json')) console.log(JSON.stringify(r));
  else {
    for (const l of r.libs) console.log(`${l.elfOk && l.zipOk ? 'ok  ' : 'BAD '} ${l.path}  LOAD ${l.loadAlign.join(',')}  RELRO end ${l.relroEnd ?? '-'}${l.relroOk ? '' : ' (not on 16 KB)'}${l.compressed ? '  (compressed in the zip)' : ''}`);
    console.log(r.ok ? '16 KB page alignment: ok' : '16 KB page alignment: FAILED');
  }
  process.exit(r.ok ? 0 : 1);
}
