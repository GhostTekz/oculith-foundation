//! The Android self-update manifest: what a newer build is, where its APK is,
//! and its SHA-256, signed with the release's Ed25519 manifest key.
//!
//! The release workflow publishes `update-android.json` and
//! `update-android.json.sig` (base64 of the 64-byte Ed25519 signature over
//! the exact bytes of the JSON) with each GitHub Release. The app verifies
//! the signature before it reads a field, then decides here whether the
//! manifest is an update it may install. Pure, so it is tested on the host;
//! the network and the installer are in `mobile_update.rs` and the Kotlin
//! updater module.

use base64::Engine;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};

/// The largest APK an update may be (the release APK is about 65 MB).
pub const MAX_APK_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u32,
    /// The Android application id the APK is for.
    pub app: String,
    /// The release version, `year.minor.patch` (tauri.conf.json `version`).
    pub version: String,
    /// The APK's download URL.
    pub url: String,
    /// SHA-256 of the APK, lower-case hex.
    pub sha256: String,
    /// The APK's size in bytes.
    pub size: u64,
    /// The APK's Android versionCode (scripts/android-version-code.mjs), for
    /// the release check that it only grows. Android enforces it too.
    #[serde(default)]
    pub version_code: Option<u64>,
    /// The oldest installed version that may update to this one directly
    /// (older ones install it by hand).
    #[serde(default)]
    pub min_version: Option<String>,
    /// What's new, shown once after the update.
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Decision {
    /// The installed version is this one or newer: nothing to do.
    UpToDate,
    /// A newer build the app may download and install.
    Available,
    /// A manifest the app does not act on, and why.
    Refused { reason: String },
}

/// The public key from its base64 (32 raw bytes) or PEM (SubjectPublicKeyInfo) form.
pub fn parse_public_key(text: &str) -> Result<VerifyingKey, String> {
    let t = text.trim();
    let b64 = if t.starts_with("-----BEGIN") {
        t.lines().filter(|l| !l.starts_with("-----")).collect::<String>()
    } else {
        t.to_string()
    };
    let raw = base64::engine::general_purpose::STANDARD
        .decode(b64.trim())
        .map_err(|e| format!("public key is not base64: {e}"))?;
    // SPKI for Ed25519 is a 12-byte prefix and the 32-byte key.
    let key: &[u8] = match raw.len() {
        32 => &raw,
        44 => &raw[12..],
        n => return Err(format!("public key has {n} bytes")),
    };
    let arr: [u8; 32] = key.try_into().map_err(|_| "public key length".to_string())?;
    VerifyingKey::from_bytes(&arr).map_err(|e| format!("public key: {e}"))
}

/// Verify `signature_b64` over `manifest_bytes`, then parse the manifest.
/// Nothing in the manifest is read before the signature holds.
pub fn verify(manifest_bytes: &[u8], signature_b64: &str, key: &VerifyingKey) -> Result<Manifest, String> {
    let sig = base64::engine::general_purpose::STANDARD
        .decode(signature_b64.trim())
        .map_err(|_| "signature is not base64".to_string())?;
    let sig: [u8; 64] = sig.as_slice().try_into().map_err(|_| "signature is not 64 bytes".to_string())?;
    key.verify(manifest_bytes, &Signature::from_bytes(&sig))
        .map_err(|_| "the manifest's signature does not verify".to_string())?;
    serde_json::from_slice(manifest_bytes).map_err(|e| format!("manifest: {e}"))
}

/// `year.minor.patch` as numbers; anything else is not a version.
pub fn parse_version(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.trim().trim_start_matches('v').split('.');
    let a = it.next()?.parse().ok()?;
    let b = it.next().unwrap_or("0").parse().ok()?;
    let c = it.next().unwrap_or("0").split(['-', '+']).next()?.parse().ok()?;
    if it.next().is_some() {
        return None;
    }
    Some((a, b, c))
}

/// Whether a verified manifest is an update for this app at `current`.
/// `allow_http` only for a test build pointed at a local server.
pub fn decide(m: &Manifest, app_id: &str, current: &str, allow_http: bool) -> Decision {
    let refuse = |r: &str| Decision::Refused { reason: r.to_string() };
    if m.schema != 1 {
        return refuse("unknown manifest schema");
    }
    if m.app != app_id {
        return refuse("the manifest is for another app");
    }
    let (Some(new), Some(cur)) = (parse_version(&m.version), parse_version(current)) else {
        return refuse("a version is not year.minor.patch");
    };
    // Never an older build, and the same build is nothing to do.
    if new <= cur {
        return Decision::UpToDate;
    }
    if let Some(min) = m.min_version.as_deref() {
        match parse_version(min) {
            Some(min) if cur < min => return refuse("this version is too old to update directly"),
            Some(_) => {}
            None => return refuse("minVersion is not a version"),
        }
    }
    let https = m.url.starts_with("https://");
    if !(https || (allow_http && m.url.starts_with("http://"))) {
        return refuse("the APK URL is not https");
    }
    if m.sha256.len() != 64 || !m.sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        return refuse("sha256 is not 64 hex digits");
    }
    if m.size == 0 || m.size > MAX_APK_BYTES {
        return refuse("the APK size is out of range");
    }
    Decision::Available
}

