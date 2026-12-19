//! Which files the renderer may reach.
//!
//! The renderer cannot widen the fs plugin scope to a path of its own
//! choosing. A path enters the scope only at a native entrance: a file or
//! folder dialog (the dialog plugin, or `parented_dialog` on Linux), a drop on
//! the window (the fs plugin), a file association, command-line or Apple open
//! event, a native command that creates the file itself, or the MCP server
//! acting for an external client.
//!
//! `authorize_paths` answers for a list of paths the renderer wants to use:
//!
//! - a path the session scope already allows is accepted, and an existing
//!   regular file among them is remembered, canonicalised, in a registry that
//!   only native code can read or write (`<app data>/file-authority/`, every
//!   entry signed with a key kept beside it);
//! - a remembered file is granted again, exactly, after a restart (recent
//!   files, restored tabs, drawing-set sheets);
//! - any other existing file or folder is granted only when the caller asked
//!   for a prompt and the user allows it in a native confirmation that names
//!   every path (at most [`PROMPT_MAX`]);
//! - a network (UNC) path is not touched at all unless a native entrance
//!   granted it in this session;
//! - nothing else is granted, and no command here grants a parent folder.
//!
//! The same module guards the native commands that read, write, list, render
//! or hand a renderer-named path to the OS themselves.

use std::collections::HashSet;
use std::fs::OpenOptions;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};

use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime};
use tauri_plugin_fs::FsExt;

use crate::datamap::{self, TauriMap};

/// The native-only folder in app data that holds the registry and its key.
/// No renderer-reachable command may name a path inside it.
const STORE_DIR: &str = "file-authority";
const STORE_NAME: &str = "registry.json";
const KEY_NAME: &str = "registry.key";
/// The registry file of the first version of this change (never released).
const LEGACY_STORE: &str = "authorized-files.json";
/// Files opened one at a time (recent files, restored tabs).
pub const MAX_OPENED: usize = 1024;
/// Files authorized in a batch (a set, a batch run): kept apart so that a
/// large batch cannot push recent files out.
pub const MAX_BULK: usize = 4096;
/// The most paths one native confirmation may grant; each is listed.
pub const PROMPT_MAX: usize = 40;
/// The folders in app data whose files the page keeps itself (read, written
/// and renamed through the native file commands), besides top-level `.json`.
const PAGE_DATA_FOLDERS: [&str; 1] = ["drawings"];
/// Positive answers of [`require_readable`] kept per session.
const READABLE_CACHE: usize = 4096;

type HmacSha256 = Hmac<sha2::Sha256>;

/// Which list of the registry a file belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Opened,
    Bulk,
}

impl Kind {
    fn tag(self) -> &'static str {
        match self {
            Kind::Opened => "opened",
            Kind::Bulk => "bulk",
        }
    }
}

/// Files the user brought into the app in this or an earlier session.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct FileRegistry {
    /// Canonical paths, least recently used first.
    opened: Vec<PathBuf>,
    bulk: Vec<PathBuf>,
}

#[derive(Serialize, Deserialize)]
struct StoredEntry {
    path: PathBuf,
    mac: String,
}

#[derive(Serialize, Deserialize)]
struct StoredRegistry {
    version: u32,
    opened: Vec<StoredEntry>,
    bulk: Vec<StoredEntry>,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(text.get(i..i + 2)?, 16).ok())
        .collect()
}

fn entry_mac(key: &[u8], kind: Kind, path: &Path) -> HmacSha256 {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(b"file-authority-v2\0");
    mac.update(kind.tag().as_bytes());
    mac.update(b"\0");
    mac.update(path.to_string_lossy().as_bytes());
    mac
}

impl FileRegistry {
    /// The registry kept on disk. An entry whose signature does not verify
    /// with `key`, or whose path is not absolute and plain, is dropped.
    pub fn from_json(text: &str, key: &[u8]) -> Self {
        let Ok(stored) = serde_json::from_str::<StoredRegistry>(text) else {
            return Self::default();
        };
        let mut registry = Self::default();
        for (kind, entries) in [(Kind::Bulk, stored.bulk), (Kind::Opened, stored.opened)] {
            for entry in entries {
                let Some(signature) = unhex(&entry.mac) else { continue };
                if plain_absolute(&entry.path).is_err()
                    || entry_mac(key, kind, &entry.path).verify_slice(&signature).is_err()
                {
                    continue;
                }
                registry.remember(entry.path, kind);
            }
        }
        registry
    }

    pub fn to_json(&self, key: &[u8]) -> String {
        let sign = |kind: Kind, files: &[PathBuf]| {
            files
                .iter()
                .map(|path| StoredEntry {
                    path: path.clone(),
                    mac: hex(&entry_mac(key, kind, path).finalize().into_bytes()),
                })
                .collect()
        };
        let stored = StoredRegistry {
            version: 2,
            opened: sign(Kind::Opened, &self.opened),
            bulk: sign(Kind::Bulk, &self.bulk),
        };
        serde_json::to_string(&stored).unwrap_or_default()
    }

    pub fn contains(&self, canonical: &Path) -> bool {
        self.opened.iter().chain(&self.bulk).any(|file| file == canonical)
    }

    /// Records `canonical` as the most recently used file of `kind`; a file
    /// opened on its own moves out of the bulk list. Returns whether the
    /// stored registry changed.
    pub fn remember(&mut self, canonical: PathBuf, kind: Kind) -> bool {
        let in_opened = self.opened.iter().position(|file| *file == canonical);
        let in_bulk = self.bulk.iter().position(|file| *file == canonical);
        let (list, cap) = match kind {
            Kind::Opened => {
                if let Some(index) = in_bulk {
                    self.bulk.remove(index);
                }
                (&mut self.opened, MAX_OPENED)
            }
            Kind::Bulk if in_opened.is_some() => return false,
            Kind::Bulk => (&mut self.bulk, MAX_BULK),
        };
        if let Some(index) = list.iter().position(|file| *file == canonical) {
            let file = list.remove(index);
            list.push(file);
            return in_bulk.is_some() && kind == Kind::Opened;
        }
        list.push(canonical);
        if list.len() > cap {
            let excess = list.len() - cap;
            list.drain(..excess);
        }
        true
    }

    #[cfg(test)]
    pub fn len(&self, kind: Kind) -> usize {
        match kind {
            Kind::Opened => self.opened.len(),
            Kind::Bulk => self.bulk.len(),
        }
    }
}

/// The 32-byte key that signs the registry, created natively on first use.
pub fn load_or_create_key(dir: &Path) -> Option<[u8; 32]> {
    let path = dir.join(KEY_NAME);
    if let Ok(bytes) = std::fs::read(&path) {
        return bytes.try_into().ok();
    }
    private_dir(dir).ok()?;
    let key: [u8; 32] = rand::random();
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    use std::io::Write;
    let mut file = options.open(&path).ok()?;
    file.write_all(&key).ok()?;
    file.sync_all().ok()?;
    Some(key)
}

fn private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().recursive(true).mode(0o700).create(dir)
    }
    #[cfg(not(unix))]
    std::fs::create_dir_all(dir)
}

/// The registry, the folders it treats specially, and the network paths
/// native entrances granted in this session, as Tauri state.
#[derive(Default)]
pub struct FsAuthority {
    inner: Mutex<Inner>,
    /// Network paths a native entrance put in the scope this session.
    remote: Arc<Mutex<Vec<PathBuf>>>,
    /// Paths `require_readable` accepted this session.
    readable: Mutex<HashSet<String>>,
}

