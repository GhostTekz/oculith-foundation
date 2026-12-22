//! De AI-koppeling (MCP-server) aan- en uitzetten vanuit de instelling in de
//! app. Via de instelling draait de server in het publieke profiel. Draait hij
//! al via de startvlag (de ontwikkelroute), dan blijft die staan en meldt de
//! status dat.
//!
//! Every server started here asks the user before a tool that changes
//! something and checks a token that is new each time it starts. The token
//! of the settings' server is written to a file only this user can read
//! (`mcp_server::token_file`), where the bundled stdio bridge finds it.
//!
//! An add-on with its own assistant can open a second, short-lived server
//! for the agents it starts (`mcp_addon_route`): another port, its own
//! token (every request must carry it), the same approval, and it does not
//! turn the settings' server on. It is held by
//! handles (one per agent turn), closes when the last is released, and
//! closes by itself when nothing has used or renewed it for a while.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::mcp_server::{self, AppState, RouteGate};
use crate::mcp_tool_meta::Profiel;

struct Lopend {
    poort: u16,
    bron: &'static str,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    /// The token file this server wrote, and the token in it.
    token: Option<(PathBuf, String)>,
    gate: Option<Arc<RouteGate>>,
}

static LOPEND: Mutex<Option<Lopend>> = Mutex::new(None);
static LAATSTE_FOUT: Mutex<Option<String>> = Mutex::new(None);

/// De ontwikkelroute is gestart (startvlag + OPS_ENABLE_MCP=1 of debug-build).
pub fn markeer_startvlag(poort: u16) {
    *LOPEND.lock().unwrap() = Some(Lopend { poort, bron: "startvlag", stop: None, token: None, gate: None });
}

fn status() -> Value {
    let lopend = LOPEND.lock().unwrap();
    let fout = LAATSTE_FOUT.lock().unwrap().clone();
    match &*lopend {
        Some(l) => json!({ "actief": true, "poort": l.poort, "bron": l.bron, "fout": null }),
        None => json!({ "actief": false, "poort": null, "bron": null, "fout": fout }),
    }
}

/// Stops the settings' server at once: it runs nothing more (also not a
/// call whose approval card is still open), its token file goes, and the
/// listener closes.
fn stop_instelling() {
    let mut lopend = LOPEND.lock().unwrap();
    if lopend.as_ref().map_or(false, |l| l.bron == "instelling") {
        if let Some(l) = lopend.take() {
            if let Some(gate) = &l.gate {
                gate.close();
            }
            if let Some((file, token)) = &l.token {
                mcp_server::remove_token_file(file, token);
            }
            if let Some(tx) = l.stop {
                let _ = tx.send(());
            }
        }
    }
}

/// The app is closing: no server of ours and no token file is left behind.
pub fn on_exit() {
    stop_instelling();
    close_addon_route();
}

/// `{ actief, poort, bron: "instelling" | "startvlag" | null, fout }`
#[tauri::command]
pub fn mcp_status() -> Value {
    status()
}

/// Zet de server aan of uit volgens de instelling. Een bezette poort komt als
/// `fout` in de status terug in plaats van als uitzondering, zodat het
/// voorkeurenvenster hem kan tonen.
#[tauri::command]
pub async fn mcp_instellen(app: AppHandle, aan: bool, poort: u16) -> Result<Value, String> {
    Ok(apply_setting(aan, poort, |poort| AppState::nieuw(Profiel::Publiek, poort, Some(app))).await)
}

