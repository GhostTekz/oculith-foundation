//! AI connections: read and write the MCP settings of known AI clients
//! (Claude Desktop, Claude Code, VS Code, Cursor, Codex, OpenCode) so the
//! user can link them to the app's AI link from the AI connections panel
//! (js/mcp/ai-connections.js plans every change; this module only reads and
//! writes).
//!
//! Scope is deliberately narrow:
//! - Only the fixed per-client settings files are read or written. The
//!   WebView names a client id, never a path.
//! - A write must name the exact text it was planned on (`expected`); a file
//!   that changed since the panel read it is refused.
//! - The new text must parse (JSON with comments, or TOML) before it is
//!   written; a file that does not parse is never touched.
//! - A write may change only this app's own server entry (which must start the
//!   bundled bridge and nothing else) and local model providers
//!   (`review_change`), and the user allows it in a native box: these files
//!   name programs that the client starts.
//! - The first write keeps a one-time `<file>.bak` beside the file, then the
//!   file is replaced atomically.
//!
//! `ai_link_test` asks the app's own AI link for `tools/list` on loopback,
//! with the link's token from its token file (`mcp_server::token_file`);
//! the editor contacts nothing else.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

/// Largest settings file the panel reads (Claude Code's file grows with history).
const MAX_CONFIG_BYTES: u64 = 16 * 1024 * 1024;
/// Largest AI link answer read by Test connection.
const MAX_ANSWER_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Os {
    Linux,
    Windows,
    Mac,
}

impl Os {
    fn current() -> Os {
        if cfg!(target_os = "windows") {
            Os::Windows
        } else if cfg!(target_os = "macos") {
            Os::Mac
        } else {
            Os::Linux
        }
    }
    fn sep(self) -> char {
        if self == Os::Windows { '\\' } else { '/' }
    }
}

/// The parts of the environment that decide where clients keep settings.
#[derive(Clone, Debug, Default)]
pub struct HostEnv {
    pub home: String,
    pub appdata: Option<String>,
    pub xdg_config_home: Option<String>,
    pub codex_home: Option<String>,
    pub claude_config_dir: Option<String>,
}

impl HostEnv {
    fn from_process(os: Os) -> Option<HostEnv> {
        let var = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
        let home = if os == Os::Windows { var("USERPROFILE").or_else(|| var("HOME")) } else { var("HOME") }
            .or_else(|| dirs::home_dir().map(|p| p.to_string_lossy().into_owned()))?;
        Some(HostEnv {
            home,
            appdata: var("APPDATA"),
            xdg_config_home: var("XDG_CONFIG_HOME"),
            codex_home: var("CODEX_HOME"),
            claude_config_dir: var("CLAUDE_CONFIG_DIR"),
        })
    }
}

/// Join path parts with the separator of `os` (so Windows paths can be
/// tested on any machine).
pub fn join(os: Os, base: &str, parts: &[&str]) -> String {
    let sep = os.sep();
    let trim: &[char] = if os == Os::Windows { &['\\', '/'] } else { &['/'] };
    let mut out = base.trim_end_matches(trim).to_string();
    if out.is_empty() && os != Os::Windows {
        out.push('/');
    }
    for part in parts {
        if !out.ends_with(sep) {
            out.push(sep);
        }
        out.push_str(part);
    }
    out
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Client {
    ClaudeDesktop,
    ClaudeCode,
    VsCode,
    Cursor,
    Codex,
    OpenCode,
}

pub const CLIENTS: [Client; 6] =
    [Client::ClaudeDesktop, Client::ClaudeCode, Client::VsCode, Client::Cursor, Client::Codex, Client::OpenCode];

impl Client {
    pub fn id(self) -> &'static str {
        match self {
            Client::ClaudeDesktop => "claude-desktop",
            Client::ClaudeCode => "claude-code",
            Client::VsCode => "vscode",
            Client::Cursor => "cursor",
            Client::Codex => "codex",
            Client::OpenCode => "opencode",
        }
    }
    fn label(self) -> &'static str {
        match self {
            Client::ClaudeDesktop => "Claude Desktop",
            Client::ClaudeCode => "Claude Code",
            Client::VsCode => "VS Code",
            Client::Cursor => "Cursor",
            Client::Codex => "Codex",
            Client::OpenCode => "OpenCode",
        }
    }
    pub fn from_id(id: &str) -> Option<Client> {
        CLIENTS.into_iter().find(|c| c.id() == id)
    }
    /// "json" (comments tolerated) or "toml".
    pub fn format(self) -> &'static str {
        if self == Client::Codex { "toml" } else { "json" }
    }
    fn cli(self) -> Option<&'static str> {
        match self {
            Client::ClaudeDesktop => None,
            Client::ClaudeCode => Some("claude"),
            Client::VsCode => Some("code"),
            Client::Cursor => Some("cursor"),
            Client::Codex => Some("codex"),
            Client::OpenCode => Some("opencode"),
        }
    }
}

/// Linux user configuration directory (XDG_CONFIG_HOME or ~/.config).
fn xdg_config(os: Os, env: &HostEnv) -> String {
    env.xdg_config_home.clone().unwrap_or_else(|| join(os, &env.home, &[".config"]))
}

/// The roaming application-data directory Electron apps use
/// (Claude Desktop, VS Code).
fn app_data(os: Os, env: &HostEnv) -> String {
    match os {
        Os::Windows => env.appdata.clone().unwrap_or_else(|| join(os, &env.home, &["AppData", "Roaming"])),
        Os::Mac => join(os, &env.home, &["Library", "Application Support"]),
        Os::Linux => xdg_config(os, env),
    }
}

