# Status

Checked at public `main` `d68dae7`, 28 November 2026. This page lists what
has been published from this repository and what the published evidence does
and does not show. A continuous-integration result is evidence only for the
commit it ran on.

## Published releases

| Release | Published | Built from | Workflow run |
| --- | --- | --- | --- |
| [v2026.68.35](https://github.com/GhostTekz/oculith-foundation/releases/tag/v2026.68.35) (latest) | 17 November 2026 | `d68dae7` | [44095795595](https://github.com/GhostTekz/oculith-foundation/actions/runs/44095795595) |
| [v2026.68.34](https://github.com/GhostTekz/oculith-foundation/releases/tag/v2026.68.34) | 15 November 2026 | `2cefe8b` | [43769666930](https://github.com/GhostTekz/oculith-foundation/actions/runs/43769666930) |
| [v2026.68.0](https://github.com/GhostTekz/oculith-foundation/releases/tag/v2026.68.0) | 15 November 2026 | `9d1df24` | [43760969458](https://github.com/GhostTekz/oculith-foundation/actions/runs/43760969458) |

Each release has a Windows x64 NSIS installer, a Linux DEB and AppImage, and
a macOS Apple silicon app as a zip. v2026.68.34 and v2026.68.35 were built by
the release path in [Building](BUILDING.md#release-builds-and-updates): they
carry signed updater artefacts and `latest.json`, and installed copies check
for updates. v2026.68.0 predates that path and has no update check; a copy of
it does not update itself, so install a newer release over it.

The installers are not code-signed: Windows SmartScreen and macOS Gatekeeper
ask for confirmation. The macOS app is not notarized.

## Verified

For v2026.68.35, the `Foundation installers` run named above passed every job
on `d68dae7`, and `Foundation CI` passed on the same commit. In that run:

- the public source boundary and dependency inventory checks passed;
- the DEB was installed in a clean Ubuntu 22.04 container and the app started;
- the AppImage started on Debian 13 and on Fedora 44;
- the Windows installer installed silently, the installed editor and PDFium
  worker were present, and it uninstalled silently;
- the packaged notices and public-only contents were audited for the DEB,
  AppImage, macOS app and installed Windows app, each with a receipt that
  records the installer's SHA-256 and the source commit;
- the release job published `latest.json` naming the signed Windows,
  Linux AppImage and macOS updates.

## Not verified

- **Windows and macOS native acceptance.** On Windows the check installs and
  removes the app but does not start it. On macOS the app is built, packaged
  and audited but not started. Opening, marking up, measuring, saving and
  reopening a PDF has not been checked on either system with the released
  packages.
- **An update from one release to the next** on an installed copy. The
  signed artefacts and `latest.json` are published; downloading and
  installing them from the update window has not been recorded for any
  platform.
- **Reproducible builds.** The receipts tie each installer's digest to a
  source commit; they do not prove the installer was built from it.
- The **Check for updates when the app starts** preference is in the source
  after v2026.68.35 and is not in a published release yet. Until it is, the
  released builds always check once at start.

The geometry, layer-output and file-fidelity limits in the
[guide](GUIDE.md) and [PDF layers](PDF-LAYERS.md) remain in force. The
[development baseline](DEVELOPMENT-BASELINE.md) is the historical 30 October
record; its results are not evidence for these releases.
