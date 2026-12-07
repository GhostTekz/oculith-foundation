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
//! A build without the key, a Play build (feature `play-store`) and other
//! platforms answer `configured: false` and make no request.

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
    cfg!(target_os = "android") && !cfg!(feature = "play-store") && PUBKEY.is_some()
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

async fn fetch(client: &reqwest::Client, url: &str, limit: usize) -> Result<Vec<u8>, String> {
    let resp = client.get(url).send().await.map_err(|e| format!("{url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("{url}: HTTP {}", resp.status()));
    }
    let bytes = resp.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err(format!("{url}: larger than {limit} bytes"));
    }
    Ok(bytes.to_vec())
}

/// Look for a newer build. Called by the page only when the update-check
/// setting allows it (or on Help ▸ Check for Updates).
#[tauri::command]
pub async fn mobile_update_check(app: tauri::AppHandle) -> Result<CheckResult, String> {
    let current = current_version(&app);
    let mut out = CheckResult {
        configured: configured(),
        current: current.clone(),
        state: "off".into(),
        version: None,
        size: None,
        notes: None,
        reason: None,
    };
    if !out.configured {
        return Ok(out);
    }
    let key = update_manifest::parse_public_key(PUBKEY.unwrap_or_default())?;
    let client = client()?;
    let manifest_bytes = fetch(&client, MANIFEST_URL, 64 * 1024).await?;
    let sig = fetch(&client, &format!("{MANIFEST_URL}.sig"), 1024).await?;
    let manifest = update_manifest::verify(&manifest_bytes, &String::from_utf8_lossy(&sig), &key)?;
    let decision = update_manifest::decide(&manifest, APP_ID, &current, ALLOW_HTTP);
    out.version = Some(manifest.version.clone());
    out.size = Some(manifest.size);
    out.notes = manifest.notes.clone();
    out.state = match &decision {
        Decision::UpToDate => "upToDate".into(),
        Decision::Available => "available".into(),
        Decision::Refused { reason } => {
            out.reason = Some(reason.clone());
            "refused".into()
        }
    };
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
/// stricter).
#[tauri::command]
pub async fn mobile_update_install(app: tauri::AppHandle, confirm: Option<bool>) -> Result<serde_json::Value, String> {
    let manifest = CHECKED.lock().map_err(|e| e.to_string())?.clone().ok_or("no update was checked")?;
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
    use super::install_args;

    #[test]
    fn the_install_is_given_the_file_and_always_a_boolean_for_the_confirmation() {
        let plain = install_args("/cache/update/2026.68.45.apk", None);
        assert_eq!(plain, serde_json::json!({ "path": "/cache/update/2026.68.45.apk", "confirm": false }));
        assert_eq!(install_args("/a.apk", Some(false))["confirm"], serde_json::json!(false));
        assert_eq!(install_args("/a.apk", Some(true))["confirm"], serde_json::json!(true));
    }
}