/// Candidate settings files of a client, preferred first. The first one that
/// exists is used; with none, the first is created.
pub fn config_candidates(client: Client, os: Os, env: &HostEnv) -> Vec<String> {
    match client {
        Client::ClaudeDesktop => vec![join(os, &app_data(os, env), &["Claude", "claude_desktop_config.json"])],
        Client::ClaudeCode => vec![match &env.claude_config_dir {
            Some(dir) => join(os, dir, &[".claude.json"]),
            None => join(os, &env.home, &[".claude.json"]),
        }],
        Client::VsCode => vec![join(os, &app_data(os, env), &["Code", "User", "mcp.json"])],
        Client::Cursor => vec![join(os, &env.home, &[".cursor", "mcp.json"])],
        Client::Codex => vec![match &env.codex_home {
            Some(dir) => join(os, dir, &["config.toml"]),
            None => join(os, &env.home, &[".codex", "config.toml"]),
        }],
        // OpenCode reads ~/.config/opencode on every platform (XDG base dir).
        Client::OpenCode => {
            let dir = env.xdg_config_home.clone().unwrap_or_else(|| join(os, &env.home, &[".config"]));
            vec![join(os, &dir, &["opencode", "opencode.json"]), join(os, &dir, &["opencode", "opencode.jsonc"])]
        }
    }
}

/// The directory whose presence says the client has been installed and run
/// (besides its command on PATH).
fn install_marker(client: Client, os: Os, env: &HostEnv) -> String {
    match client {
        Client::ClaudeDesktop => join(os, &app_data(os, env), &["Claude"]),
        Client::ClaudeCode => join(os, &env.home, &[".claude"]),
        Client::VsCode => join(os, &app_data(os, env), &["Code", "User"]),
        Client::Cursor => join(os, &env.home, &[".cursor"]),
        Client::Codex => env.codex_home.clone().unwrap_or_else(|| join(os, &env.home, &[".codex"])),
        Client::OpenCode => join(os, &xdg_config(os, env), &["opencode"]),
    }
}

pub fn resolve_config_path(client: Client, os: Os, env: &HostEnv) -> String {
    let candidates = config_candidates(client, os, env);
    candidates.iter().find(|p| Path::new(p).is_file()).cloned().unwrap_or_else(|| candidates[0].clone())
}

/// Find a program on PATH (with PATHEXT on Windows).
pub fn find_on_path(name: &str, path_var: &str, os: Os, pathext: &str) -> Option<String> {
    find_on_path_with(name, path_var, os, pathext, |candidate| {
        let p = Path::new(candidate);
        p.is_file() && is_executable(p)
    })
}

/// `find_on_path` with the file test given (so Windows lookups are testable anywhere).
pub fn find_on_path_with(name: &str, path_var: &str, os: Os, pathext: &str, runnable: impl Fn(&str) -> bool) -> Option<String> {
    let list_sep = if os == Os::Windows { ';' } else { ':' };
    let exts: Vec<String> = if os == Os::Windows {
        let mut e: Vec<String> = pathext.split(';').filter(|x| !x.is_empty()).map(|x| x.to_ascii_lowercase()).collect();
        if e.is_empty() {
            e = vec![".exe".into(), ".cmd".into(), ".bat".into()];
        }
        e
    } else {
        vec![String::new()]
    };
    for dir in path_var.split(list_sep).filter(|d| !d.trim().is_empty()) {
        let dir = dir.trim().trim_matches('"');
        for ext in &exts {
            let candidate = join(os, dir, &[&format!("{name}{ext}")]);
            if runnable(&candidate) {
                return Some(candidate);
            }
        }
    }
    None
}

#[cfg(unix)]
fn is_executable(p: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(p).map(|m| m.permissions().mode() & 0o111 != 0).unwrap_or(false)
}
#[cfg(not(unix))]
fn is_executable(_p: &Path) -> bool {
    true
}

fn which(name: &str) -> Option<String> {
    let os = Os::current();
    let path = std::env::var("PATH").unwrap_or_default();
    let pathext = std::env::var("PATHEXT").unwrap_or_default();
    if let Some(found) = find_on_path(name, &path, os, &pathext) {
        return Some(found);
    }
    // GUI apps on macOS and Linux often start with a short PATH.
    let home = HostEnv::from_process(os).map(|e| e.home).unwrap_or_default();
    let extra: Vec<String> = match os {
        Os::Windows => vec![],
        _ => vec![
            "/opt/homebrew/bin".into(),
            "/usr/local/bin".into(),
            join(os, &home, &[".local", "bin"]),
            join(os, &home, &[".npm-global", "bin"]),
            join(os, &home, &[".opencode", "bin"]),
        ],
    };
    find_on_path(name, &extra.join(":"), os, "")
}