/// Lower-case hex SHA-256 of `bytes`.
pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let d = Sha256::digest(bytes);
    d.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const APP: &str = "com.ghosttekz.ocudraw.community";

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn manifest(version: &str) -> Manifest {
        Manifest {
            schema: 1,
            app: APP.into(),
            version: version.into(),
            url: format!("https://example.invalid/oculith-{version}.apk"),
            sha256: "a".repeat(64),
            size: 65_000_000,
            version_code: Some(2_027_484_831),
            min_version: None,
            notes: Some("New: pipe runs".into()),
        }
    }

    fn signed(m: &Manifest) -> (Vec<u8>, String) {
        let bytes = serde_json::to_vec(m).unwrap();
        let sig = key().sign(&bytes);
        (bytes, base64::engine::general_purpose::STANDARD.encode(sig.to_bytes()))
    }

    #[test]
    fn a_signed_manifest_verifies_and_parses() {
        let m = manifest("2026.69.0");
        let (bytes, sig) = signed(&m);
        assert_eq!(verify(&bytes, &sig, &key().verifying_key()).unwrap(), m);
    }

    #[test]
    fn a_tampered_manifest_or_signature_is_refused() {
        let (mut bytes, sig) = signed(&manifest("2026.69.0"));
        let at = bytes.windows(4).position(|w| w == b"2026").unwrap();
        bytes[at + 3] = b'7';
        assert!(verify(&bytes, &sig, &key().verifying_key()).is_err(), "a changed byte");
        let (bytes, _) = signed(&manifest("2026.69.0"));
        let other = SigningKey::from_bytes(&[9u8; 32]);
        let sig = base64::engine::general_purpose::STANDARD.encode(other.sign(&bytes).to_bytes());
        assert!(verify(&bytes, &sig, &key().verifying_key()).is_err(), "another key");
        assert!(verify(&bytes, "not base64!", &key().verifying_key()).is_err());
        assert!(verify(&bytes, "AAAA", &key().verifying_key()).is_err(), "too short");
    }

    #[test]
    fn the_public_key_reads_as_raw_base64_or_pem() {
        let vk = key().verifying_key();
        let raw = base64::engine::general_purpose::STANDARD.encode(vk.to_bytes());
        assert_eq!(parse_public_key(&raw).unwrap(), vk);
        let mut spki = vec![0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
        spki.extend_from_slice(&vk.to_bytes());
        let pem = format!(
            "-----BEGIN PUBLIC KEY-----\n{}\n-----END PUBLIC KEY-----\n",
            base64::engine::general_purpose::STANDARD.encode(&spki)
        );
        assert_eq!(parse_public_key(&pem).unwrap(), vk);
        assert!(parse_public_key("AAAA").is_err());
    }

    #[test]
    fn only_a_newer_version_is_an_update() {
        assert_eq!(decide(&manifest("2026.69.0"), APP, "2026.68.0", false), Decision::Available);
        assert_eq!(decide(&manifest("2026.68.1"), APP, "2026.68.0", false), Decision::Available);
        assert_eq!(decide(&manifest("2026.68.0"), APP, "2026.68.0", false), Decision::UpToDate);
        assert_eq!(decide(&manifest("2026.67.9"), APP, "2026.68.0", false), Decision::UpToDate, "never older");
        assert_eq!(decide(&manifest("2026.9.0"), APP, "2026.68.0", false), Decision::UpToDate, "numbers, not text");
    }

    #[test]
    fn what_the_app_does_not_act_on() {
        let refused = |m: &Manifest, cur: &str, http: bool| matches!(decide(m, APP, cur, http), Decision::Refused { .. });
        let mut m = manifest("2026.69.0");
        m.app = "com.example.other".into();
        assert!(refused(&m, "2026.68.0", false));
        let mut m = manifest("2026.69.0");
        m.url = "http://example.invalid/a.apk".into();
        assert!(refused(&m, "2026.68.0", false), "plain http");
        assert!(!refused(&m, "2026.68.0", true), "plain http for a local test server");
        let mut m = manifest("2026.69.0");
        m.sha256 = "xyz".into();
        assert!(refused(&m, "2026.68.0", false));
        let mut m = manifest("2026.69.0");
        m.size = MAX_APK_BYTES + 1;
        assert!(refused(&m, "2026.68.0", false));
        let mut m = manifest("2026.69.0");
        m.min_version = Some("2026.60.0".into());
        assert!(refused(&m, "2026.59.3", false), "too old to update directly");
        assert!(!refused(&m, "2026.60.0", false));
        let mut m = manifest("2026.69.0");
        m.schema = 2;
        assert!(refused(&m, "2026.68.0", false));
        assert!(refused(&manifest("next"), "2026.68.0", false));
    }

    #[test]
    fn versions_parse_as_numbers() {
        assert_eq!(parse_version("2026.68.0"), Some((2026, 68, 0)));
        assert_eq!(parse_version("v2026.68.1"), Some((2026, 68, 1)));
        assert_eq!(parse_version("2026.68"), Some((2026, 68, 0)));
        assert_eq!(parse_version("2026.68.1-rc1"), Some((2026, 68, 1)));
        assert_eq!(parse_version("2026.68.0.1"), None);
        assert_eq!(parse_version("x"), None);
    }

    /// A signature made by scripts/android-update-manifest.mjs (Node's Ed25519)
    /// with the same seed verifies here: the release tooling and the app agree.
    #[test]
    fn a_signature_from_the_release_script_verifies() {
        let sig = "7OjpHRjo21fC9sF0GAVZiU3Gh+LN4V0s7Jnq6hiPHzM1lIwWnB7/nY9oQAukxIdpp+LkBXOxERD0qJgDAskWBA==";
        let msg = b"{\"schema\":1}\n";
        let raw = base64::engine::general_purpose::STANDARD.decode(sig).unwrap();
        let sig = Signature::from_bytes(&raw.try_into().unwrap());
        assert!(key().verifying_key().verify(msg, &sig).is_ok());
    }

    #[test]
    fn sha256_is_lower_case_hex() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
