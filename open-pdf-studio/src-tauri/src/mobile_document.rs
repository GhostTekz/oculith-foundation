//! Documents on Android, through the Storage Access Framework.
//!
//! The system picker hands the app a `content://` URI, not a path: none of
//! the path-based file code (fs_authority, file locks, atomic rename beside
//! the file) applies to it. The page holds the whole document in memory, so
//! the native side only reads a document once and writes the new file back
//! to the same URI. The work is done by `DocumentPlugin.kt` in the Android
//! project (ContentResolver); these commands forward to it. Bytes cross the
//! bridge as base64, since the Android WebView cannot send a raw IPC body.
//!
//! On other platforms the commands answer that they are unsupported.

use serde::{Deserialize, Serialize};

/// A document the app was given: its URI, display name, and whether the app
/// may write to it (a picked or created document; "Open with" may be
/// read-only).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentRef {
    pub uri: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub writable: bool,
}

#[cfg(target_os = "android")]
mod android {
    use super::DocumentRef;
    use serde::{Deserialize, Serialize};
    use tauri::{plugin::PluginHandle, Manager, Runtime};

    pub struct Documents<R: Runtime>(pub PluginHandle<R>);

    /// The Kotlin side of this module (gen/android, `DocumentPlugin`).
    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri::plugin::Builder::new("mobile-document")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.ghosttekz.ocudraw.community", "DocumentPlugin")?;
                app.manage(Documents(handle));
                Ok(())
            })
            .build()
    }

    #[derive(Deserialize)]
    struct Picked {
        document: Option<DocumentRef>,
    }

    #[derive(Deserialize)]
    struct Read {
        data: String,
    }

    #[derive(Deserialize)]
    struct Written {}

    #[derive(Serialize)]
    struct UriArgs<'a> {
        uri: &'a str,
    }

    #[derive(Serialize)]
    struct NameArgs<'a> {
        name: &'a str,
        mime: &'a str,
    }

    #[derive(Serialize)]
    struct WriteArgs<'a> {
        uri: &'a str,
        data: &'a str,
    }

    fn run<T: serde::de::DeserializeOwned + Send + 'static>(
        app: &tauri::AppHandle,
        command: &'static str,
        payload: serde_json::Value,
    ) -> Result<T, String> {
        let documents = app.state::<Documents<tauri::Wry>>();
        documents.0.run_mobile_plugin::<T>(command, payload).map_err(|e| e.to_string())
    }

    fn json<T: Serialize>(value: T) -> serde_json::Value {
        serde_json::to_value(value).unwrap_or(serde_json::Value::Null)
    }

    pub fn pick(app: &tauri::AppHandle) -> Result<Option<DocumentRef>, String> {
        Ok(run::<Picked>(app, "pick", serde_json::json!({}))?.document)
    }

    pub fn create(app: &tauri::AppHandle, name: &str, mime: &str) -> Result<Option<DocumentRef>, String> {
        Ok(run::<Picked>(app, "create", json(NameArgs { name, mime }))?.document)
    }

    pub fn info(app: &tauri::AppHandle, uri: &str) -> Result<DocumentRef, String> {
        run::<DocumentRef>(app, "info", json(UriArgs { uri }))
    }

    pub fn read(app: &tauri::AppHandle, uri: &str) -> Result<String, String> {
        Ok(run::<Read>(app, "read", json(UriArgs { uri }))?.data)
    }

    pub fn write(app: &tauri::AppHandle, uri: &str, data: &str) -> Result<(), String> {
        run::<Written>(app, "write", json(WriteArgs { uri, data })).map(|_| ())
    }

    #[derive(Deserialize)]
    struct Opened {
        #[serde(default)]
        opened: bool,
    }

    #[derive(Serialize)]
    struct LinkArgs<'a> {
        url: &'a str,
    }

    /// Whether an app took the address (DocumentPlugin.openLink).
    pub fn open_link(app: &tauri::AppHandle, url: &str) -> Result<bool, String> {
        Ok(run::<Opened>(app, "openLink", json(LinkArgs { url }))?.opened)
    }

    /// One of the plugin's chunk or check commands (super::CHUNK_OPS), with
    /// its arguments as they came from the page.
    pub fn op(app: &tauri::AppHandle, command: &'static str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        run::<serde_json::Value>(app, command, args)
    }
}