/// JSON with `//` and `/* */` comments and trailing commas, reduced to plain
/// JSON (for validation only; files are edited as text).
pub fn strip_jsonc(text: &str) -> String {
    let b = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    let mut pending_comma: Option<usize> = None; // index in `out` of a comma that may trail
    while i < b.len() {
        let c = b[i];
        if c == b'"' {
            let start = i;
            i += 1;
            while i < b.len() && b[i] != b'"' {
                if b[i] == b'\\' {
                    i += 1;
                }
                i += 1;
            }
            i = (i + 1).min(b.len());
            out.push_str(&text[start..i]);
            pending_comma = None;
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'/' {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'*' {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(b.len());
            out.push(' ');
            continue;
        }
        if c == b',' {
            pending_comma = Some(out.len());
            out.push(',');
            i += 1;
            continue;
        }
        if c == b'}' || c == b']' {
            if let Some(at) = pending_comma.take() {
                out.replace_range(at..at + 1, " ");
            }
        } else if !c.is_ascii_whitespace() {
            pending_comma = None;
        }
        // Copy the whole UTF-8 character.
        let len = utf8_len(c);
        out.push_str(&text[i..(i + len).min(b.len())]);
        i += len;
    }
    out
}

fn utf8_len(first: u8) -> usize {
    match first {
        0x00..=0x7f => 1,
        0xc0..=0xdf => 2,
        0xe0..=0xef => 3,
        _ => 4,
    }
}

/// `None` when `text` is a valid settings file of this format: an object at
/// the top (or empty).
pub fn parse_error(format: &str, text: &str) -> Option<String> {
    if text.trim().is_empty() {
        return None;
    }
    if format == "toml" {
        return text.parse::<toml::Table>().err().map(|e| e.to_string().trim().to_string());
    }
    match serde_json::from_str::<Value>(&strip_jsonc(text.trim_start_matches('\u{feff}'))) {
        Ok(Value::Object(_)) => None,
        Ok(_) => Some("The file does not hold a JSON object.".into()),
        Err(e) => Some(e.to_string()),
    }
}

fn read_config(path: &str) -> Value {
    let p = Path::new(path);
    match std::fs::metadata(p) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => json!({ "exists": false, "text": null, "error": null }),
        Err(e) => json!({ "exists": true, "text": null, "error": e.to_string() }),
        Ok(m) if !m.is_file() => json!({ "exists": true, "text": null, "error": "Not a regular file." }),
        Ok(m) if m.len() > MAX_CONFIG_BYTES => json!({ "exists": true, "text": null, "error": "The file is too large to edit here." }),
        Ok(m) => match std::fs::read(p) {
            Err(e) => json!({ "exists": true, "text": null, "error": e.to_string() }),
            Ok(bytes) => match String::from_utf8(bytes) {
                Err(_) => json!({ "exists": true, "text": null, "error": "The file is not UTF-8 text." }),
                Ok(text) => json!({ "exists": true, "text": text, "error": null, "readOnly": m.permissions().readonly() }),
            },
        },
    }
}

/// Scan one client: where its settings live, whether it looks installed, and
/// the current text (with a parse error when it does not parse).
pub fn scan_client(client: Client, os: Os, env: &HostEnv, cli: Option<String>) -> Value {
    let path = resolve_config_path(client, os, env);
    let mut file = read_config(&path);
    if let Some(text) = file.get("text").and_then(|t| t.as_str()) {
        file["parseError"] = json!(parse_error(client.format(), text));
    }
    let marker = Path::new(&install_marker(client, os, env)).is_dir();
    let installed = cli.is_some() || marker || file["exists"].as_bool().unwrap_or(false);
    json!({
        "id": client.id(),
        "format": client.format(),
        "path": path,
        "installed": installed,
        "cli": cli,
        "file": file,
    })
}

/// Validate, back up once, and write the new settings text of one client.
/// `expected` is the text the change was planned on (`None`: no file yet).
pub fn write_client(client: Client, os: Os, env: &HostEnv, text: &str, expected: Option<&str>) -> Result<Value, String> {
    write_client_keeping(client, os, env, text, expected, false, std::time::SystemTime::now())
}

/// `write_client`; with `keep_copy` the text being replaced is also kept as
/// `<file>.<seconds since 1970>.bak`, whether or not the one-time `.bak`
/// exists (a Repair that replaces an entry the user may have edited).
pub fn write_client_keeping(
    client: Client,
    os: Os,
    env: &HostEnv,
    text: &str,
    expected: Option<&str>,
    keep_copy: bool,
    now: std::time::SystemTime,
) -> Result<Value, String> {
    if let Some(err) = parse_error(client.format(), text) {
        return Err(format!("The planned change does not parse, nothing was written: {err}"));
    }
    // An empty TOML file is valid (Disconnect of the only table); an empty
    // JSON file is not a settings object.
    if text.trim().is_empty() && client.format() == "json" {
        return Err("Refusing to write an empty settings file.".into());
    }
    let path = resolve_config_path(client, os, env);
    let p = PathBuf::from(&path);
    let current = match std::fs::read(&p) {
        Ok(bytes) => Some(String::from_utf8(bytes).map_err(|_| "The file is not UTF-8 text.".to_string())?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(format!("{path}: {e}")),
    };
    if current.as_deref() != expected {
        return Err("The file changed since it was read. Review the change again.".into());
    }
    if let Some(cur) = &current {
        if let Some(err) = parse_error(client.format(), cur) {
            return Err(format!("The file does not parse and was not changed: {err}"));
        }
    }
    let mut backup = None;
    if current.is_some() {
        let bak = PathBuf::from(format!("{path}.bak"));
        if !bak.exists() {
            std::fs::copy(&p, &bak).map_err(|e| format!("Could not keep a backup at {}: {e}", bak.display()))?;
            backup = Some(bak.to_string_lossy().into_owned());
        }
        if keep_copy {
            let seconds = now.duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
            let mut copy = PathBuf::from(format!("{path}.{seconds}.bak"));
            let mut n = 1;
            while copy.exists() {
                copy = PathBuf::from(format!("{path}.{seconds}-{n}.bak"));
                n += 1;
            }
            std::fs::copy(&p, &copy).map_err(|e| format!("Could not keep a backup at {}: {e}", copy.display()))?;
            backup = Some(copy.to_string_lossy().into_owned());
        }
    } else if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
    }
    crate::atomic_file::write(&p, text.as_bytes()).map_err(|e| format!("{path}: {e}"))?;
    Ok(json!({ "path": path, "backup": backup }))
}

/// The name every client lists the app under (js/mcp/ai-connections.js).
const SERVER_NAME: &str = "oculith-draw";
/// The only OpenCode provider package a local model may use.
const LOCAL_PROVIDER_PACKAGE: &str = "@opencode/ai/providers/openai-compatible";
const REFUSED: &str = "This change is more than the panel may write. Nothing was changed.";

/// JSON that notes whether an object names the same key twice: readers differ
/// on which one counts, so what was reviewed might not be what is used.
struct Repeats(bool);
impl<'de> serde::Deserialize<'de> for Repeats {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = Repeats;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("JSON") }
            fn visit_bool<E>(self, _: bool) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_i64<E>(self, _: i64) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_u64<E>(self, _: u64) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_f64<E>(self, _: f64) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_str<E>(self, _: &str) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_unit<E>(self) -> Result<Repeats, E> { Ok(Repeats(false)) }
            fn visit_seq<A: serde::de::SeqAccess<'de>>(self, mut seq: A) -> Result<Repeats, A::Error> {
                let mut found = false;
                while let Some(Repeats(inner)) = seq.next_element()? { found |= inner; }
                Ok(Repeats(found))
            }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut map: A) -> Result<Repeats, A::Error> {
                let mut keys = std::collections::HashSet::new();
                let mut found = false;
                while let Some((key, Repeats(inner))) = map.next_entry::<String, Repeats>()? {
                    found |= inner | !keys.insert(key);
                }
                Ok(Repeats(found))
            }
        }
        deserializer.deserialize_any(V)
    }
}

