//! Android self-update (direct distribution; not in a Play build).
//!
//! A release build carries the Ed25519 public key of the update manifest
//! (`OCULITH_UPDATE_PUBKEY` at build time). It fetches `update-android.json`
//! and its `.sig` from the Foundation repository's latest GitHub Release,
//! only when the page asks (the "Check for updates when the app starts"
//! setting, the same policy as the desktop). The request carries no
//! identifiers. The manifest is verified before a field is read
//! (update_manifest.rs); the APK is downloaded to the app's cache off the UI
//! thread, resumable, then checked against the manifest's size and SHA-256.
//! The Kotlin updater module installs it (PackageInstaller) when the page
//! says there is no unsaved work. Android itself refuses an APK signed with
//! another key. Once the installer has the update the page asks what became
//! of it (`mobile_update_status`: waiting for the person's confirmation,
//! refused, or nothing heard yet) and can have Android's confirmation shown
//! again (`mobile_update_confirm`).
//!
//! A release can be withdrawn or staged after it is published (the
//! manifest's signed `hold` and `rollout`, update_manifest.rs): a held
//! version is not downloaded, a copy already downloaded is deleted, and the
//! manifest is read once more right before an install, so that an update
//! which waited for a save is not installed after it was withdrawn or
//! replaced. The check at start takes a staged version only when this
//! install's bucket is inside the rollout share (update_gate.rs; the bucket
//! comes from an id that stays on the device); a check the person asked for
//! takes it whatever the share, and a version it downloaded stays offered
//! at the next start until it is installed. The manifest also carries a
//! `serial` that grows with each signing; a manifest with a lower one than
//! this install has read for the version is not acted on.
//!
//! Right before an install only a tablet that is offline installs what it
//! checked. When the server answered and the manifest could not be read or
//! verified, the install waits: that is not evidence that the release
//! still stands.
//!
//! A build without the key, a Play build (feature `play-store`) and other
//! platforms answer `configured: false` and make no request.

use crate::update_gate::{self, FetchError};
use crate::update_manifest::{self, Decision, Manifest};
use serde::Serialize;

/// The public key of the manifest signature (base64 or PEM), set by the
/// release build. Without it there is no update channel.
const PUBKEY: Option<&str> = option_env!("OCULITH_UPDATE_PUBKEY");
/// Where the manifest is; the APK URL is in the manifest. A test build
/// points it at a local server (and allows plain http there).
const MANIFEST_URL: &str = match option_env!("OCULITH_UPDATE_URL") {
    Some(url) => url,
    None => "https://github.com/GhostTekz/oculith-foundation/releases/latest/download/update-android.json",
};
const ALLOW_HTTP: bool = option_env!("OCULITH_UPDATE_ALLOW_HTTP").is_some();
/// The application id the manifest must name.
const APP_ID: &str = "com.ghosttekz.ocudraw.community";

