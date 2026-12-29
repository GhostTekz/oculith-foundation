#!/usr/bin/env bash
# Places the GTK and GStreamer plug-ins of linuxdeploy in Tauri's tool cache,
# at a pinned commit with a verified checksum. Tauri otherwise fetches whatever
# is on their main branch from raw.githubusercontent.com, without a retry or a
# checksum, and that host has refused a build machine (503) for over an hour.
# Tauri does not download a file that is already in its cache.
#
# Usage: provide-linuxdeploy-plugins.sh [TOOLS_DIRECTORY]
set -euo pipefail

tools="${1:-${XDG_CACHE_HOME:-$HOME/.cache}/tauri}"
mkdir -p "$tools"
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/linuxdeploy-plugins.XXXXXX")"
trap 'rm -rf "$work"' EXIT

provide() {
  local name="$1" commit="$2" sha256="$3"
  curl -fsSL --retry 5 --connect-timeout 30 -o "$work/$name.tar.gz" \
    "https://codeload.github.com/tauri-apps/$name/tar.gz/$commit"
  tar -xzf "$work/$name.tar.gz" -C "$work" "$name-$commit/$name.sh"
  echo "$sha256  $work/$name-$commit/$name.sh" | sha256sum -c -
  install -m 755 "$work/$name-$commit/$name.sh" "$tools/$name.sh"
}

provide linuxdeploy-plugin-gtk dda522bce37387f1b853d9095713bfaa924c8423 \
  7804c9eef13e59bf2783aad9882ef9db8f3f3f9e8d631874b1d348d550a3693f
provide linuxdeploy-plugin-gstreamer 2a2e67491c32995a3f279ad0ecbe77abd512b42a \
  c107b49d84edbffc6ab226ed1007e0626a4f7aa2c3a36b7782bef62351d49e94