#[derive(Default)]
struct Inner {
    store_dir: Option<PathBuf>,
    key: Option<[u8; 32]>,
    registry: FileRegistry,
    /// Folders whose files are not remembered (temp, app cache, app data).
    transient: Vec<PathBuf>,
    data: Option<PathBuf>,
    cache: Option<PathBuf>,
}

/// The app's folders as `FsAuthority` uses them, canonicalised.
#[derive(Debug, Clone, Default)]
pub struct Folders {
    pub data: PathBuf,
    pub cache: PathBuf,
}

impl FsAuthority {
    /// Loads the registry; called once from setup.
    pub fn attach(&self, folders: Folders, transient: Vec<PathBuf>) {
        let canon = |dir: PathBuf| dunce::canonicalize(&dir).unwrap_or(dir);
        let data = canon(folders.data);
        let cache = canon(folders.cache);
        let store_dir = data.join(STORE_DIR);
        let _ = std::fs::remove_file(data.join(LEGACY_STORE));
        let key = load_or_create_key(&store_dir);
        let registry = match (&key, std::fs::read_to_string(store_dir.join(STORE_NAME))) {
            (Some(key), Ok(text)) => FileRegistry::from_json(&text, key),
            _ => FileRegistry::default(),
        };
        let mut transient: Vec<PathBuf> = transient.into_iter().map(canon).collect();
        transient.push(data.clone());
        transient.push(cache.clone());
        if let Ok(mut inner) = self.inner.lock() {
            *inner = Inner {
                store_dir: Some(store_dir),
                key,
                registry,
                transient,
                data: Some(data),
                cache: Some(cache),
            };
        }
    }

    fn contains(&self, canonical: &Path) -> bool {
        self.inner.lock().map(|inner| inner.registry.contains(canonical)).unwrap_or(false)
    }

    fn folders(&self) -> (Option<PathBuf>, Option<PathBuf>, Option<PathBuf>) {
        self.inner
            .lock()
            .map(|inner| (inner.data.clone(), inner.cache.clone(), inner.store_dir.clone()))
            .unwrap_or_default()
    }

    /// Remembers existing files; writes the registry when it changed.
    pub fn remember_all(&self, files: Vec<PathBuf>, kind: Kind) {
        let Ok(mut inner) = self.inner.lock() else { return };
        let mut changed = false;
        for file in files {
            if inner.transient.iter().any(|dir| file.starts_with(dir)) {
                continue;
            }
            changed |= inner.registry.remember(file, kind);
        }
        if !changed {
            return;
        }
        let (Some(dir), Some(key)) = (inner.store_dir.clone(), inner.key) else { return };
        if let Err(error) = private_dir(&dir)
            .and_then(|_| crate::atomic_file::write(&dir.join(STORE_NAME), inner.registry.to_json(&key).as_bytes()))
        {
            log::warn!("[fs-authority] could not save the file registry: {error}");
        }
    }

    /// Records a network path a native entrance granted.
    pub fn admit_remote(&self, path: &Path) {
        if let Ok(mut remote) = self.remote.lock() {
            remote.push(path.to_path_buf());
        }
    }

    /// Whether a path may be touched on disk at all: a local path, or a
    /// network path inside one a native entrance granted this session. This
    /// is a text-only check, done before any file system call.
    pub fn may_touch(&self, path: &Path) -> bool {
        if !is_remote(path) {
            return true;
        }
        let admitted = self.remote.lock().map(|r| r.clone()).unwrap_or_default();
        admitted.iter().any(|root| lexically_inside(path, root))
    }
}

/// `path` equals `root` or lies below it, compared as text (case-insensitive
/// and with either separator on Windows).
pub fn lexically_inside(path: &Path, root: &Path) -> bool {
    let norm = |p: &Path| {
        let text = p.to_string_lossy().to_string();
        if cfg!(windows) {
            text.replace('/', "\\").to_lowercase()
        } else {
            text
        }
    };
    let (path, root) = (norm(path), norm(root));
    let sep = if cfg!(windows) { '\\' } else { '/' };
    let root = root.trim_end_matches(sep);
    path == root || path.strip_prefix(root).is_some_and(|rest| rest.starts_with(sep))
}

/// Whether `text` names a network or device path (`\\server\share`,
/// `\\?\UNC\...`, `\\.\device`); `\\?\C:\` is local. With `windows`, a
/// forward slash counts as a separator as well.
pub fn is_remote_text(text: &str, windows: bool) -> bool {
    let norm = if windows { text.replace('/', "\\") } else { text.to_string() };
    let Some(rest) = norm.strip_prefix("\\\\") else { return false };
    if let Some(verbatim) = rest.strip_prefix("?\\") {
        let bytes = verbatim.as_bytes();
        return !(bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':');
    }
    true
}

pub fn is_remote(path: &Path) -> bool {
    is_remote_text(&path.to_string_lossy(), cfg!(windows))
}

/// A path as the renderer may name it: absolute, and without `.` or `..`
/// parts, so the text names the place it seems to name.
pub fn plain_absolute(path: &Path) -> Result<(), String> {
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err("path must be absolute".to_string());
    }
    if path
        .components()
        .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err("path must not contain . or .. parts".to_string());
    }
    if path.to_string_lossy().contains('\0') {
        return Err("path must not contain NUL".to_string());
    }
    Ok(())
}

/// The canonical path of an existing regular file or folder (links
/// resolved), and whether it is a folder.
pub fn existing(path: &Path) -> Option<(PathBuf, bool)> {
    let canonical = dunce::canonicalize(path).ok()?;
    let meta = std::fs::metadata(&canonical).ok()?;
    if meta.is_file() {
        Some((canonical, false))
    } else if meta.is_dir() {
        Some((canonical, true))
    } else {
        None
    }
}

/// `path` with its folder resolved (the file itself may not exist yet), or
/// None for a link or a missing folder.
pub fn resolved_place(path: &Path) -> Option<PathBuf> {
    if path.symlink_metadata().is_ok_and(|meta| meta.file_type().is_symlink()) {
        return None;
    }
    let (parent, name) = (path.parent()?, path.file_name()?);
    Some(dunce::canonicalize(parent).ok()?.join(name))
}

/// What `authorize_paths` decided for one path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Already in the session scope; `Some` is the file to remember.
    InScope(Option<PathBuf>),
    /// Remembered from an earlier session (or app-owned): grant this file.
    Remembered(PathBuf),
    /// An existing file the user has not brought in: only a prompt grants it.
    NeedsConsent(PathBuf),
    /// An existing folder: only a prompt grants it, without its subfolders.
    NeedsFolderConsent(PathBuf),
    /// The path does not exist (and is not in scope).
    Missing,
    /// Refused outright (not plain, an unadmitted network path, the
    /// registry's own folder).
    Refused(String),
}

