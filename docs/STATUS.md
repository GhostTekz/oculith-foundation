# Status

Checked at public `main` `dd4a4a5`, 29 December 2026. This page lists what
has been published from this repository and what the published evidence does
and does not show. A continuous-integration result is evidence only for the
commit it ran on.

## Published release

| Release | Published | Source |
| --- | --- | --- |
| [v2026.68.68](https://github.com/GhostTekz/oculith-foundation/releases/tag/v2026.68.68) | 29 December 2026 | `dd4a4a5` |

The history of this repository was published anew on 29 December 2026, so
commits, pull requests and workflow runs from before that date have other
numbers or are no longer here. The files of v2026.68.68 were built just
before, from a source tree identical to `dd4a4a5`, and were carried over
unchanged. The receipts inside them name the earlier commit.

Older releases may be withdrawn from download.

The release has a Windows x64 NSIS installer, a Linux DEB and AppImage, a
macOS Apple silicon app as a zip and an Android APK. It was built by the
release path in [Building](BUILDING.md#release-builds-and-updates): it
carries signed updater artefacts and `latest.json`, and installed copies check
for updates. v2026.68.0, the first release, has no update check: install a
newer release over it.

The installers are not code-signed: Windows SmartScreen and macOS Gatekeeper
ask for confirmation. The macOS app is not notarized.

## Verified

For v2026.68.68, the `Foundation installers` run that built it passed every
job, and `Foundation CI` passed on the same source. That run took place before
the history was published anew and is no longer public. In that run:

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
- **The Android app on a tablet.** The APK is built, signed and audited in
  the run; starting it on a device is not part of the run.
- **An update from one release to the next** on an installed copy. The
  signed artefacts and `latest.json` are published; downloading and
  installing them from the update window has not been recorded for any
  platform.
- **Reproducible builds.** The receipts tie each installer's digest to a
  source commit; they do not prove the installer was built from it.

The geometry, layer-output and file-fidelity limits in the
[guide](GUIDE.md) and [PDF layers](PDF-LAYERS.md) remain in force. The
[development baseline](DEVELOPMENT-BASELINE.md) is the historical 30 October
record; its results are not evidence for this release.
