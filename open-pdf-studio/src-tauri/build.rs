fn main() {
    // Android: 16 KB pages. Devices with 16 KB memory pages load a library
    // only when its LOAD segments (and the end of RELRO) are 16 KB aligned;
    // NDK 27's linker defaults to 4 KB. Set here, not in .cargo/config, so a
    // RUSTFLAGS from the Android build tooling cannot drop it.
    // scripts/check-android-16k.mjs checks the built APK.
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        println!("cargo:rustc-link-arg=-Wl,-z,max-page-size=16384");
        println!("cargo:rustc-link-arg=-Wl,-z,common-page-size=16384");
    }

    // Copy the pdfium-worker binary into src-tauri/binaries/ so Tauri's
    // sidecar bundler picks it up. The binary must be named with the
    // target triple suffix per Tauri's externalBin convention.
    // This must happen BEFORE tauri_build::build() so the validator finds the file.
    //
    // De worker wordt vlak vóór deze app-build vers gecompileerd door het
    // npm-voorscript (predev/prebuild -> `cargo build -p pdfium-worker`). Wij
    // KOPIEREN hem alleen; we bouwen hem hier NIET (een cargo-aanroep vanuit
    // een build-script deadlockt op de target-lock die de ouder-cargo houdt).
    let target = std::env::var("TARGET").unwrap_or_else(|_| "x86_64-pc-windows-msvc".to_string());
    let profile = std::env::var("PROFILE").unwrap_or_else(|_| "debug".to_string());
    let exe_suffix = if target.contains("windows") { ".exe" } else { "" };
    let worker_name = format!("pdfium-worker{}", exe_suffix);
    let sidecar_name = "ocudraw-community-pdfium-worker";

    // De worker staat in DEZELFDE target-directory als deze app-build. Bij een
    // gezette CARGO_TARGET_DIR (test-rig) is dat NIET `../../target`, dus leiden
    // we het pad af van OUT_DIR. Tot Cargo 1.100 is dat
    // `<target>/<profiel>/build/<crate>-<hash>/out` (drie niveaus omhoog), sinds
    // Cargo 1.100 `<target>/<profiel>/build/<crate>/<hash>/out` (vier niveaus).
    // Beide zijn kandidaat; alleen een echt bestand telt, want op drie niveaus
    // ligt in de nieuwe indeling de map `build/pdfium-worker/`.
    let mut candidates: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(out_dir) = std::env::var("OUT_DIR") {
        for up in [3, 4] {
            if let Some(profile_dir) = std::path::Path::new(&out_dir).ancestors().nth(up) {
                candidates.push(profile_dir.join(&worker_name));
            }
        }
    }
    // Terugval: de klassieke workspace-target-map (geen CARGO_TARGET_DIR).
    candidates.push(
        std::path::PathBuf::from("../../target").join(&profile).join(&worker_name),
    );

    let dst = std::path::PathBuf::from("binaries")
        .join(format!("{}-{}{}", sidecar_name, target, exe_suffix));
    // Android and iOS bundle no sidecars (tauri.android.conf.json clears
    // externalBin); the app renders in its WebView there.
    let mobile = target.contains("android") || target.contains("apple-ios");
    if !mobile {
        if let Some(src) = candidates.iter().find(|p| p.is_file()) {
            println!("cargo:rerun-if-changed={}", src.display());
            let _ = std::fs::create_dir_all("binaries");
            if let Err(e) = std::fs::copy(src, &dst) {
                println!("cargo:warning=pdfium-worker kopie faalde ({} -> {}): {}", src.display(), dst.display(), e);
            }
        } else {
            println!(
                "cargo:warning=pdfium-worker niet gevonden in {:?} — sidecar mogelijk verouderd; draai `cargo build -p pdfium-worker`",
                candidates.iter().map(|p| p.display().to_string()).collect::<Vec<_>>()
            );
        }
    }

    // Windows: link Simple MAPI for MAPISendMail (src/email.rs). The in-source
    // #[link(name = "mapi32")] is not reliably honoured across every rustc/SDK
    // setup (CI left __imp_MAPISendMail unresolved), so force the link here.
    if target.contains("windows") {
        println!("cargo:rustc-link-lib=mapi32");
    }

    // tauri.conf.json lists resources/tessdata and resources/fonts as bundle
    // resources (OCR trained-data + the CJK embed font). Those directories are
    // gitignored and only populated by `npm run prepare:ocr-runtime`
    // (scripts/ocr-runtime.mjs), which downloads them. tauri_build::build()
    // below validates every bundle resource path exists, so a plain `cargo
    // build` run outside the npm predev/prebuild hooks — a bare `cargo build`
    // on this crate, or a CI job that only runs `cargo build`/`cargo test` —
    // would otherwise fail before it even reaches OCR code. Create them empty
    // if missing so the build succeeds; OCR just won't find trained-data at
    // runtime until the real assets are fetched.
    for dir in ["resources/tessdata", "resources/fonts"] {
        if !std::path::Path::new(dir).exists() {
            let _ = std::fs::create_dir_all(dir);
        }
    }

    tauri_build::build();
}