/// The plugin commands `mobile_document_op` forwards: whether a document is
/// still there, reading and writing it in chunks, and a shipped notice
/// (DocumentPlugin.kt).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const CHUNK_OPS: [&str; 23] = [
    "exists", "readBegin", "readProgress", "readChunk", "readEnd", "restage", "writeBegin", "writeChunk", "writeCommit", "writeAbort", "adopt",
    // A save by range: the staged read copied, the appended update sent with
    // writeChunk, the result checked and committed (DocumentPlugin.appendCommit).
    "appendBegin", "appendCommit",
    // A replace by such a save that was cut off: list, restore, export.
    "pendingSaves", "restoreSaved", "exportSaved",
    // One with nothing to restore from, settled by the user.
    "forgetSaved",
    "lastPicked",
    // A license text the APK ships under assets/notices/ (About ▸ Notices).
    "readNotice",
    // Whether the app was restarted because its page's process died (once).
    "takeRendererGone",
    // The on-screen keyboard for the field the page put the focus in, and
    // down again when nothing that takes typing has the focus.
    "showKeyboard",
    "hideKeyboard",
    // A call that costs nothing: the page makes it when an answer is overdue
    // (an answer can wait on its way back until the next call).
    "ping",
];

#[cfg(target_os = "android")]
pub use android::plugin;

/// A web, mail or phone address (open_target.rs checked it) handed to the
/// app Android picks for it: the browser, the mail app, the dialer. Only
/// `open_url` calls it; the page cannot reach the plugin's openLink itself
/// (it is not in CHUNK_OPS). No app for it: open_target::NO_APP_FOR_LINK.
#[cfg(target_os = "android")]
pub async fn open_link(app: tauri::AppHandle, url: String) -> Result<(), String> {
    let opened = blocking(app, move |app| android::open_link(app, &url)).await?;
    if opened {
        Ok(())
    } else {
        Err(crate::open_target::NO_APP_FOR_LINK.into())
    }
}

/// Only content URIs reach the document plugin.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn content_uri(uri: &str) -> Result<&str, String> {
    if uri.starts_with("content://") {
        Ok(uri)
    } else {
        Err("not a content:// document".into())
    }
}

#[cfg(not(target_os = "android"))]
fn unsupported<T>() -> Result<T, String> {
    Err("documents by content URI exist only on Android".into())
}

/// Runs a blocking plugin call (the picker waits for the user) off the
/// async runtime.
#[cfg(target_os = "android")]
async fn blocking<T: Send + 'static>(
    app: tauri::AppHandle,
    work: impl FnOnce(&tauri::AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work(&app)).await.map_err(|e| e.to_string())?
}

/// The system picker for one PDF (ACTION_OPEN_DOCUMENT, read and write,
/// kept across restarts). `None` when the user cancels.
#[tauri::command]
pub async fn mobile_document_pick(app: tauri::AppHandle) -> Result<Option<DocumentRef>, String> {
    #[cfg(target_os = "android")]
    return blocking(app, android::pick).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

/// The system picker for a new PDF (Save As). `None` when the user cancels.
#[tauri::command]
pub async fn mobile_document_create(
    app: tauri::AppHandle,
    name: String,
    mime: Option<String>,
) -> Result<Option<DocumentRef>, String> {
    let mime = media_type(mime.as_deref());
    #[cfg(target_os = "android")]
    return blocking(app, move |app| android::create(app, &name, &mime)).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, name, mime);
        unsupported()
    }
}

