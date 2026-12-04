//! Field features of the tablet editor on Android: keeping the screen on,
//! the system share sheet, the system camera, a folder of drawings chosen
//! once (a persisted tree URI), managed configurations set by a company,
//! and Android printing.
//!
//! The work is done by `FieldPlugin.kt` in the Android project;
//! `mobile_field_op` forwards one of the listed operations with its
//! arguments as they came from the page. Nothing here talks to a network:
//! every operation stays on the tablet.
//!
//! On other platforms the command answers that it is unsupported.

#[cfg(target_os = "android")]
mod android {
    use tauri::{plugin::PluginHandle, Manager, Runtime};

    pub struct Field<R: Runtime>(pub PluginHandle<R>);

    /// The Kotlin side of this module (gen/android, `FieldPlugin`).
    pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R> {
        tauri::plugin::Builder::new("mobile-field")
            .setup(|app, api| {
                let handle = api.register_android_plugin("com.ghosttekz.ocudraw.community", "FieldPlugin")?;
                app.manage(Field(handle));
                Ok(())
            })
            .build()
    }

    pub fn op(app: &tauri::AppHandle, command: &'static str, args: serde_json::Value) -> Result<serde_json::Value, String> {
        let field = app.state::<Field<tauri::Wry>>();
        field.0.run_mobile_plugin::<serde_json::Value>(command, args).map_err(|e| e.to_string())
    }
}

#[cfg(target_os = "android")]
pub use android::plugin;

/// The plugin commands the page may call (FieldPlugin.kt).
#[cfg_attr(not(target_os = "android"), allow(dead_code))]
const FIELD_OPS: [&str; 17] = [
    // Screen and touch
    "keepAwake",
    "haptic",
    // Share sheet
    "shareBegin",
    "shareChunk",
    "shareCommit",
    "shareAbort",
    // Printing (Android print framework)
    "printPdf",
    // Files from the system picker
    "pickFile",
    // The picker's answer kept for the page when the call's answer was lost.
    "lastPickedFiles",
    // Camera
    "cameraCapture",
    "cameraRecover",
    // Set folder (tree URI)
    "folderPick",
    "folderList",
    "folderCreate",
    "folderRelease",
    "folderKnown",
    // Managed configurations
    "restrictions",
];

/// The operations with a content URI argument check it before they leave.
fn uri_ok(args: &serde_json::Value) -> Result<(), String> {
    for key in ["uri", "tree"] {
        if let Some(uri) = args.get(key).and_then(|u| u.as_str()) {
            if !uri.starts_with("content://") {
                return Err(format!("not a content URI: {uri}"));
            }
        }
    }
    Ok(())
}

/// Run one of FIELD_OPS on a blocking thread (the plugin call waits for the
/// Kotlin side, which may wait on the user: a chooser, the camera).
#[tauri::command]
pub async fn mobile_field_op(app: tauri::AppHandle, op: String, args: serde_json::Value) -> Result<serde_json::Value, String> {
    let Some(command) = FIELD_OPS.iter().copied().find(|c| *c == op) else {
        return Err(format!("unknown field operation {op}"));
    };
    uri_ok(&args)?;
    #[cfg(target_os = "android")]
    {
        return tauri::async_runtime::spawn_blocking(move || android::op(&app, command, args))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, command, args);
        Err("this works on a tablet only".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{uri_ok, FIELD_OPS};

    #[test]
    fn only_listed_operations_are_forwarded() {
        assert!(FIELD_OPS.contains(&"keepAwake"));
        assert!(FIELD_OPS.contains(&"shareCommit"));
        assert!(FIELD_OPS.contains(&"cameraCapture"));
        assert!(!FIELD_OPS.contains(&"registerListener"));
        let mut sorted = FIELD_OPS.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        assert_eq!(sorted.len(), FIELD_OPS.len(), "no operation listed twice");
    }

    #[test]
    fn a_uri_argument_must_be_a_content_uri() {
        assert!(uri_ok(&serde_json::json!({ "uri": "content://x/y" })).is_ok());
        assert!(uri_ok(&serde_json::json!({ "tree": "file:///sdcard" })).is_err());
        assert!(uri_ok(&serde_json::json!({ "name": "a.pdf" })).is_ok());
    }
}