/// `mcp_instellen` with the server's state as an argument. Off closes the
/// listener: nothing is bound to the port while the setting is off.
async fn apply_setting(aan: bool, poort: u16, state: impl FnOnce(u16) -> AppState) -> Value {
    if LOPEND.lock().unwrap().as_ref().map_or(false, |l| l.bron == "startvlag") {
        return status();
    }
    let zelfde_poort = LOPEND.lock().unwrap().as_ref().map_or(false, |l| l.poort == poort);
    if aan && zelfde_poort {
        return status();
    }
    stop_instelling();
    *LAATSTE_FOUT.lock().unwrap() = None;
    if !aan {
        return status();
    }

    let adres = format!("127.0.0.1:{poort}");
    let listener = match mcp_server::bind_loopback(poort).await {
        Ok(l) => l,
        Err(e) => {
            *LAATSTE_FOUT.lock().unwrap() = Some(format!("{adres}: {e}"));
            return status();
        }
    };
    // No token file, no server: a client could not authenticate anyway, and
    // a server without a token must never be reachable from the settings.
    let token = mcp_server::new_token();
    let named = mcp_server::token_file(poort);
    // Files a killed app left behind go first (never another running app's).
    if let Some(dir) = named.as_deref().and_then(|file| file.parent()) {
        mcp_server::sweep_stale_token_files(dir).await;
    }
    let token_file = match named
        .ok_or_else(|| "no folder for the AI link token".to_string())
        .and_then(|file| mcp_server::write_token_file(&file, &token).map(|()| file))
    {
        Ok(file) => file,
        Err(e) => {
            *LAATSTE_FOUT.lock().unwrap() = Some(e);
            return status();
        }
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let gate = RouteGate::new();
    *LOPEND.lock().unwrap() = Some(Lopend {
        poort,
        bron: "instelling",
        stop: Some(tx),
        token: Some((token_file.clone(), token.clone())),
        gate: Some(gate.clone()),
    });
    let state = AppState { gate: Some(gate), ..state(poort).with_token(&token) };
    tauri::async_runtime::spawn(async move {
        if let Err(e) = mcp_server::serveer(listener, state, Some(rx)).await {
            eprintln!("[mcp] {e}");
        }
        mcp_server::remove_token_file(&token_file, &token);
    });
    eprintln!("MCP server (instelling) listening on http://{adres}/mcp");
    status()
}

/// How long the add-on route stays open with no request and no renewal.
/// Longer than an approval card waits (330 s), so a card never outlives it;
/// the add-on renews its handle while a turn runs.
const ADDON_ROUTE_IDLE: Duration = Duration::from_secs(12 * 60);

struct AddonRoute {
    port: u16,
    token: String,
    gate: Arc<RouteGate>,
    stop: tokio::sync::oneshot::Sender<()>,
    /// One per agent turn that uses the route; it closes with the last.
    handles: HashSet<u64>,
}

static ADDON_ROUTE: Mutex<Option<AddonRoute>> = Mutex::new(None);
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);

fn addon_route_status(handle: Option<u64>) -> Value {
    match &*ADDON_ROUTE.lock().unwrap() {
        Some(r) => json!({ "active": true, "port": r.port, "token": r.token, "handle": handle, "holders": r.handles.len() }),
        None => json!({ "active": false, "port": null, "token": null, "handle": null, "holders": 0 }),
    }
}

fn close_addon_route() {
    if let Some(route) = ADDON_ROUTE.lock().unwrap().take() {
        route.gate.close();
        let _ = route.stop.send(());
    }
}

/// A server for the command-line agents an add-on's assistant starts, apart
/// from the AI link of the settings (which stays as the user set it). It
/// listens on 127.0.0.1 on a free port and asks the user in the app before
/// every tool that changes something; the approval cards belong to the
/// assistant.
///
/// - `{ on: true }` opens it (or joins the open one) and answers with a new
///   `handle`; `{ on: true, handle }` renews that handle.
/// - `{ on: false, handle }` releases the handle; the route closes when no
///   handle is left. Without a handle it closes whoever holds it.
/// - With no request and no renewal for 12 minutes it closes by itself, so
///   a page that reloaded and lost its handle cannot leave it open.
///
/// Answers `{ active, port, token, handle, holders }`.
#[tauri::command]
pub async fn mcp_addon_route(app: AppHandle, on: bool, handle: Option<u64>) -> Result<Value, String> {
    if !on {
        return Ok(release_addon_route(handle));
    }
    open_addon_route(handle, ADDON_ROUTE_IDLE, |port| AppState::nieuw(Profiel::Publiek, port, Some(app))).await
}