/// The media type for a new document: what the page asks for when it is a
/// plain type/subtype, otherwise a PDF.
fn media_type(asked: Option<&str>) -> String {
    match asked {
        Some(m)
            if m.len() <= 100
                && m.split_once('/').is_some_and(|(a, b)| {
                    !a.is_empty() && !b.is_empty() && m.chars().all(|c| c.is_ascii_alphanumeric() || "/.+-".contains(c))
                }) =>
        {
            m.to_string()
        }
        _ => "application/pdf".to_string(),
    }
}

/// Name and write access of a document; keeps its grant where it can.
#[tauri::command]
pub async fn mobile_document_info(app: tauri::AppHandle, uri: String) -> Result<DocumentRef, String> {
    content_uri(&uri)?;
    #[cfg(target_os = "android")]
    return blocking(app, move |app| android::info(app, &uri)).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

/// The whole document, base64.
#[tauri::command]
pub async fn mobile_document_read(app: tauri::AppHandle, uri: String) -> Result<String, String> {
    content_uri(&uri)?;
    #[cfg(target_os = "android")]
    return blocking(app, move |app| android::read(app, &uri)).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = app;
        unsupported()
    }
}

/// Replace the document with `data` (base64). The plugin decodes and stages
/// all bytes before it truncates the document, and checks the length after.
#[tauri::command]
pub async fn mobile_document_write(app: tauri::AppHandle, uri: String, data: String) -> Result<(), String> {
    content_uri(&uri)?;
    #[cfg(target_os = "android")]
    return blocking(app, move |app| android::write(app, &uri, &data)).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, data);
        unsupported()
    }
}

/// The content URIs among the URLs an "Open with" or share intent brought
/// (RunEvent::Opened on Android).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub fn opened_documents<'a>(urls: impl IntoIterator<Item = &'a url::Url>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for url in urls {
        if url.scheme() == "content" && !out.iter().any(|u| u == url.as_str()) {
            out.push(url.as_str().to_string());
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_content_uris_reach_the_plugin() {
        assert!(content_uri("content://com.android.providers.downloads.documents/document/msf%3A12").is_ok());
        assert!(content_uri("/storage/emulated/0/Download/a.pdf").is_err());
        assert!(content_uri("file:///sdcard/a.pdf").is_err());
    }

    #[test]
    fn opened_documents_keeps_content_uris_once() {
        let urls: Vec<url::Url> = [
            "content://media/external/file/31",
            "content://media/external/file/31",
            "https://example.org/a.pdf",
            "data:text/plain,hello",
        ]
        .iter()
        .map(|u| url::Url::parse(u).unwrap())
        .collect();
        assert_eq!(opened_documents(urls.iter()), vec!["content://media/external/file/31".to_string()]);
    }

    #[test]
    fn document_ref_reads_the_plugin_answer() {
        let r: DocumentRef = serde_json::from_str(r#"{"uri":"content://x/y","name":"plan.pdf","writable":true}"#).unwrap();
        assert_eq!(r.name.as_deref(), Some("plan.pdf"));
        assert!(r.writable);
        let r: DocumentRef = serde_json::from_str(r#"{"uri":"content://x/y"}"#).unwrap();
        assert!(r.name.is_none() && !r.writable);
    }
}

/// Whether a document is still there, and its bytes in chunks: `op` is one of
/// CHUNK_OPS, `args` its arguments (a `uri`, a `token`, an `offset` and
/// `length`, or base64 `data` of at most one chunk). A large drawing never
/// crosses the bridge as one string; a save by range sends only the appended
/// update, and the plugin joins it to the staged copy with bounded buffers.
#[tauri::command]
pub async fn mobile_document_op(
    app: tauri::AppHandle,
    op: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let Some(command) = CHUNK_OPS.iter().copied().find(|c| *c == op) else {
        return Err(format!("unknown document operation {op}"));
    };
    if let Some(uri) = args.get("uri").and_then(|u| u.as_str()) {
        content_uri(uri)?;
    }
    #[cfg(target_os = "android")]
    return blocking(app, move |app| android::op(app, command, args)).await;
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, command, args);
        unsupported()
    }
}