/// The decision for one path, without side effects. `may_touch` is the
/// text-only network check and runs before anything touches the disk;
/// `in_scope` is the fs plugin's own check (it resolves links).
pub fn decide(
    path: &Path,
    may_touch: impl Fn(&Path) -> bool,
    forbidden: impl Fn(&Path) -> bool,
    in_scope: impl Fn(&Path) -> bool,
    known: impl Fn(&Path) -> bool,
) -> Decision {
    if let Err(reason) = plain_absolute(path) {
        return Decision::Refused(reason);
    }
    if !may_touch(path) {
        return Decision::Refused("a network path must come from a dialog".to_string());
    }
    let found = existing(path);
    if forbidden(path) || found.as_ref().is_some_and(|(canonical, _)| forbidden(canonical)) {
        return Decision::Refused("path is reserved for the app".to_string());
    }
    if in_scope(path) {
        // A link inside the scope that leads out of it is not in scope: the
        // plugin resolves it, and so must the remembered file.
        let remembered = found
            .filter(|(file, dir)| !dir && in_scope(file))
            .map(|(file, _)| file);
        return Decision::InScope(remembered);
    }
    let Some((canonical, dir)) = found else {
        return Decision::Missing;
    };
    if is_remote(path) || is_remote(&canonical) {
        return Decision::Refused("a network path must come from a dialog".to_string());
    }
    if dir {
        Decision::NeedsFolderConsent(canonical)
    } else if known(&canonical) {
        Decision::Remembered(canonical)
    } else {
        Decision::NeedsConsent(canonical)
    }
}

