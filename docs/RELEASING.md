# Releasing, staging and withdrawing a release

Every push to `main` publishes a release that installed copies update to (see [Release builds and updates](BUILDING.md#release-builds-and-updates)). This page is for the maintainer who publishes: how a new release reaches installs in stages, how to stop a bad one, and what its users do next.

## What can be changed after a release

Two values travel with each release and are read by installed apps at every update check:

| Value | Meaning | When missing |
|---|---|---|
| `rollout` | The share of installs, 0 to 100, that take the release **by themselves**. A check that a person asks for takes it at any share, so **0 is not a stop**. | 100 |
| `hold` | `true`: the release is withdrawn. Nobody installs it, and a copy that was downloaded but not installed yet is deleted. **This is the stop.** | `false` |

A third value, `serial`, is written by the tooling: a number that grows every time a release's values are signed (the time of signing, in seconds). An app remembers the highest serial it has read for each version and does not act on a file with a lower one. Without it, the validly signed file from before a hold could be served again to lift the hold. A file without a serial counts as 0.

They live in two small release assets, each with a signature file (`.sig`) made with the Ed25519 manifest key:

- `update-android.json`: the tablet app's update manifest (version, APK address, size, SHA-256, and these two values).
- `update-desktop.json`: the desktop's release control (version and these two values). The desktop reads it after its updater has found a newer version in `latest.json`, and before it offers that version.

The values are inside the signed bytes, so nobody without the key can change them. Changing them means signing the two files again and replacing those assets. The installers and the APK are not rebuilt or touched.

The updater's own `latest.json` is not signed as a whole. The release workflow writes `"control": 1` into it for a release that has `update-desktop.json`, and the desktop app then requires that file: missing, unreadable, not verifying, for another version or older than one it has read, the update is not offered that time and the app asks again at its next check. It is never taken as permission.

### Who gets a staged release first

Each install makes a random id once and keeps it in its own data folder (`update/install-id`). The id is never sent anywhere; no request carries it. From the id and the release version the app computes a bucket from 0 to 99, and it takes a release by itself when its bucket is below `rollout`. Because the version is part of the calculation, different installs go first for each release. An install that cannot store an id counts as the last bucket.

**Help ▸ Check for Updates** ignores `rollout`: the person asked, so they get the release. It never ignores `hold`.

An install that is not in the share yet, or that sees a held release, shows nothing. Asked by hand, it says the app is up to date.

## Publishing at a share

A new release starts at the share in the repository variable `OCULITH_UPDATE_ROLLOUT`. When the variable is not set the share is **100**: every install takes the release, as it did before staging existed. Staging is something you turn on:

```bash
gh variable set OCULITH_UPDATE_ROLLOUT --body 10     # later releases start at 10%
gh variable delete OCULITH_UPDATE_ROLLOUT            # back to everyone at once
```

Then merge to `main` as usual. The release is created with `rollout` at that share and no `hold`. The publish job's summary (the run's page) states the share the release was published at and the exact commands to raise it or to withdraw the release.

With a share below 100, **a release that nobody raises stays there**: the remaining installs never take it by themselves. A variable of `0` publishes a release that no install takes by itself, while Help ▸ Check for Updates still installs it. To stop a release, use `hold`.

Before the release is created, the publish job checks the files it signed against the public key the apps carry (the variable `OCULITH_UPDATE_PUBKEY`) and stops when they do not fit: apps could never verify such a release. A build whose `OCULITH_UPDATE_PUBKEY` is not a key at all does not compile.

## Raising the share

Use the **Update rollout** workflow (`.github/workflows/update-rollout.yml`, run by hand). Its inputs:

| Input | Value |
|---|---|
| `tag` | The release, for example `v2026.69.412`. Apps read the latest release only. |
| `rollout` | 0 to 100. Empty keeps the present share. |
| `hold` | `keep`, `true` or `false`. |
| `dry_run` | Show the change and upload nothing. |
| `repair` | Rebuild files that are missing or do not fit their signature (see [When a run fails half way](#when-a-run-fails-half-way)). Needs `rollout` and `hold` both stated. |

```bash
gh workflow run update-rollout.yml -f tag=v2026.69.412 -f rollout=50
gh workflow run update-rollout.yml -f tag=v2026.69.412 -f rollout=100
```

The workflow uses the secret `OCULITH_UPDATE_MANIFEST_KEY`, the same one the release workflow signs with. It checks that the published files are signed with that key before it signs anything, and that the key is the one the apps verify with (`OCULITH_UPDATE_PUBKEY`). The signed files are kept with the run as the artifact `update-rollout-signed`.

A release left below 100 never reaches the remaining installs by itself. Raise it to 100 once it has proved itself.

Try a change first with `-f dry_run=true`: the run's log shows each file's values before and after, and nothing is uploaded.

## Withdrawing a release

```bash
gh workflow run update-rollout.yml -f tag=v2026.69.412 -f hold=true
```

From the next update check on, no app downloads or installs that version. A tablet that had downloaded it and was waiting for a save deletes the download. Both apps also ask again right before an install: the tablet reads the manifest once more, the desktop asks about the release when the person presses Download & Install, so an update that waited through the day is not installed after the hold. To offer the release again, run the workflow with `hold=false`.

Setting `rollout=0` does not withdraw a release. It only ends the automatic installs; anyone who asks for the update still gets it.

A hold stops the spread. It does not remove the build from a device that already installed it.

### Shipping the earlier code again

Neither Android nor the desktop updater installs a lower version over a higher one. Going back therefore means going forward with the earlier code:

1. Hold the bad release (above).
2. Merge a revert of the change to `main`. The release workflow builds it as a new release with a higher version and a higher Android version code.
3. That release starts at the usual starting share. Raise it to 100 at once so that everyone on the bad build gets it:
   ```bash
   gh workflow run update-rollout.yml -f tag=<the new tag> -f rollout=100
   ```

Installs on the bad build update to it like to any release, as long as the bad build can still start and check for updates.

### What a user on the bad build can do

- **Wait for the next release**, if the app still works well enough. It installs over the bad build and keeps all settings.
- **Help ▸ Check for Updates** gets the next release as soon as it is published, whatever its share.
- **Go back by hand**, if the app cannot be used. The release before a new one stays on the releases page, with its installers and APK, at least until the new one has a share of 100. Older releases may be withdrawn from download.
  - Tablet: Android refuses an older APK over a newer one. Uninstall the app, then install the APK from the earlier release. Uninstalling removes the app's own settings and tool presets; drawings are separate files and are not removed.
  - Desktop: install the installer from the earlier release (for the AppImage, replace the file). If the installer refuses to go back, uninstall the present version first; settings are kept in the user profile.

  Whether the reinstalled earlier version offers the bad release again depends on how old it is. A version that reads `hold` (the releases after the first one that carried this code) does not offer a held release. **A version from before that ignores `hold` and offers the bad release again**, and with the start check on it downloads it by itself: on such a version turn off "Check for updates when the app starts" in Preferences and do not accept the update, until a release with a higher number is out.

## Changing the values from your own machine

The workflow runs `open-pdf-studio/scripts/update-rollout.mjs`. With the manifest key in a file and the `gh` CLI set up with write access to the repository, the same can be done locally:

```bash
node open-pdf-studio/scripts/update-rollout.mjs --tag v2026.69.412 --key manifest-key.pem --rollout 100
node open-pdf-studio/scripts/update-rollout.mjs --tag v2026.69.412 --key manifest-key.pem --hold true
node open-pdf-studio/scripts/update-rollout.mjs --tag v2026.69.412 --key manifest-key.pem --hold true --dry-run
```

Add `--repo <owner/name>` when the working folder is not a clone of the publishing repository.

## How the files are replaced

GitHub cannot overwrite a release asset; it can only delete one and add one. The script therefore uploads each new file beside the old one under a temporary name (`<name>.next`), reads it back, and only then deletes the old asset and renames the new one into its place. An upload that fails leaves the published file where it was. Between the delete and the rename (two short calls) the name is absent, and between a file and its `.sig` the two can be of different signings. In both cases the apps do not act on the release and ask again later: the tablet because it cannot verify a manifest, the desktop because `latest.json` says the release has a control file.

At the end the script reads every file back from the release and compares it with what it signed. When something is off it tries again, up to three times. When it still is, the run fails and its last lines are the exact command that repairs the release.

### When a run fails half way

A failed run can leave a file missing, or a file beside a `.sig` of another signing. The plain command then refuses to guess: it says which file is wrong and prints the repair command. Repair rebuilds every file that is missing or does not fit its signature, from the release itself and the values you state (both are needed, because a rebuilt file has no earlier values to keep):

```bash
gh workflow run update-rollout.yml -f tag=v2026.69.412 -f repair=true -f rollout=100 -f hold=true
# or, from your own machine:
node open-pdf-studio/scripts/update-rollout.mjs --repair --tag v2026.69.412 --key manifest-key.pem --rollout 100 --hold true
```

- `update-desktop.json` is rebuilt from the release's version.
- `update-android.json` is rebuilt from the APK that is on the release (its size and SHA-256 are computed from the file). The Android version code and the notes are not on the release in a signed form; pass `--version-code <n>` and `--notes <file>` to the script to keep them. Without them the manifest has neither, which the app accepts.
- Nothing that sits on the release without a valid signature is copied into a file that gets signed.
- The rebuilt files get a serial higher than any earlier one, so apps that read the earlier files accept them.

Until the repair has run, apps do not install the release, whatever its values were. If the release was meant to be on hold, it effectively still is.

## Limits

- **Builds from before these values ignore them.** An app released before `hold` and `rollout` existed reads the same manifest, skips the two fields it does not know, and installs the release. So the first release that contains this code cannot itself be staged or held for the installs that update to it; staging and holding work from the release after it. The same is true of any desktop build made before the release control existed.
- **A value takes effect when an app checks.** That is at start (unless the person turned the check off) and on Help ▸ Check for Updates, and only when the device is online.
- **Only the latest release is read.** Changing the values of an older release changes nothing for installed apps.
- **Replacing the assets takes a moment.** For the seconds in which a file is absent, or a file and its signature do not match, an app that checks does not act on the release and tries again at its next check.
- **The desktop gate is a question before the offer and before the install.** The app asks about the release after the updater found it, and again when the person starts the install. `latest.json` carries the mark `"control": 1`; it is otherwise unchanged, and updaters from before the mark ignore it. A release without the mark and without `update-desktop.json` (one published before the control existed), and a build without the manifest key, are offered to everyone, as before.
- **The mark in `latest.json` is not signed.** Someone who can change the release's assets could remove both the mark and the control file, and the desktop would then offer the release as one from before control files. Such a person can do the same to any unsigned part of a release; the installers themselves stay signed with the updater key and cannot be replaced.
- **The serial protects installs that have read the newer file.** An install that never saw the hold (it was off, or offline) has nothing to compare an earlier file with. The serial is kept in the app's data folder beside the install id; an install that cannot write there has no such memory.
- **A tablet that is offline installs what it checked.** Only "no connection" counts as offline. When the server answers and the answer is an error, or a manifest that does not verify or is older than one already read, the tablet does not install then; the banner offers Try again and the download is kept.
- **A fork** that publishes its own releases needs its own manifest key pair: the private key as the secret `OCULITH_UPDATE_MANIFEST_KEY` and the public half as the variable `OCULITH_UPDATE_PUBKEY`. Without them no signed files are published and every release reaches every install at once.