/// Whether this build has an update channel.
pub fn configured() -> bool {
    cfg!(target_os = "android") && !cfg!(feature = "play-store") && update_gate::usable_key(PUBKEY).is_some()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckResult {
    pub configured: bool,
    pub current: String,
    /// "upToDate", "available", "refused" or "off".
    pub state: String,
    pub version: Option<String>,
    pub size: Option<u64>,
    pub notes: Option<String>,
    pub reason: Option<String>,
    /// Why a newer version is not offered, when the state is "upToDate"
    /// with one published: "hold" (withdrawn) or "rollout" (not this
    /// install's turn). The page shows nothing for either.
    pub withheld: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Downloaded {
    pub version: String,
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Serialize, serde::Deserialize, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WhatsNew {
    pub version: String,
    pub notes: String,
}

/// The verified manifest of the last check, which a download acts on.
static CHECKED: std::sync::Mutex<Option<Manifest>> = std::sync::Mutex::new(None);

fn current_version(app: &tauri::AppHandle) -> String {
    app.package_info().version.to_string()
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .read_timeout(std::time::Duration::from_secs(30))
        // No version, device or user in the request.
        .user_agent("OculithDraw-Update")
        .build()
        .map_err(|e| e.to_string())
}

/// The client for the look at the manifest right before an install: short,
/// so that an offline tablet installs what it checked without a long wait.
fn recheck_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(8))
        .user_agent("OculithDraw-Update")
        .build()
        .map_err(|e| e.to_string())
}

/// The signed manifest of the latest release, verified. A manifest that
/// was fetched and does not verify or parse is `Failed`, like an answer
/// that is not the file.
async fn fetch_manifest(client: &reqwest::Client) -> Result<Manifest, FetchError> {
    let key = update_gate::usable_key(PUBKEY).ok_or_else(|| FetchError::Failed("this build has no manifest key".into()))?;
    let manifest_bytes = update_gate::fetch(client, MANIFEST_URL, 64 * 1024).await?;
    let sig = update_gate::fetch(client, &format!("{MANIFEST_URL}.sig"), 1024).await?;
    update_manifest::verify(&manifest_bytes, &String::from_utf8_lossy(&sig), &key).map_err(FetchError::Failed)
}

/// Delete what was downloaded of `version` (a withdrawn or replaced update).
fn discard_download(app: &tauri::AppHandle, version: &str) {
    if let Ok(dir) = update_dir(app, true) {
        let _ = std::fs::remove_file(dir.join(format!("{version}.apk")));
        let _ = std::fs::remove_file(dir.join(format!("{version}.apk.part")));
    }
}

/// What the page is told for a decision: (state, reason, withheld). A held
/// release and one that is not this install's turn yet read as "upToDate":
/// there is nothing for the person to do, and nothing is shown.
fn check_state(decision: &Decision) -> (&'static str, Option<String>, Option<&'static str>) {
    match decision {
        Decision::UpToDate => ("upToDate", None, None),
        Decision::Available => ("available", None, None),
        Decision::Held => ("upToDate", None, Some("hold")),
        Decision::NotYet => ("upToDate", None, Some("rollout")),
        Decision::Refused { reason } => ("refused", Some(reason.clone()), None),
    }
}

/// What reading the manifest again right before an install gave.
#[derive(Debug, Clone, PartialEq)]
enum Recheck {
    /// No connection, or it timed out: the tablet may be offline.
    Offline,
    /// The manifest as it is now, verified and not older than one read before.
    Now(Manifest),
    /// The server answered, and what it gave is not a manifest to act on
    /// (an HTTP error, a signature that does not verify, an unreadable or
    /// an earlier manifest), or the look could not be made at all.
    Unreadable(String),
}

/// What to do with the downloaded update.
#[derive(Debug, Clone, PartialEq)]
enum Verdict {
    Install,
    /// Withdrawn or replaced since the check: the download is deleted.
    Withdrawn,
    /// Not now: the download is kept and the install can be tried again.
    NotNow(String),
}

/// What a fetch of the manifest means right before an install. `fresh` is
/// asked only for a manifest that verified.
fn recheck_of(fetched: Result<Manifest, FetchError>, fresh: impl FnOnce(&Manifest) -> Result<(), String>) -> Recheck {
    match fetched {
        Ok(m) => match fresh(&m) {
            Ok(()) => Recheck::Now(m),
            Err(reason) => Recheck::Unreadable(reason),
        },
        Err(FetchError::Offline(_)) => Recheck::Offline,
        Err(e) => Recheck::Unreadable(e.reason().to_string()),
    }
}

/// Whether the update `checked` may still be installed, given the look at
/// the manifest now: not when its version was withdrawn, and not when
/// another version has taken its place. Only a tablet that is offline (the
/// save may come anywhere) installs what it checked; a manifest that the
/// server gave and that cannot be trusted now makes the install wait.
fn install_verdict(checked: &Manifest, now: &Recheck) -> Verdict {
    match now {
        Recheck::Offline => Verdict::Install,
        Recheck::Unreadable(reason) => Verdict::NotNow(format!("the update could not be confirmed with the release just now ({reason})")),
        Recheck::Now(m) => {
            let same = update_manifest::parse_version(&m.version) == update_manifest::parse_version(&checked.version);
            if m.hold != Some(true) && same { Verdict::Install } else { Verdict::Withdrawn }
        }
    }
}

/// A version the person asked for and downloaded stays offered while the
/// rollout share would not offer it to this install by itself: without
/// this the next start's quiet check would leave the download in the cache
/// for good. A held version is never offered.
fn offered_again(decision: Decision, downloaded: bool) -> Decision {
    if decision == Decision::NotYet && downloaded { Decision::Available } else { decision }
}

/// Whether the whole APK of `manifest` is in the cache (its sum is checked
/// again before it is installed).
fn has_download(app: &tauri::AppHandle, manifest: &Manifest) -> bool {
    update_dir(app, true)
        .ok()
        .and_then(|dir| std::fs::metadata(dir.join(format!("{}.apk", manifest.version))).ok())
        .is_some_and(|file| file.is_file() && file.len() == manifest.size)
}

/// Look for a newer build. Called by the page only when the update-check
/// setting allows it, or with `manual` on Help ▸ Check for Updates (which a
/// rollout share does not hold back; a held release is never offered).
#[tauri::command]
pub async fn mobile_update_check(app: tauri::AppHandle, manual: Option<bool>) -> Result<CheckResult, String> {
    let current = current_version(&app);
    let mut out = CheckResult {
        configured: configured(),
        current: current.clone(),
        state: "off".into(),
        version: None,
        size: None,
        notes: None,
        reason: None,
        withheld: None,
    };
    if !out.configured {
        return Ok(out);
    }
    let manifest = fetch_manifest(&client()?).await.map_err(|e| e.reason().to_string())?;
    let cohort = update_gate::cohort(&app, &manifest.version, manual.unwrap_or(false));
    // An earlier signed manifest of this version, served again, is not acted on.
    let decision = match update_gate::fresh(&app, &manifest.version, manifest.serial.unwrap_or(0)) {
        Ok(()) => update_manifest::decide(&manifest, APP_ID, &current, ALLOW_HTTP, cohort),
        Err(reason) => Decision::Refused { reason },
    };
    let decision = offered_again(decision, has_download(&app, &manifest));
    out.version = Some(manifest.version.clone());
    out.size = Some(manifest.size);
    out.notes = manifest.notes.clone();
    let (state, reason, withheld) = check_state(&decision);
    out.state = state.into();
    out.reason = reason;
    out.withheld = withheld.map(str::to_string);
    // A withdrawn version that was downloaded before is not kept.
    if decision == Decision::Held {
        discard_download(&app, &manifest.version);
    }
    *CHECKED.lock().map_err(|e| e.to_string())? = (decision == Decision::Available).then_some(manifest);
    Ok(out)
}

fn update_dir(app: &tauri::AppHandle, cache: bool) -> Result<std::path::PathBuf, String> {
    use tauri::Manager;
    let base = if cache { app.path().app_cache_dir() } else { app.path().app_data_dir() };
    Ok(base.map_err(|e| e.to_string())?.join("update"))
}

/// SHA-256 of a file, streamed (the APK is tens of MB).
fn file_sha256(path: &std::path::Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

/// Download the checked update's APK to the app cache, resuming a partial
/// download; `mobile-update-progress` events report { received, total }.
/// The file is kept only when its size and SHA-256 match the manifest.
#[tauri::command]
pub async fn mobile_update_download(app: tauri::AppHandle) -> Result<Downloaded, String> {
    use tauri::Emitter;
    use tokio::io::AsyncWriteExt;
    let manifest = CHECKED.lock().map_err(|e| e.to_string())?.clone().ok_or("no update was checked")?;
    let dir = update_dir(&app, true)?;
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    let done = dir.join(format!("{}.apk", manifest.version));
    let part = dir.join(format!("{}.apk.part", manifest.version));
    let sha = manifest.sha256.to_ascii_lowercase();
    let check = |p: std::path::PathBuf| async move { tauri::async_runtime::spawn_blocking(move || file_sha256(&p)).await.map_err(|e| e.to_string())? };
    if tokio::fs::metadata(&done).await.map(|m| m.len() == manifest.size).unwrap_or(false) && check(done.clone()).await? == sha {
        return Ok(Downloaded { version: manifest.version, path: done.to_string_lossy().into(), bytes: manifest.size });
    }
    let mut have = tokio::fs::metadata(&part).await.map(|m| m.len()).unwrap_or(0);
    if have > manifest.size {
        have = 0;
    }
    let client = client()?;
    let mut req = client.get(&manifest.url);
    if have > 0 {
        req = req.header(reqwest::header::RANGE, format!("bytes={have}-"));
    }
    let mut resp = req.send().await.map_err(|e| e.to_string())?;
    let resumed = resp.status() == reqwest::StatusCode::PARTIAL_CONTENT;
    if !(resp.status().is_success()) {
        return Err(format!("download: HTTP {}", resp.status()));
    }
    let mut file = if resumed && have > 0 {
        tokio::fs::OpenOptions::new().append(true).open(&part).await.map_err(|e| e.to_string())?
    } else {
        have = 0;
        tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?
    };
    let mut received = have;
    let mut last_emit = std::time::Instant::now();
    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        received += chunk.len() as u64;
        if received > manifest.size {
            drop(file);
            let _ = tokio::fs::remove_file(&part).await;
            return Err("the download is larger than the manifest says".into());
        }
        file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        if last_emit.elapsed() >= std::time::Duration::from_millis(250) {
            last_emit = std::time::Instant::now();
            let _ = app.emit("mobile-update-progress", serde_json::json!({ "received": received, "total": manifest.size }));
        }
    }
    file.flush().await.map_err(|e| e.to_string())?;
    file.sync_all().await.map_err(|e| e.to_string())?;
    drop(file);
    if received != manifest.size {
        return Err(format!("the download stopped at {received} of {} bytes", manifest.size));
    }
    if check(part.clone()).await? != sha {
        let _ = tokio::fs::remove_file(&part).await;
        return Err("the download's sha256 does not match the manifest".into());
    }
    tokio::fs::rename(&part, &done).await.map_err(|e| e.to_string())?;
    let _ = app.emit("mobile-update-progress", serde_json::json!({ "received": received, "total": manifest.size }));
    Ok(Downloaded { version: manifest.version, path: done.to_string_lossy().into(), bytes: received })
}

/// What the Kotlin updater's `install` is given: the downloaded file, and
/// whether Android's confirmation is asked for even where Android would not
/// ask. Always a boolean: the updater's argument reader refuses a null.
#[cfg(any(test, all(target_os = "android", not(feature = "play-store"))))]
fn install_args(path: &str, confirm: Option<bool>) -> serde_json::Value {
    serde_json::json!({ "path": path, "confirm": confirm.unwrap_or(false) })
}

/// Install the downloaded update (the page calls this only with no unsaved
/// work). Its notes are kept for "What's new" after the restart; the Kotlin
/// updater asks for "install unknown apps" the first time. `confirm` asks
/// for Android's confirmation on this install whatever Android would do by
/// itself (the acceptance suites use it; it can only make an install
/// stricter). The manifest is read once more first: an update that was
/// withdrawn or replaced since the check is deleted instead, and the answer
/// is `{ state: "withdrawn" }`. When the server answered with something
/// that is not a manifest to act on, nothing is installed and nothing is
/// deleted: the call fails and the install can be tried again.
#[tauri::command]
pub async fn mobile_update_install(app: tauri::AppHandle, confirm: Option<bool>) -> Result<serde_json::Value, String> {
    let manifest = CHECKED.lock().map_err(|e| e.to_string())?.clone().ok_or("no update was checked")?;
    let now = match recheck_client() {
        Ok(client) => recheck_of(fetch_manifest(&client).await, |m| update_gate::fresh(&app, &m.version, m.serial.unwrap_or(0))),
        Err(e) => Recheck::Unreadable(e),
    };
    match install_verdict(&manifest, &now) {
        Verdict::Install => {}
        Verdict::Withdrawn => {
            *CHECKED.lock().map_err(|e| e.to_string())? = None;
            discard_download(&app, &manifest.version);
            return Ok(serde_json::json!({ "state": "withdrawn" }));
        }
        Verdict::NotNow(reason) => return Err(reason),
    }
    let apk = update_dir(&app, true)?.join(format!("{}.apk", manifest.version));
    // The file is checked again right before it is handed over.
    let p = apk.clone();
    let sha = tauri::async_runtime::spawn_blocking(move || file_sha256(&p)).await.map_err(|e| e.to_string())??;
    if sha != manifest.sha256.to_ascii_lowercase() {
        return Err("the downloaded APK does not match the manifest".into());
    }
    let data = update_dir(&app, false)?;
    std::fs::create_dir_all(&data).map_err(|e| e.to_string())?;
    let notes = WhatsNew { version: manifest.version.clone(), notes: manifest.notes.clone().unwrap_or_default() };
    std::fs::write(data.join("pending-notes.json"), serde_json::to_vec(&notes).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    #[cfg(all(target_os = "android", not(feature = "play-store")))]
    {
        let args = install_args(&apk.to_string_lossy(), confirm);
        return tauri::async_runtime::spawn_blocking(move || android::call(&app, android::INSTALL, args))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(all(target_os = "android", not(feature = "play-store"))))]
    {
        let _ = (apk, confirm);
        Err("self-update exists only in the Android direct build".into())
    }
}

/// What became of the update handed to Android's installer in this run of
/// the app: `state` "none", "committed" (no answer yet), "confirm" (Android
/// waits for the person; `opened` says whether its confirmation was shown,
/// `openError` why not), "failed" (`code` and `message` say why) or
/// "success"; `front` whether the app's own screen is in front, `allowed`
/// whether this app may install updates.
#[tauri::command]
pub async fn mobile_update_status(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(all(target_os = "android", not(feature = "play-store")))]
    {
        return tauri::async_runtime::spawn_blocking(move || android::call(&app, android::INSTALL_STATUS, serde_json::json!({})))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(all(target_os = "android", not(feature = "play-store"))))]
    {
        let _ = app;
        Err("self-update exists only in the Android direct build".into())
    }
}

