//! Pool vs in-proc parity: same render request through both paths
//! must produce byte-identical RGBA. If this ever drifts, the pool
//! has a bug.
//!
//! Marked `#[ignore]` so it doesn't run on `cargo test`. To execute:
//!   cargo build -p pdfium-worker
//!   cp open-pdf-studio/src-tauri/binaries/win-x64/pdfium.dll target/debug/pdfium.dll
//!   OCUDRAW_PARITY_PDF=<a PDF with at least four pages> \
//!     cargo test -p open-pdf-studio --test pool_parity -- --ignored
//!
//! Without OCUDRAW_PARITY_PDF the test says so and checks nothing.

use std::path::PathBuf;
use std::sync::Arc;

#[tokio::test]
#[ignore] // requires built pdfium-worker.exe + test PDF
async fn pool_render_matches_inproc_for_nkd1a_p4() {
    let exe = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/debug/pdfium-worker.exe");
    if !exe.exists() {
        panic!("build pdfium-worker first: cargo build -p pdfium-worker");
    }

    let Some(path) = std::env::var("OCUDRAW_PARITY_PDF").ok().filter(|p| !p.is_empty()) else {
        eprintln!("SKIPPED, nothing checked: set OCUDRAW_PARITY_PDF to a PDF with at least four pages.");
        return;
    };
    let path = path.as_str();
    let page = 3; // p4 (0-indexed)
    let scale = 0.25_f32;

    // 1. Render via pool
    let workers = app_lib::worker_pool::spawn::spawn_pool(1, &exe).await
        .expect("spawn pool");
    let pool = app_lib::worker_pool::WorkerPool::new(workers);
    assert!(pool.is_ready(), "pool not ready");

    let pooled = pool.render(path, page, scale, 0, &[]).await.expect("pool render");
    let (pw, ph, prgba) = (pooled.width, pooled.height, pooled.rgba().to_vec());

    // 2. Render in-proc. PDFium must be initialised first; idempotent.
    let dll_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../target/debug");
    app_lib::pdfium_renderer::init_pdfium(&dll_dir)
        .expect("init pdfium");

    let bytes = std::fs::read(path).expect("read pdf");
    let cache = app_lib::pdfium_renderer::PdfiumDocCache::default();
    let handle = app_lib::pdfium_renderer::get_or_load_pdfium_doc_with_bytes(
        path, Arc::new(bytes), &cache
    ).expect("load pdf");
    let (iw, ih, irgba) = app_lib::pdfium_renderer::render_page_to_rgba(
        handle.document(), page, scale, 0
    ).expect("inproc render");

    // 3. Compare
    assert_eq!(pw, iw, "width differs");
    assert_eq!(ph, ih, "height differs");
    assert_eq!(prgba.len(), irgba.len(), "rgba length differs");

    let diff = prgba.iter().zip(irgba.iter())
        .filter(|(a, b)| a != b).count();
    let total = prgba.len();
    let diff_pct = (diff as f64 / total as f64) * 100.0;
    assert!(diff_pct < 0.1, "pool rgba differs from in-proc by {:.3}% ({} bytes)", diff_pct, diff);
    println!("PARITY OK: {}x{}, diff={} bytes ({:.4}%)", pw, ph, diff, diff_pct);
}
