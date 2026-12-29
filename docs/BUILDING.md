# Building from source

This page explains how to build Oculith Draw Foundation on Linux, Windows and macOS. For how the parts fit together, see [Architecture](ARCHITECTURE.md).

## What you need

- **Node.js 26.** pdfjs-dist 6.3 needs Node 25 or later.
- **Rust**, the stable toolchain, with Cargo.
- **The Tauri 2 platform libraries** for your system (see below).
- **Git**, to clone the repository.

The build downloads a few runtime files and checks each one by SHA-256: Tesseract trained data for English and Traditional Chinese, a CJK font for the OCR text layer, and, on macOS, the universal PDFium library. The PDFium libraries for Linux and Windows are in the repository under `open-pdf-studio/src-tauri/binaries/`.

### Linux (Debian or Ubuntu)

```bash
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev \
  patchelf libtesseract-dev libleptonica-dev cmake nasm pkg-config
```

- `libwebkit2gtk-4.1-dev`, `libappindicator3-dev`, `librsvg2-dev` and `patchelf` are the Tauri 2 libraries.
- `libtesseract-dev` and `libleptonica-dev` are linked for OCR. On Linux the build uses the system Tesseract instead of compiling it.
- `cmake` and `nasm` build libjpeg-turbo for the Rust renderer.

The candidate DEB is built on Ubuntu 22.04 and declares `libtesseract4`, the
runtime ABI linked by that build. The installer gate installs the DEB in a
clean Ubuntu 22.04 container and checks that the app starts. The AppImage has
separate startup checks on Debian 13 and Fedora 44.

On other distributions, install the same libraries under their local names.

### Windows

- The Microsoft C++ build tools (MSVC) and the WebView2 runtime, as for any Tauri 2 app.
- CMake and NASM on the path. Tesseract and Leptonica are compiled from source during the build.

### macOS

- The Xcode command line tools.
- CMake and NASM, for example from Homebrew.
- Tesseract and Leptonica are compiled from source during the build.
- For a universal build, build each architecture as its own `cargo build` and clear the `tesseract-rs` build cache in `~/Library/Application Support/tesseract-rs` between them. Its cache is not separated by target, so the second architecture can pick up the first one's libraries.

## Build

All commands run in `open-pdf-studio/`.

```bash
git clone https://github.com/GhostTekz/oculith-foundation.git
cd oculith-foundation/open-pdf-studio
npm ci
npm run tauri:community -- --no-bundle   # native build, no installer
npm run build                            # frontend only
```

- `npm ci` installs the locked npm dependencies.
- `npm run tauri:community` builds the native app with the Tauri configuration in `src-tauri/tauri.community.conf.json`. Without `--no-bundle` it also builds installers.
- `npm run build` builds the frontend only. Before it runs, it prepares the native and OCR runtime files and builds the `pdfium-worker` sidecar in release mode.

`tauri:community` accepts these options after `--`: `--no-bundle`, `--debug`, `--ci`, `--no-sign`, `--skip-stapling`, `--verbose`, `--target <triple>` and `--bundles <list>`, where the list is any of `deb`, `rpm`, `appimage`, `nsis`, `app` and `dmg`. For example:

```bash
npm run tauri:community -- --bundles deb,appimage
```

### Development session

```bash
npm run tauri:dev    # desktop app with hot reload
npm run dev          # browser preview on http://localhost:3041
```

The browser preview runs the interface without the desktop shell. It has no native file access, OCR, printing or GEOS, and renders pages with PDFium as WebAssembly or with PDF.js.

## Checks

Run these before you send a change:

```bash
npm run typecheck                 # TypeScript check, no output files
npm run test:unit                 # unit tests (node)
npx vite build --logLevel error   # production frontend build
```

The unit tests run on real PDF bytes from the real saver and loader where it matters, so a change to saving or loading is checked end to end.

The `Foundation CI` workflow runs on every pull request update. It checks the source boundary, editor, and offline browser save/reopen without building installers. It also compiles Rust when the PR changes a native or build input, and on every push to `main`. For a PR that changes only documented frontend paths, it skips Rust setup, Linux native dependencies, and Cargo. Run the source boundary check locally with `node scripts/community-export-verify.mjs --published` from `open-pdf-studio/` in a clean Foundation clone. This check scans tracked source files for private product traces and validates the dependency inventory against the lockfiles.

The native compile decision uses the PR merge commit and its first parent, so it checks the full proposed diff against the current base. Renames are evaluated as both a removal and an addition. It fails closed and compiles if the merge parent or diff cannot be read. The path policy is:

| PR changes | Native compile |
| --- | --- |
| Only `docs/`, root README/licence/contributor files, `open-pdf-studio/js/`, `styles/`, `public/`, or frontend HTML/config | Skipped; source, editor, and browser checks still run |
| Cargo files, Rust crates, `src-tauri/` resources/config/icons, package manifests, runtime/build scripts, workflows, or any unknown path | Required |
| Push to `main` | Required |

