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
//!
//! A release can be withdrawn or staged after it is published, without a new
//! build: the signed manifest carries `hold` (no install takes this version)
//! and `rollout` (the share of installs, 0 to 100, that take it by
//! themselves). Both are inside the signed bytes. Each install is in a
//! bucket 0 to 99 from an id that never leaves the device and the version,
//! so the installs that go first differ from release to release
//! (`rollout_bucket`, `release_gate`). The desktop reads the same two
//! values from `update-desktop.json` (`ReleaseControl`, `update_gate.rs`).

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
    /// The release is withdrawn: nothing installs this version, and a copy
    /// already downloaded is discarded. Missing means false.
    #[serde(default)]
    pub hold: Option<bool>,
    /// The share of installs, 0 to 100, that take this version by
    /// themselves. A check the person asked for ignores it. Missing means
    /// 100 (every install), and so does a larger number.
    #[serde(default)]
    pub rollout: Option<u32>,
    /// Which writing of this version's manifest this is: a number that only
    /// grows each time the release's values are signed again. An install
    /// does not act on a lower one than it has read before for the same
    /// version (`update_gate::fresh_in`), so an earlier signed manifest
    /// cannot be served again to lift a hold. Missing means 0.
    #[serde(default)]
    pub serial: Option<u64>,
}

/// What the desktop's update check reads beside the updater's own
/// `latest.json`: the same `hold` and `rollout` for one desktop release,
/// signed like the Android manifest (`update-desktop.json` and its `.sig`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseControl {
    pub schema: u32,
    /// The release version these values are for.
    pub version: String,
    #[serde(default)]
    pub hold: Option<bool>,
    #[serde(default)]
    pub rollout: Option<u32>,
    /// As `Manifest::serial`.
    #[serde(default)]
    pub serial: Option<u64>,
}

/// Where one install stands for one release.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Cohort {
    /// 0 to 99, from `rollout_bucket`.
    pub bucket: u8,
    /// The person asked for this check: the rollout share does not apply.
    pub manual: bool,
}

impl Cohort {
    /// A check the person asked for.
    pub const MANUAL: Cohort = Cohort { bucket: LAST_BUCKET, manual: true };
}

/// The bucket of an install whose id cannot be kept: it goes last.
pub const LAST_BUCKET: u8 = 99;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Gate {
    /// This install may take the release now.
    Open,
    /// The release is withdrawn.
    Held,
    /// The release is not offered to this install yet.
    NotYet,
}

/// The bucket, 0 to 99, of the install `install_id` for `version`: the first
/// eight bytes of SHA-256 over a fixed label, the id and the version, modulo
/// 100. The version is part of it so that the same installs are not first
/// for every release. Nothing here is sent anywhere.
pub fn rollout_bucket(install_id: &[u8], version: &str) -> u8 {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(b"oculith-update-rollout-1\0");
    h.update((install_id.len() as u64).to_be_bytes());
    h.update(install_id);
    h.update(version.trim().as_bytes());
    let d = h.finalize();
    let n = u64::from_be_bytes(d[..8].try_into().expect("eight bytes"));
    (n % 100) as u8
}

/// Whether an install in `cohort` takes a release with these values: never a
/// held one; otherwise when the person asked, or when its bucket is under
/// the rollout share.
pub fn release_gate(hold: Option<bool>, rollout: Option<u32>, cohort: Cohort) -> Gate {
    if hold == Some(true) {
        return Gate::Held;
    }
    let share = rollout.unwrap_or(100).min(100);
    if cohort.manual || u32::from(cohort.bucket) < share {
        Gate::Open
    } else {
        Gate::NotYet
    }
}