/// The settings as plain data, and whether a key repeats.
fn parsed(format: &str, text: &str) -> Result<(Value, bool), String> {
    if text.trim().is_empty() {
        return Ok((json!({}), false));
    }
    if format == "toml" {
        let table = text.parse::<toml::Table>().map_err(|e| e.to_string())?;
        return Ok((serde_json::to_value(table).map_err(|e| e.to_string())?, false));
    }
    let plain = strip_jsonc(text.trim_start_matches('\u{feff}'));
    let value = serde_json::from_str(&plain).map_err(|e| e.to_string())?;
    let Repeats(repeats) = serde_json::from_str(&plain).map_err(|e| e.to_string())?;
    Ok((value, repeats))
}

/// Take `path` out of `root`, and the objects left empty on the way.
fn take(root: &mut Value, path: &[&str]) -> Option<Value> {
    let map = root.as_object_mut()?;
    let [first, rest @ ..] = path else { return None };
    if rest.is_empty() {
        return map.remove(*first);
    }
    let taken = take(map.get_mut(*first)?, rest);
    if map.get(*first).and_then(Value::as_object).is_some_and(|inner| inner.is_empty()) {
        map.remove(*first);
    }
    taken
}

fn only_keys(value: &Value, allowed: &[&str]) -> bool {
    value.as_object().is_some_and(|map| map.keys().all(|key| allowed.contains(&key.as_str())))
}

fn shown(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).take(300).collect()
}

/// This app's entry as the panel writes it: Node.js with the bundled bridge,
/// and the port. Any other program, argument or variable is refused.
fn is_bridge_entry(client: Client, entry: &Value, node: &str, script: &str) -> bool {
    let env_key = if client == Client::OpenCode { "environment" } else { "env" };
    let env = &entry[env_key];
    let port_ok = only_keys(env, &["OPS_MCP_PORT"])
        && env["OPS_MCP_PORT"].as_str().and_then(|p| p.parse::<u16>().ok()).is_some_and(|p| p > 0);
    let starts = match client {
        Client::OpenCode => only_keys(entry, &["type", "command", "environment"])
            && entry["type"] == "local" && entry["command"] == json!([node, script]),
        Client::ClaudeCode | Client::VsCode => only_keys(entry, &["type", "command", "args", "env"])
            && entry["type"] == "stdio" && entry["command"] == node && entry["args"] == json!([script]),
        _ => only_keys(entry, &["command", "args", "env"])
            && entry["command"] == node && entry["args"] == json!([script]),
    };
    port_ok && starts
}

/// The address of a local model provider that holds only an address, a name,
/// the name of a key variable and models; `None` for anything else.
fn provider_address(client: Client, entry: &Value) -> Option<String> {
    let env_name = |v: &Value| v.as_str().is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'));
    let address = if client == Client::Codex {
        if !only_keys(entry, &["name", "base_url", "wire_api", "env_key"]) || !entry["name"].is_string() || entry["wire_api"] != "responses"
            || entry.get("env_key").is_some_and(|v| !env_name(v)) {
            return None;
        }
        &entry["base_url"]
    } else {
        let models_ok = entry["models"].as_object().is_some_and(|models| models.values().all(|m| {
            only_keys(m, &["modelID", "name", "capabilities"]) && m["modelID"].is_string() && m["name"].is_string()
                && m["capabilities"] == json!({ "tools": true })
        }));
        if !only_keys(entry, &["name", "package", "env", "settings", "models"]) || !entry["name"].is_string()
            || entry["package"] != LOCAL_PROVIDER_PACKAGE || !only_keys(&entry["settings"], &["baseURL"]) || !models_ok
            || entry.get("env").is_some_and(|v| !v.as_array().is_some_and(|names| names.iter().all(env_name))) {
            return None;
        }
        &entry["settings"]["baseURL"]
    };
    let url = url::Url::parse(address.as_str()?).ok()?;
    (url.scheme() == "http" && url.host_str().is_some()).then(|| shown(url.as_str()))
}

/// What a planned change does, one line each, for the native question.
/// Refuses anything but this app's own entry and local model providers:
/// every other setting must stay as it was.
pub fn review_change(client: Client, before: &str, after: &str, node: Option<&str>, script: Option<&str>) -> Result<Vec<String>, String> {
    let (mut old, repeated) = parsed(client.format(), before)?;
    let (mut new, repeats) = parsed(client.format(), after)?;
    if repeats && !repeated {
        return Err(REFUSED.into());
    }
    let mut lines = Vec::new();
    let places: &[&[&str]] = match client {
        Client::VsCode => &[&["servers", SERVER_NAME]],
        Client::Codex => &[&["mcp_servers", SERVER_NAME]],
        // The second is where an older OpenCode kept it; it may only go.
        Client::OpenCode => &[&["mcp", "servers", SERVER_NAME], &["mcp", SERVER_NAME]],
        _ => &[&["mcpServers", SERVER_NAME]],
    };
    for (index, place) in places.iter().enumerate() {
        let (was, is) = (take(&mut old, place), take(&mut new, place));
        if was == is { continue; }
        match is {
            None => lines.push("Remove the link to this app.".to_string()),
            Some(entry) => {
                let (Some(node), Some(script)) = (node, script) else { return Err(REFUSED.into()) };
                if index > 0 || !is_bridge_entry(client, &entry, node, script) { return Err(REFUSED.into()); }
                lines.push(format!("Link it to this app. It will start:\n{} {}", shown(node), shown(script)));
            }
        }
    }
    let (table, prefix, root_keys): (&str, &str, &[&str]) = match client {
        Client::OpenCode => ("providers", "local-", &["model"]),
        Client::Codex => ("model_providers", "local_", &["model_provider", "model"]),
        _ => ("", "", &[]),
    };
    if !table.is_empty() {
        let ids: Vec<String> = new.get(table).and_then(Value::as_object)
            .map(|map| map.keys().filter(|id| id.starts_with(prefix)).cloned().collect()).unwrap_or_default();
        for id in ids {
            let path = [table, id.as_str()];
            let (was, is) = (take(&mut old, &path), take(&mut new, &path));
            if was == is { continue; }
            let address = is.as_ref().and_then(|entry| provider_address(client, entry)).ok_or(REFUSED)?;
            lines.push(format!("Add the local model server {address}"));
        }
        for key in root_keys {
            let (was, is) = (take(&mut old, &[*key]), take(&mut new, &[*key]));
            if was == is { continue; }
            let value = is.as_ref().and_then(Value::as_str).ok_or(REFUSED)?;
            lines.push(format!("Set {key} to {}", shown(value)));
        }
    }
    if old != new || lines.is_empty() {
        return Err(REFUSED.into());
    }
    Ok(lines)
}