/// Show Android's confirmation of the waiting install again, from the app's
/// own screen. Answers `{ opened, error }`.
#[tauri::command]
pub async fn mobile_update_confirm(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    #[cfg(all(target_os = "android", not(feature = "play-store")))]
    {
        return tauri::async_runtime::spawn_blocking(move || android::call(&app, android::OPEN_CONFIRMATION, serde_json::json!({})))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(all(target_os = "android", not(feature = "play-store"))))]
    {
        let _ = app;
        Err("self-update exists only in the Android direct build".into())
    }
}

/// "What's new" once after an update: the notes kept at install, when the
/// running version is the one installed. Clears them and the downloads.
#[tauri::command]
pub async fn mobile_update_whats_new(app: tauri::AppHandle) -> Result<Option<WhatsNew>, String> {
    let file = update_dir(&app, false)?.join("pending-notes.json");
    let Ok(bytes) = std::fs::read(&file) else { return Ok(None) };
    let notes: Option<WhatsNew> = serde_json::from_slice(&bytes).ok();
    let current = current_version(&app);
    let shown = match &notes {
        Some(n) => match (update_manifest::parse_version(&n.version), update_manifest::parse_version(&current)) {
            // Installed: show once. A newer version than the notes: nothing to show.
            (Some(v), Some(c)) if v == c => notes.clone(),
            (Some(v), Some(c)) if v < c => None,
            // Not installed (yet): keep the notes.
            _ => return Ok(None),
        },
        None => None,
    };
    let _ = std::fs::remove_file(&file);
    let _ = std::fs::remove_dir_all(update_dir(&app, true)?);
    Ok(shown)
}