/// Whether the desktop offers the update `offered` (the version the updater
/// found) to an install in `cohort`. Values for another version are not
/// applied to this one: `Err` then, and the check is made again later.
pub fn control_gate(control: &ReleaseControl, offered: &str, cohort: Cohort) -> Result<Gate, String> {
    if control.schema != 1 {
        return Err("unknown release control schema".into());
    }
    match (parse_version(&control.version), parse_version(offered)) {
        (Some(a), Some(b)) if a == b => Ok(release_gate(control.hold, control.rollout, cohort)),
        _ => Err("the release control is for another version".into()),
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Decision {
    /// The installed version is this one or newer: nothing to do.
    UpToDate,
    /// A newer build the app may download and install.
    Available,
    /// A newer build that was withdrawn (`hold`): not installed.
    Held,
    /// A newer build that this install is not offered yet (`rollout`).
    NotYet,
    /// A manifest the app does not act on, and why.
    Refused { reason: String },
}

/// Whether the text a build was given as its manifest key has the shape of
/// one: base64 of 32 bytes (the raw key) or of 44 (SubjectPublicKeyInfo),
/// bare or as PEM. Empty text is no key, which is allowed (a build without
/// an update channel). Checked while the app is compiled
/// (`update_gate.rs`), so a build with a mistyped key does not exist: such
/// a build could verify nothing, ever.
pub const fn key_text_ok(text: &str) -> bool {
    let b = text.as_bytes();
    let (mut start, mut end) = (0, b.len());
    while start < end && b[start].is_ascii_whitespace() {
        start += 1;
    }
    while end > start && b[end - 1].is_ascii_whitespace() {
        end -= 1;
    }
    if start == end {
        return true;
    }
    let pem = end - start >= 10 && b[start] == b'-' && b[start + 1] == b'-';
    let (mut digits, mut padding) = (0usize, 0usize);
    let mut i = start;
    let mut line_start = true;
    while i < end {
        let c = b[i];
        if pem && line_start && c == b'-' {
            // A PEM "-----BEGIN" or "-----END" line.
            while i < end && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        line_start = false;
        if c == b'\n' || c == b'\r' {
            if !pem {
                return false;
            }
            line_start = c == b'\n';
        } else if c == b'=' {
            padding += 1;
        } else if c.is_ascii_alphanumeric() || c == b'+' || c == b'/' {
            if padding > 0 {
                return false;
            }
            digits += 1;
        } else {
            return false;
        }
        i += 1;
    }
    // 32 bytes are 43 digits and one "="; 44 bytes are 59 and one.
    padding == 1 && (digits == 43 || digits == 59)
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
    verify_as(manifest_bytes, signature_b64, key)
}

/// The desktop's release control, verified the same way.
pub fn verify_control(bytes: &[u8], signature_b64: &str, key: &VerifyingKey) -> Result<ReleaseControl, String> {
    verify_as(bytes, signature_b64, key)
}

fn verify_as<T: serde::de::DeserializeOwned>(manifest_bytes: &[u8], signature_b64: &str, key: &VerifyingKey) -> Result<T, String> {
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

/// Whether a verified manifest is an update for this app at `current`, for
/// an install in `cohort`. `allow_http` only for a test build pointed at a
/// local server.
pub fn decide(m: &Manifest, app_id: &str, current: &str, allow_http: bool, cohort: Cohort) -> Decision {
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
    // A withdrawn release is not installed, whoever asks.
    if m.hold == Some(true) {
        return Decision::Held;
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
    match release_gate(m.hold, m.rollout, cohort) {
        Gate::Open => Decision::Available,
        Gate::Held => Decision::Held,
        Gate::NotYet => Decision::NotYet,
    }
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
    /// An install in the first bucket, checking by itself.
    const EVERY: Cohort = Cohort { bucket: 0, manual: false };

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
            hold: None,
            rollout: None,
            serial: None,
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
        assert_eq!(decide(&manifest("2026.69.0"), APP, "2026.68.0", false, EVERY), Decision::Available);
        assert_eq!(decide(&manifest("2026.68.1"), APP, "2026.68.0", false, EVERY), Decision::Available);
        assert_eq!(decide(&manifest("2026.68.0"), APP, "2026.68.0", false, EVERY), Decision::UpToDate);
        assert_eq!(decide(&manifest("2026.67.9"), APP, "2026.68.0", false, EVERY), Decision::UpToDate, "never older");
        assert_eq!(decide(&manifest("2026.9.0"), APP, "2026.68.0", false, EVERY), Decision::UpToDate, "numbers, not text");
    }

    #[test]
    fn what_the_app_does_not_act_on() {
        let refused = |m: &Manifest, cur: &str, http: bool| matches!(decide(m, APP, cur, http, EVERY), Decision::Refused { .. });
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

    /// The manifest as the builds released before `hold` and `rollout` read
    /// it (the struct of those builds, field for field).
    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    #[allow(dead_code)]
    struct ShippedManifest {
        schema: u32,
        app: String,
        version: String,
        url: String,
        sha256: String,
        size: u64,
        #[serde(default)]
        version_code: Option<u64>,
        #[serde(default)]
        min_version: Option<String>,
        #[serde(default)]
        notes: Option<String>,
    }

    /// A manifest as scripts/android-update-manifest.mjs writes it.
    fn script_manifest(extra: &str) -> Vec<u8> {
        format!(
            "{{\n  \"schema\": 1,\n  \"app\": \"{APP}\",\n  \"version\": \"2026.69.0\",\n  \"url\": \"https://example.invalid/a.apk\",\n  \"sha256\": \"{}\",\n  \"size\": 65000000,\n  \"versionCode\": 2027484831{extra}\n}}\n",
            "a".repeat(64)
        )
        .into_bytes()
    }

    fn sign(bytes: &[u8]) -> String {
        base64::engine::general_purpose::STANDARD.encode(key().sign(bytes).to_bytes())
    }

    #[test]
    fn a_manifest_without_the_new_fields_is_an_update_for_every_install() {
        let bytes = script_manifest("");
        let m = verify(&bytes, &sign(&bytes), &key().verifying_key()).unwrap();
        assert_eq!((m.hold, m.rollout), (None, None));
        for bucket in [0, 50, 99] {
            let c = Cohort { bucket, manual: false };
            assert_eq!(decide(&m, APP, "2026.68.0", false, c), Decision::Available, "bucket {bucket}");
        }
        assert_eq!(decide(&m, APP, "2026.68.0", false, Cohort::MANUAL), Decision::Available);
    }

    #[test]
    fn a_build_from_before_the_new_fields_reads_a_manifest_that_has_them() {
        let bytes = script_manifest(",\n  \"hold\": true,\n  \"rollout\": 10");
        let old: ShippedManifest = serde_json::from_slice(&bytes).expect("unknown fields are ignored");
        assert_eq!(old.version, "2026.69.0");
        assert_eq!(old.version_code, Some(2_027_484_831));
        let new = verify(&bytes, &sign(&bytes), &key().verifying_key()).unwrap();
        assert_eq!((new.hold, new.rollout), (Some(true), Some(10)));
    }

    #[test]
    fn a_held_release_is_installed_by_nobody() {
        let mut m = manifest("2026.69.0");
        m.hold = Some(true);
        m.rollout = Some(100);
        assert_eq!(decide(&m, APP, "2026.68.0", false, EVERY), Decision::Held);
        assert_eq!(decide(&m, APP, "2026.68.0", false, Cohort::MANUAL), Decision::Held, "also when asked for");
        // The build that is held is itself up to date: there is nothing older to go back to.
        assert_eq!(decide(&m, APP, "2026.69.0", false, EVERY), Decision::UpToDate);
        m.hold = Some(false);
        assert_eq!(decide(&m, APP, "2026.68.0", false, EVERY), Decision::Available);
    }

    #[test]
    fn the_rollout_share_decides_who_updates_without_asking() {
        let at = |rollout: u32, bucket: u8, manual: bool| {
            let mut m = manifest("2026.69.0");
            m.rollout = Some(rollout);
            decide(&m, APP, "2026.68.0", false, Cohort { bucket, manual })
        };
        for bucket in [0, 49, 50, 99] {
            assert_eq!(at(0, bucket, false), Decision::NotYet, "0%: bucket {bucket}");
            assert_eq!(at(100, bucket, false), Decision::Available, "100%: bucket {bucket}");
            assert_eq!(at(250, bucket, false), Decision::Available, "over 100 is 100: bucket {bucket}");
            assert_eq!(at(0, bucket, true), Decision::Available, "asked for, 0%: bucket {bucket}");
        }
        assert_eq!(at(50, 0, false), Decision::Available);
        assert_eq!(at(50, 49, false), Decision::Available);
        assert_eq!(at(50, 50, false), Decision::NotYet);
        assert_eq!(at(50, 99, false), Decision::NotYet);
        assert_eq!(at(50, 99, true), Decision::Available, "asked for");
        assert_eq!(at(1, 0, false), Decision::Available);
        assert_eq!(at(1, 1, false), Decision::NotYet);
        // A manifest the app would refuse is refused before the share is read.
        let mut m = manifest("2026.69.0");
        m.rollout = Some(0);
        m.sha256 = "xyz".into();
        assert!(matches!(decide(&m, APP, "2026.68.0", false, EVERY), Decision::Refused { .. }));
    }

    #[test]
    fn a_rollout_that_is_not_a_whole_number_from_zero_up_is_no_manifest() {
        for bad in ["-1", "12.5", "\"10\""] {
            let bytes = script_manifest(&format!(",\n  \"rollout\": {bad}"));
            assert!(verify(&bytes, &sign(&bytes), &key().verifying_key()).is_err(), "rollout {bad}");
        }
        let bytes = script_manifest(",\n  \"hold\": \"no\"");
        assert!(verify(&bytes, &sign(&bytes), &key().verifying_key()).is_err());
    }

    #[test]
    fn changing_hold_or_rollout_breaks_the_signature() {
        let bytes = script_manifest(",\n  \"hold\": true,\n  \"rollout\": 10");
        let sig = sign(&bytes);
        let text = String::from_utf8(bytes).unwrap();
        assert!(verify(text.as_bytes(), &sig, &key().verifying_key()).is_ok());
        let released = text.replace("\"hold\": true", "\"hold\": false");
        assert_ne!(released, text);
        assert!(verify(released.as_bytes(), &sig, &key().verifying_key()).is_err(), "hold taken off");
        let widened = text.replace("\"rollout\": 10", "\"rollout\": 100");
        assert!(verify(widened.as_bytes(), &sig, &key().verifying_key()).is_err(), "share raised");
        let stripped = text.replace(",\n  \"hold\": true,\n  \"rollout\": 10", "");
        assert!(verify(stripped.as_bytes(), &sig, &key().verifying_key()).is_err(), "fields removed");
    }

    /// Ids as a small fixed generator gives them (splitmix64), so the test
    /// is the same on every run.
    fn ids(n: usize) -> Vec<[u8; 16]> {
        let mut state = 0x9e37_79b9_7f4a_7c15_u64;
        let mut next = move || {
            state = state.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        };
        (0..n)
            .map(|_| {
                let mut id = [0u8; 16];
                id[..8].copy_from_slice(&next().to_be_bytes());
                id[8..].copy_from_slice(&next().to_be_bytes());
                id
            })
            .collect()
    }

    #[test]
    fn an_install_keeps_its_bucket_for_a_release_and_changes_it_between_releases() {
        let id = [3u8; 16];
        let b = rollout_bucket(&id, "2026.69.0");
        assert!(b < 100);
        assert_eq!(rollout_bucket(&id, "2026.69.0"), b, "the same every time");
        assert_eq!(rollout_bucket(&id, " 2026.69.0\n"), b, "space around the version does not count");
        // Over many installs, the bucket for one release says nothing about the next.
        let ids = ids(10_000);
        let same = ids.iter().filter(|id| rollout_bucket(*id, "2026.69.0") == rollout_bucket(*id, "2026.70.0")).count();
        assert!((50..=150).contains(&same), "{same} of 10000 kept their bucket (about 100 by chance)");
        let first = |v: &str| ids.iter().filter(|id| rollout_bucket(*id, v) < 10).map(|id| *id).collect::<std::collections::HashSet<_>>();
        let both = first("2026.69.0").intersection(&first("2026.70.0")).count();
        assert!((50..=150).contains(&both), "{both} installs were in the first 10% twice (about 100 by chance)");
    }

    #[test]
    fn buckets_are_even_over_ten_thousand_installs() {
        let ids = ids(10_000);
        for version in ["2026.69.0", "2026.69.412", "2027.1.3"] {
            let mut count = [0u32; 100];
            for id in &ids {
                count[usize::from(rollout_bucket(id, version))] += 1;
            }
            // 100 a bucket on average, standard deviation about 10.
            let (min, max) = (count.iter().min().unwrap(), count.iter().max().unwrap());
            assert!(*min >= 60 && *max <= 140, "{version}: buckets hold {min} to {max}");
            for share in [1u32, 10, 25, 50, 90] {
                let taken = ids
                    .iter()
                    .filter(|id| release_gate(None, Some(share), Cohort { bucket: rollout_bucket(*id, version), manual: false }) == Gate::Open)
                    .count() as f64;
                let want = f64::from(share) * 100.0;
                // Four standard deviations of a binomial share of 10,000.
                let slack = 4.0 * (10_000.0 * (f64::from(share) / 100.0) * (1.0 - f64::from(share) / 100.0)).sqrt();
                assert!((taken - want).abs() <= slack, "{version} at {share}%: {taken} installs, {want} expected, slack {slack:.0}");
            }
        }
    }

    #[test]
    fn the_desktop_control_gates_only_the_version_it_names() {
        let c = |hold, rollout| ReleaseControl { schema: 1, version: "2026.69.412".into(), hold, rollout, serial: None };
        let auto = |bucket| Cohort { bucket, manual: false };
        assert_eq!(control_gate(&c(None, None), "2026.69.412", auto(99)), Ok(Gate::Open));
        assert_eq!(control_gate(&c(Some(true), None), "2026.69.412", Cohort::MANUAL), Ok(Gate::Held));
        assert_eq!(control_gate(&c(None, Some(10)), "2026.69.412", auto(9)), Ok(Gate::Open));
        assert_eq!(control_gate(&c(None, Some(10)), "2026.69.412", auto(10)), Ok(Gate::NotYet));
        assert_eq!(control_gate(&c(None, Some(10)), "v2026.69.412", Cohort::MANUAL), Ok(Gate::Open));
        assert!(control_gate(&c(None, None), "2026.69.413", auto(0)).is_err(), "another release's values");
        let mut other = c(None, None);
        other.schema = 2;
        assert!(control_gate(&other, "2026.69.412", auto(0)).is_err());
        // Signed like the manifest; a changed value fails.
        let text = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"hold\": true\n}\n";
        let sig = sign(text.as_bytes());
        assert_eq!(verify_control(text.as_bytes(), &sig, &key().verifying_key()).unwrap(), c(Some(true), None));
        assert!(verify_control(text.replace("true", "false").as_bytes(), &sig, &key().verifying_key()).is_err());
    }

    #[test]
    fn the_serial_is_signed_and_a_file_without_one_counts_as_zero() {
        let bytes = script_manifest(",\n  \"hold\": true,\n  \"serial\": 1766000000");
        let sig = sign(&bytes);
        let m = verify(&bytes, &sig, &key().verifying_key()).unwrap();
        assert_eq!(m.serial, Some(1_766_000_000));
        let text = String::from_utf8(bytes.clone()).unwrap();
        let raised = text.replace("1766000000", "1766000001");
        assert!(verify(raised.as_bytes(), &sig, &key().verifying_key()).is_err(), "a raised serial does not verify");
        // The builds released before the serial read a manifest that has one.
        let old: ShippedManifest = serde_json::from_slice(&bytes).expect("unknown fields are ignored");
        assert_eq!(old.version, "2026.69.0");
        let plain = script_manifest("");
        assert_eq!(verify(&plain, &sign(&plain), &key().verifying_key()).unwrap().serial, None);
        for bad in ["-1", "1.5", "\"7\""] {
            let bytes = script_manifest(&format!(",\n  \"serial\": {bad}"));
            assert!(verify(&bytes, &sign(&bytes), &key().verifying_key()).is_err(), "serial {bad}");
        }
        let control = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"serial\": 12\n}\n";
        assert_eq!(verify_control(control.as_bytes(), &sign(control.as_bytes()), &key().verifying_key()).unwrap().serial, Some(12));
    }

    #[test]
    fn a_key_text_that_is_no_key_is_told_apart_before_the_app_is_built() {
        let vk = key().verifying_key();
        let raw = base64::engine::general_purpose::STANDARD.encode(vk.to_bytes());
        assert!(key_text_ok(&raw));
        assert!(key_text_ok(&format!("  {raw}\n")));
        let mut spki = vec![0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00];
        spki.extend_from_slice(&vk.to_bytes());
        let b64 = base64::engine::general_purpose::STANDARD.encode(&spki);
        assert!(key_text_ok(&b64));
        let pem = format!("-----BEGIN PUBLIC KEY-----\n{b64}\n-----END PUBLIC KEY-----\n");
        assert!(key_text_ok(&pem));
        assert!(key_text_ok(&pem.replace('\n', "\r\n")));
        assert!(key_text_ok(""), "no key: a build without an update channel");
        assert!(key_text_ok(" \n"));
        // Everything the shape check lets through for these, the app reads too.
        for good in [raw.as_str(), b64.as_str(), pem.as_str()] {
            assert!(parse_public_key(good).is_ok());
        }
        for bad in ["AAAA", "not a key", &raw[..40], &format!("{raw}A"), &raw.replace('=', ""), &format!("{} {}", &raw[..20], &raw[20..]),
            "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----", "${{ vars.OCULITH_UPDATE_PUBKEY }}"] {
            assert!(!key_text_ok(bad), "{bad}");
            assert!(parse_public_key(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn sha256_is_lower_case_hex() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