/// Grants `file` exactly (the canonical file and, when it differs, the name
/// the renderer uses for it).
fn grant_file<R: Runtime>(app: &tauri::AppHandle<R>, named: &Path, canonical: &Path) -> Result<(), String> {
    let scope = app.fs_scope();
    scope.allow_file(canonical).map_err(|e| e.to_string())?;
    if named != canonical {
        scope.allow_file(named).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A native entrance (open event, command line, MCP client) hands the app a
/// file: grant it exactly and remember it.
pub fn admit_native_file<R: Runtime>(app: &tauri::AppHandle<R>, path: &Path) {
    if plain_absolute(path).is_err() {
        return;
    }
    let Some(authority) = app.try_state::<FsAuthority>() else { return };
    let (_, _, store) = authority.folders();
    if store.as_ref().is_some_and(|store| lexically_inside(path, store)) {
        return;
    }
    if is_remote(path) {
        authority.admit_remote(path);
    }
    let _ = app.fs_scope().allow_file(path);
    if let Some((canonical, false)) = existing(path) {
        if store.as_ref().is_some_and(|store| canonical.starts_with(store)) {
            return;
        }
        let _ = app.fs_scope().allow_file(&canonical);
        authority.remember_all(vec![canonical], Kind::Opened);
    }
}

/// Loads the registry and starts recording the network paths that native
/// entrances (dialogs, drops) grant.
pub fn attach<R: Runtime>(app: &tauri::AppHandle<R>) {
    let Some(authority) = app.try_state::<FsAuthority>() else { return };
    let (Ok(data), Ok(cache)) = (
        datamap::tauri_map(app, TauriMap::Data),
        datamap::tauri_map(app, TauriMap::Cache),
    ) else {
        return;
    };
    let remote = authority.remote.clone();
    app.fs_scope().listen(move |event| {
        if let tauri::scope::fs::Event::PathAllowed(path) = event {
            if is_remote(path) {
                if let Ok(mut list) = remote.lock() {
                    list.push(path.clone());
                }
            }
        }
    });
    authority.attach(Folders { data, cache }, vec![std::env::temp_dir()]);
}

/// The text of the native confirmation: every path, one per line.
pub fn consent_message(product: &str, targets: &[(PathBuf, bool)]) -> String {
    let mut text = format!(
        "{product} has not opened these in this session. Allow it to read and save them?\n\n"
    );
    for (path, dir) in targets {
        text.push_str(&path.to_string_lossy());
        if *dir {
            text.push_str("  (folder, without its subfolders)");
        }
        text.push('\n');
    }
    text
}

async fn ask_consent<R: Runtime>(window: &tauri::WebviewWindow<R>, title: &str, message: String) -> bool {
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    // On Linux the plugin's box has no parent window (see parented_dialog),
    // so the compositor may put it anywhere, behind the app or off screen,
    // while the file it asks about waits on the answer. Show it as a modal
    // GTK box over the window that asked, on the main thread.
    #[cfg(target_os = "linux")]
    if let Some(app_window) = (window as &dyn std::any::Any).downcast_ref::<tauri::WebviewWindow<tauri::Wry>>() {
        let buttons = MessageDialogButtons::OkCancelCustom("Allow".to_string(), "Cancel".to_string());
        match crate::parented_dialog::parented_message(
            AsRef::<tauri::Webview<tauri::Wry>>::as_ref(app_window).window(),
            message.clone(),
            Some(title.to_string()),
            Some(MessageDialogKind::Warning),
            Some(buttons),
        )
        .await
        {
            Ok(answer) => return consent_given(&answer),
            Err(e) => log::warn!("[fs-authority] parented consent box failed, using the plugin box: {e}"),
        }
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let builder = window
        .dialog()
        .message(message)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Allow".to_string(), "Cancel".to_string()));
    // A mobile app has one window, so its dialogs need no parent.
    #[cfg(desktop)]
    let builder = builder.parent(window);
    builder
        .show(move |allowed| {
            let _ = tx.send(allowed);
        });
    rx.await.unwrap_or(false)
}

/// Whether the consent box's answer is its "Allow" button.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn consent_given(answer: &tauri_plugin_dialog::MessageDialogResult) -> bool {
    use tauri_plugin_dialog::MessageDialogResult as A;
    matches!(answer, A::Ok) || matches!(answer, A::Custom(label) if label == "Allow")
}

fn product_name<R: Runtime>(app: &tauri::AppHandle<R>) -> String {
    app.config().product_name.clone().unwrap_or_else(|| "The app".to_string())
}

/// Asks the user, natively, to confirm `message`; used by other modules
/// (add-on install) for consent the page cannot give.
pub async fn confirm<R: Runtime>(window: &tauri::WebviewWindow<R>, title: &str, message: String) -> bool {
    ask_consent(window, title, message).await
}

/// For each path, whether the renderer may now use it through the fs plugin
/// (see the module comment). With `prompt`, files and folders that need the
/// user's consent are listed in one native confirmation, at most
/// [`PROMPT_MAX`] of them; a larger batch is refused without asking. With
/// `explain`, each answer is `granted`, `declined`, `missing` or `refused`.
#[tauri::command]
pub async fn authorize_paths<R: Runtime>(
    app: tauri::AppHandle<R>,
    window: tauri::WebviewWindow<R>,
    authority: tauri::State<'_, FsAuthority>,
    paths: Vec<String>,
    prompt: Option<bool>,
    explain: Option<bool>,
) -> Result<serde_json::Value, String> {
    let scope = app.fs_scope();
    let (_, cache, store) = authority.folders();
    let forbidden = |p: &Path| store.as_ref().is_some_and(|store| lexically_inside(p, store) || p.starts_with(store));
    // Files the app made in its own cache (untitled backings, page-edit
    // copies, CAD imports) come back after a crash without a prompt.
    let known = |p: &Path| authority.contains(p) || cache.as_ref().is_some_and(|root| p.starts_with(root) && p != root);
    let kind = if paths.len() > 1 { Kind::Bulk } else { Kind::Opened };
    let mut states = vec!["refused"; paths.len()];
    let mut remember = Vec::new();
    let mut consent: Vec<(usize, PathBuf, bool)> = Vec::new();
    for (index, path) in paths.iter().enumerate() {
        let named = Path::new(path);
        match decide(named, |p| authority.may_touch(p), forbidden, |p| scope.is_allowed(p), known) {
            Decision::InScope(file) => {
                states[index] = "granted";
                remember.extend(file);
            }
            Decision::Remembered(canonical) => {
                if grant_file(&app, named, &canonical).is_ok() {
                    states[index] = "granted";
                    remember.push(canonical);
                }
            }
            Decision::NeedsConsent(canonical) => consent.push((index, canonical, false)),
            Decision::NeedsFolderConsent(canonical) => consent.push((index, canonical, true)),
            Decision::Missing => states[index] = "missing",
            Decision::Refused(_) => {}
        }
    }
    if !consent.is_empty() {
        let mut unique: Vec<(PathBuf, bool)> = Vec::new();
        let mut seen = HashSet::new();
        for (_, target, dir) in &consent {
            if seen.insert(target.clone()) {
                unique.push((target.clone(), *dir));
            }
        }
        let asked = prompt.unwrap_or(false) && unique.len() <= PROMPT_MAX;
        let allowed = asked
            && ask_consent(&window, "Allow file access", consent_message(&product_name(&app), &unique)).await;
        for (index, canonical, dir) in consent {
            if !allowed {
                states[index] = if asked { "declined" } else { "refused" };
                continue;
            }
            let named = Path::new(&paths[index]);
            let granted = if dir {
                scope.allow_directory(&canonical, false).is_ok()
                    && (named == canonical || scope.allow_directory(named, false).is_ok())
            } else {
                grant_file(&app, named, &canonical).is_ok()
            };
            if granted {
                states[index] = "granted";
                if !dir {
                    remember.push(canonical);
                }
            }
        }
    }
    authority.remember_all(remember, kind);
    Ok(if explain.unwrap_or(false) {
        serde_json::json!(states)
    } else {
        serde_json::json!(states.iter().map(|state| *state == "granted").collect::<Vec<_>>())
    })
}

/// The files the page keeps in the app's own folders and reaches through the
/// native file commands: anything in the app cache, the top-level `.json`
/// files of app data, and the [`PAGE_DATA_FOLDERS`]. Never the registry's
/// folder, the add-on folders or anything else in app data.
pub fn page_data_path(place: &Path, data: &Path, cache: &Path) -> bool {
    if place.starts_with(cache) && place != cache {
        return true;
    }
    let Ok(rest) = place.strip_prefix(data) else { return false };
    let parts: Vec<_> = rest.components().collect();
    match parts.as_slice() {
        [Component::Normal(name)] => {
            let name = name.to_string_lossy();
            !name.starts_with('.')
                && Path::new(name.as_ref())
                    .extension()
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
        }
        [Component::Normal(folder), _, ..] => PAGE_DATA_FOLDERS.iter().any(|f| folder.eq_ignore_ascii_case(f)),
        _ => false,
    }
}

fn authority_of<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<tauri::State<'_, FsAuthority>, String> {
    app.try_state::<FsAuthority>().ok_or_else(|| "file authority unavailable".to_string())
}

/// The check for native commands that read or write a renderer-named path
/// themselves (`read_file`, `write_file_atomic`, `delete_file`, ...): the
/// path must be in the fs plugin scope or be one of the page's own files in
/// the app folders ([`page_data_path`]), and never in the registry's folder.
pub fn native_path_allowed<R: Runtime>(app: &tauri::AppHandle<R>, path: &Path) -> Result<(), String> {
    plain_absolute(path)?;
    let authority = authority_of(app)?;
    if !authority.may_touch(path) {
        return Err("a network path must come from a dialog".to_string());
    }
    let (data, cache, store) = authority.folders();
    let place = resolved_place(path);
    let reserved = |p: &Path| store.as_ref().is_some_and(|store| p.starts_with(store));
    if reserved(path) || place.as_deref().is_some_and(reserved) {
        return Err("path is reserved for the app".to_string());
    }
    let own = match (&place, &data, &cache) {
        (Some(place), Some(data), Some(cache)) => page_data_path(place, data, cache),
        _ => false,
    };
    if own || app.fs_scope().is_allowed(path) {
        Ok(())
    } else {
        Err("Path is outside the authorized filesystem scope".to_string())
    }
}

/// The check for native commands that only read a renderer-named PDF
/// (rendering, text, sizes, thumbnails): in the fs plugin scope, or a file
/// the app made in its cache. Rejects only; what a command returns for an
/// accepted path does not change.
pub fn require_readable<R: Runtime>(app: &tauri::AppHandle<R>, path: &str) -> Result<(), String> {
    let authority = authority_of(app)?;
    if authority.readable.lock().is_ok_and(|seen| seen.contains(path)) {
        return Ok(());
    }
    let file = Path::new(path);
    plain_absolute(file)?;
    if !authority.may_touch(file) {
        return Err("a network path must come from a dialog".to_string());
    }
    let (_, cache, store) = authority.folders();
    let place = existing(file).map(|(canonical, _)| canonical);
    if place.as_ref().is_some_and(|p| store.as_ref().is_some_and(|store| p.starts_with(store))) {
        return Err("path is reserved for the app".to_string());
    }
    let cached = matches!((&place, &cache), (Some(p), Some(c)) if p.starts_with(c) && p != c);
    if !(cached || app.fs_scope().is_allowed(file)) {
        return Err("Path is outside the authorized filesystem scope".to_string());
    }
    if let Ok(mut seen) = authority.readable.lock() {
        if seen.len() >= READABLE_CACHE {
            seen.clear();
        }
        seen.insert(path.to_string());
    }
    Ok(())
}

/// The check for `list_pdf_files`: a folder in the fs plugin scope (picked
/// in a dialog, or allowed in a confirmation), never the registry's folder.
pub fn require_listable<R: Runtime>(app: &tauri::AppHandle<R>, dir: &Path) -> Result<(), String> {
    require_in_scope(app, dir).map_err(|_| "Folder is outside the authorized filesystem scope".to_string())?;
    let (_, _, store) = authority_of(app)?.folders();
    if existing(dir).is_some_and(|(canonical, _)| store.as_ref().is_some_and(|store| canonical.starts_with(store))) {
        return Err("path is reserved for the app".to_string());
    }
    Ok(())
}

/// `file_exists` for the page: false for a path it may not use (a sibling it
/// was not given, a network path, the registry), so the call is no oracle
/// for the rest of the disk.
pub fn may_check_exists<R: Runtime>(app: &tauri::AppHandle<R>, path: &Path) -> bool {
    if native_path_allowed(app, path).is_ok() {
        return true;
    }
    // A remembered file that has since disappeared: the recent-files list
    // asks so it can drop the entry.
    plain_absolute(path).is_ok()
        && authority_of(app).is_ok_and(|a| a.may_touch(path) && a.contains(path))
}

/// Windows device names a file may not be called (any extension).
const RESERVED_NAMES: [&str; 22] = [
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
    "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

/// Extensions a new file next to an authorized one may have (json: a
/// record written beside an export, such as a package's release record).
const SIBLING_EXTENSIONS: [&str; 14] =
    ["pdf", "png", "jpg", "jpeg", "tif", "tiff", "svg", "docx", "odt", "xlsx", "pptx", "csv", "html", "json"];

/// A bare file name that names the same file on every platform: no
/// separators, no `:` (Windows streams), no device name, no trailing dot or
/// space, no control characters.
pub fn portable_name(name: &str) -> Result<(), String> {
    let bare = Path::new(name);
    if name.is_empty()
        || name.len() > 255
        || bare.components().count() != 1
        || !matches!(bare.components().next(), Some(Component::Normal(_)))
        || name.chars().any(|c| matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || c.is_control())
        || name.ends_with(['.', ' '])
        || name.starts_with(' ')
    {
        return Err("output name must be a plain file name".to_string());
    }
    let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_lowercase();
    if RESERVED_NAMES.contains(&stem.as_str()) {
        return Err("output name is reserved".to_string());
    }
    Ok(())
}

/// The path of a NEW file `name` beside `source`: a portable bare name, a
/// known output extension, and no file (or link) at that place yet. The
/// renderer can therefore create outputs next to a drawing it was given, but
/// cannot read or overwrite anything already there.
pub fn new_sibling(source: &Path, name: &str) -> Result<PathBuf, String> {
    plain_absolute(source)?;
    portable_name(name)?;
    let extension = Path::new(name)
        .extension()
        .and_then(|ext| ext.to_str())
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    if !SIBLING_EXTENSIONS.contains(&extension.as_str()) {
        return Err("output extension is not allowed".to_string());
    }
    let parent = source.parent().ok_or("source has no folder")?;
    let target = parent.join(name);
    if target.symlink_metadata().is_ok() {
        return Err("output file already exists".to_string());
    }
    Ok(target)
}

/// Creates `target` empty, failing when anything (a file, a link) is there.
pub fn create_new_file(target: &Path) -> Result<(), String> {
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map(|_| ())
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "output file already exists".to_string()
            } else {
                e.to_string()
            }
        })
}

