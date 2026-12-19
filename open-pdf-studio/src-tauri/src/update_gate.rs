//! Withdrawn and staged releases: where this install stands, and the
//! desktop's question before it offers an update.
//!
//! A release can be held (nobody installs it) or rolled out to a share of
//! installs, by values in a signed file of the release (update_manifest.rs).
//! The Android app reads them from its own update manifest
//! (mobile_update.rs). The desktop's updater has its own `latest.json`,
//! which is not signed as a whole, so the desktop reads the two values from
//! `update-desktop.json` beside it, signed with the manifest key, before it
//! offers the update the updater found (`update_release_gate`).
//!
//! Which installs go first is decided on the device: a random id made once,
//! kept in the app's data folder and never sent anywhere, gives a bucket
//! 0 to 99 for each release.
//!
//! Beside the id the install keeps the highest `serial` it has read for each
//! version (`fresh_in`). The signed files carry that number, and it grows
//! each time a release's values are signed again, so an earlier signed file
//! of the same version (from before a hold, say) is not acted on when it is
//! served again.
//!
//! Nothing here answers "open" because something could not be read: a
//! control file the release says it has but which is not there, one that
//! does not verify, one for another version and one older than what was
//! read before all answer "retry".

use crate::update_manifest::{self, Cohort, Gate, LAST_BUCKET};
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The public key of the manifest signature (base64 or PEM), set by the
/// release build. Without it the desktop offers every update the updater
/// finds, as before.
const PUBKEY: Option<&str> = option_env!("OCULITH_UPDATE_PUBKEY");
// A build whose key text is not a key could verify nothing, ever, and no
// update could repair it. It does not compile.
const _: () = assert!(
    match PUBKEY {
        Some(text) => update_manifest::key_text_ok(text),
        None => true,
    },
    "OCULITH_UPDATE_PUBKEY is set but is not an Ed25519 public key (base64 of the 32-byte key, or its PEM)"
);
/// The updater's file, and the control file published beside it.
const UPDATER_FILE: &str = "latest.json";
const CONTROL_FILE: &str = "update-desktop.json";
/// The highest serial read for each version, kept beside the install id.
const SERIALS_FILE: &str = "release-serials.json";
/// How many versions' serials are kept (the highest versions).
const SERIALS_KEPT: usize = 8;

/// The key a build was given, when it has one that reads as a key. `None`
/// for no key and for an empty one; also for text that passed the shape
/// check at compile time and still is no key (not a point on the curve),
/// which the release workflow rules out before it publishes.
pub fn usable_key(text: Option<&str>) -> Option<ed25519_dalek::VerifyingKey> {
    let text = text.filter(|k| !k.trim().is_empty())?;
    update_manifest::parse_public_key(text).ok()
}

/// What reading the id file gave.
#[derive(Debug, PartialEq)]
pub enum StoredId {
    /// The id that was kept.
    Have([u8; 16]),
    /// No file, or one that holds no id: a new id is made.
    Make,
    /// The file is there and could not be read now. It is left alone: the
    /// id in it is the install's, and the next start may read it.
    Unreadable,
}

/// What a read of the id file means.
pub fn stored_id(read: Result<Vec<u8>, std::io::ErrorKind>) -> StoredId {
    match read {
        Ok(bytes) => match std::str::from_utf8(&bytes).ok().and_then(parse_id) {
            Some(id) => StoredId::Have(id),
            None => StoredId::Make,
        },
        Err(std::io::ErrorKind::NotFound) => StoredId::Make,
        Err(_) => StoredId::Unreadable,
    }
}

/// The id of this install: 16 random bytes, written once as hex to
/// `dir/install-id`. `None` when it can be neither read nor kept.
pub fn install_id_in(dir: &Path) -> Option<[u8; 16]> {
    let file = dir.join("install-id");
    match stored_id(std::fs::read(&file).map_err(|e| e.kind())) {
        StoredId::Have(id) => return Some(id),
        StoredId::Unreadable => return None,
        StoredId::Make => {}
    }
    let id: [u8; 16] = rand::random();
    std::fs::create_dir_all(dir).ok()?;
    let hex: String = id.iter().map(|b| format!("{b:02x}")).collect();
    std::fs::write(&file, format!("{hex}\n")).ok()?;
    // What is used is what was kept (another start may have written first).
    parse_id(&std::fs::read_to_string(&file).ok()?)
}