#[cfg(all(target_os = "android", not(feature = "play-store")))]
mod android {
    use tauri::{plugin::PluginHandle, Manager, Runtime};

    pub struct Updater<R: Runtime>(pub PluginHandle<R>);

    /// The Kotlin updater module (gen/android/updater, `UpdatePlugin`).
    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri::plugin::Builder::new("mobile-update")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.ghosttekz.ocudraw.community.update", "UpdatePlugin")?;
                app.manage(Updater(handle));
                Ok(())
            })
            .build()
    }

    /// The updater's commands (`@Command` methods of `UpdatePlugin`).
    pub const INSTALL: &str = "install";
    pub const INSTALL_STATUS: &str = "installStatus";
    pub const OPEN_CONFIRMATION: &str = "openConfirmation";

    pub fn call(app: &tauri::AppHandle, command: &str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        let updater = app.state::<Updater<tauri::Wry>>();
        updater.0.run_mobile_plugin::<serde_json::Value>(command, args).map_err(|e| e.to_string())
    }
}

#[cfg(all(target_os = "android", not(feature = "play-store")))]
pub use android::plugin;

#[cfg(test)]
mod tests {
    use super::{check_state, install_args, install_verdict, offered_again, recheck_of, Recheck, Verdict};
    use crate::update_gate::FetchError;
    use crate::update_manifest::{Decision, Manifest};

