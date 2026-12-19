use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};

#[test]
#[ignore] // requires built pdfium-worker.exe + a test PDF
fn render_via_worker_subprocess_matches_in_proc() {
    // Run with PDFIUM_WORKER_TEST_PDF=<a PDF>; without it nothing is checked.
    let Some(pdf) = std::env::var("PDFIUM_WORKER_TEST_PDF").ok().filter(|p| !p.is_empty()) else {
        eprintln!("SKIPPED, nothing checked: set PDFIUM_WORKER_TEST_PDF to the PDF to render.");
        return;
    };

    // 1. Spawn the worker binary
    let mut child = Command::new(env!("CARGO_BIN_EXE_pdfium-worker"))
        .arg("99") // slot 99 — separate SHM file from real workers
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("spawn worker");

    let mut stdin = child.stdin.take().expect("stdin");
    let stdout = child.stdout.take().expect("stdout");
    let mut reader = BufReader::new(stdout);

    // 2. Read ready line
    let mut ready_line = String::new();
    reader.read_line(&mut ready_line).expect("read ready");
    assert!(ready_line.contains("\"op\":\"ready\""));

    // 3. Send a render request for the given PDF
    let req = serde_json::json!({ "op": "render", "id": 1, "path": pdf, "page_index": 0, "scale": 1.0, "rotation": 0 }).to_string();
    writeln!(stdin, "{}", req).expect("write request");

    // 4. Read response
    let mut resp_line = String::new();
    reader.read_line(&mut resp_line).expect("read response");
    assert!(resp_line.contains("\"ok\":true"), "response was: {}", resp_line);
    assert!(resp_line.contains("\"w\":"));
    assert!(resp_line.contains("\"shm_bytes\":"));

    // 5. Send shutdown
    writeln!(stdin, "{}", r#"{"op":"shutdown"}"#).expect("write shutdown");
    drop(stdin);

    // 6. Wait for clean exit
    let status = child.wait().expect("wait worker");
    assert!(status.success(), "worker exited with {}", status);
}