#[cfg(test)]
mod op_tests {
    use super::CHUNK_OPS;

    #[test]
    fn a_new_document_gets_a_plain_media_type_or_pdf() {
        assert_eq!(super::media_type(Some("text/csv")), "text/csv");
        assert_eq!(super::media_type(Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).len(), 65);
        assert_eq!(super::media_type(Some("text/csv; charset=x")), "application/pdf");
        assert_eq!(super::media_type(Some("csv")), "application/pdf");
        assert_eq!(super::media_type(None), "application/pdf");
    }

    #[test]
    fn only_the_listed_operations_are_forwarded() {
        assert!(CHUNK_OPS.contains(&"exists"));
        assert!(CHUNK_OPS.contains(&"readProgress"));
        assert!(CHUNK_OPS.contains(&"writeCommit"));
        assert!(CHUNK_OPS.contains(&"takeRendererGone"));
        assert!(CHUNK_OPS.contains(&"appendBegin"));
        assert!(CHUNK_OPS.contains(&"appendCommit"));
        assert!(CHUNK_OPS.contains(&"pendingSaves"));
        assert!(CHUNK_OPS.contains(&"restoreSaved"));
        assert!(CHUNK_OPS.contains(&"exportSaved"));
        assert!(CHUNK_OPS.contains(&"forgetSaved"));
        assert!(CHUNK_OPS.contains(&"restage"));
        assert!(CHUNK_OPS.contains(&"showKeyboard"));
        assert!(CHUNK_OPS.contains(&"hideKeyboard"));
        assert!(CHUNK_OPS.contains(&"ping"));
        assert!(!CHUNK_OPS.contains(&"pick"));
        // A link leaves the app only through open_url and its checks.
        assert!(!CHUNK_OPS.contains(&"openLink"));
        assert!(!CHUNK_OPS.contains(&"write"));
    }
}

/// The scheme the page reads a staged document from (`http://ocudoc.localhost/<name>`
/// on Android): the bytes stream from the file in the app cache that
/// DocumentPlugin.readBegin staged, without base64 and the bridge. Over the
/// bridge a 20 MB drawing took 8.5 s to read on the test tablet.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
pub const STAGED_SCHEME: &str = "ocudoc";

/// A staged read's file name as DocumentPlugin makes it (File.createTempFile("read-", ".pdf")):
/// only such a name in the read-staging folder is served.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn staged_name(path: &str) -> Option<&str> {
    let name = path.trim_start_matches('/');
    let ok = name.starts_with("read-")
        && name.ends_with(".pdf")
        && name.len() <= 64
        && name[5..name.len() - 4].chars().all(|c| c.is_ascii_digit() || c == '-');
    ok.then_some(name)
}

/// Where a staged read named `name` may be, in the order looked: the staged
/// copies of open documents (the no-backup files beside the cache,
/// DocumentPlugin.readStaging); the journal's folder, where a save by range
/// keeps its staged reads under the same name while it replaces the document
/// (ReplaceJournal.keep); and the cache, where staged reads lived before.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn staged_places(cache_dir: &std::path::Path, name: &str) -> Vec<std::path::PathBuf> {
    let mut places = Vec::new();
    if let Some(data) = cache_dir.parent() {
        places.push(data.join("no_backup").join("read-staging").join(name));
        places.push(data.join("no_backup").join("save-journal").join(name));
    }
    places.push(cache_dir.join("read-staging").join(name));
    places
}

