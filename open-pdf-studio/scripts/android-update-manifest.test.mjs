// The release script's manifest: what the app reads (update_manifest.rs).
import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync, createPublicKey, verify } from 'node:crypto';
import { buildManifest, signManifest, APP_ID } from './android-update-manifest.mjs';

test('a manifest names the app, version, url, size and sha256 of the APK', () => {
  const m = buildManifest({ apkBytes: Buffer.from('abc'), version: '2026.69.0', url: 'https://example.invalid/a.apk', notes: 'New' });
  assert.equal(m.schema, 1);
  assert.equal(m.app, APP_ID);
  assert.equal(m.size, 3);
  assert.equal(m.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(m.notes, 'New');
  assert.throws(() => buildManifest({ apkBytes: Buffer.from(''), version: 'next', url: 'https://x' }));
  assert.throws(() => buildManifest({ apkBytes: Buffer.from(''), version: '2026.1.0', url: 'ftp://x' }));
});

test('it is signed with Ed25519 over its exact bytes; another key or a changed byte fails', () => {
  const { privateKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const m = buildManifest({ apkBytes: Buffer.from('apk'), version: '2026.69.0', url: 'https://example.invalid/a.apk' });
  const { bytes, signature } = signManifest(m, pem);
  const sig = Buffer.from(signature, 'base64');
  assert.equal(sig.length, 64);
  assert.ok(verify(null, bytes, createPublicKey(privateKey), sig));
  const changed = Buffer.from(bytes); changed[10] ^= 1;
  assert.ok(!verify(null, changed, createPublicKey(privateKey), sig));
  const other = generateKeyPairSync('ed25519').publicKey;
  assert.ok(!verify(null, bytes, other, sig));
  const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => signManifest(m, rsa), /not Ed25519/);
});