    fn manifest(version: &str, hold: Option<bool>) -> Manifest {
        Manifest {
            schema: 1,
            app: "com.ghosttekz.ocudraw.community".into(),
            version: version.into(),
            url: "https://example.invalid/a.apk".into(),
            sha256: "a".repeat(64),
            size: 1,
            version_code: None,
            min_version: None,
            notes: None,
            hold,
            rollout: None,
            serial: None,
        }
    }

    #[test]
    fn a_held_or_staged_release_reads_as_up_to_date_and_says_why() {
        assert_eq!(check_state(&Decision::Available), ("available", None, None));
        assert_eq!(check_state(&Decision::UpToDate), ("upToDate", None, None));
        assert_eq!(check_state(&Decision::Held), ("upToDate", None, Some("hold")));
        assert_eq!(check_state(&Decision::NotYet), ("upToDate", None, Some("rollout")));
        let refused = check_state(&Decision::Refused { reason: "why".into() });
        assert_eq!(refused, ("refused", Some("why".into()), None));
    }

    #[test]
    fn a_downloaded_update_is_installed_only_while_it_is_still_the_release() {
        let checked = manifest("2026.69.412", None);
        let now = |version: &str, hold| Recheck::Now(manifest(version, hold));
        assert_eq!(install_verdict(&checked, &Recheck::Offline), Verdict::Install, "offline at the install: what was checked stands");
        assert_eq!(install_verdict(&checked, &now("2026.69.412", None)), Verdict::Install);
        assert_eq!(install_verdict(&checked, &now("2026.69.412", Some(false))), Verdict::Install);
        assert_eq!(install_verdict(&checked, &now("2026.69.412", Some(true))), Verdict::Withdrawn, "withdrawn since");
        assert_eq!(install_verdict(&checked, &now("2026.69.413", None)), Verdict::Withdrawn, "replaced since");
        assert_eq!(install_verdict(&checked, &now("2026.69.413", Some(true))), Verdict::Withdrawn);
    }