#[cfg(target_os = "android")]
pub fn serve_staged<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    use tauri::Manager;
    let app = ctx.app_handle().clone();
    let path = request.uri().path().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let reply = |status: u16, body: Vec<u8>| {
            tauri::http::Response::builder()
                .status(status)
                .header("Content-Type", if status == 200 { "application/pdf" } else { "text/plain" })
                .header("Access-Control-Allow-Origin", "*")
                .header("Cache-Control", "no-store")
                .body(body)
                .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
        };
        // A cross-origin request with a Range header may be preflighted.
        if request.method() == tauri::http::Method::OPTIONS {
            let response = tauri::http::Response::builder()
                .status(204)
                .header("Access-Control-Allow-Origin", "*")
                .header("Access-Control-Allow-Methods", "GET, OPTIONS")
                .header("Access-Control-Allow-Headers", "Range")
                .header("Access-Control-Max-Age", "86400")
                .body(Vec::new())
                .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
            responder.respond(response);
            return;
        }
        let Some(name) = staged_name(&path) else {
            responder.respond(reply(404, b"not a staged document".to_vec()));
            return;
        };
        let file = match app.path().app_cache_dir() {
            Ok(dir) => staged_places(&dir, name).into_iter().find(|p| p.is_file()),
            Err(e) => {
                responder.respond(reply(500, e.to_string().into_bytes()));
                return;
            }
        };
        // Gone (the page stages the document again, staged-range.js): said as
        // such, not as a range that cannot be given.
        let Some(file) = file else {
            responder.respond(reply(404, b"the staged document is gone".to_vec()));
            return;
        };
        // A range (`Range: bytes=a-b`): only those bytes, 206. PDF.js and the
        // PDFium worker read a large set this way instead of holding it whole.
        // The range comes as `?range=a-b` (a plain GET: a Range header makes
        // the WebView preflight the cross-origin request, and the preflight
        // never reaches this handler, so every read after the first failed)
        // or as a Range header.
        let range = request
            .uri()
            .query()
            .and_then(range_from_query)
            .or_else(|| request.headers().get("range").and_then(|v| v.to_str().ok()).map(str::to_string));
        if let Some(range) = range {
            match read_range(&file, &range) {
                Ok((begin, end, total, bytes)) => {
                    let response = tauri::http::Response::builder()
                        .status(206)
                        .header("Content-Type", "application/pdf")
                        .header("Access-Control-Allow-Origin", "*")
                        .header("Access-Control-Expose-Headers", "Content-Range, Content-Length")
                        .header("Access-Control-Allow-Headers", "Range")
                        .header("Accept-Ranges", "bytes")
                        // No caching: the WebView merged a second range of the
                        // same URL with its cached partial reply and failed
                        // every read after the first ("Failed to fetch").
                        .header("Cache-Control", "no-store")
                        .header("Content-Length", bytes.len().to_string())
                        .header("Content-Range", format!("bytes {begin}-{end}/{total}"))
                        .body(bytes)
                        .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()));
                    responder.respond(response);
                }
                Err(e) => responder.respond(reply(416, e.into_bytes())),
            }
            return;
        }
        match std::fs::read(&file) {
            Ok(bytes) => responder.respond(reply(200, bytes)),
            Err(e) => responder.respond(reply(404, e.to_string().into_bytes())),
        }
    });
}

/// `range=a-b` in a query string, as a Range header value (`bytes=a-b`).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn range_from_query(query: &str) -> Option<String> {
    query
        .split('&')
        .find_map(|kv| kv.strip_prefix("range="))
        .filter(|v| !v.is_empty() && v.chars().all(|c| c.is_ascii_digit() || c == '-'))
        .map(|v| format!("bytes={v}"))
}

/// `bytes=a-b` (inclusive end; `a-` to the end) of a file of `total` bytes,
/// clamped: (begin, end) inclusive.
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn parse_range(header: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || total == 0 {
        return None;
    }
    let (a, b) = spec.split_once('-')?;
    let begin: u64 = a.trim().parse().ok()?;
    let end: u64 = if b.trim().is_empty() { total - 1 } else { b.trim().parse().ok()? };
    let end = end.min(total - 1);
    (begin <= end).then_some((begin, end))
}