fn parse_id(text: &str) -> Option<[u8; 16]> {
    let t = text.trim();
    if t.len() != 32 || !t.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut id = [0u8; 16];
    for (i, byte) in id.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&t[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(id)
}

/// This install's bucket for `version`, from the id in `dir`. An install
/// that cannot keep an id is in the last bucket: it waits for the full
/// rollout instead of drawing a new bucket on every start.
pub fn bucket_in(dir: &Path, version: &str) -> u8 {
    match install_id_in(dir) {
        Some(id) => update_manifest::rollout_bucket(&id, version),
        None => LAST_BUCKET,
    }
}

/// Where this install keeps its id and the serials it has read.
pub fn state_dir(app: &tauri::AppHandle) -> Option<PathBuf> {
    use tauri::Manager;
    app.path().app_data_dir().ok().map(|data| data.join("update"))
}

/// Where this install stands for the release `version`.
pub fn cohort(app: &tauri::AppHandle, version: &str, manual: bool) -> Cohort {
    let bucket = match state_dir(app) {
        Some(dir) => bucket_in(&dir, version),
        None => LAST_BUCKET,
    };
    Cohort { bucket, manual }
}

/// Whether a verified file of `version` with this `serial` may be acted on:
/// not when this install has read a higher serial for the same version
/// before (an earlier signed file served again). A higher one is kept in
/// `dir`. A file without a serial counts as 0. `Err` says why not; the
/// caller then does nothing with the file and asks again later.
pub fn fresh_in(dir: &Path, version: &str, serial: u64) -> Result<(), String> {
    let Some((a, b, c)) = update_manifest::parse_version(version) else {
        return Err("a version is not year.minor.patch".into());
    };
    let name = format!("{a}.{b}.{c}");
    let file = dir.join(SERIALS_FILE);
    let mut seen: BTreeMap<String, u64> = match std::fs::read(&file) {
        // A file that does not read as the list starts the list again.
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_default(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => BTreeMap::new(),
        // There, and not readable now: not taken as "nothing read before".
        Err(e) => return Err(format!("what this install has read of its releases cannot be read now ({})", e.kind())),
    };
    let before = seen.get(&name).copied().unwrap_or(0);
    if serial < before {
        return Err("the release's values are older than the ones this install has already read".into());
    }
    if serial > before {
        seen.insert(name, serial);
        while seen.len() > SERIALS_KEPT {
            let lowest = seen.keys().min_by_key(|v| update_manifest::parse_version(v)).cloned();
            match lowest {
                Some(v) => seen.remove(&v),
                None => break,
            };
        }
        // An install that cannot keep the number goes on without it.
        if let Ok(text) = serde_json::to_vec(&seen) {
            let part = dir.join(format!("{SERIALS_FILE}.part"));
            if std::fs::create_dir_all(dir).is_ok() && std::fs::write(&part, text).is_ok() {
                let _ = std::fs::rename(&part, &file);
            }
        }
    }
    Ok(())
}

/// `fresh_in` for this install. An install without a data folder keeps nothing.
pub fn fresh(app: &tauri::AppHandle, version: &str, serial: u64) -> Result<(), String> {
    match state_dir(app) {
        Some(dir) => fresh_in(&dir, version, serial),
        None => Ok(()),
    }
}

/// The control file's address for an updater endpoint: the same release
/// folder, `update-desktop.json` in place of `latest.json`. `None` for an
/// endpoint of another shape (it has no control file).
pub fn control_url(endpoint: &str) -> Option<String> {
    let base = endpoint.strip_suffix(UPDATER_FILE)?;
    (base.starts_with("https://") && base.ends_with('/')).then(|| format!("{base}{CONTROL_FILE}"))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GateResult {
    /// "open" (offer the update), "held" (withdrawn), "notYet" (not offered
    /// to this install yet) or "retry" (the values could not be read now).
    pub state: String,
    /// Why, for the log. It names a file, never an address.
    pub reason: Option<String>,
}

fn result(state: &str, reason: Option<String>) -> GateResult {
    GateResult { state: state.into(), reason }
}

/// Why a file of the release was not fetched.
#[derive(Debug, Clone, PartialEq)]
pub enum FetchError {
    /// No connection was made, or it timed out: the device may be offline.
    Offline(String),
    /// The server answered that the file is not there (HTTP 404).
    Missing(String),
    /// The server answered with something else, or the answer is unusable.
    Failed(String),
}

impl FetchError {
    pub fn reason(&self) -> &str {
        match self {
            FetchError::Offline(r) | FetchError::Missing(r) | FetchError::Failed(r) => r,
        }
    }
}

/// The file an address ends in, for a reason that shows no address.
fn file_name(url: &str) -> &str {
    let path = url.split(['?', '#']).next().unwrap_or(url);
    path.rsplit('/').next().filter(|n| !n.is_empty()).unwrap_or("the release file")
}

/// Fetch a small file of the release. The reasons name the file only.
pub async fn fetch(client: &reqwest::Client, url: &str, limit: usize) -> Result<Vec<u8>, FetchError> {
    let name = file_name(url);
    let transport = |e: reqwest::Error| {
        let offline = e.is_connect() || e.is_timeout();
        let reason = format!("{name}: {}", e.without_url());
        if offline { FetchError::Offline(reason) } else { FetchError::Failed(reason) }
    };
    let resp = client.get(url).send().await.map_err(transport)?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Err(FetchError::Missing(format!("{name}: HTTP {}", resp.status())));
    }
    if !resp.status().is_success() {
        return Err(FetchError::Failed(format!("{name}: HTTP {}", resp.status())));
    }
    let bytes = resp.bytes().await.map_err(transport)?;
    if bytes.len() > limit {
        return Err(FetchError::Failed(format!("{name}: larger than {limit} bytes")));
    }
    Ok(bytes.to_vec())
}

/// The answer for a control file that was fetched (`Ok(None)`: the release
/// has none) or could not be. `declared`: the updater's `latest.json` says
/// this release has a control file. Then a missing one is not a release
/// from before control files, it is a file that is being replaced or was
/// lost, and the answer is "retry". `serials`: where the highest serial
/// read for each version is kept.
pub fn gate_result(
    fetched: Result<Option<(Vec<u8>, String)>, String>,
    key: &ed25519_dalek::VerifyingKey,
    offered: &str,
    cohort: Cohort,
    declared: bool,
    serials: Option<&Path>,
) -> GateResult {
    let (bytes, signature) = match fetched {
        Ok(None) if declared => return result("retry", Some("the release's control file is not there now".into())),
        // A release made before control files is offered as before.
        Ok(None) => return result("open", None),
        Ok(Some(pair)) => pair,
        Err(e) => return result("retry", Some(e)),
    };
    let gate = update_manifest::verify_control(&bytes, &signature, key).and_then(|control| {
        let gate = update_manifest::control_gate(&control, offered, cohort)?;
        if let Some(dir) = serials {
            fresh_in(dir, &control.version, control.serial.unwrap_or(0))?;
        }
        Ok(gate)
    });
    match gate {
        Ok(Gate::Open) => result("open", None),
        Ok(Gate::Held) => result("held", None),
        Ok(Gate::NotYet) => result("notYet", None),
        Err(e) => result("retry", Some(e)),
    }
}

/// `Ok(None)` for a control file the release does not have (HTTP 404).
async fn fetch_control(url: &str) -> Result<Option<(Vec<u8>, String)>, String> {
    let client = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(30))
        // No version, device or user in the request.
        .user_agent("OculithDraw-Update")
        .build()
        .map_err(|e| e.without_url().to_string())?;
    let bytes = match fetch(&client, url, 64 * 1024).await {
        Ok(bytes) => bytes,
        Err(FetchError::Missing(_)) => return Ok(None),
        Err(e) => return Err(e.reason().to_string()),
    };
    // A control file without its signature is not a release without one.
    let sig = fetch(&client, &format!("{url}.sig"), 1024).await.map_err(|e| e.reason().to_string())?;
    Ok(Some((bytes, String::from_utf8_lossy(&sig).into_owned())))
}

/// Desktop: whether the update `version` that the updater found is offered
/// to this install now. `manual` for Help ▸ Check for Updates and for the
/// install the person started, which the rollout share does not hold back;
/// a held release is offered to nobody. `declared`: the updater's
/// `latest.json` marks the release as having a control file (`"control": 1`,
/// written by the release workflow), so a missing one answers "retry". A
/// build without the manifest key, and a release from before control files
/// (no mark, no file), answer "open".
#[tauri::command]
pub async fn update_release_gate(
    app: tauri::AppHandle,
    version: String,
    manual: Option<bool>,
    declared: Option<bool>,
) -> Result<GateResult, String> {
    let Some(key) = usable_key(PUBKEY) else { return Ok(result("open", None)) };
    let endpoint = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|u| u.get("endpoints"))
        .and_then(|e| e.get(0))
        .and_then(|e| e.as_str())
        .and_then(control_url);
    let Some(url) = endpoint else { return Ok(result("open", None)) };
    let cohort = cohort(&app, &version, manual.unwrap_or(false));
    let serials = state_dir(&app);
    Ok(gate_result(fetch_control(&url).await, &key, &version, cohort, declared.unwrap_or(false), serials.as_deref()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use ed25519_dalek::{Signer, SigningKey};

    fn key() -> SigningKey {
        SigningKey::from_bytes(&[7u8; 32])
    }

    fn signed(text: &str) -> Result<Option<(Vec<u8>, String)>, String> {
        let sig = base64::engine::general_purpose::STANDARD.encode(key().sign(text.as_bytes()).to_bytes());
        Ok(Some((text.as_bytes().to_vec(), sig)))
    }

    fn scratch(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("oculith-update-gate-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn the_install_id_is_made_once_and_read_back() {
        let dir = scratch("id");
        let first = install_id_in(&dir).expect("an id");
        assert_eq!(install_id_in(&dir), Some(first), "the same id on the next start");
        let text = std::fs::read_to_string(dir.join("install-id")).unwrap();
        assert_eq!(text.trim().len(), 32);
        assert_eq!(bucket_in(&dir, "2026.69.0"), update_manifest::rollout_bucket(&first, "2026.69.0"));
        // A damaged file is replaced, not trusted.
        std::fs::write(dir.join("install-id"), "not an id").unwrap();
        let second = install_id_in(&dir).expect("a new id");
        assert_eq!(install_id_in(&dir), Some(second));
        std::fs::write(dir.join("install-id"), [0xff, 0xfe, 0x00]).unwrap();
        let third = install_id_in(&dir).expect("a new id for a file that is not text");
        assert_eq!(install_id_in(&dir), Some(third));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_id_file_that_cannot_be_read_now_is_not_replaced() {
        use std::io::ErrorKind;
        let id = [0xabu8; 16];
        let hex = "ab".repeat(16);
        assert_eq!(stored_id(Ok(format!("{hex}\n").into_bytes())), StoredId::Have(id));
        assert_eq!(stored_id(Err(ErrorKind::NotFound)), StoredId::Make, "the first start");
        assert_eq!(stored_id(Ok(b"not an id".to_vec())), StoredId::Make, "a damaged file");
        for kind in [ErrorKind::PermissionDenied, ErrorKind::Interrupted, ErrorKind::TimedOut, ErrorKind::Other] {
            assert_eq!(stored_id(Err(kind)), StoredId::Unreadable, "{kind:?}");
        }
        // Unreadable on disk: a folder where the file is. Nothing is written
        // over it, and the install goes last for this start.
        let dir = scratch("unreadable");
        std::fs::create_dir_all(dir.join("install-id")).unwrap();
        assert_eq!(install_id_in(&dir), None);
        assert_eq!(bucket_in(&dir, "2026.69.0"), LAST_BUCKET);
        assert!(dir.join("install-id").is_dir());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_install_that_cannot_keep_an_id_goes_last() {
        let dir = scratch("file");
        std::fs::write(&dir, b"a file where the folder would be").unwrap();
        assert_eq!(install_id_in(&dir), None);
        assert_eq!(bucket_in(&dir, "2026.69.0"), LAST_BUCKET);
        let _ = std::fs::remove_file(&dir);
    }

    #[test]
    fn the_control_file_is_beside_the_updater_file() {
        assert_eq!(
            control_url("https://example.invalid/releases/latest/download/latest.json").as_deref(),
            Some("https://example.invalid/releases/latest/download/update-desktop.json")
        );
        assert_eq!(control_url("https://example.invalid/updates?target=linux"), None);
        assert_eq!(control_url("http://example.invalid/latest.json"), None, "https only");
    }

    #[test]
    fn what_the_desktop_is_told() {
        let vk = key().verifying_key();
        let auto = |bucket| Cohort { bucket, manual: false };
        let state = |fetched, cohort| gate_result(fetched, &vk, "2026.69.412", cohort, false, None).state;
        assert_eq!(state(Ok(None), auto(99)), "open", "a release from before control files");
        let plain = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\"\n}\n";
        assert_eq!(state(signed(plain), auto(99)), "open");
        let staged = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"rollout\": 10\n}\n";
        assert_eq!(state(signed(staged), auto(9)), "open");
        assert_eq!(state(signed(staged), auto(10)), "notYet");
        assert_eq!(state(signed(staged), Cohort::MANUAL), "open", "asked for");
        let held = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"hold\": true,\n  \"rollout\": 100\n}\n";
        assert_eq!(state(signed(held), auto(0)), "held");
        assert_eq!(state(signed(held), Cohort::MANUAL), "held", "also when asked for");
        // Not read now: asked again later, never taken as "open".
        assert_eq!(state(Err("offline".into()), auto(0)), "retry");
        let other = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.411\"\n}\n";
        assert_eq!(state(signed(other), auto(0)), "retry", "another release's values");
        let Ok(Some((bytes, sig))) = signed(held) else { unreachable!() };
        let changed = String::from_utf8(bytes).unwrap().replace("true", "false").into_bytes();
        assert_eq!(state(Ok(Some((changed, sig))), auto(0)), "retry", "a changed value does not verify");
    }

    /// Finding H1: while a withdrawn release's control file is being
    /// replaced (or after it was lost) the file is not there. The release
    /// says it has one, so nobody is offered the release meanwhile.
    #[test]
    fn a_control_file_the_release_says_it_has_and_that_is_missing_is_not_permission() {
        let vk = key().verifying_key();
        for cohort in [Cohort { bucket: 0, manual: false }, Cohort { bucket: 99, manual: false }, Cohort::MANUAL] {
            let declared = gate_result(Ok(None), &vk, "2026.69.412", cohort, true, None);
            assert_eq!(declared.state, "retry", "{cohort:?}");
            assert!(declared.reason.is_some());
            // A release from before control files says nothing and has none.
            assert_eq!(gate_result(Ok(None), &vk, "2026.69.412", cohort, false, None).state, "open");
        }
    }

    /// Finding M1: the file from before a hold is validly signed. Served
    /// again after the install has read the hold, it lifts nothing.
    #[test]
    fn an_earlier_signed_control_file_does_not_lift_a_hold() {
        let vk = key().verifying_key();
        let dir = scratch("replay");
        let auto = Cohort { bucket: 0, manual: false };
        let ask = |text: &str, cohort| gate_result(signed(text), &vk, "2026.69.412", cohort, true, Some(&dir));
        let published = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"rollout\": 100,\n  \"serial\": 1766000000\n}\n";
        let held = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"rollout\": 100,\n  \"serial\": 1766000600,\n  \"hold\": true\n}\n";
        assert_eq!(ask(published, auto).state, "open");
        assert_eq!(ask(published, auto).state, "open", "the same file again");
        assert_eq!(ask(held, auto).state, "held");
        let replayed = ask(published, auto);
        assert_eq!(replayed.state, "retry", "the file from before the hold");
        assert!(replayed.reason.unwrap().contains("older"));
        assert_eq!(ask(published, Cohort::MANUAL).state, "retry", "also when asked for");
        // A file from before serials counts as 0.
        let old = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\"\n}\n";
        assert_eq!(ask(old, auto).state, "retry");
        assert_eq!(ask(held, auto).state, "held", "the present file still reads");
        let offered = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.412\",\n  \"rollout\": 100,\n  \"serial\": 1766001200,\n  \"hold\": false\n}\n";
        assert_eq!(ask(offered, auto).state, "open", "offered again by a later signing");
        assert_eq!(ask(held, auto).state, "retry");
        // Another version has its own count.
        let next = "{\n  \"schema\": 1,\n  \"version\": \"2026.69.413\",\n  \"serial\": 5\n}\n";
        assert_eq!(gate_result(signed(next), &vk, "2026.69.413", auto, true, Some(&dir)).state, "open");
        // A file that does not verify, or is for another version, leaves no mark.
        let Ok(Some((bytes, sig))) = signed(offered) else { unreachable!() };
        let forged = String::from_utf8(bytes).unwrap().replace("1766001200", "1999999999").into_bytes();
        assert_eq!(gate_result(Ok(Some((forged, sig))), &vk, "2026.69.412", auto, true, Some(&dir)).state, "retry");
        assert_eq!(ask(offered, auto).state, "open");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_highest_serial_read_is_kept_for_each_version() {
        let dir = scratch("serials");
        assert_eq!(fresh_in(&dir, "2026.69.412", 0), Ok(()), "nothing read before, a file without a serial");
        assert!(!dir.join(SERIALS_FILE).exists(), "nothing to keep for 0");
        assert_eq!(fresh_in(&dir, "2026.69.412", 7), Ok(()));
        assert_eq!(fresh_in(&dir, "v2026.69.412", 7), Ok(()), "the same version, written with a v");
        assert!(fresh_in(&dir, "2026.69.412", 6).is_err());
        assert!(fresh_in(&dir, "2026.69.412", 0).is_err());
        assert_eq!(fresh_in(&dir, "2026.69.413", 1), Ok(()), "another version");
        assert!(fresh_in(&dir, "next", 1).is_err());
        // Kept on disk: the next start reads it.
        let kept: BTreeMap<String, u64> = serde_json::from_slice(&std::fs::read(dir.join(SERIALS_FILE)).unwrap()).unwrap();
        assert_eq!(kept.get("2026.69.412"), Some(&7));
        assert_eq!(kept.get("2026.69.413"), Some(&1));
        // Only the highest versions are kept, by number and not by text.
        for patch in 1..=20u64 {
            assert_eq!(fresh_in(&dir, &format!("2026.70.{patch}"), patch), Ok(()));
        }
        let kept: BTreeMap<String, u64> = serde_json::from_slice(&std::fs::read(dir.join(SERIALS_FILE)).unwrap()).unwrap();
        assert_eq!(kept.len(), SERIALS_KEPT);
        assert!(kept.contains_key("2026.70.20") && kept.contains_key("2026.70.13") && !kept.contains_key("2026.70.9"));
        assert!(fresh_in(&dir, "2026.70.20", 19).is_err());
        // A list that does not read starts again; one that cannot be read now is not "nothing read".
        std::fs::write(dir.join(SERIALS_FILE), "not a list").unwrap();
        assert_eq!(fresh_in(&dir, "2026.70.20", 3), Ok(()));
        std::fs::remove_file(dir.join(SERIALS_FILE)).unwrap();
        std::fs::create_dir_all(dir.join(SERIALS_FILE)).unwrap();
        assert!(fresh_in(&dir, "2026.70.20", 99).is_err());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_build_reads_its_key_or_has_none() {
        let vk = key().verifying_key();
        let raw = base64::engine::general_purpose::STANDARD.encode(vk.to_bytes());
        assert_eq!(usable_key(Some(&raw)), Some(vk));
        assert_eq!(usable_key(None), None);
        assert_eq!(usable_key(Some("")), None, "an empty key is no key");
        assert_eq!(usable_key(Some("  \n")), None);
        assert_eq!(usable_key(Some("AAAA")), None);
        // The key this build was given, when it was given one, is a key.
        if let Some(text) = PUBKEY.filter(|k| !k.trim().is_empty()) {
            assert!(update_manifest::parse_public_key(text).is_ok(), "OCULITH_UPDATE_PUBKEY of this build is not a key");
        }
    }

    /// One answer from a local server, then the address it listened on.
    fn serve_once(answer: &'static str) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}/releases/latest/download/update-desktop.json", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0u8; 2048];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(answer.as_bytes());
            }
        });
        address
    }

    #[test]
    fn a_fetch_says_whether_the_device_was_offline_or_the_server_answered() {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(10)).build().unwrap();
        let get = |url: String| runtime.block_on(fetch(&client, &url, 64));
        assert_eq!(get(serve_once("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")), Ok(b"{}".to_vec()));
        let missing = get(serve_once("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
        assert!(matches!(missing, Err(FetchError::Missing(_))), "{missing:?}");
        let failed = get(serve_once("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"));
        assert!(matches!(failed, Err(FetchError::Failed(_))), "{failed:?}");
        let large = get(serve_once("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n0123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789"));
        assert!(matches!(large, Err(FetchError::Failed(_))), "{large:?}");
        // Nothing listens: no connection is made.
        let closed = {
            let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
            format!("http://{}/releases/latest/download/update-desktop.json", listener.local_addr().unwrap())
        };
        let address = closed.clone();
        let offline = get(closed);
        assert!(matches!(offline, Err(FetchError::Offline(_))), "{offline:?}");
        // The reasons name the file, never the address.
        for error in [missing.unwrap_err(), failed.unwrap_err(), large.unwrap_err(), offline.unwrap_err()] {
            let reason = error.reason();
            assert!(reason.starts_with("update-desktop.json: "), "{reason}");
            assert!(!reason.contains("http") && !reason.contains("127.0.0.1") && !reason.contains(&address), "{reason}");
        }
    }
}