fn require_in_scope<R: Runtime>(app: &tauri::AppHandle<R>, path: &Path) -> Result<(), String> {
    plain_absolute(path)?;
    let authority = authority_of(app)?;
    if !authority.may_touch(path) || !app.fs_scope().is_allowed(path) {
        return Err("source is outside the authorized filesystem scope".to_string());
    }
    let (_, _, store) = authority.folders();
    if store.as_ref().is_some_and(|store| lexically_inside(path, store)) {
        return Err("path is reserved for the app".to_string());
    }
    Ok(())
}

/// Creates and grants one new, empty output file beside an authorized source
/// (slip sheets, a suffixed batch output, an export whose picked name had no
/// extension). One call, one file: a name that exists is refused.
#[tauri::command]
pub fn allow_new_sibling<R: Runtime>(
    app: tauri::AppHandle<R>,
    source: String,
    name: String,
) -> Result<String, String> {
    let source = Path::new(&source);
    require_in_scope(&app, source)?;
    let target = new_sibling(source, &name)?;
    create_new_file(&target)?;
    if let Err(e) = app.fs_scope().allow_file(&target) {
        let _ = std::fs::remove_file(&target);
        return Err(e.to_string());
    }
    Ok(target.to_string_lossy().into_owned())
}

/// Moves `from` to `to` without replacing anything at `to`: a hard link and
/// an unlink where the file system has them, otherwise a checked rename.
pub fn rename_no_replace(from: &Path, to: &Path) -> Result<(), String> {
    if to.symlink_metadata().is_ok() {
        return Err("a file with this name already exists".to_string());
    }
    match std::fs::hard_link(from, to) {
        Ok(()) => std::fs::remove_file(from).map_err(|e| {
            let _ = std::fs::remove_file(to);
            format!("Failed to rename file: {e}")
        }),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            Err("a file with this name already exists".to_string())
        }
        Err(_) => std::fs::rename(from, to).map_err(|e| format!("Failed to rename file: {e}")),
    }
}

/// Renames an authorized PDF to `name` in its own folder (a tab's rename):
/// a portable name, nothing there yet. The new path is granted and
/// remembered in place of the old one.
#[tauri::command]
pub fn rename_beside<R: Runtime>(app: tauri::AppHandle<R>, path: String, name: String) -> Result<String, String> {
    let source = Path::new(&path);
    require_in_scope(&app, source)?;
    if !source.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return Err("only a file can be renamed".to_string());
    }
    if !Path::new(&name).extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pdf")) {
        return Err("the new name must end in .pdf".to_string());
    }
    let target = new_sibling(source, &name)?;
    rename_no_replace(source, &target)?;
    app.fs_scope().allow_file(&target).map_err(|e| e.to_string())?;
    if let Some((canonical, false)) = existing(&target) {
        let _ = app.fs_scope().allow_file(&canonical);
        authority_of(&app)?.remember_all(vec![canonical], Kind::Opened);
    }
    Ok(target.to_string_lossy().into_owned())
}

/// `<file>.lock` beside an authorized file (shared tool sets), when the
/// source is a regular file and that place is not a link.
pub fn lock_companion(source: &Path) -> Result<PathBuf, String> {
    plain_absolute(source)?;
    if !source.symlink_metadata().is_ok_and(|meta| meta.is_file()) {
        return Err("lock source must be an existing file".to_string());
    }
    let mut name = source.as_os_str().to_os_string();
    name.push(".lock");
    let lock = PathBuf::from(name);
    if lock.symlink_metadata().is_ok_and(|meta| meta.file_type().is_symlink()) {
        return Err("lock file must not be a link".to_string());
    }
    Ok(lock)
}

#[tauri::command]
pub fn allow_lock_companion<R: Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<bool, String> {
    let source = Path::new(&path);
    require_in_scope(&app, source)?;
    let lock = lock_companion(source)?;
    app.fs_scope().allow_file(&lock).map_err(|e| e.to_string())?;
    Ok(true)
}