    /// Only "no connection" lets the checked update through. An answer from
    /// the server that is not a manifest to act on makes the install wait,
    /// and the download is kept.
    #[test]
    fn only_an_offline_tablet_installs_without_reading_the_manifest_again() {
        let checked = manifest("2026.69.412", None);
        let fresh = |_: &Manifest| Ok(());
        assert_eq!(recheck_of(Err(FetchError::Offline("update-android.json: error sending request".into())), fresh), Recheck::Offline);
        let same = recheck_of(Ok(manifest("2026.69.412", None)), fresh);
        assert_eq!(same, Recheck::Now(manifest("2026.69.412", None)));
        for failure in [
            FetchError::Failed("update-android.json: HTTP 503 Service Unavailable".into()),
            FetchError::Missing("update-android.json: HTTP 404 Not Found".into()),
            FetchError::Failed("the manifest's signature does not verify".into()),
            FetchError::Failed("manifest: expected value at line 1 column 1".into()),
        ] {
            let now = recheck_of(Err(failure.clone()), fresh);
            assert_eq!(now, Recheck::Unreadable(failure.reason().to_string()));
            let Verdict::NotNow(reason) = install_verdict(&checked, &now) else { panic!("{failure:?} must not install") };
            assert!(reason.contains(failure.reason()), "{reason}");
        }
        // The manifest from before the hold, served again: read, verified, and older.
        let replayed = recheck_of(Ok(manifest("2026.69.412", None)), |_| Err("older than the ones already read".into()));
        assert_eq!(replayed, Recheck::Unreadable("older than the ones already read".into()));
        assert!(matches!(install_verdict(&checked, &replayed), Verdict::NotNow(_)));
        // The serial is asked about only for a manifest that verified.
        let unasked = recheck_of(Err(FetchError::Offline(String::new())), |_| panic!("no manifest to ask about"));
        assert_eq!(unasked, Recheck::Offline);
    }

    #[test]
    fn a_version_downloaded_by_hand_stays_offered_until_it_is_installed() {
        assert_eq!(offered_again(Decision::NotYet, true), Decision::Available, "downloaded on Help, start check outside the share");
        assert_eq!(offered_again(Decision::NotYet, false), Decision::NotYet);
        assert_eq!(offered_again(Decision::Held, true), Decision::Held, "never a withdrawn one");
        assert_eq!(offered_again(Decision::UpToDate, true), Decision::UpToDate);
        assert_eq!(offered_again(Decision::Available, false), Decision::Available);
        let refused = Decision::Refused { reason: "why".into() };
        assert_eq!(offered_again(refused.clone(), true), refused);
    }

    #[test]
    fn the_install_is_given_the_file_and_always_a_boolean_for_the_confirmation() {
        let plain = install_args("/cache/update/2026.68.45.apk", None);
        assert_eq!(plain, serde_json::json!({ "path": "/cache/update/2026.68.45.apk", "confirm": false }));
        assert_eq!(install_args("/a.apk", Some(false))["confirm"], serde_json::json!(false));
        assert_eq!(install_args("/a.apk", Some(true))["confirm"], serde_json::json!(true));
    }
}