The separate `Foundation installers` workflow builds Linux DEB and AppImage, Windows NSIS, and macOS app packages. It also starts the AppImage on Debian and Fedora and installs and removes the Windows package. It runs on every push to `main`, on manual dispatch, or once when a maintainer adds the `ci:installers` label to a pull request. If the label is already present, marking a draft ready for review runs it again. New commits do **not** rerun the installer matrix. After a candidate changes, remove and reapply the label to test the new head; check that all three installer jobs succeeded for the final candidate before merging or shipping. Manual dispatch becomes available after the workflow exists on the default branch; select the candidate branch and verify its commit in the run. There is no separate release workflow: a push to `main` runs this workflow as the release build, described in [Release builds and updates](#release-builds-and-updates).

If branch protection is configured, require the always-running `Foundation CI / source-and-editor` check. The installer matrix is a review and release gate, so do not make its conditional jobs required on every pull request. A skipped installer workflow is not evidence that a package passed.

The Rust crates have their own tests:

```bash
cargo test -p open-pdf-cad
cargo test -p open-pdf-render
```

## Release builds and updates

A push to `main` makes the `Foundation installers` workflow (`.github/workflows/installers.yml`) build a release. A pull request or manual run builds the same installers without these steps.

1. **Version.** The workflow sets `OCUDRAW_RELEASE_VERSION` to `<major>.<minor>.<run number>`, taking major and minor from `open-pdf-studio/package.json`. `scripts/build-community.mjs` passes it to Tauri as the app version, so every release has a new, higher version. It accepts only three numeric parts.
2. **Signing key.** The repository's Actions secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are given to the build on a push to `main` only. With the key present, the build turns on `bundle.createUpdaterArtifacts`, so Tauri writes a `.sig` signature beside the Windows installer, the AppImage and the macOS `.app.tar.gz`, and it sets `VITE_OCULITH_UPDATER_ENABLED=true`, which turns on the app's update check. The matching public key and the endpoint are in `plugins.updater` of `src-tauri/tauri.community.conf.json`. The private key is never in the repository.
3. **Release.** After all installer jobs pass, the release job writes `latest.json` (version, notes, date, and for each of `windows-x86_64`, `linux-x86_64` and `darwin-aarch64` the asset URL and its signature) and creates the GitHub release `v<version>` as the latest release, with the installers, the updater artefacts and `latest.json`.
4. **Update check.** Installed release builds fetch `https://github.com/GhostTekz/oculith-foundation/releases/latest/download/latest.json`, and install a newer version only if its signature matches the built-in public key. See [Updates](GUIDE.md#updates) for what the user sees and how to turn the check off.

5. **Staged rollout and withdrawal.** The release also carries `update-desktop.json` and, for the tablet app, `update-android.json`, each signed with the Ed25519 manifest key (the secret `OCULITH_UPDATE_MANIFEST_KEY`; its public half, the variable `OCULITH_UPDATE_PUBKEY`, is built into the apps). They hold the share of installs that take the release by themselves (`rollout`, from the variable `OCULITH_UPDATE_ROLLOUT`; 100, every install, when unset) and whether the release is withdrawn (`hold`). Both can be changed after the release without a new build. See [Releasing](RELEASING.md).

A fork that publishes its own releases needs its own key pair: generate one with `npx tauri signer generate`, put the public key and the fork's own endpoint in `tauri.community.conf.json`, and store the private key and its password as Actions secrets. A build without the private key is unchanged: no updater artefacts and no update check. The installers are not code-signed for Windows SmartScreen or macOS Gatekeeper; the update signature only proves that an update comes from the holder of the update key.

## GEOS geometry

The desktop app uses GEOS 3.14.1 for exact offsets, trims, splits and Dynamic Fill polygonize. `npm run build` (and so every installer build) first runs `npm run prepare:geos`: it downloads the pinned source, checks its SHA-256, builds the two shared libraries with CMake, and puts them in `open-pdf-studio/src-tauri/binaries/geos/`. That takes a few minutes the first time and is skipped while the folder holds the same build. An installer build stops when GEOS cannot be built; `npm run tauri:dev` does not build it: run `npm run prepare:geos` once to work with the engine, or the app uses its built-in geometry.

The app loads the libraries at start from the folder `geos/` in its resources, and from nowhere else. Nothing of GEOS is compiled or linked into the program. **About** shows the version in use. When the folder is missing or its files cannot be used, the app uses its JavaScript geometry and works the same, except in those stored results. The area of a single markup does not depend on GEOS: the built-in routine unites overlapping parts and handles holes and islands on every platform. Schedule totals do not depend on it either: they are the sum of the rows. The tablet app and the browser preview have no GEOS. See [Architecture](ARCHITECTURE.md#open-pdf-geos) for what uses it.

```bash
# in open-pdf-studio/: build the libraries into a folder, then test the bridge crate against them
node scripts/geos-runtime.mjs --prefix ~/geos-3.14.1
GEOS_PREFIX=~/geos-3.14.1 cargo test -p open-pdf-geos
```

- To use your own build of GEOS 3.14 or a later 3.x, replace the files in the installed app's `geos/` folder and keep their names (`geos/README.md` there lists them).
- To build the app without the GEOS commands, pass `--no-default-features` to Cargo.
- Do not link GEOS statically. GEOS is LGPL-2.1-only. A package that ships it must include the GEOS notice and offer the source of the same GEOS build. The notice files are in `src-tauri/package-notices/` (`GEOS-NOTICE.txt` and `LGPL-2.1.txt`).

## Where the outputs go

| Output | Location |
|---|---|
| Frontend build | `open-pdf-studio/dist/` |
| Native build (`tauri:community`) | `target/community/` at the repository root: the program in `release/` (or `debug/`), installers in `release/bundle/` |
| Native build with `npx tauri build` | `target/release/` at the repository root |
| PDFium worker sidecar | built into the same target directory, then copied to `open-pdf-studio/src-tauri/binaries/` as `ocudraw-community-pdfium-worker` with the target suffix |
| OCR runtime files | `open-pdf-studio/src-tauri/resources/tessdata/` and `resources/fonts/` |

With `CARGO_TARGET_DIR` set, `tauri:community` uses it as the base and builds into its `community/` subfolder. `OCUDRAW_TARGET_BASE` sets the same base explicitly.

## Notices and bill of materials

- The third-party notices are in `open-pdf-studio/src-tauri/package-notices/`. The app ships them under `notices/`.
- A Foundation build made with `npm run tauri:community` from a clean public checkout records that checkout's commit, Git tree, version, and links to the matching source archive and these build instructions in the installed About dialog. The same record is bundled as `foundation-source.json` in the frontend. It is a source route for recipients, not proof of a reproducible build. Builds from a modified public checkout fail rather than claiming a clean revision.
- The installer workflow extracts the Linux DEB and AppImage, packages the macOS `.app` as a zip with `ditto` and audits the app extracted from that zip, and inspects the installed Windows NSIS application. `node scripts/verify-foundation-package.mjs --root EXTRACTED_OR_INSTALLED_DIR` checks every packaged notice against the source copy, confirms the editor and PDFium worker are present, and refuses private add-on binaries. The installer carries `source/foundation-source.json` as an inspectable copy of the frontend's source route; the verifier requires it to match the auditing checkout before writing a receipt. For each distributable (DEB, AppImage, NSIS, or macOS zip), `--artifact FILE` records its SHA-256 alongside the source commit, Git tree, public source archive URL, and version. `--output RECEIPT.json` writes that record into the uploaded installer artifact. Open the recorded source archive URL and distribute the receipt with each released installer; the temporary CI artifact alone is not recipient delivery. This is a package-content check, not proof that an installer was built from the recorded source or that recipients received the route.
- Before distribution, download the archive named by the receipt's `sourceArchiveUrl` and run the offline preparation gate below with the **exact** installers and audit receipts from one installer run. Repeat `--pair` for each installer. It checks every installer digest, requires one public commit/version, reconstructs the Git tree from the archive contents, and writes a new directory containing the source archive, installers, receipts, and `release-manifest.json`. The destination must not exist. Python 3.10+ and Git are required. Use a disk with enough space for the archive, installers, and temporary source extraction.

  ```bash
  python3 scripts/prepare-foundation-release.py \
    --source foundation-source.tar.gz \
    --pair foundation.deb foundation-package-audit-deb.json \
    --pair foundation.AppImage foundation-package-audit-appimage.json \
    --pair 'Oculith Draw Foundation.zip' foundation-package-audit-app.json \
    --output foundation-release-candidate
  ```

  The gate prepares reviewable bytes; it does not publish a release, prove a reproducible build, or deliver source to recipients. Distribute the complete directory through the chosen release channel and check recipient access. The macOS zip is an unsigned, unnotarized review artifact unless a separate signing and notarization process is completed and audited on the final bytes. The bundle includes only the Foundation editor source and cannot serve as the source for a separately distributed proprietary add-on.
- `SBOM.cdx.json` lists every locked Cargo and npm dependency, including platform alternatives. The private source export is verified against a SHA-256 manifest before it is synchronized to the public repository; the public repository omits that manifest because it identifies the private source commit.
- Branded drawing templates are not part of the source; add your own title blocks.

See [Credits](CREDITS.md) for the projects the app is built on.
