use serde_json::json;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::State;

const MAX_LOG_BYTES: u64 = 512 * 1024;
const ALLOWED_PHASES: &[&str] = &[
    "native-created",
    // Whether GEOS was found in the app's geos/ folder; the installers' start
    // checks refuse a package in which it was not.
    "geometry-engine-loaded",
    "geometry-engine-missing",
    "frontend-boot-start",
    "frontend-rendered",
    "frontend-ready",
    "frontend-error",
    "frontend-rejection",
    "webview-terminated",
    "crash-recovery-offered",
    "crash-recovery-restored",
    // The first page of a document drawn on screen (js/core/first-page-diagnostic.js);
    // the installers' start checks wait for it.
    "document-page-shown",
];

/// How a shown page was drawn: the only details `document-page-shown` keeps.
const PAGE_SHOWN_KINDS: &[&str] = &["raster", "vector"];

pub fn sanitize_phase(phase: &str) -> &str {
    ALLOWED_PHASES
        .iter()
        .copied()
        .find(|allowed| *allowed == phase)
        .unwrap_or("unknown")
}

pub fn redact_detail(detail: &str) -> String {
    detail
        .split_whitespace()
        .take(40)
        .map(|part| {
            let lower = part.to_ascii_lowercase();
            if lower.contains("http://") || lower.contains("https://") {
                "[url]"
            } else if part.contains(":\\")
                || part.contains(":/")
                || part.starts_with("/Users/")
                || part.starts_with("/home/")
            {
                "[path]"
            } else if lower.contains(".pdf") {
                "[document]"
            } else {
                part
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub struct StartupDiagnostics {
    path: PathBuf,
    session: String,
}

impl StartupDiagnostics {
    pub fn new(path: PathBuf) -> Self {
        if fs::metadata(&path).map(|meta| meta.len()).unwrap_or(0) > MAX_LOG_BYTES {
            let previous = path.with_extension("previous.jsonl");
            let _ = fs::remove_file(&previous);
            let _ = fs::rename(&path, previous);
        }
        let started = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        Self {
            path,
            session: format!("{}-{started}", std::process::id()),
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn record(&self, phase: &str, detail: Option<&str>) {
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let timestamp_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let phase = sanitize_phase(phase);
        let detail = match phase {
            "frontend-error" | "frontend-rejection" => detail.map(redact_detail),
            // Why the web process ended: one of a fixed set of words.
            "webview-terminated" => Some(
                detail
                    .filter(|reason| crate::webview_recovery::TERMINATION_REASONS.contains(reason))
                    .unwrap_or("unknown")
                    .to_string(),
            ),
            "document-page-shown" => Some(
                detail
                    .filter(|kind| PAGE_SHOWN_KINDS.contains(kind))
                    .unwrap_or("unknown")
                    .to_string(),
            ),
            _ => None,
        };
        let entry = json!({
            "timestampMs": timestamp_ms,
            "session": self.session,
            "phase": phase,
            "detail": detail,
        });
        if let Ok(mut file) = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&self.path)
        {
            let _ = writeln!(file, "{entry}");
        }
    }
}

#[tauri::command]
pub fn startup_diagnostic(
    diagnostics: State<'_, StartupDiagnostics>,
    phase: String,
    detail: Option<String>,
) {
    diagnostics.record(&phase, detail.as_deref());
}

#[tauri::command]
pub fn startup_diagnostics_path(diagnostics: State<'_, StartupDiagnostics>) -> String {
    diagnostics.path().to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(path: &Path) -> Vec<serde_json::Value> {
        fs::read_to_string(path)
            .unwrap_or_default()
            .lines()
            .map(|line| serde_json::from_str(line).unwrap())
            .collect()
    }

    /// The page-shown line carries only how the page was drawn: never a
    /// name or a path, whatever the caller passes.
    #[test]
    fn a_shown_page_is_recorded_with_its_kind_only() {
        let dir = std::env::temp_dir().join(format!("startup-diagnostics-test-{}", std::process::id()));
        let path = dir.join("startup-diagnostics.jsonl");
        let _ = fs::remove_dir_all(&dir);
        let diagnostics = StartupDiagnostics::new(path.clone());
        diagnostics.record("document-page-shown", Some("raster"));
        diagnostics.record("document-page-shown", Some("vector"));
        let file_path = dir.join("plan.pdf").to_string_lossy().into_owned();
        diagnostics.record("document-page-shown", Some(&file_path));
        diagnostics.record("document-page-shown", None);
        let written = lines(&path);
        let got: Vec<(&str, &str)> = written
            .iter()
            .map(|line| (line["phase"].as_str().unwrap(), line["detail"].as_str().unwrap()))
            .collect();
        assert_eq!(
            got,
            [
                ("document-page-shown", "raster"),
                ("document-page-shown", "vector"),
                ("document-page-shown", "unknown"),
                ("document-page-shown", "unknown"),
            ]
        );
        assert!(!fs::read_to_string(&path).unwrap().contains("plan"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unknown_phase_is_recorded_as_unknown() {
        assert_eq!(sanitize_phase("document-page-shown"), "document-page-shown");
        assert_eq!(sanitize_phase("anything-else"), "unknown");
    }
}