/// Development builds only (it is not registered in a release build): the
/// CDP test scripts open fixture PDFs by path.
#[cfg(debug_assertions)]
#[tauri::command]
pub fn dev_allow_fs_scope<R: Runtime>(app: tauri::AppHandle<R>, path: String) -> Result<bool, String> {
    let file = Path::new(&path);
    plain_absolute(file)?;
    app.fs_scope().allow_file(file).map_err(|e| e.to_string())?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const KEY: [u8; 32] = [7; 32];

    fn temp_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "ocudraw-fs-authority-{name}-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        fs::create_dir_all(&root).unwrap();
        dunce::canonicalize(&root).unwrap()
    }

    /// The fs plugin's scope, for the tests: exact files and folders.
    fn scope_of(files: Vec<PathBuf>, dirs: Vec<PathBuf>) -> impl Fn(&Path) -> bool {
        move |path: &Path| {
            let resolved = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
            files.iter().any(|f| *f == resolved) || dirs.iter().any(|d| resolved.starts_with(d))
        }
    }

    fn local(_: &Path) -> bool {
        true
    }

    fn nothing(_: &Path) -> bool {
        false
    }

    fn decide_with(path: &Path, in_scope: impl Fn(&Path) -> bool, known: impl Fn(&Path) -> bool) -> Decision {
        decide(path, local, nothing, in_scope, known)
    }

    #[test]
    fn only_the_allow_button_gives_consent() {
        use tauri_plugin_dialog::MessageDialogResult as A;
        assert!(consent_given(&A::Custom("Allow".into())));
        assert!(consent_given(&A::Ok));
        assert!(!consent_given(&A::Custom("Cancel".into())));
        assert!(!consent_given(&A::Cancel));
    }

    #[test]
    fn a_file_picked_in_a_dialog_is_allowed_and_remembered() {
        let root = temp_root("dialog");
        let picked = root.join("A.pdf");
        fs::write(&picked, b"%PDF-1.7\n").unwrap();
        let scope = scope_of(vec![picked.clone()], vec![]);
        assert_eq!(decide_with(&picked, &scope, nothing), Decision::InScope(Some(picked.clone())));

        // After a restart the session scope is empty; the registry grants it.
        let mut registry = FileRegistry::default();
        registry.remember(picked.clone(), Kind::Opened);
        let registry = FileRegistry::from_json(&registry.to_json(&KEY), &KEY);
        assert_eq!(
            decide_with(&picked, nothing, |p| registry.contains(p)),
            Decision::Remembered(picked.clone())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn an_arbitrary_path_and_its_siblings_are_not_granted() {
        let root = temp_root("arbitrary");
        let picked = root.join("A.pdf");
        let sibling = root.join("secret.txt");
        fs::write(&picked, b"%PDF-1.7\n").unwrap();
        fs::write(&sibling, b"secret").unwrap();
        let scope = scope_of(vec![picked.clone()], vec![]);
        let mut registry = FileRegistry::default();
        registry.remember(picked.clone(), Kind::Opened);
        let known = |p: &Path| registry.contains(p);

        // A sibling of an authorized file only gets a consent prompt, never
        // a silent grant; the folder too.
        assert_eq!(decide_with(&sibling, &scope, known), Decision::NeedsConsent(sibling.clone()));
        assert_eq!(decide_with(&root, &scope, known), Decision::NeedsFolderConsent(root.clone()));
        assert_eq!(decide_with(&root.join("new.pdf"), &scope, known), Decision::Missing);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn traversal_and_relative_paths_are_refused() {
        let root = temp_root("traversal");
        let picked = root.join("A.pdf");
        fs::write(&picked, b"%PDF-1.7\n").unwrap();
        let dir_scope = scope_of(vec![], vec![root.clone()]);
        let outside = root.join("..").join("etc-passwd");
        let back_in = root.join("..").join(root.file_name().unwrap()).join("A.pdf");
        for path in [outside, back_in, PathBuf::from("A.pdf"), PathBuf::from("./A.pdf"), PathBuf::new()] {
            assert!(
                matches!(decide_with(&path, &dir_scope, local), Decision::Refused(_)),
                "{}",
                path.display()
            );
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_registry_written_by_anyone_but_native_code_is_ignored() {
        let root = temp_root("forged");
        let picked = root.join("A.pdf");
        let secret = root.join("secret.pdf");
        let mut registry = FileRegistry::default();
        registry.remember(picked.clone(), Kind::Opened);
        let honest = registry.to_json(&KEY);
        assert!(FileRegistry::from_json(&honest, &KEY).contains(&picked));

        // Another key (or none) verifies nothing.
        assert_eq!(FileRegistry::from_json(&honest, &[8; 32]).len(Kind::Opened), 0);
        // An entry added by hand, without a valid signature, is dropped.
        let forged = format!(
            "{{\"version\":2,\"opened\":[{{\"path\":{:?},\"mac\":\"00\"}},{{\"path\":{:?},\"mac\":\"zz\"}}],\"bulk\":[]}}",
            secret.to_string_lossy(),
            secret.to_string_lossy()
        );
        assert_eq!(FileRegistry::from_json(&forged, &KEY).len(Kind::Opened), 0);
        // A signature copied from another entry does not cover a new path.
        let copied = honest.replace(&*picked.to_string_lossy(), &secret.to_string_lossy());
        assert!(!FileRegistry::from_json(&copied, &KEY).contains(&secret));
        // Nor does a bulk entry's signature move to the opened list.
        let bulk_mac = hex(&entry_mac(&KEY, Kind::Bulk, &picked).finalize().into_bytes());
        let moved = serde_json::to_string(&StoredRegistry {
            version: 2,
            opened: vec![StoredEntry { path: picked.clone(), mac: bulk_mac }],
            bulk: vec![],
        })
        .unwrap();
        assert_eq!(FileRegistry::from_json(&moved, &KEY).len(Kind::Opened), 0);
        // Old-format and relative paths never load.
        let old = format!("{{\"version\":1,\"files\":[{:?}]}}", secret.to_string_lossy());
        assert_eq!(FileRegistry::from_json(&old, &KEY), FileRegistry::default());
        assert_eq!(FileRegistry::from_json("not json", &KEY), FileRegistry::default());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_key_and_registry_are_created_natively_and_reloaded() {
        let root = temp_root("store");
        let data = root.join("data");
        let cache = root.join("cache");
        fs::create_dir_all(&data).unwrap();
        fs::create_dir_all(&cache).unwrap();
        fs::write(data.join(LEGACY_STORE), b"{}").unwrap();
        let authority = FsAuthority::default();
        authority.attach(Folders { data: data.clone(), cache: cache.clone() }, vec![]);
        assert!(!data.join(LEGACY_STORE).exists(), "the first version's registry is removed");
        let kept = root.join("kept.pdf");
        authority.remember_all(vec![cache.join("x.pdf"), data.join("y.json"), kept.clone()], Kind::Opened);
        let key = fs::read(data.join(STORE_DIR).join(KEY_NAME)).unwrap();
        assert_eq!(key.len(), 32);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = |p: &Path| fs::metadata(p).unwrap().permissions().mode() & 0o077;
            assert_eq!(mode(&data.join(STORE_DIR)), 0);
            assert_eq!(mode(&data.join(STORE_DIR).join(KEY_NAME)), 0);
        }
        let text = fs::read_to_string(data.join(STORE_DIR).join(STORE_NAME)).unwrap();
        let saved = FileRegistry::from_json(&text, &key);
        assert_eq!(saved.len(Kind::Opened), 1, "cache and app-data files are not remembered");
        assert!(saved.contains(&kept));
        let reloaded = FsAuthority::default();
        reloaded.attach(Folders { data, cache }, vec![]);
        assert!(reloaded.contains(&kept));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_registry_folder_is_never_a_page_path() {
        let root = temp_root("reserved");
        let data = root.join("data");
        let cache = root.join("cache");
        fs::create_dir_all(data.join(STORE_DIR)).unwrap();
        fs::create_dir_all(data.join("drawings")).unwrap();
        fs::create_dir_all(data.join("plugins")).unwrap();
        fs::create_dir_all(&cache).unwrap();
        let own = |p: PathBuf| resolved_place(&p).is_some_and(|place| page_data_path(&place, &data, &cache));
        assert!(own(data.join("session-file.json")));
        assert!(own(data.join("drawings").join("plan.pdf")));
        assert!(own(cache.join("edits-copy.pdf")));
        for refused in [
            data.join(STORE_DIR).join(STORE_NAME),
            data.join(STORE_DIR).join(KEY_NAME),
            data.join("plugins").join("index.js"),
            data.join("preferences.txt"),
            data.join(".hidden.json"),
            data.join("drawings"),
            data.clone(),
            root.join("other.json"),
            data.join("missing-dir").join("x.json"),
        ] {
            assert!(!own(refused.clone()), "{}", refused.display());
        }
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(data.join(STORE_DIR), data.join("drawings").join("escape")).unwrap();
            assert!(!own(data.join("drawings").join("escape").join(STORE_NAME)));
            std::os::unix::fs::symlink(data.join(STORE_DIR).join(STORE_NAME), data.join("link.json")).unwrap();
            assert!(!own(data.join("link.json")));
        }
        // authorize_paths refuses the store too, even when it is in scope.
        let store = data.join(STORE_DIR).join(STORE_NAME);
        fs::write(&store, b"{}").unwrap();
        let reserved = |p: &Path| p.starts_with(data.join(STORE_DIR));
        assert!(matches!(
            decide(&store, local, reserved, |_| true, nothing),
            Decision::Refused(_)
        ));
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_link_is_resolved_before_any_grant() {
        use std::os::unix::fs::symlink;
        let root = temp_root("links");
        let inside = root.join("drawings");
        let outside = root.join("private");
        fs::create_dir_all(&inside).unwrap();
        fs::create_dir_all(&outside).unwrap();
        let secret = outside.join("key.pdf");
        fs::write(&secret, b"secret").unwrap();
        let picked = inside.join("A.pdf");
        fs::write(&picked, b"%PDF-1.7\n").unwrap();

        // A link inside a granted folder that leads outside it: the plugin's
        // check resolves it and refuses; it needs consent, by its real name.
        let link = inside.join("alias.pdf");
        symlink(&secret, &link).unwrap();
        let scope = scope_of(vec![], vec![inside.clone()]);
        assert_eq!(decide_with(&link, &scope, nothing), Decision::NeedsConsent(secret.clone()));

        // A link to a remembered file resolves to that file's own entry.
        let mut registry = FileRegistry::default();
        registry.remember(picked.clone(), Kind::Opened);
        let to_picked = outside.join("to-picked.pdf");
        symlink(&picked, &to_picked).unwrap();
        assert_eq!(
            decide_with(&to_picked, nothing, |p| registry.contains(p)),
            Decision::Remembered(picked.clone())
        );

        // A remembered file replaced by a link to another file is not that
        // file any more.
        fs::remove_file(&picked).unwrap();
        symlink(&secret, &picked).unwrap();
        assert_eq!(
            decide_with(&picked, nothing, |p| registry.contains(p)),
            Decision::NeedsConsent(secret.clone())
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn network_paths_are_recognised_from_their_text_alone() {
        for remote in [r"\\server\share\a.pdf", r"\\?\UNC\server\share\a.pdf", r"\\.\PhysicalDrive0", r"\\?\GLOBALROOT\x"] {
            assert!(is_remote_text(remote, true), "{remote}");
        }
        assert!(is_remote_text("//server/share/a.pdf", true));
        assert!(!is_remote_text("//server/share/a.pdf", false), "a POSIX path may start with //");
        for local_path in [r"C:\drawings\a.pdf", r"\\?\C:\drawings\a.pdf", "/home/a.pdf", r"C:/x.pdf"] {
            assert!(!is_remote_text(local_path, true), "{local_path}");
        }
        // An unadmitted network path is refused before the disk is touched:
        // the scope and registry checks must not even be asked.
        let touched = std::cell::Cell::new(false);
        let decision = decide(
            Path::new("/net/share/a.pdf"),
            |_| false,
            nothing,
            |_| {
                touched.set(true);
                true
            },
            |_| {
                touched.set(true);
                true
            },
        );
        assert!(matches!(decision, Decision::Refused(_)));
        assert!(!touched.get());
        // A network path admitted by a dialog is matched as text.
        let authority = FsAuthority::default();
        let share = if cfg!(windows) { PathBuf::from(r"\\server\share\set") } else { PathBuf::from("/srv/set") };
        authority.admit_remote(&share);
        assert!(lexically_inside(&share.join("a.pdf"), &share));
        assert!(!lexically_inside(Path::new(&format!("{}-other", share.display())), &share));
    }

    #[test]
    fn batches_do_not_push_out_recent_files() {
        let mut registry = FileRegistry::default();
        for n in 0..10 {
            registry.remember(PathBuf::from(format!("/recent/{n}.pdf")), Kind::Opened);
        }
        for n in 0..(MAX_BULK + 50) {
            registry.remember(PathBuf::from(format!("/set/{n}.pdf")), Kind::Bulk);
        }
        assert_eq!(registry.len(Kind::Opened), 10);
        assert_eq!(registry.len(Kind::Bulk), MAX_BULK);
        assert!(registry.contains(Path::new("/recent/0.pdf")));
        assert!(!registry.contains(Path::new("/set/0.pdf")));
        // Opening a set file on its own moves it to the opened list.
        assert!(registry.remember(PathBuf::from("/set/100.pdf"), Kind::Opened));
        assert_eq!(registry.len(Kind::Bulk), MAX_BULK - 1);
        assert!(!registry.remember(PathBuf::from("/set/100.pdf"), Kind::Bulk));
        for n in 0..(MAX_OPENED + 5) {
            registry.remember(PathBuf::from(format!("/more/{n}.pdf")), Kind::Opened);
        }
        assert_eq!(registry.len(Kind::Opened), MAX_OPENED);
        // Using a file again moves it to the end without changing the set.
        assert!(!registry.remember(PathBuf::from("/more/1000.pdf"), Kind::Opened));
    }

    #[test]
    fn the_prompt_lists_every_path_it_grants() {
        let targets: Vec<(PathBuf, bool)> =
            (0..PROMPT_MAX).map(|n| (PathBuf::from(format!("/d/{n}.pdf")), n == 0)).collect();
        let text = consent_message("Draw", &targets);
        for (path, _) in &targets {
            assert!(text.contains(&*path.to_string_lossy()));
        }
        assert!(text.contains("without its subfolders"));
    }

    #[test]
    fn a_new_sibling_is_portable_and_new() {
        let root = temp_root("sibling");
        let source = root.join("A.pdf");
        fs::write(&source, b"%PDF-1.7\n").unwrap();
        fs::write(root.join("B.pdf"), b"other").unwrap();
        let first = new_sibling(&source, "A-slip-sheet.pdf").unwrap();
        assert_eq!(first, root.join("A-slip-sheet.pdf"));
        assert_eq!(new_sibling(&source, "A.docx").unwrap(), root.join("A.docx"));
        assert_eq!(new_sibling(&source, "A.prefab.json").unwrap(), root.join("A.prefab.json"));
        for name in [
            "B.pdf", "../x.pdf", "sub/x.pdf", r"sub\x.pdf", "..", "", "notes.txt", "key", "x.pdf:stream",
            "CON.pdf", "nul.pdf", "Com1.tar.pdf", "lpt9.pdf", "x.pdf.", "x.pdf ", " x.pdf", "a\u{1}.pdf",
        ] {
            assert!(new_sibling(&source, name).is_err(), "{name:?}");
        }
        // One-shot: the first create wins, the second is refused.
        create_new_file(&first).unwrap();
        assert!(create_new_file(&first).is_err());
        assert!(new_sibling(&source, "A-slip-sheet.pdf").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("missing"), root.join("dangling.pdf")).unwrap();
            assert!(new_sibling(&source, "dangling.pdf").is_err());
            assert!(create_new_file(&root.join("dangling.pdf")).is_err(), "create_new does not follow a link");
        }
        assert!(new_sibling(Path::new("A.pdf"), "A-1.pdf").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn a_rename_never_replaces_a_file() {
        let root = temp_root("rename");
        let from = root.join("A.pdf");
        let taken = root.join("B.pdf");
        fs::write(&from, b"a").unwrap();
        fs::write(&taken, b"b").unwrap();
        assert!(rename_no_replace(&from, &taken).is_err());
        assert_eq!(fs::read(&taken).unwrap(), b"b");
        assert_eq!(fs::read(&from).unwrap(), b"a");
        let to = root.join("C.pdf");
        rename_no_replace(&from, &to).unwrap();
        assert!(!from.exists());
        assert_eq!(fs::read(&to).unwrap(), b"a");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn the_lock_companion_needs_an_existing_file() {
        let root = temp_root("lock");
        let shared = root.join("tools.json");
        assert!(lock_companion(&shared).is_err(), "no lock beside a file that is not there");
        fs::write(&shared, b"{}").unwrap();
        assert_eq!(lock_companion(&shared).unwrap(), root.join("tools.json.lock"));
        assert!(lock_companion(&root).is_err(), "a folder has no lock");
        assert!(lock_companion(Path::new("tools.json")).is_err());
        assert!(lock_companion(&root.join("..").join("tools.json")).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.join("elsewhere"), root.join("tools.json.lock")).unwrap();
            assert!(lock_companion(&shared).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
}

/// The guards as the native commands call them, on a mock app with the fs
/// plugin: rendering, raw file commands, existence checks and listing.
#[cfg(test)]
mod app_tests {
    use super::*;
    use std::fs;
    use tauri::test::{mock_builder, mock_context, noop_assets, MockRuntime};

    struct Fixture {
        app: tauri::App<MockRuntime>,
        root: PathBuf,
        data: PathBuf,
        cache: PathBuf,
    }

    fn fixture(name: &str) -> Fixture {
        let root = std::env::temp_dir().join(format!(
            "ocudraw-fs-authority-app-{name}-{}-{:016x}",
            std::process::id(),
            rand::random::<u64>()
        ));
        let (data, cache) = (root.join("data"), root.join("cache"));
        fs::create_dir_all(data.join("drawings")).unwrap();
        fs::create_dir_all(&cache).unwrap();
        let root = dunce::canonicalize(&root).unwrap();
        let (data, cache) = (root.join("data"), root.join("cache"));
        let app = mock_builder()
            .plugin(tauri_plugin_fs::init())
            .manage(FsAuthority::default())
            .build(mock_context(noop_assets()))
            .unwrap();
        app.state::<FsAuthority>().attach(Folders { data: data.clone(), cache: cache.clone() }, vec![]);
        Fixture { app, root, data, cache }
    }

    #[test]
    fn rendering_reads_only_authorized_pdfs() {
        let f = fixture("render");
        let handle = f.app.handle();
        let pdf = f.root.join("A.pdf");
        let other = f.root.join("B.pdf");
        fs::write(&pdf, b"%PDF-1.7\n").unwrap();
        fs::write(&other, b"%PDF-1.7\n").unwrap();
        let text = |p: &Path| p.to_string_lossy().into_owned();
        assert!(require_readable(handle, &text(&pdf)).is_err(), "not opened yet");
        handle.fs_scope().allow_file(&pdf).unwrap();
        assert!(require_readable(handle, &text(&pdf)).is_ok());
        assert!(require_readable(handle, &text(&pdf)).is_ok(), "the cached answer");
        assert!(require_readable(handle, &text(&other)).is_err(), "a sibling stays out");
        assert!(require_readable(handle, "relative.pdf").is_err());
        let copy = f.cache.join("edits-copy.pdf");
        fs::write(&copy, b"%PDF-1.7\n").unwrap();
        assert!(require_readable(handle, &text(&copy)).is_ok(), "the app's own cache");
        // The registry's folder is refused even when the scope covers it.
        let store = f.data.join(STORE_DIR).join(KEY_NAME);
        handle.fs_scope().allow_directory(&f.data, true).unwrap();
        assert!(require_readable(handle, &text(&store)).is_err());
        assert!(native_path_allowed(handle, &store).is_err());
        assert!(native_path_allowed(handle, &f.data.join(STORE_DIR).join(STORE_NAME)).is_err());
        fs::remove_dir_all(&f.root).unwrap();
    }

    #[test]
    fn native_file_commands_cannot_reach_the_registry() {
        let f = fixture("raw");
        let handle = f.app.handle();
        let registry = f.data.join(STORE_DIR).join(STORE_NAME);
        assert!(native_path_allowed(handle, &registry).is_err());
        assert!(native_path_allowed(handle, &f.data.join(STORE_DIR).join("other.json")).is_err());
        assert!(native_path_allowed(handle, &f.data.join("plugins").join("x").join("index.js")).is_err());
        assert!(native_path_allowed(handle, &f.data.join("page-file.json")).is_ok());
        assert!(native_path_allowed(handle, &f.data.join("drawings").join("plan.pdf")).is_ok());
        assert!(native_path_allowed(handle, &f.cache.join("x.pdf")).is_ok());
        assert!(native_path_allowed(handle, &f.root.join("elsewhere.pdf")).is_err());
        // Existence checks follow the same rule.
        fs::write(f.root.join("secret.pdf"), b"x").unwrap();
        assert!(!may_check_exists(handle, &f.root.join("secret.pdf")));
        fs::remove_dir_all(&f.root).unwrap();
    }

    #[test]
    fn a_folder_lists_only_when_it_was_granted() {
        let f = fixture("list");
        let handle = f.app.handle();
        let place = f.root.join("place");
        fs::create_dir_all(&place).unwrap();
        assert!(require_listable(handle, &place).is_err());
        handle.fs_scope().allow_directory(&place, false).unwrap();
        assert!(require_listable(handle, &place).is_ok());
        handle.fs_scope().allow_directory(&f.data, true).unwrap();
        assert!(require_listable(handle, &f.data.join(STORE_DIR)).is_err());
        fs::remove_dir_all(&f.root).unwrap();
    }

    #[test]
    fn a_sibling_is_created_once_and_only_beside_an_authorized_file() {
        let f = fixture("sibling");
        let handle = f.app.handle().clone();
        let pdf = f.root.join("A.pdf");
        fs::write(&pdf, b"%PDF-1.7\n").unwrap();
        let source = pdf.to_string_lossy().into_owned();
        assert!(allow_new_sibling(handle.clone(), source.clone(), "A-1.pdf".into()).is_err(), "source not opened");
        handle.fs_scope().allow_file(&pdf).unwrap();
        let made = allow_new_sibling(handle.clone(), source.clone(), "A-1.pdf".into()).unwrap();
        assert_eq!(fs::metadata(&made).unwrap().len(), 0);
        assert!(handle.fs_scope().is_allowed(&made));
        assert!(allow_new_sibling(handle.clone(), source.clone(), "A-1.pdf".into()).is_err(), "one shot");
        // A rename moves the file and its grant, never over another file.
        let renamed = rename_beside(handle.clone(), source.clone(), "B.pdf".into()).unwrap();
        assert!(!pdf.exists() && Path::new(&renamed).exists());
        assert!(handle.fs_scope().is_allowed(Path::new(&renamed)));
        assert!(rename_beside(handle.clone(), renamed.clone(), "A-1.pdf".into()).is_err());
        assert!(rename_beside(handle.clone(), renamed, "B.exe".into()).is_err());
        fs::remove_dir_all(&f.root).unwrap();
    }
}