#[cfg_attr(not(target_os = "android"), allow(dead_code))]
fn read_range(file: &std::path::Path, header: &str) -> Result<(u64, u64, u64, Vec<u8>), String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(file).map_err(|e| e.to_string())?;
    let total = f.metadata().map_err(|e| e.to_string())?.len();
    let (begin, end) = parse_range(header, total).ok_or_else(|| format!("bad range {header} of {total}"))?;
    // One reply holds at most 64 MB.
    let len = (end - begin + 1).min(64 * 1024 * 1024);
    let end = begin + len - 1;
    f.seek(SeekFrom::Start(begin)).map_err(|e| e.to_string())?;
    let mut bytes = vec![0u8; len as usize];
    f.read_exact(&mut bytes).map_err(|e| e.to_string())?;
    Ok((begin, end, total, bytes))
}

#[cfg(test)]
mod staged_tests {
    use super::{staged_name, staged_places};

    #[test]
    fn ranges_are_parsed_and_clamped() {
        use super::parse_range;
        assert_eq!(parse_range("bytes=0-99", 1000), Some((0, 99)));
        assert_eq!(parse_range("bytes=900-", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=900-5000", 1000), Some((900, 999)));
        assert_eq!(parse_range("bytes=1000-1001", 1000), None);
        assert_eq!(parse_range("bytes=0-1,5-6", 1000), None);
        assert_eq!(parse_range("items=0-1", 1000), None);
        assert_eq!(parse_range("bytes=0-0", 0), None);
    }

    #[test]
    fn a_range_comes_in_the_query() {
        use super::range_from_query;
        assert_eq!(range_from_query("range=10-19").as_deref(), Some("bytes=10-19"));
        assert_eq!(range_from_query("x=1&range=0-0").as_deref(), Some("bytes=0-0"));
        assert_eq!(range_from_query("range=1-2;rm"), None);
        assert_eq!(range_from_query("other=1"), None);
    }

    #[test]
    fn a_range_reads_only_its_bytes() {
        let dir = std::env::temp_dir().join(format!("ocudoc-range-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("read-1.pdf");
        std::fs::write(&f, (0u8..=255).collect::<Vec<_>>()).unwrap();
        let (b, e, total, bytes) = super::read_range(&f, "bytes=10-19").unwrap();
        assert_eq!((b, e, total), (10, 19, 256));
        assert_eq!(bytes, (10u8..20).collect::<Vec<_>>());
        std::fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn a_staged_read_is_looked_for_where_it_may_be() {
        let cache = std::path::Path::new("/data/user/0/app/cache");
        let places = staged_places(cache, "read-7.pdf");
        assert_eq!(places.len(), 3);
        // An open document's copy first, then a save's kept copy, then the cache of before.
        assert_eq!(places[0], std::path::Path::new("/data/user/0/app/no_backup/read-staging/read-7.pdf"));
        assert_eq!(places[1], std::path::Path::new("/data/user/0/app/no_backup/save-journal/read-7.pdf"));
        assert_eq!(places[2], std::path::Path::new("/data/user/0/app/cache/read-staging/read-7.pdf"));
    }

    #[test]
    fn only_a_staged_read_is_served() {
        assert_eq!(staged_name("/read-123456789.pdf"), Some("read-123456789.pdf"));
        assert_eq!(staged_name("/read--42.pdf"), Some("read--42.pdf"));
        assert_eq!(staged_name("/../read-1.pdf"), None);
        assert_eq!(staged_name("/read-1.pdf/../x"), None);
        assert_eq!(staged_name("/save-1.pdf"), None);
        assert_eq!(staged_name("/read-a.pdf"), None);
        assert_eq!(staged_name("/read-1.txt"), None);
    }
}