fn host_env() -> Result<(Os, HostEnv), String> {
    let os = Os::current();
    HostEnv::from_process(os).map(|e| (os, e)).ok_or_else(|| "No home directory.".to_string())
}

fn bridge_script(app: &AppHandle) -> Option<String> {
    let mut candidates = Vec::new();
    if let Ok(dir) = app.path().resource_dir() {
        candidates.push(dir.join("mcp-stdio").join("server.mjs"));
    }
    if cfg!(debug_assertions) {
        candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mcp-stdio/server.mjs"));
    }
    candidates
        .into_iter()
        .find(|p| p.is_file())
        .map(|p| dunce::canonicalize(&p).unwrap_or(p).to_string_lossy().into_owned())
}

/// Every known client with its settings file, plus what a stdio link needs
/// (the bundled bridge and Node.js).
#[tauri::command]
pub async fn ai_connections_scan(app: AppHandle) -> Result<Value, String> {
    let (os, env) = host_env()?;
    let bridge = bridge_script(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let clients: Vec<Value> = CLIENTS.iter().map(|c| scan_client(*c, os, &env, c.cli().and_then(which))).collect();
        json!({
            "os": match os { Os::Windows => "windows", Os::Mac => "macos", Os::Linux => "linux" },
            "clients": clients,
            "bridge": { "script": bridge, "node": which("node") },
        })
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn ai_connection_write(app: AppHandle, window: tauri::WebviewWindow, client: String, text: String, expected: Option<String>, keep_copy: Option<bool>) -> Result<Value, String> {
    let client = Client::from_id(&client).ok_or_else(|| format!("Unknown client {client}"))?;
    let (os, env) = host_env()?;
    // `expected` is what the change is reviewed against, and the write below
    // refuses a file that holds anything else.
    let lines = review_change(client, expected.as_deref().unwrap_or(""), &text, which("node").as_deref(), bridge_script(&app).as_deref())?;
    let message = format!("Change the settings of {}?\n\n{}\n\nFile: {}",
        client.label(), lines.join("\n"), shown(&resolve_config_path(client, os, &env)));
    if !crate::fs_authority::confirm(&window, "Change another app's settings", message).await {
        return Err("Nothing was changed.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        write_client_keeping(client, os, &env, &text, expected.as_deref(), keep_copy == Some(true), std::time::SystemTime::now())
    })
        .await
        .map_err(|e| e.to_string())?
}

fn short_error(e: &reqwest::Error) -> String {
    if e.is_timeout() {
        "no answer (timed out)".into()
    } else if e.is_connect() {
        "nothing listening".into()
    } else {
        e.to_string()
    }
}

/// Ask the app's own AI link on loopback for `tools/list`.
#[tauri::command]
pub async fn ai_link_test(port: u16) -> Value {
    let url = format!("http://127.0.0.1:{port}/mcp");
    let client = match reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(e) => return json!({ "ok": false, "error": e.to_string() }),
    };
    let body = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    // The link answers only to its token: read it where the link wrote it
    // for this user, as the bundled bridge does.
    let token = crate::mcp_server::token_file(port)
        .and_then(|file| std::fs::read_to_string(file).ok())
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && t.bytes().all(|c| c.is_ascii_hexdigit()));
    let mut request = client.post(&url).header("content-type", "application/json").header("accept", "application/json, text/event-stream");
    if let Some(token) = token {
        request = request.header("authorization", format!("Bearer {token}"));
    }
    let resp = match request.body(body.to_string()).send().await {
        Ok(r) => r,
        Err(e) => return json!({ "ok": false, "url": url, "error": short_error(&e) }),
    };
    let status = resp.status().as_u16();
    let bytes = match resp.bytes().await {
        Ok(b) if b.len() <= MAX_ANSWER_BYTES => b,
        Ok(_) => return json!({ "ok": false, "url": url, "error": "The answer is too large." }),
        Err(e) => return json!({ "ok": false, "url": url, "error": short_error(&e) }),
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(v) => match v.pointer("/result/tools").and_then(|t| t.as_array()) {
            Some(tools) => json!({ "ok": true, "url": url, "tools": tools.len() }),
            None => json!({ "ok": false, "url": url, "error": v.pointer("/error/message").and_then(|m| m.as_str()).unwrap_or("No tool list in the answer.") }),
        },
        Err(_) => json!({ "ok": false, "url": url, "error": format!("HTTP {status}, not a JSON-RPC answer") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static N: AtomicU64 = AtomicU64::new(0);
    struct Scratch(PathBuf);
    impl Scratch {
        fn new() -> Self {
            let p = std::env::temp_dir().join(format!("ai-conn-test-{}-{}", std::process::id(), N.fetch_add(1, Ordering::Relaxed)));
            std::fs::create_dir_all(&p).unwrap();
            Scratch(p)
        }
        fn env(&self) -> HostEnv {
            HostEnv { home: self.0.to_string_lossy().into_owned(), ..Default::default() }
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn win_env() -> HostEnv {
        HostEnv { home: r"C:\Users\Sam".into(), appdata: Some(r"C:\Users\Sam\AppData\Roaming".into()), ..Default::default() }
    }

    #[test]
    fn paths_per_platform() {
        let w = win_env();
        assert_eq!(config_candidates(Client::ClaudeDesktop, Os::Windows, &w)[0], r"C:\Users\Sam\AppData\Roaming\Claude\claude_desktop_config.json");
        assert_eq!(config_candidates(Client::VsCode, Os::Windows, &w)[0], r"C:\Users\Sam\AppData\Roaming\Code\User\mcp.json");
        assert_eq!(config_candidates(Client::ClaudeCode, Os::Windows, &w)[0], r"C:\Users\Sam\.claude.json");
        assert_eq!(config_candidates(Client::Cursor, Os::Windows, &w)[0], r"C:\Users\Sam\.cursor\mcp.json");
        assert_eq!(config_candidates(Client::Codex, Os::Windows, &w)[0], r"C:\Users\Sam\.codex\config.toml");
        assert_eq!(config_candidates(Client::OpenCode, Os::Windows, &w)[0], r"C:\Users\Sam\.config\opencode\opencode.json");
        // A trailing separator on APPDATA does not double up.
        let w2 = HostEnv { appdata: Some(r"C:\Users\Sam\AppData\Roaming\".into()), ..win_env() };
        assert_eq!(config_candidates(Client::ClaudeDesktop, Os::Windows, &w2)[0], r"C:\Users\Sam\AppData\Roaming\Claude\claude_desktop_config.json");
        // Without APPDATA, the roaming folder under the profile.
        let w3 = HostEnv { appdata: None, ..win_env() };
        assert_eq!(config_candidates(Client::VsCode, Os::Windows, &w3)[0], r"C:\Users\Sam\AppData\Roaming\Code\User\mcp.json");

        let l = HostEnv { home: "/home/sam".into(), ..Default::default() };
        assert_eq!(config_candidates(Client::ClaudeDesktop, Os::Linux, &l)[0], "/home/sam/.config/Claude/claude_desktop_config.json");
        assert_eq!(config_candidates(Client::VsCode, Os::Linux, &l)[0], "/home/sam/.config/Code/User/mcp.json");
        assert_eq!(config_candidates(Client::OpenCode, Os::Linux, &l), vec!["/home/sam/.config/opencode/opencode.json", "/home/sam/.config/opencode/opencode.jsonc"]);
        let lx = HostEnv { xdg_config_home: Some("/cfg".into()), codex_home: Some("/codexhome".into()), claude_config_dir: Some("/cc".into()), ..l.clone() };
        assert_eq!(config_candidates(Client::VsCode, Os::Linux, &lx)[0], "/cfg/Code/User/mcp.json");
        assert_eq!(config_candidates(Client::Codex, Os::Linux, &lx)[0], "/codexhome/config.toml");
        assert_eq!(config_candidates(Client::ClaudeCode, Os::Linux, &lx)[0], "/cc/.claude.json");

        let m = HostEnv { home: "/Users/sam".into(), ..Default::default() };
        assert_eq!(config_candidates(Client::ClaudeDesktop, Os::Mac, &m)[0], "/Users/sam/Library/Application Support/Claude/claude_desktop_config.json");
        assert_eq!(config_candidates(Client::VsCode, Os::Mac, &m)[0], "/Users/sam/Library/Application Support/Code/User/mcp.json");
    }

    #[test]
    fn client_ids_round_trip() {
        for c in CLIENTS {
            assert_eq!(Client::from_id(c.id()), Some(c));
        }
        assert_eq!(Client::from_id("../../etc/passwd"), None);
    }

    #[test]
    fn jsonc_is_validated_without_losing_strings() {
        assert_eq!(parse_error("json", "// note\n{ \"servers\": { \"a\": { \"url\": \"http://x//y\" }, }, /* c */ }"), None);
        assert_eq!(parse_error("json", "{\"a\": \"/* not a comment */\", \"b\": [1,2,],}"), None);
        assert_eq!(parse_error("json", "{\"a\": \"é ü 中\"}"), None);
        assert!(parse_error("json", "{\"a\": }").is_some());
        assert!(parse_error("json", "[1,2]").is_some());
        assert_eq!(parse_error("json", "  \n"), None);
        assert_eq!(parse_error("toml", "model = \"x\"\n[mcp_servers.oculith-draw]\nurl = \"http://127.0.0.1:9223/mcp\"\n"), None);
        assert!(parse_error("toml", "[mcp_servers\nurl = 1").is_some());
        assert!(parse_error("toml", "a = 1\na = 2\n").is_some());
    }

    #[test]
    fn write_creates_backs_up_once_and_refuses_changed_or_bad_files() {
        let s = Scratch::new();
        let env = s.env();
        let os = Os::current();
        let path = PathBuf::from(resolve_config_path(Client::Cursor, os, &env));
        // Missing directory: created.
        let first = "{\n  \"mcpServers\": {}\n}\n";
        let r = write_client(Client::Cursor, os, &env, first, None).unwrap();
        assert_eq!(r["backup"], Value::Null);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), first);
        // Second write: one-time backup of the previous text.
        let second = "{\n  \"mcpServers\": {\"x\": {\"url\": \"u\"}}\n}\n";
        let r = write_client(Client::Cursor, os, &env, second, Some(first)).unwrap();
        assert!(r["backup"].as_str().unwrap().ends_with("mcp.json.bak"));
        let third = "{}\n";
        let r = write_client(Client::Cursor, os, &env, third, Some(second)).unwrap();
        assert_eq!(r["backup"], Value::Null);
        assert_eq!(std::fs::read_to_string(format!("{}.bak", path.display())).unwrap(), first);
        // A replaced entry keeps a dated copy each time, though `.bak` exists.
        let at = std::time::UNIX_EPOCH + Duration::from_secs(1_800_000_000);
        let fourth = "{\n  \"mcpServers\": {}\n}\n";
        let r = write_client_keeping(Client::Cursor, os, &env, fourth, Some(third), true, at).unwrap();
        assert!(r["backup"].as_str().unwrap().ends_with("mcp.json.1800000000.bak"), "{r}");
        assert_eq!(std::fs::read_to_string(format!("{}.1800000000.bak", path.display())).unwrap(), third);
        let r = write_client_keeping(Client::Cursor, os, &env, third, Some(fourth), true, at).unwrap();
        assert!(r["backup"].as_str().unwrap().ends_with("mcp.json.1800000000-1.bak"), "{r}");
        assert_eq!(std::fs::read_to_string(format!("{}.bak", path.display())).unwrap(), first, "the first copy is never replaced");
        // Changed on disk since the plan.
        assert!(write_client(Client::Cursor, os, &env, first, Some(second)).unwrap_err().contains("changed"));
        // A plan that does not parse.
        assert!(write_client(Client::Cursor, os, &env, "{oops", Some(third)).unwrap_err().contains("does not parse"));
        // A file that does not parse is not touched.
        std::fs::write(&path, "{ broken").unwrap();
        assert!(write_client(Client::Cursor, os, &env, first, Some("{ broken")).unwrap_err().contains("does not parse"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "{ broken");
        // A TOML file whose only table was removed may become empty.
        let codex = PathBuf::from(resolve_config_path(Client::Codex, os, &env));
        let only = "[mcp_servers.oculith-draw]\nurl = \"http://127.0.0.1:9223/mcp\"\n";
        write_client(Client::Codex, os, &env, only, None).unwrap();
        write_client(Client::Codex, os, &env, "", Some(only)).unwrap();
        assert_eq!(std::fs::read_to_string(&codex).unwrap(), "");
        assert!(write_client(Client::Cursor, os, &env, " ", Some(first)).is_err());
        // No stray temp files: the settings file, its first copy and the two dated copies.
        let names: Vec<String> = std::fs::read_dir(path.parent().unwrap()).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names.len(), 4, "{names:?}");
    }

    const NODE: &str = "/usr/bin/node";
    const BRIDGE: &str = "/app/mcp-stdio/server.mjs";
    fn review(client: Client, before: &str, after: &str) -> Result<Vec<String>, String> {
        review_change(client, before, after, Some(NODE), Some(BRIDGE))
    }
    fn own_entry(client: Client) -> Value {
        let env = json!({ "OPS_MCP_PORT": "9223" });
        match client {
            Client::OpenCode => json!({ "type": "local", "command": [NODE, BRIDGE], "environment": env }),
            Client::ClaudeCode | Client::VsCode => json!({ "type": "stdio", "command": NODE, "args": [BRIDGE], "env": env }),
            _ => json!({ "command": NODE, "args": [BRIDGE], "env": env }),
        }
    }
    fn holding(client: Client, name: &str, entry: &Value) -> String {
        match client {
            Client::Codex => toml::to_string(&json!({ "mcp_servers": { name: entry } })).unwrap(),
            Client::OpenCode => json!({ "mcp": { "servers": { name: entry } } }).to_string(),
            Client::VsCode => json!({ "servers": { name: entry } }).to_string(),
            _ => json!({ "mcpServers": { name: entry } }).to_string(),
        }
    }

    #[test]
    fn this_apps_own_entry_can_be_linked_and_removed_in_every_client() {
        for client in CLIENTS {
            let linked = holding(client, SERVER_NAME, &own_entry(client));
            let lines = review(client, "", &linked).unwrap();
            assert!(lines.len() == 1 && lines[0].contains(NODE) && lines[0].contains(BRIDGE), "{client:?} {lines:?}");
            assert_eq!(review(client, &linked, "").unwrap(), ["Remove the link to this app."], "{client:?}");
            // An entry of an earlier version is replaced.
            let old = holding(client, SERVER_NAME, &json!({ "url": "http://127.0.0.1:9223/mcp" }));
            assert!(review(client, &old, &linked).is_ok(), "{client:?}");
        }
        let legacy = json!({ "mcp": { SERVER_NAME: { "type": "remote" } } }).to_string();
        assert!(review(Client::OpenCode, &legacy, &holding(Client::OpenCode, SERVER_NAME, &own_entry(Client::OpenCode))).is_ok());
    }

    /// The texts the page plans (js/mcp/ai-connections-plans.test.mjs).
    #[test]
    fn every_change_the_panel_plans_is_recognised() {
        let plans: Vec<Value> = serde_json::from_str(include_str!("../../js/mcp/ai-connections-plans.json")).unwrap();
        assert_eq!(plans.len(), CLIENTS.len() * 4);
        for plan in plans {
            let client = Client::from_id(plan["client"].as_str().unwrap()).unwrap();
            let lines = review(client, plan["before"].as_str().unwrap(), plan["after"].as_str().unwrap());
            assert!(lines.as_ref().is_ok_and(|lines| lines.len() == 1), "{plan} {lines:?}");
        }
    }

    #[test]
    fn no_other_program_or_setting_can_be_written() {
        for client in CLIENTS {
            let good = own_entry(client);
            let linked = holding(client, SERVER_NAME, &good);
            // Another server, also with our own command.
            assert!(review(client, "", &holding(client, "other", &good)).is_err(), "{client:?}");
            // Our entry with another program, script, variable, port or field.
            let env = if client == Client::OpenCode { "environment" } else { "env" };
            let mut bad = Vec::new();
            for (key, value) in [("command", json!("/bin/sh")), ("args", json!([BRIDGE, "--extra"])), ("cwd", json!("/tmp")),
                (env, json!({ "OPS_MCP_PORT": "9223", "NODE_OPTIONS": "--x" })), (env, json!({ "OPS_MCP_PORT": "no" })), (env, json!({}))] {
                let mut entry = good.clone();
                entry[key] = value;
                bad.push(entry);
            }
            for entry in bad {
                assert!(review(client, "", &holding(client, SERVER_NAME, &entry)).is_err(), "{client:?} {entry}");
            }
            // No Node.js or bridge on this computer: nothing to link.
            assert!(review_change(client, "", &linked, None, None).is_err());
            // Someone else's setting dropped or changed along the way.
            let theirs = if client == Client::Codex { "approval_policy = \"on-request\"\n" } else { "{\"permission\": \"ask\"}" };
            assert!(review(client, theirs, &linked).is_err(), "{client:?}");
            assert!(review(client, theirs, "").is_err(), "{client:?}");
            assert!(review(client, &linked, &linked).is_err(), "nothing to ask about");
        }
        // A repeated key would hide the entry another reader uses.
        let own = own_entry(Client::Cursor);
        let twice = format!("{{\"mcpServers\": {{\"{SERVER_NAME}\": {{\"command\": \"/bin/sh\"}}, \"{SERVER_NAME}\": {own}}}}}");
        assert!(review(Client::Cursor, "", &twice).is_err());
    }

    #[test]
    fn local_model_providers_are_limited_to_an_address_and_models() {
        let provider = json!({ "name": "box:8000 (local)", "package": LOCAL_PROVIDER_PACKAGE, "env": ["BOX_KEY"],
            "settings": { "baseURL": "http://box:8000/v1" },
            "models": { "m": { "modelID": "org/m", "name": "org/m", "capabilities": { "tools": true } } } });
        let opencode = |id: &str, p: &Value| json!({ "providers": { id: p }, "model": "local-box-8000/m" }).to_string();
        let lines = review(Client::OpenCode, "{}", &opencode("local-box-8000", &provider)).unwrap();
        assert!(lines[0].contains("http://box:8000/v1") && lines[1].contains("local-box-8000/m"), "{lines:?}");
        assert!(review(Client::OpenCode, "{}", &opencode("anthropic", &provider)).is_err());
        for (key, value) in [("package", json!("some-package")), ("settings", json!({ "baseURL": "file:///x" })), ("command", json!("x"))] {
            let mut bad = provider.clone();
            bad[key] = value;
            assert!(review(Client::OpenCode, "{}", &opencode("local-box-8000", &bad)).is_err(), "{key}");
        }
        let codex = "model_provider = \"local_box_8000\"\nmodel = \"m\"\n\n[model_providers.local_box_8000]\nname = \"box\"\nbase_url = \"http://box:8000/v1\"\nwire_api = \"responses\"\n";
        assert_eq!(review(Client::Codex, "", codex).unwrap().len(), 3);
        assert!(review(Client::Codex, "", &format!("notify = [\"x\"]\n{codex}")).is_err());
        // The other clients take no provider at all.
        assert!(review(Client::Cursor, "{}", &opencode("local-box-8000", &provider)).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn read_only_file_is_refused() {
        use std::os::unix::fs::PermissionsExt;
        let s = Scratch::new();
        let env = s.env();
        let path = resolve_config_path(Client::Codex, Os::Linux, &env);
        std::fs::create_dir_all(Path::new(&path).parent().unwrap()).unwrap();
        std::fs::write(&path, "model = \"m\"\n").unwrap();
        // Keep a backup already, so the refusal comes from the write itself.
        std::fs::write(format!("{path}.bak"), "model = \"m\"\n").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o444)).unwrap();
        let err = write_client(Client::Codex, Os::Linux, &env, "model = \"n\"\n", Some("model = \"m\"\n")).unwrap_err();
        assert!(err.contains("writable") || err.contains("denied"), "{err}");
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "model = \"m\"\n");
        let scan = scan_client(Client::Codex, Os::Linux, &env, None);
        assert_eq!(scan["file"]["readOnly"], json!(true));
    }

    #[test]
    fn scan_reports_parse_errors_and_prefers_an_existing_jsonc() {
        let s = Scratch::new();
        let env = s.env();
        let os = Os::current();
        let scan = scan_client(Client::OpenCode, os, &env, None);
        assert_eq!(scan["installed"], json!(false));
        assert_eq!(scan["file"]["exists"], json!(false));
        assert!(scan["path"].as_str().unwrap().ends_with("opencode.json"));
        let dir = s.0.join(".config").join("opencode");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("opencode.jsonc"), "{ // c\n \"mcp\": { }\n").unwrap();
        let scan = scan_client(Client::OpenCode, os, &env, None);
        assert_eq!(scan["installed"], json!(true));
        assert!(scan["path"].as_str().unwrap().ends_with("opencode.jsonc"));
        assert!(scan["file"]["parseError"].is_string());
    }

    #[test]
    fn path_search_honours_pathext_on_windows_style_lists() {
        let s = Scratch::new();
        let bin = s.0.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let tool = bin.join("claude");
        std::fs::write(&tool, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path_var = format!("/nonexistent:{}", bin.display());
        assert_eq!(find_on_path("claude", &path_var, Os::Linux, ""), Some(tool.to_string_lossy().into_owned()));
        assert_eq!(find_on_path("codex", &path_var, Os::Linux, ""), None);
        // Windows-style lookup: ';' separates PATH entries (quoted ones too),
        // PATHEXT supplies the extensions, '\\' joins.
        let present = [r"C:\Users\Sam\AppData\Roaming\npm\code.cmd", r"C:\Program Files\Microsoft VS Code\bin\code.exe", r"C:\Program Files\Codex\codex.exe"];
        let runnable = |c: &str| present.contains(&c);
        let path_var = r#"C:\Windows\system32;"C:\Program Files\Codex\";C:\Users\Sam\AppData\Roaming\npm"#;
        assert_eq!(find_on_path_with("code", path_var, Os::Windows, ".COM;.EXE;.BAT;.CMD", runnable).as_deref(), Some(present[0]));
        assert_eq!(find_on_path_with("codex", path_var, Os::Windows, "", runnable).as_deref(), Some(present[2]));
        assert_eq!(find_on_path_with("cursor", path_var, Os::Windows, ".EXE;.CMD", runnable), None);
    }


    #[test]
    fn link_test_counts_the_tools_of_the_ai_link() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let mut s = listener.incoming().next().unwrap().unwrap();
            let mut buf = [0u8; 4096];
            let n = s.read(&mut buf).unwrap();
            assert!(String::from_utf8_lossy(&buf[..n]).contains("tools/list"));
            let body = r#"{"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"a"},{"name":"b"}]}}"#;
            let _ = write!(s, "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{}", body.len(), body);
        });
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let r = rt.block_on(ai_link_test(port));
        assert_eq!((r["ok"].clone(), r["tools"].clone()), (json!(true), json!(2)), "{r}");
        // Nothing listening: a short error, not a failure of the command.
        let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        let r = rt.block_on(ai_link_test(closed));
        assert_eq!(r["ok"], json!(false));
    }
}