fn release_addon_route(handle: Option<u64>) -> Value {
    let close = {
        let mut route = ADDON_ROUTE.lock().unwrap();
        match (route.as_mut(), handle) {
            (Some(r), Some(h)) => { r.handles.remove(&h); r.handles.is_empty() }
            (Some(_), None) => true,
            (None, _) => false,
        }
    };
    if close {
        close_addon_route();
    }
    addon_route_status(None)
}

async fn open_addon_route(
    handle: Option<u64>,
    idle: Duration,
    state: impl FnOnce(u16) -> AppState,
) -> Result<Value, String> {
    // Renew: only a handle that still holds the open route. A handle of a
    // route that closed meanwhile opens nothing new.
    if let Some(h) = handle {
        let held = {
            let route = ADDON_ROUTE.lock().unwrap();
            match route.as_ref().filter(|r| r.gate.is_open() && r.handles.contains(&h)) {
                Some(r) => { r.gate.touch(); true }
                None => false,
            }
        };
        return Ok(if held {
            addon_route_status(Some(h))
        } else {
            json!({ "active": false, "port": null, "token": null, "handle": null, "holders": 0 })
        });
    }
    // Join the open route with a handle of its own.
    let join = || -> Option<u64> {
        let mut route = ADDON_ROUTE.lock().unwrap();
        let r = route.as_mut().filter(|r| r.gate.is_open())?;
        let h = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
        r.handles.insert(h);
        r.gate.touch();
        Some(h)
    };
    if let Some(h) = join() {
        return Ok(addon_route_status(Some(h)));
    }
    let listener = mcp_server::bind_loopback(0).await.map_err(|e| format!("127.0.0.1: {e}"))?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = mcp_server::new_token();
    let gate = RouteGate::new();
    // Every request must carry the token the command hands out: the
    // add-on gives it to the agent it starts. Without it (or with another)
    // the route answers 401 and the request does not count as use, so a
    // program that only knows the port can neither call a tool nor keep
    // the route open.
    let state = AppState {
        ask: true,
        card_owner: Some("assistant"),
        route: "addon-route",
        gate: Some(gate.clone()),
        ..state(port)
    }
    .with_token(&token);
    let (stop, stopped) = tokio::sync::oneshot::channel();
    let h = NEXT_HANDLE.fetch_add(1, Ordering::SeqCst);
    {
        let mut route = ADDON_ROUTE.lock().unwrap();
        if route.is_some() {
            // Another call opened one meanwhile: use that, drop this listener.
            drop(route);
            return join().map(|h| addon_route_status(Some(h))).ok_or_else(|| "the route closed".to_string());
        }
        *route = Some(AddonRoute { port, token, gate: gate.clone(), stop, handles: HashSet::from([h]) });
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = mcp_server::serveer(listener, state, Some(stopped)).await {
            eprintln!("[mcp] {e}");
        }
    });
    // Close it when nothing has used or renewed it for `idle`.
    let watched = gate;
    tauri::async_runtime::spawn(async move {
        let step = (idle / 4).clamp(Duration::from_millis(20), Duration::from_secs(15));
        while watched.is_open() {
            tokio::time::sleep(step).await;
            if watched.is_open() && watched.idle() >= idle {
                let ours = ADDON_ROUTE.lock().unwrap().as_ref().is_some_and(|r| Arc::ptr_eq(&r.gate, &watched));
                if ours {
                    close_addon_route();
                }
                break;
            }
        }
    });
    Ok(addon_route_status(Some(h)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The servers are statics and `on_exit` closes both: these tests take turns.
    static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    async fn post(port: u16, token: Option<&str>) -> Result<u16, reqwest::Error> {
        post_to(port, "/mcp", token).await
    }

    async fn post_to(port: u16, path: &str, token: Option<&str>) -> Result<u16, reqwest::Error> {
        let mut request = reqwest::Client::new()
            .post(format!("http://127.0.0.1:{port}{path}"))
            .header("content-type", "application/json")
            .body(r#"{"jsonrpc":"2.0","id":1,"method":"tools/list"}"#);
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        Ok(request.send().await?.status().as_u16())
    }

    /// The setting off: nothing listens. On: a loopback server that asks,
    /// with a token in a private file. Off again: closed, the file gone.
    #[tokio::test]
    async fn the_setting_decides_whether_anything_listens() {
        let _turn = ONE_AT_A_TIME.lock().await;
        let dir = std::env::temp_dir().join(format!("ai-link-setting-test-{}", mcp_server::new_token()));
        let file = dir.join("ai-link.token");
        std::env::set_var("OPS_MCP_TOKEN_FILE", &file);
        // A free port: bind, note it, release it.
        let port = mcp_server::bind_loopback(0).await.unwrap().local_addr().unwrap().port();
        let state = |port| AppState::nieuw(Profiel::Publiek, port, None);

        let off = apply_setting(false, port, state).await;
        assert_eq!(off["actief"], false);
        assert!(post(port, None).await.is_err(), "off: the port is closed");
        assert!(!file.exists());

        let on = apply_setting(true, port, |port| {
            let s = state(port);
            assert!(s.ask, "the settings' server asks before a change");
            s
        }).await;
        assert_eq!(on["actief"], true, "{on}");
        assert_eq!(on["bron"], "instelling");
        let token = std::fs::read_to_string(&file).unwrap();
        assert_eq!(token.len(), 64);
        assert_eq!(post(port, None).await.unwrap(), 401);
        assert_eq!(post(port, Some("wrong")).await.unwrap(), 401);
        assert_eq!(post(port, Some(&token)).await.unwrap(), 200);

        let off = apply_setting(false, port, state).await;
        assert_eq!(off["actief"], false);
        assert!(!file.exists(), "the token file goes at once, not when the server has wound down");
        // The server stops in the background: wait until the port is closed.
        let mut closed = false;
        for _ in 0..100 {
            if post(port, Some(&token)).await.is_err() && !file.exists() { closed = true; break; }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        assert!(closed, "off again: nothing listens and the token file is gone");

        // The app closes while the link is on: the file goes with it.
        assert_eq!(apply_setting(true, port, state).await["actief"], true);
        assert!(file.exists());
        on_exit();
        assert!(!file.exists(), "no token file outlives the app");
        assert_eq!(status()["actief"], false);
        std::env::remove_var("OPS_MCP_TOKEN_FILE");
        let _ = std::fs::remove_dir_all(&dir);
    }

    async fn closed(port: u16) -> bool {
        for _ in 0..100 {
            if post(port, None).await.is_err() { return true; }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        false
    }

    /// The add-on route: loopback, held by handles, closed with the last
    /// one, closed by itself when idle. One test: the route is one static.
    #[tokio::test]
    async fn the_addon_route_is_held_by_handles_and_closes_when_idle() {
        let _turn = ONE_AT_A_TIME.lock().await;
        let state = |port| AppState::nieuw(Profiel::Publiek, port, None);
        let long = Duration::from_secs(60);

        let a = open_addon_route(None, long, state).await.unwrap();
        assert_eq!(a["active"], true);
        let port = a["port"].as_u64().unwrap() as u16;
        let token = a["token"].as_str().unwrap().to_string();
        assert_eq!(token.len(), 64);
        // Loopback only: the listener is bound on 127.0.0.1 and answers there,
        // and only to a request that carries the route's token, on both paths.
        for path in ["/mcp", "/mcp/ask"] {
            assert_eq!(post_to(port, path, None).await.unwrap(), 401, "{path}: no token is refused");
            assert_eq!(post_to(port, path, Some("wrong")).await.unwrap(), 401, "{path}: another token is refused");
            assert_eq!(post_to(port, path, Some(&"0".repeat(64))).await.unwrap(), 401, "{path}: a well-formed wrong token is refused");
            assert_eq!(post_to(port, path, Some(&token)).await.unwrap(), 200, "{path}: the route's token is accepted");
        }
        // Another host name or a web origin is refused, token or not.
        let other = reqwest::Client::new().post(format!("http://127.0.0.1:{port}/mcp"))
            .header("content-type", "application/json").header("origin", "https://evil.example")
            .body("{}").send().await.unwrap();
        assert_eq!(other.status(), 403);

        // A second chat joins the same port with its own handle.
        let b = open_addon_route(None, long, state).await.unwrap();
        assert_eq!(b["port"], a["port"]);
        assert_ne!(b["handle"], a["handle"]);
        assert_eq!(b["holders"], 2);
        // Renewing a handle does not add a holder.
        assert_eq!(open_addon_route(a["handle"].as_u64(), long, state).await.unwrap()["holders"], 2);
        // The first turn ends: the second keeps its port.
        assert_eq!(release_addon_route(a["handle"].as_u64())["active"], true);
        assert_eq!(b["token"], a["token"], "a chat that joins gets the open route's token");
        assert_eq!(post(port, None).await.unwrap(), 401);
        assert_eq!(post(port, Some(&token)).await.unwrap(), 200);
        // A handle released twice changes nothing.
        assert_eq!(release_addon_route(a["handle"].as_u64())["holders"], 1);
        // The last one ends: closed.
        assert_eq!(release_addon_route(b["handle"].as_u64())["active"], false);
        assert!(closed(port).await, "released: nothing listens");

        // Never released (the page reloaded): it closes by itself when idle.
        let c = open_addon_route(None, Duration::from_millis(200), state).await.unwrap();
        let port = c["port"].as_u64().unwrap() as u16;
        let token = c["token"].as_str().unwrap().to_string();
        assert_ne!(token, a["token"].as_str().unwrap(), "a new route has a new token");
        // A request counts as use: it stays open while it is used...
        for _ in 0..6 {
            tokio::time::sleep(Duration::from_millis(80)).await;
            assert_eq!(post(port, Some(&token)).await.unwrap(), 200, "in use: still open");
        }
        // ...and closes once nothing asks for a while.
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(closed(port).await, "idle: nothing listens");
        assert_eq!(addon_route_status(None)["active"], false);
        // Renewing the handle of a route that closed opens nothing.
        assert_eq!(open_addon_route(c["handle"].as_u64(), long, state).await.unwrap()["active"], false);
        assert_eq!(addon_route_status(None)["active"], false);

        // Closing with the app.
        let d = open_addon_route(None, long, state).await.unwrap();
        close_addon_route();
        assert!(closed(d["port"].as_u64().unwrap() as u16).await);
    }

    /// A program that knows only the port is refused and cannot keep the
    /// route open: its requests do not count as use.
    #[tokio::test]
    async fn a_request_without_the_route_token_is_refused_and_keeps_nothing_open() {
        let _turn = ONE_AT_A_TIME.lock().await;
        let state = |port| AppState::nieuw(Profiel::Publiek, port, None);
        let r = open_addon_route(None, Duration::from_millis(200), state).await.unwrap();
        let port = r["port"].as_u64().unwrap() as u16;
        for _ in 0..8 {
            tokio::time::sleep(Duration::from_millis(60)).await;
            match post_to(port, "/mcp/ask", None).await {
                Ok(status) => assert_eq!(status, 401, "no token: refused"),
                Err(_) => break, // closed while being probed: what we want
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(closed(port).await, "unauthenticated requests did not keep the route open");
        assert_eq!(addon_route_status(None)["active"], false);
    }

    #[tokio::test]
    async fn stale_token_files_are_swept_and_a_running_apps_file_stays() {
        let dir = std::env::temp_dir().join(format!("ai-link-sweep-test-{}", mcp_server::new_token()));
        // A port something listens on, and one nothing listens on.
        let live = mcp_server::bind_loopback(0).await.unwrap();
        let live_port = live.local_addr().unwrap().port();
        let dead_port = mcp_server::bind_loopback(0).await.unwrap().local_addr().unwrap().port();
        let live_file = dir.join(format!("ai-link-{live_port}.token"));
        let dead_file = dir.join(format!("ai-link-{dead_port}.token"));
        mcp_server::write_token_file(&live_file, "aa").unwrap();
        mcp_server::write_token_file(&dead_file, "bb").unwrap();
        std::fs::write(dir.join("notes.txt"), "kept").unwrap();
        assert_eq!(mcp_server::sweep_stale_token_files(&dir).await, 1);
        assert!(live_file.exists() && !dead_file.exists() && dir.join("notes.txt").exists());
        drop(live);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
